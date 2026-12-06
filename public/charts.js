import { applyInventoryFilters } from './inventory.js'

export let globalData = {}

// Padrões dos gráficos: texto em --text-muted (6,2:1 sobre o painel; o #666
// padrão do Chart.js dava 3,3:1) e sem animação para quem pediu menos movimento.
Chart.defaults.color = 'rgba(235, 235, 245, 0.6)'
Chart.defaults.borderColor = 'rgba(255, 255, 255, 0.08)'
Chart.defaults.font.family = getComputedStyle(document.body).fontFamily
if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) Chart.defaults.animation = false

const BRL_COMPACT = new Intl.NumberFormat('pt-BR', { notation: 'compact', style: 'currency', currency: 'BRL' })
const UP = '#30D158'
const DOWN = '#FF453A'
const ACCENT = '#0A84FF'
const NEUTRAL = '#636366'
const MOVER_MIN_PRICE_LABEL = 'R$ 10'

const dateLabel = (iso) => iso.split('-').reverse().join('/')
const shortDate = (iso) => iso.split('-').slice(1).reverse().join('/')
const signedBRL = (v) => (v > 0 ? '+' : '') + BRL.format(v)
const formatPct = (v, digits = 1) => `${v > 0 ? '+' : ''}${v.toLocaleString('pt-BR', { maximumFractionDigits: digits })}%`
const plainPct = (v) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
const share = (part, total) => total > 0 ? (part / total) * 100 : 0
const encodeCard = (x) => btoa(encodeURIComponent(JSON.stringify(x)))
const truncate = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s

// O dashboard é recarregado depois de um Sync: cada gráfico é destruído
// antes de ser recriado no mesmo canvas.
const charts = {}
function drawChart(key, el, config) {
  charts[key]?.destroy()
  charts[key] = new Chart(el, config)
  return charts[key]
}

// Botões de filtro: o ativo é o que tem data-value igual ao escolhido, o que
// também sincroniza grupos repetidos (os dois painéis de altas e quedas).
const markActive = (type, value) => {
  document.querySelectorAll(`[data-filter="${type}"]`).forEach(b => {
    const on = b.dataset.value === value
    b.classList.toggle('active', on)
    b.setAttribute('aria-pressed', String(on))
  })
}
const activeFilter = (type, fallback) => document.querySelector(`[data-filter="${type}"].active`)?.dataset.value || fallback

const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90, max: 0 }
const sliceRange = (arr, range) => RANGE_DAYS[range] ? arr.slice(-RANGE_DAYS[range]) : arr

export function setDashFilter(type, value) {
  if (!globalData.kpis) return
  markActive(type, value)
  if (type === 'evo') renderEvolution(value)
  else if (type === 'daily') renderDailyChart(value)
  else if (type === 'movers') renderMovers(value)
  else if (type === 'dist-tab' || type === 'dist-mode') renderDistribution(activeFilter('dist-tab', 'set'), activeFilter('dist-mode', 'value'))
}

export function filterFromChart(setName) {
  const select = document.getElementById('filterSet')
  if (!select) return
  if (setName === 'Outros') select.value = 'all'; else {
    const exists = [...select.options].some(o => o.value === setName)
    if (exists) select.value = setName
  }
  applyInventoryFilters()
  const invTable = document.getElementById('tableInventory')
  if (invTable) invTable.scrollIntoView({ behavior: 'smooth' })
}

// ---------------------------------------------------------------------------
// Estado da página: carregando, vazio, erro
// ---------------------------------------------------------------------------
const KPI_IDS = ['kpiTotal', 'kpiStart', 'kpiContrib', 'kpiMarket', 'kpiVar', 'kpiMonth', 'paretoText']

function renderStatus(kind) {
  const el = document.getElementById('dashStatus')
  if (!el) return
  document.getElementById('kpiSubline')?.classList.toggle('d-none', !!kind)
  if (!kind) { el.innerHTML = ''; return }
  if (kind === 'error') {
    el.innerHTML = `<div class="dash-status dash-status-error">
      <span><i class="bi bi-exclamation-octagon-fill me-2" aria-hidden="true"></i>Não foi possível carregar o dashboard. Verifique se o servidor está no ar.</span>
      <button type="button" class="btn-filter" data-click='["retryDashboard"]'>Tentar de novo</button>
    </div>`
  } else if (kind === 'empty') {
    el.innerHTML = `<div class="dash-status">
      <span>Nenhum retrato da coleção ainda. Rode o Sync com a página de impressão da LigaMagic para importar suas cartas.</span>
      <button type="button" class="btn-filter btn-primary-action" data-click='["openSyncModal"]'>Abrir Sync</button>
    </div>`
  }
  // Sem dados para mostrar: os KPIs deixam o skeleton (que sugere "carregando").
  KPI_IDS.forEach(id => safeSetText(id, kind === 'empty' ? 'Sem dados' : 'Indisponível'))
}

