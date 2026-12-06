import { fetchSnapshotData } from './data.js'
import { pool } from './db.js'

let dashboardCache = null
let inventoryCache = null
let searchDataCache = null
let lastFetch = 0
let cacheBuildPromise = null
let cacheGeneration = 0
const CACHE_TTL = 5 * 60 * 1000

const calculateKPIs = (timeline, todayData, lastDate, dailyChartData) => {
  const currentValue = timeline[lastDate] || 0
  const totalCards = todayData.reduce((acc, c) => acc + c.qty, 0)
  const avgTicket = totalCards > 0 ? currentValue / totalCards : 0

  const dailyVals = dailyChartData.values
  const dayVar = dailyVals.length > 0 ? dailyVals[dailyVals.length - 1] : 0
  const monthVar = dailyVals.slice(-30).reduce((a, b) => a + b, 0)

  // Toda variação do patrimônio é mercado (preço das cópias que você já tinha)
  // ou aporte (cartas que entraram menos as que saíram). O mercado é a soma
  // da linha orgânica; o aporte é o que sobra.
  const firstDate = Object.keys(timeline).sort()[0]
  const marketGain = dailyVals.reduce((a, b) => a + b, 0)
  const contributions = currentValue - (timeline[firstDate] || 0) - marketGain

  return {
    totalValue: currentValue, totalCards: totalCards, avgTicket: avgTicket,
    dayVar: dayVar, monthVar: monthVar, lastUpdate: lastDate,
    firstDate, startValue: timeline[firstDate] || 0, marketGain, contributions
  }
}

const cardKey = (c) => `${c.name}|${c.set}|${c.num}|${c.extras}`

const consolidateCards = (cardsArray) => {
  const consolidated = new Map()
  cardsArray.forEach(c => {
    const key = cardKey(c)
    if (consolidated.has(key)) {
      const ext = consolidated.get(key)
      const newQty = ext.qty + c.qty
      const newUnitPrice = newQty > 0 ? ((ext.unitPrice * ext.qty) + (c.unitPrice * c.qty)) / newQty : 0
      consolidated.set(key, { ...ext, unitPrice: newUnitPrice, qty: newQty, totalPrice: ext.totalPrice + c.totalPrice })
    } else {
      consolidated.set(key, { ...c })
    }
  })
  return consolidated
}

const buildOrganicLine = (dates, dailyChartData) => {
  const values = [0]
  let cumulative = 0
  dailyChartData.values.forEach(v => { cumulative += v; values.push(cumulative) })
  return { labels: dates, values }
}

// Ordena por variação percentual para que uma carta de R$ 15 que dobrou
// apareça antes de uma de R$ 300 que subiu 2%. Abaixo de R$ 10 o percentual
// vira ruído (oscilação de anúncio na LigaMagic), então fica de fora.
const MOVER_MIN_PRICE = 10

const calculateTopMovers = (todayData, pastData, since) => {
  const pastMap = consolidateCards(pastData)
  const variations = []
  consolidateCards(todayData).forEach((h, key) => {
    const oldCard = pastMap.get(key)
    if (oldCard && oldCard.unitPrice >= MOVER_MIN_PRICE) {
      const diff = h.unitPrice - oldCard.unitPrice
      if (Math.abs(diff) >= 0.01) variations.push({ ...h, diff, pct: (diff / oldCard.unitPrice) * 100, prevUnitPrice: oldCard.unitPrice })
    }
  })
  return {
    since,
    gainers: variations.filter(v => v.diff > 0).sort((a, b) => b.pct - a.pct).slice(0, 5),
    losers: variations.filter(v => v.diff < 0).sort((a, b) => a.pct - b.pct).slice(0, 5)
  }
}

const calculateSetDistribution = (todayData) => {
  const bySet = {}
  todayData.forEach(c => {
    if (!bySet[c.set]) bySet[c.set] = { value: 0, qty: 0 }
    bySet[c.set].value += c.totalPrice
    bySet[c.set].qty += c.qty
  })
  const sorted = Object.entries(bySet).sort((a, b) => b[1].value - a[1].value)
  const top = sorted.slice(0, 7)
  const rest = sorted.slice(7)
  return {
    labels: [...top.map(s => s[0]), 'Outros'],
    values: [...top.map(s => s[1].value), rest.reduce((acc, s) => acc + s[1].value, 0)],
    qty: [...top.map(s => s[1].qty), rest.reduce((acc, s) => acc + s[1].qty, 0)],
    othersCount: rest.length
  }
}

