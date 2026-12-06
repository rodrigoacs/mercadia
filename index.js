import { pool, initDB } from './src/db.js'
import { parseColecaoHtml, salvarRetrato, dataHojeSP } from './src/ligaParser.js'
import { resolvePendingMetadata } from './src/metadataResolver.js'

const URL_COLECAO = process.env.LIGAMAGIC_URL || 'https://www.ligamagic.com.br/colecao/print.php?id=350393&tcg=1'

// Headers de navegador real — o 'Node.js Monitor' antigo é bloqueado pelo anti-bot da LigaMagic
const HEADERS_NAVEGADOR = {
  'User-Agent': process.env.SCRAPER_USER_AGENT ||
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
  'Referer': 'https://www.ligamagic.com.br/',
  'Cache-Control': 'no-cache',
  'Upgrade-Insecure-Requests': '1'
}

// Cookie opcional (ex: cf_clearance copiado do navegador) para quando houver desafio do Cloudflare
if (process.env.LIGAMAGIC_COOKIE) {
  HEADERS_NAVEGADOR.Cookie = process.env.LIGAMAGIC_COOKIE
}

const STATUS_RETENTAVEIS = new Set([429, 500, 502, 503, 504])
const MAX_TENTATIVAS = 3

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function buscarColecao() {
  // SCRAPER_MODE=browser no .env pula o fetch e vai direto pro navegador
  if (process.env.SCRAPER_MODE === 'browser') return buscarComNavegador()

  try {
    return await buscarComFetch()
  } catch (erro) {
    if (!erro.bloqueioCloudflare) throw erro
    console.warn(`⚠️ fetch bloqueado pelo Cloudflare (${erro.message}). Tentando com navegador (Playwright)...`)
    return buscarComNavegador()
  }
}

async function buscarComNavegador() {
  let chromium
  try {
    ({ chromium } = await import('playwright'))
  } catch {
    throw new Error('Playwright não instalado. Rode: npm i playwright && npx playwright install --with-deps chromium')
  }

  // SCRAPER_HEADLESS=false abre janela visível (use com xvfb-run se o headless for detectado)
  const browser = await chromium.launch({ headless: process.env.SCRAPER_HEADLESS !== 'false' })
  try {
    const context = await browser.newContext({
      userAgent: HEADERS_NAVEGADOR['User-Agent'],
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
      viewport: { width: 1366, height: 768 }
    })
    const page = await context.newPage()
    const response = await page.goto(URL_COLECAO, { waitUntil: 'domcontentloaded', timeout: 60_000 })

    // Se cair num desafio JS do Cloudflare, ele se resolve sozinho e redireciona — espera a tabela aparecer
    try {
      await page.waitForSelector('table tr td', { timeout: 30_000 })
    } catch {
      const status = response?.status() ?? '?'
      const titulo = await page.title().catch(() => '')
      throw new Error(`Navegador também bloqueado (HTTP ${status}, título: "${titulo}")`)
    }

    return await page.content()
  } finally {
    await browser.close()
  }
}

async function buscarComFetch() {
  let ultimoErro

  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
    try {
      const response = await fetch(URL_COLECAO, {
        headers: HEADERS_NAVEGADOR,
        signal: AbortSignal.timeout(30_000)
      })

      if (response.ok) return await response.text()

      const server = response.headers.get('server') || '?'
      const cfMitigated = response.headers.get('cf-mitigated')
      const cfRay = response.headers.get('cf-ray')
      let diagnostico = `Erro HTTP: ${response.status} (server: ${server}`
      if (cfRay) diagnostico += `, cf-ray: ${cfRay}`
      if (cfMitigated) diagnostico += `, cf-mitigated: ${cfMitigated} → desafio do Cloudflare`
      diagnostico += ')'

      ultimoErro = new Error(diagnostico)
      // 403 do Cloudflare não muda com retry — sai logo pra tentar o navegador
      if (response.status === 403 && /cloudflare/i.test(server)) {
        ultimoErro.bloqueioCloudflare = true
        break
      }
      if (!STATUS_RETENTAVEIS.has(response.status)) break
    } catch (erro) {
      ultimoErro = erro
    }

    if (tentativa < MAX_TENTATIVAS) {
      const espera = 15_000 * tentativa
      console.warn(`⚠️ Tentativa ${tentativa}/${MAX_TENTATIVAS} falhou (${ultimoErro.message}). Nova tentativa em ${espera / 1000}s...`)
      await esperar(espera)
    }
  }

  throw ultimoErro
}

async function coletar() {
  console.log(`[${new Date().toLocaleString()}] 🔍 Iniciando análise rigorosa...`)

  await initDB()
  const client = await pool.connect()

  try {
    const html = await buscarColecao()
    const cartas = parseColecaoHtml(html)
    const dataHoje = dataHojeSP()
    const totalColecao = cartas.reduce((acc, c) => acc + c.precoTotal, 0)

    console.log(`🧹 Substituindo o retrato do dia ${dataHoje} (${cartas.length} cartas)...`)
    const { mudancas } = await salvarRetrato(client, dataHoje, cartas)
    console.log(`📝 Dados salvos no PostgreSQL da VPS com sucesso!`)
    console.log(`✅ Sucesso! Total Coleção: R$ ${totalColecao.toFixed(2)}`)
    if (mudancas > 0) console.log(`📊 ${mudancas} cartas tiveram alteração de preço.`)

    // O histórico já está gravado; falha aqui só deixa metadados pendentes pro próximo ciclo
    try {
      const meta = await resolvePendingMetadata(client)
      if (meta.total > 0) console.log(`🏷️ Metadados: ${meta.found} de ${meta.total} cartas novas resolvidas.`)
    } catch (erro) {
      console.warn('⚠️ Falha ao resolver metadados (o histórico foi salvo normalmente):', erro.message)
    }
  } catch (erro) {
    console.error('❌ Erro durante execução do scraper:', erro.message)
    process.exitCode = 1
  } finally {
    client.release()
    await pool.end()
  }
}

coletar().catch((erro) => {
  // Erros fora do try (ex: DNS/conexão no initDB ou pool.connect)
  console.error('❌ Falha ao iniciar o scraper:', erro.message)
  process.exitCode = 1
})