// ---------------------------------------------------------------------------
// KPIs
// ---------------------------------------------------------------------------
function renderVariationKpi(id, val, totalValue) {
  const el = document.getElementById(id)
  if (!el) return
  // Percentual sobre o patrimônio do início do período (total atual − variação).
  const pct = share(val, totalValue - val)
  setNumericText(id, signedBRL(val), val)
  el.className = 'big-number ' + (val >= 0 ? 'var-up' : 'var-down')
  const pctEl = document.createElement('div')
  pctEl.className = 'fw-normal'
  pctEl.style.fontSize = '0.55em'
  pctEl.textContent = `(${formatPct(pct)})`
  el.appendChild(pctEl)
}

// Ganho de mercado acumulado nos últimos 30 dias: mostra o formato da
// variação que o número de 30 dias resume (subiu e devolveu, caiu de vez...).
function renderVarSpark() {
  const el = document.getElementById('varSpark')
  const src = globalData.dailyChart
  if (!el || !src || !src.labels.length) return
  const labels = src.labels.slice(-30)
  let acc = 0
  const values = src.values.slice(-30).map(v => (acc += v))
  const color = acc >= 0 ? UP : DOWN
  drawChart('varSpark', el, {
    type: 'line',
    data: { labels, datasets: [{ data: values, borderColor: color, borderWidth: 2, pointRadius: 0, pointHitRadius: 10, tension: 0.25, fill: { target: { value: 0 }, above: 'rgba(48, 209, 88, 0.12)', below: 'rgba(255, 69, 58, 0.12)' } }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { title: items => dateLabel(items[0].label), label: c => ` Acumulado: ${signedBRL(c.raw)}` } } },
      scales: { x: { display: false }, y: { display: false } }
    }
  })
}

// Se o coletor do cron parar, o dashboard segue mostrando números velhos:
// o selo deixa isso visível.
function renderFreshness(lastUpdate) {
  const el = document.getElementById('kpiLastUpdate')
  if (!el || !lastUpdate) return
  const today = new Date()
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const days = Math.round((new Date(todayIso) - new Date(lastUpdate)) / 86400000)
  const stale = days > 1
  const text = days <= 0 ? 'Atualizado hoje' : days === 1 ? 'Atualizado ontem' : `Atualizado há ${days} dias (${dateLabel(lastUpdate)}). Confira o cron do coletor.`
  el.className = 'small mt-1 ' + (stale ? 'text-warning fw-bold' : 'text-muted')
  el.innerHTML = `${stale ? '<i class="bi bi-exclamation-triangle-fill me-1" aria-hidden="true"></i>' : ''}${escapeHTML(text)}`
}

// Toda variação do patrimônio desde o primeiro retrato é mercado (preço das
// cartas que você já tinha) ou aporte (cartas que entraram menos as que saíram).
function renderGrowthBreakdown(k) {
  setNumericText('kpiStart', BRL.format(k.startValue), k.startValue)
  setNumericText('kpiContrib', signedBRL(k.contributions), k.contributions)
  setNumericText('kpiMarket', signedBRL(k.marketGain), k.marketGain)
  const marketEl = document.getElementById('kpiMarket')
  if (marketEl) marketEl.className = k.marketGain >= 0 ? 'var-up' : 'var-down'
  safeSetText('kpiSince', `Desde o primeiro retrato, em ${dateLabel(k.firstDate)}.`)

  const bar = document.getElementById('kpiGrowthBar')
  if (bar) {
    const parts = [
      { v: k.startValue, cls: 'swatch-start' },
      { v: Math.max(k.contributions, 0), cls: 'swatch-contrib' },
      { v: Math.max(k.marketGain, 0), cls: 'swatch-market' }
    ]
    const total = parts.reduce((a, p) => a + p.v, 0)
    bar.innerHTML = parts.filter(p => p.v > 0).map(p => `<div class="${p.cls}" style="width: ${share(p.v, total)}%"></div>`).join('')
  }
}

