import { pool } from './db.js'

// Antes este módulo trazia o histórico INTEIRO (centenas de milhares de linhas)
// pro Node a cada rebuild de cache. Agora o Postgres agrega o que é série
// temporal e só os dois últimos retratos (hoje e o anterior) vêm linha a linha.

const EMPTY_META = { colorIdentity: 'C', manaCost: '', cmc: 0, typeLine: '', rarity: '', oracleText: '', legalities: {}, imageUri: '', scryfallSet: '' }

// Valorização "orgânica" de cada dia: variação de preço só sobre as cópias que
// existiam nos dois dias consecutivos (compras/vendas não contam).
// $1 = primeira data a calcular; só lê do banco os retratos a partir do dia anterior a ela.
const DAILY_ORGANIC_QUERY = `
  WITH d AS (
    SELECT date, LAG(date) OVER (ORDER BY date) AS prev
    FROM (SELECT DISTINCT date FROM historico_cartas) x
  ), need AS (
    SELECT date, prev FROM d WHERE prev IS NOT NULL AND date >= $1::date
  ), c AS (
    SELECT date, name, set_code, COALESCE(num, '') AS num, COALESCE(extras, '') AS extras,
           SUM(qty) AS qty,
           SUM(unit_price * qty) / NULLIF(SUM(qty), 0) AS unit
    FROM historico_cartas
    WHERE date >= (SELECT MIN(prev) FROM need)
    GROUP BY 1, 2, 3, 4, 5
  )
  SELECT TO_CHAR(need.date, 'YYYY-MM-DD') AS date_str, TO_CHAR(need.prev, 'YYYY-MM-DD') AS prev_str,
         COALESCE(SUM((cur.unit - p.unit) * LEAST(p.qty, cur.qty)) FILTER (WHERE LEAST(p.qty, cur.qty) > 0), 0) AS diff
  FROM need
  LEFT JOIN c p ON p.date = need.prev
  LEFT JOIN c cur ON cur.date = need.date AND cur.name = p.name AND cur.set_code = p.set_code
                 AND cur.num = p.num AND cur.extras = p.extras
  GROUP BY need.date, need.prev
  ORDER BY need.date
`

// Dias passados não mudam (coletor e sync só regravam o dia corrente), então a
// variação de cada par (dia anterior → dia) fica em memória e só os pares novos
// e o último são recalculados. O primeiro cálculo, no boot, percorre tudo.
const dailyDiffCache = new Map()

const loadDailyDiffs = async (client, dates) => {
  const pairs = dates.slice(1).map((date, i) => `${dates[i]}|${date}`)
  if (pairs.length === 0) return { labels: [], values: [] }

  const firstMissing = pairs.findIndex((pair, i) => i === pairs.length - 1 || !dailyDiffCache.has(pair))
  const since = pairs[firstMissing].split('|')[1]

  const res = await client.query(DAILY_ORGANIC_QUERY, [since])
  res.rows.forEach(r => dailyDiffCache.set(`${r.prev_str}|${r.date_str}`, parseFloat(r.diff)))

  const valid = new Set(pairs)
  for (const key of dailyDiffCache.keys()) if (!valid.has(key)) dailyDiffCache.delete(key)

  return {
    labels: dates.slice(1),
    values: pairs.map(pair => dailyDiffCache.get(pair) ?? 0)
  }
}

const loadTranslationMap = async (client) => {
  const res = await client.query('SELECT liga_name, scryfall_code FROM set_translations').catch(() => ({ rows: [] }))
  const transMap = new Map()
  res.rows.forEach(r => {
    if (r.liga_name && r.scryfall_code) {
      transMap.set(r.liga_name.toLowerCase().trim(), r.scryfall_code.toLowerCase().trim())
    }
  })
  return transMap
}