const calculateTiers = (todayData) => {
  const tiers = { bulk: { qty: 0, value: 0 }, low: { qty: 0, value: 0 }, mid: { qty: 0, value: 0 }, high: { qty: 0, value: 0 } }
  todayData.forEach(c => {
    if (c.unitPrice < 2) { tiers.bulk.qty += c.qty; tiers.bulk.value += c.totalPrice }
    else if (c.unitPrice < 10) { tiers.low.qty += c.qty; tiers.low.value += c.totalPrice }
    else if (c.unitPrice < 50) { tiers.mid.qty += c.qty; tiers.mid.value += c.totalPrice }
    else { tiers.high.qty += c.qty; tiers.high.value += c.totalPrice }
  })
  return tiers
}

// Cada distribuição guarda quantidade e valor: "quantas cartas" e "onde está o dinheiro".
const distribute = (todayData, keys, keyOf) => {
  const dist = Object.fromEntries(keys.map(k => [k, { qty: 0, value: 0 }]))
  todayData.forEach(c => {
    const k = keyOf(c)
    if (k && dist[k]) { dist[k].qty += c.qty; dist[k].value += c.totalPrice }
  })
  return dist
}

const calculateColorDistribution = (todayData) => distribute(todayData, ['W', 'U', 'B', 'R', 'G', 'M', 'C'], c => {
  if (c.colorIdentity === 'C' || !c.colorIdentity) return 'C'
  const colors = c.colorIdentity.split(',')
  return colors.length > 1 ? 'M' : colors[0]
})

const calculateRarityDistribution = (todayData) =>
  distribute(todayData, ['common', 'uncommon', 'rare', 'mythic'], c => c.rarity ? c.rarity.toLowerCase() : '')

const calculateTypeDistribution = (todayData) => distribute(todayData, ['creature', 'land', 'artifact', 'enchantment', 'planeswalker', 'instant', 'sorcery'], c => {
  if (!c.typeLine) return null
  const t = c.typeLine.toLowerCase()
  return ['creature', 'land', 'artifact', 'enchantment', 'planeswalker', 'instant', 'sorcery'].find(k => t.includes(k))
})

const calculateTopCards = (todayData) => [...todayData].sort((a, b) => b.unitPrice - a.unitPrice).slice(0, 5)

// Peso das 5 maiores posições (preço × quantidade) no patrimônio.
const calculateConcentration = (todayData, totalValue) => {
  if (!totalValue) return null
  const top = [...consolidateCards(todayData).values()].sort((a, b) => b.totalPrice - a.totalPrice).slice(0, 5)
  const value = top.reduce((acc, c) => acc + c.totalPrice, 0)
  return { count: top.length, value, percent: (value / totalValue) * 100, names: top.map(c => c.name) }
}

const calculatePareto = (todayData, totalValue, totalCards) => {
  if (totalValue === 0 || totalCards === 0) return null
  const sorted = [...todayData].sort((a, b) => b.unitPrice - a.unitPrice)

  let accWealth = 0
  let accCards = 0
  const targetWealth = totalValue * 0.8

  for (const c of sorted) {
    if (accWealth >= targetWealth) break
    for (let i = 0; i < c.qty; i++) {
      if (accWealth >= targetWealth) break
      accWealth += c.unitPrice
      accCards += 1
    }
  }

  return {
    percentCards: ((accCards / totalCards) * 100).toFixed(1),
    accWealth: accWealth,
    totalCardsIncluded: accCards
  }
}