function renderConcentration(data) {
  if (data.pareto) {
    safeSetHTML('paretoText', `<strong class="text-main">${escapeHTML(String(data.pareto.percentCards))}%</strong> das suas cartas (${data.pareto.totalCardsIncluded} unidades) somam <strong class="text-main">80%</strong> do patrimônio, ou ${BRL.format(data.pareto.accWealth)}.`)
  }
  const c = data.concentration
  if (c) {
    safeSetHTML('concentrationText', `Suas ${c.count} maiores posições (preço × quantidade) valem <strong class="text-main">${BRL.format(c.value)}</strong>, ${plainPct(c.percent)} do patrimônio: ${c.names.map(escapeHTML).join(', ')}.`)
  }
}

// ---------------------------------------------------------------------------
// Séries temporais
// ---------------------------------------------------------------------------
// Duas linhas: o patrimônio e o que ele seria só com o valor inicial e a
// variação de mercado. A distância entre elas é o aporte acumulado.
function renderEvolution(range) {
  const el = document.getElementById('mainChart')
  if (!el) return
  const start = globalData.kpis.startValue
  const labels = sliceRange(globalData.chart.labels, range)
  const total = sliceRange(globalData.chart.values, range)
  const market = sliceRange(globalData.organicChart.values.map(v => start + v), range)

  drawChart('evo', el, {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Patrimônio', data: total, borderColor: ACCENT, backgroundColor: 'rgba(10, 132, 255, 0.12)', fill: '+1', borderWidth: 2, tension: 0.25, pointRadius: 0, pointHitRadius: 12 },
        { label: 'Valor inicial + mercado', data: market, borderColor: UP, borderWidth: 2, borderDash: [5, 4], tension: 0.25, pointRadius: 0, pointHitRadius: 12, fill: false }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'start', labels: { boxWidth: 12, boxHeight: 2, font: { size: 11 } } },
        tooltip: {
          callbacks: {
            title: items => dateLabel(items[0].label),
            label: c => ` ${c.dataset.label}: ${BRL.format(c.raw)}`,
            afterBody: items => items.length === 2 ? [`Aportes acumulados: ${signedBRL(items[0].raw - items[1].raw)}`] : []
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 7, callback: function (v) { return shortDate(this.getLabelForValue(v)) } } },
        y: { position: 'right', ticks: { callback: v => BRL_COMPACT.format(v) } }
      }
    }
  })
}

function renderDailyChart(range) {
  const el = document.getElementById('dailyChart')
  const src = globalData.dailyChart
  if (!el || !src || !src.labels.length) return

  const labels = sliceRange(src.labels, range)
  const vals = sliceRange(src.values, range)

  // Escala pelo percentil 95 do período visível: um único pico não achata os
  // outros dias. As barras que passam do limite são cortadas e ganham um marcador.
  const abs = vals.map(Math.abs).sort((a, b) => a - b)
  const p95 = abs[Math.floor((abs.length - 1) * 0.95)] || 0
  // Arredonda o limite para um número redondo, para o eixo não terminar em "R$ 276".
  const rawLimit = p95 * 1.2
  const step = rawLimit > 0 ? Math.pow(10, Math.floor(Math.log10(rawLimit))) / 2 : 1
  const limit = Math.ceil(rawLimit / step) * step
  const clip = limit > 0 && abs[abs.length - 1] > limit * 1.5
  const yScale = { ticks: { callback: v => BRL_COMPACT.format(v) } }
  if (clip) {
    if (vals.some(v => v > 0)) yScale.max = limit
    if (vals.some(v => v < 0)) yScale.min = -limit
  }
  const isClipped = (v) => clip && Math.abs(v) > limit

  const clipMarker = {
    id: 'clipMarker',
    afterDatasetsDraw(chart) {
      if (!clip) return
      const { ctx, chartArea } = chart
      ctx.save()
      ctx.fillStyle = '#EBEBF5'
      ctx.font = '9px sans-serif'
      ctx.textAlign = 'center'
      chart.getDatasetMeta(0).data.forEach((bar, i) => {
        const v = vals[i]
        if (!isClipped(v)) return
        ctx.fillText(v > 0 ? '▲' : '▼', bar.x, v > 0 ? chartArea.top + 8 : chartArea.bottom - 2)
      })
      ctx.restore()
    }
  }

  drawChart('daily', el, {
    type: 'bar',
    plugins: [clipMarker],
    data: { labels, datasets: [{ data: vals, backgroundColor: vals.map(v => v >= 0 ? UP : DOWN), borderRadius: 3 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { title: items => dateLabel(items[0].label), label: c => ` ${signedBRL(c.raw)}${isClipped(c.raw) ? ' (fora da escala)' : ''}` } }
      },
      scales: { x: { display: false }, y: yScale }
    }
  })
}