const loadMetaDict = async (client, transMap) => {
  const res = await client.query('SELECT name, set_code, num, extras, color_identity, mana_cost, cmc, type_line, rarity, oracle_text, legalities, image_uri, scryfall_set FROM metadata_cartas')
  const metaDict = new Map()
  for (const m of res.rows) {
    const scryCode = m.scryfall_set || transMap.get((m.set_code || '').toLowerCase().trim()) || ''
    metaDict.set(`${m.name}|${m.set_code}|${m.num || ''}|${m.extras || ''}`, {
      colorIdentity: m.color_identity || 'C',
      manaCost: m.mana_cost || '',
      cmc: parseFloat(m.cmc) || 0,
      typeLine: m.type_line || '',
      rarity: m.rarity || '',
      oracleText: m.oracle_text || '',
      legalities: m.legalities || {},
      imageUri: m.image_uri || '',
      scryfallSet: scryCode
    })
  }
  return metaDict
}

const mapRow = (row, transMap) => {
  const parensMatch = (row.set_code || '').match(/\(([a-zA-Z0-9]+)\)/)
  const codeInParens = parensMatch ? parensMatch[1].toLowerCase() : ''
  return {
    date: row.date_str,
    name: row.name,
    set: row.set_code,
    scryfallSet: transMap.get((row.set_code || '').toLowerCase().trim()) || codeInParens || (row.set_code || '').toLowerCase().trim(),
    num: row.num,
    extras: row.extras || '',
    qty: row.qty,
    unitPrice: parseFloat(row.unit_price),
    totalPrice: parseFloat(row.total_price)
  }
}

const SNAPSHOT_QUERY = `
  SELECT TO_CHAR(date, 'YYYY-MM-DD') AS date_str, name, set_code, num, extras, qty, unit_price, total_price
  FROM historico_cartas WHERE date = $1 ORDER BY id
`

// Retorna null se não houver histórico.
export const fetchSnapshotData = async () => {
  console.log(`⏳ Carregando dados do banco... (${new Date().toLocaleTimeString()})`)
  const client = await pool.connect()
  try {
    const timelineRes = await client.query(`
      SELECT TO_CHAR(date, 'YYYY-MM-DD') AS date_str, SUM(total_price) AS total
      FROM historico_cartas GROUP BY date ORDER BY date
    `)
    if (timelineRes.rows.length === 0) return null

    const dates = timelineRes.rows.map(r => r.date_str)
    const timeline = {}
    timelineRes.rows.forEach(r => { timeline[r.date_str] = parseFloat(r.total) })

    const lastDate = dates[dates.length - 1]
    const prevDate = dates.length > 1 ? dates[dates.length - 2] : null
    // Retrato mais recente com pelo menos N dias de distância do último
    // (o coletor pode pular dias, então não dá pra contar posições).
    const dateDaysBefore = (n) => {
      const target = new Date(lastDate)
      target.setUTCDate(target.getUTCDate() - n)
      const iso = target.toISOString().slice(0, 10)
      for (let i = dates.length - 2; i >= 0; i--) if (dates[i] <= iso) return dates[i]
      return null
    }
    const weekDate = dateDaysBefore(7)
    const monthDate = dateDaysBefore(30)

    const transMap = await loadTranslationMap(client)
    const snapshot = (d) => d ? client.query(SNAPSHOT_QUERY, [d]) : { rows: [] }
    const [metaDict, todayRes, prevRes, weekRes, monthRes, dailyChartData] = await Promise.all([
      loadMetaDict(client, transMap),
      snapshot(lastDate),
      snapshot(prevDate),
      snapshot(weekDate),
      snapshot(monthDate),
      loadDailyDiffs(client, dates)
    ])

    const todayData = todayRes.rows.map(row => {
      const obj = mapRow(row, transMap)
      const metaObj = metaDict.get(`${row.name}|${row.set_code}|${row.num || ''}|${row.extras || ''}`) || EMPTY_META
      const fallbackSet = obj.scryfallSet
      Object.assign(obj, metaObj)
      if (!obj.scryfallSet) obj.scryfallSet = fallbackSet
      return obj
    })
    const prevData = prevRes.rows.map(row => mapRow(row, transMap))
    const pastSnapshots = {
      '1d': { date: prevDate, data: prevData },
      '7d': { date: weekDate, data: weekRes.rows.map(row => mapRow(row, transMap)) },
      '30d': { date: monthDate, data: monthRes.rows.map(row => mapRow(row, transMap)) }
    }

    return { dates, timeline, lastDate, todayData, prevData, pastSnapshots, dailyChartData }
  } finally {
    client.release()
  }
}