const buildCaches = async () => {
  const snap = await fetchSnapshotData()
  if (!snap) {
    dashboardCache = { empty: true }
    inventoryCache = []
    searchDataCache = []
    return
  }

  const { dates, timeline, lastDate, todayData, prevData, pastSnapshots, dailyChartData } = snap
  const totalValue = timeline[lastDate]
  const totalCards = todayData.reduce((acc, c) => acc + c.qty, 0)
  const movers = Object.fromEntries(Object.entries(pastSnapshots).map(([period, snapshot]) =>
    [period, calculateTopMovers(todayData, snapshot.data, snapshot.date)]))

  let usageMap = new Map()
  const client = await pool.connect()
  try {
    const usageRes = await client.query('SELECT name, SUM(qty) as used_qty FROM deck_cards GROUP BY name')
    usageRes.rows.forEach(r => {
      const baseName = r.name.split('//')[0].trim()
      const current = usageMap.get(baseName) || 0
      usageMap.set(baseName, current + parseInt(r.used_qty, 10))
    })
  } catch (e) {
    console.error('Tabela deck_cards ainda não existe ou vazia.')
  } finally {
    client.release()
  }

  const wishlist = []
  usageMap.forEach((requiredQty, baseName) => {
    const owned = todayData
      .filter(c => c.name.split('//')[0].trim() === baseName)
      .reduce((acc, c) => acc + c.qty, 0)

    if (requiredQty > owned) {
      wishlist.push({ name: baseName, missingQty: requiredQty - owned })
    }
  })

  dashboardCache = {
    empty: false,
    kpis: calculateKPIs(timeline, todayData, lastDate, dailyChartData),
    chart: { labels: dates, values: dates.map(d => timeline[d]) },
    organicChart: buildOrganicLine(dates, dailyChartData),
    dailyChart: dailyChartData,
    setChart: calculateSetDistribution(todayData),
    tiers: calculateTiers(todayData),
    movers,
    colorDist: calculateColorDistribution(todayData),
    rarityDist: calculateRarityDistribution(todayData),
    typeDist: calculateTypeDistribution(todayData),
    topCards: calculateTopCards(todayData),
    pareto: calculatePareto(todayData, totalValue, totalCards),
    concentration: calculateConcentration(todayData, totalValue),
    wishlist: wishlist
  }

  inventoryCache = todayData.map(c => {
    const baseName = c.name.split('//')[0].trim()
    let remainingUsed = usageMap.get(baseName) || 0

    let allocated = 0
    if (remainingUsed > 0) {
      allocated = Math.min(c.qty, remainingUsed)
      usageMap.set(baseName, remainingUsed - allocated)
    }

    return { ...c, usedInDecks: allocated }
  })

  // Só o preço do retrato anterior vai junto (ícone de tendência na busca).
  // O histórico completo da carta é buscado sob demanda em /api/cards/history.
  const prevPrices = consolidateCards(prevData)
  searchDataCache = todayData.map(card => {
    const prev = prevPrices.get(cardKey(card))
    return { ...card, prevUnitPrice: prev ? prev.unitPrice : null }
  })
}

const ensureData = async () => {
  if (dashboardCache && (Date.now() - lastFetch < CACHE_TTL)) return

  if (cacheBuildPromise) {
    return cacheBuildPromise
  }

  cacheBuildPromise = (async () => {
    const generation = cacheGeneration
    try {
      await buildCaches()
      // Se houve escrita durante o build, o resultado já nasce velho: deixa expirado
      if (generation === cacheGeneration) lastFetch = Date.now()
      console.log('✅ Caches atualizados com sucesso!')
    } finally {
      cacheBuildPromise = null
    }
  })()

  return cacheBuildPromise
}

// Chamado depois de gravar um novo retrato, pra próxima leitura já refletir os dados.
export const invalidateCache = () => { lastFetch = 0; cacheGeneration++ }

export const getDashboardData = async () => {
  await ensureData()
  return dashboardCache
}

export const getCardHistory = async (name, setCode, num, extras) => {
  const result = await pool.query(`
    SELECT TO_CHAR(date, 'YYYY-MM-DD') as date_str, unit_price
    FROM historico_cartas
    WHERE name = $1 AND set_code = $2 AND COALESCE(num, '') = $3 AND COALESCE(extras, '') = $4
    ORDER BY date DESC
  `, [name, setCode, num || '', extras || ''])

  return result.rows.map(r => ({ date: r.date_str, value: parseFloat(r.unit_price) }))
}

export const searchCardData = async (query) => {
  await ensureData()
  if (!searchDataCache) return []
  return searchDataCache.filter(d =>
    d.name.toLowerCase().includes(query) || (d.oracleText && d.oracleText.toLowerCase().includes(query))
  ).sort((a, b) => b.totalPrice - a.totalPrice)
}

export const getInventoryData = async () => {
  await ensureData()
  return inventoryCache
}

export const overrideInventoryCardPrint = async (name, setCode, num, extras, newScryfallSet, newImageUri) => {
  const client = await pool.connect()
  try {
    await client.query(`
      UPDATE metadata_cartas
      SET scryfall_set = $1, image_uri = $2, is_manual_override = TRUE
      WHERE name = $3 AND set_code = $4 AND COALESCE(num, '') = $5 AND COALESCE(extras, '') = $6
    `, [newScryfallSet, newImageUri, name, setCode, num || '', extras || ''])

    const isExactMatch = (c) =>
      c.name === name &&
      c.set === setCode &&
      (c.num || '') === (num || '') &&
      (c.extras || '') === (extras || '')

    if (inventoryCache) {
      inventoryCache.forEach(c => {
        if (isExactMatch(c)) {
          c.imageUri = newImageUri
          c.scryfallSet = newScryfallSet
        }
      })
    }

    if (searchDataCache) {
      searchDataCache.forEach(c => {
        if (isExactMatch(c)) {
          c.imageUri = newImageUri
          c.scryfallSet = newScryfallSet
        }
      })
    }

    return { success: true }
  } finally {
    client.release()
  }
}