// ---------------------------------------------------------------------------
// Onde está seu dinheiro (um gráfico, quatro agrupamentos)
// ---------------------------------------------------------------------------
// Cores com significado no próprio Magic: mana para cor, símbolo de
// expansão para raridade. As demais abas usam o azul de destaque.
const DIST_TABS = {
  color: {
    dataKey: 'colorDist',
    groups: [['W'], ['U'], ['B'], ['R'], ['G'], ['M'], ['C']],
    labels: ['Branco', 'Azul', 'Preto', 'Vermelho', 'Verde', 'Multicolor', 'Incolor'],
    colors: ['#F0E6D2', '#4A90E2', '#68686E', '#E5483B', '#2FB463', '#D4A72C', '#B0B0B8']
  },
  type: {
    dataKey: 'typeDist',
    groups: [['creature'], ['instant', 'sorcery'], ['land'], ['artifact'], ['enchantment'], ['planeswalker']],
    labels: ['Criaturas', 'Mágicas', 'Terrenos', 'Artefatos', 'Encantamentos', 'Planeswalkers'],
    colors: ACCENT
  },
  rarity: {
    dataKey: 'rarityDist',
    groups: [['common'], ['uncommon'], ['rare'], ['mythic']],
    labels: ['Comum', 'Incomum', 'Rara', 'Mítica'],
    colors: ['#8E8E93', '#C7C7CC', '#D4A72C', '#F06A1D']
  }
}

function distSeries(tab, mode) {
  if (tab === 'set') {
    const sc = globalData.setChart
    const idx = sc.labels.map((_, i) => i).filter(i => sc.labels[i] !== 'Outros')
    const field = mode === 'value' ? sc.values : sc.qty
    const othersIdx = sc.labels.indexOf('Outros')
    return {
      labels: idx.map(i => sc.labels[i]),
      values: idx.map(i => field[i]),
      colors: ACCENT,
      total: field.reduce((a, b) => a + b, 0),
      others: othersIdx >= 0 ? { value: field[othersIdx], count: sc.othersCount } : null,
      clickable: true
    }
  }
  const cfg = DIST_TABS[tab]
  const dist = globalData[cfg.dataKey]
  const values = cfg.groups.map(ks => ks.reduce((acc, k) => acc + (dist[k]?.[mode] || 0), 0))
  return { labels: cfg.labels, values, colors: cfg.colors, total: values.reduce((a, b) => a + b, 0), others: null }
}

function renderDistribution(tab, mode) {
  const el = document.getElementById('distChart')
  if (!el || !globalData.setChart) return
  const d = distSeries(tab, mode)
  const fmt = (v) => mode === 'value' ? BRL.format(v) : `${v.toLocaleString('pt-BR')} cartas`

  // "Outros" soma dezenas de edições e achataria as barras: vira texto.
  const othersText = d.others && d.others.value > 0
    ? `Outras ${d.others.count} edições: ${fmt(d.others.value)} (${plainPct(share(d.others.value, d.total))} do total). Clique numa barra para filtrar o cofre.`
    : ''
  safeSetText('distNote', othersText)

  drawChart('dist', el, {
    type: 'bar',
    data: { labels: d.labels, datasets: [{ data: d.values, backgroundColor: d.colors, borderRadius: 4 }] },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      onClick: d.clickable ? (evt, active) => { if (active.length > 0) filterFromChart(d.labels[active[0].index]) } : undefined,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { title: items => items[0].label, label: c => ` ${fmt(c.raw)} (${plainPct(share(c.raw, d.total))})` } }
      },
      scales: {
        x: { display: false },
        y: { grid: { display: false }, ticks: { font: { size: 11 }, callback: function (v) { return truncate(this.getLabelForValue(v), 24) } } }
      }
    }
  })
}

// Quantidade e valor lado a lado em % do total: mostra, por exemplo, que o
// bulk é a maioria das cartas e uma fração pequena do dinheiro.
function renderTierChart() {
  const el = document.getElementById('tierChart')
  const t = globalData.tiers
  if (!el || !t) return
  const keys = ['bulk', 'low', 'mid', 'high']
  const totalQty = keys.reduce((a, k) => a + t[k].qty, 0)
  const totalValue = keys.reduce((a, k) => a + t[k].value, 0)

  drawChart('tier', el, {
    type: 'bar',
    data: {
      labels: ['Até R$ 2', 'R$ 2 a 10', 'R$ 10 a 50', 'Acima de R$ 50'],
      datasets: [
        { label: '% das cartas', data: keys.map(k => share(t[k].qty, totalQty)), backgroundColor: NEUTRAL, borderRadius: 4 },
        { label: '% do valor', data: keys.map(k => share(t[k].value, totalValue)), backgroundColor: ACCENT, borderRadius: 4 }
      ]
    },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'top', align: 'start', labels: { boxWidth: 10, font: { size: 11 } } },
        tooltip: {
          callbacks: {
            label: c => {
              const k = keys[c.dataIndex]
              return c.datasetIndex === 0
                ? ` ${t[k].qty.toLocaleString('pt-BR')} cartas (${plainPct(c.raw)})`
                : ` ${BRL.format(t[k].value)} (${plainPct(c.raw)})`
            }
          }
        }
      },
      scales: { x: { display: false, max: 100 }, y: { grid: { display: false } } }
    }
  })
}

// ---------------------------------------------------------------------------
// Listas de cartas
// ---------------------------------------------------------------------------
// O nome é um botão que abre o detalhe da carta: alvo grande, alcançável
// pelo teclado e com nome acessível próprio.
const cardButton = (x) => `<button type="button" class="card-row-main" ${act('click', 'showCardDetails', encodeCard(x))}>
  <span class="card-row-name">${escapeHTML(x.name)}</span>
  ${x.set ? `<span class="card-row-meta">${escapeHTML(x.set)}</span>` : ''}
</button>`

function fillList(id, list, emptyText, rowFn) {
  const el = document.getElementById(id)
  if (!el) return
  el.innerHTML = list.length ? list.map(rowFn).join('') : `<li class="text-muted py-3">${emptyText}</li>`
}

function renderMovers(period) {
  const m = globalData.movers?.[period]
  if (!m) return
  const sinceText = m.since ? `Comparado a ${dateLabel(m.since)}, cartas a partir de ${MOVER_MIN_PRICE_LABEL}` : 'Ainda não há retrato anterior para comparar'
  safeSetText('moversGainersSince', sinceText)
  safeSetText('moversLosersSince', sinceText)

  const row = (x) => `<li class="card-row">
    ${cardButton(x)}
    <span class="card-row-value">
      <span class="fw-bold ${x.diff > 0 ? 'var-up' : 'var-down'}">${formatPct(x.pct, 0)}</span>
      <small>${BRL.format(x.prevUnitPrice)} → ${BRL.format(x.unitPrice)}</small>
    </span>
  </li>`
  fillList('listTopGainers', m.gainers, 'Nenhuma carta subiu nesse período.', row)
  fillList('listTopLosers', m.losers, 'Nenhuma carta caiu nesse período.', row)
}

function renderTopCards(list) {
  fillList('listTopCards', list, 'Nenhuma carta no cofre.', (x, i) => `<li class="card-row">
    <span class="card-row-rank">${i + 1}º</span>
    ${cardButton(x)}
    <span class="card-row-value">
      <span class="fw-bold text-main">${BRL.format(x.unitPrice)}</span>
      <small>${x.qty} ${x.qty === 1 ? 'cópia' : 'cópias'}</small>
    </span>
  </li>`)
}

export async function initDashboard() {
  let data
  try {
    const req = await apiFetch('/api/dashboard')
    if (!req.ok) throw new Error(`HTTP ${req.status}`)
    data = await req.json()
  } catch (e) {
    console.error(e)
    renderStatus('error')
    return
  }
  globalData = data
  if (!data || data.empty) { renderStatus('empty'); return }
  renderStatus(null)

  try {
    const k = data.kpis
    setNumericText('kpiTotal', BRL.format(k.totalValue), k.totalValue)
    safeSetText('kpiQty', k.totalCards.toLocaleString('pt-BR'))
    safeSetText('kpiTicket', BRL.format(k.avgTicket))
    renderFreshness(k.lastUpdate)
    renderGrowthBreakdown(k)
    renderVariationKpi('kpiVar', k.dayVar, k.totalValue)
    renderVariationKpi('kpiMonth', k.monthVar, k.totalValue)
    renderVarSpark()
    renderConcentration(data)

    setDashFilter('evo', activeFilter('evo', 'max'))
    setDashFilter('daily', activeFilter('daily', '90d'))
    setDashFilter('movers', activeFilter('movers', '7d'))
    setDashFilter('dist-tab', activeFilter('dist-tab', 'set'))
    renderTierChart()
    renderTopCards(data.topCards)
  } catch (e) {
    console.error(e)
    renderStatus('error')
  }
}

export const retryDashboard = () => {
  renderStatus(null)
  return initDashboard()
}
