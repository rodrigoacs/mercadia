import express from 'express'
import path from 'path'
import crypto from 'crypto'
import { fileURLToPath } from 'url'
import jwt from 'jsonwebtoken'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'

import { initDB } from './src/db.js'
import { verifyToken } from './src/auth.js'
import { getDashboardData, searchCardData, getInventoryData, overrideInventoryCardPrint, getCardHistory, invalidateCache } from './src/analytics.js'
import { createDeck, getDecks, getDeckDetails, deleteDeck, updateDeckCover, setCommander, getCardPrints, updateDeckCardPrint } from './src/deckManager.js'
import { syncLigaMagic } from './src/ligaParser.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const port = process.env.PORT || 3003

// O app roda atrás de um proxy reverso (rede docker 'proxy'). Sem isso, todo
// mundo aparece com o IP do proxy e o rate limit do login vira um bloqueio
// global: 5 senhas erradas de qualquer pessoa trancam o dono por 15 min.
// TRUST_PROXY = número de proxies na frente do app (0 se exposto direto).
app.set('trust proxy', parseInt(process.env.TRUST_PROXY ?? '1', 10))

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // Sem 'unsafe-inline': eventos usam data-* + delegação (public/utils.js)
      scriptSrc: ["'self'", 'https://cdn.jsdelivr.net'],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
      fontSrc: ["'self'", 'https://cdn.jsdelivr.net', 'data:'],
      imgSrc: ["'self'", 'data:', 'https://cards.scryfall.io', 'https://svgs.scryfall.io'],
      connectSrc: ["'self'", 'https://cdn.jsdelivr.net', 'https://cards.scryfall.io', 'https://svgs.scryfall.io'],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
    },
  },
}))
app.use(express.json({ limit: '50mb' }))
app.use(express.static(path.join(__dirname, 'public')))

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { error: 'Muitas tentativas de login. Por favor, aguarde 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
})

app.get('/api/ping', (req, res) => res.json({ status: 'pong' }))

app.post('/api/login', loginLimiter, (req, res) => {
  const { password } = req.body
  if (!process.env.ADMIN_PASSWORD) return res.status(500).json({ error: 'Erro: ADMIN_PASSWORD não configurada' })

  // Comparação constant-time (via hash) pra evitar timing attack no login.
  const providedHash = crypto.createHash('sha256').update(String(password || '')).digest()
  const expectedHash = crypto.createHash('sha256').update(process.env.ADMIN_PASSWORD).digest()
  const isValid = crypto.timingSafeEqual(providedHash, expectedHash)

  if (isValid) {
    const token = jwt.sign({ role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '30d' })
    res.json({ success: true, token })
  } else {
    res.status(401).json({ error: 'Senha incorreta.' })
  }
})

app.use('/api', verifyToken)

app.post('/api/sync-liga', async (req, res) => {
  try {
    if (!req.body.html) return res.status(400).json({ error: 'O conteúdo HTML é obrigatório.' })
    const result = await syncLigaMagic(req.body.html, { onMetadataDone: invalidateCache })
    invalidateCache()
    res.json(result)
  } catch (error) {
    res.status(500).json({ error: error.message || 'Erro ao processar o HTML.' })
  }
})

app.get('/api/dashboard', async (req, res) => {
  try { res.json(await getDashboardData()) } catch (error) { res.status(500).json({ error: 'Erro no dashboard.' }) }
})

app.get('/api/search', async (req, res) => {
  try { res.json(await searchCardData((req.query.q || '').toLowerCase())) } catch (error) { res.status(500).json({ error: 'Erro na busca.' }) }
})

app.get('/api/inventory', async (req, res) => {
  try { res.json(await getInventoryData()) } catch (error) { res.status(500).json({ error: 'Erro no inventário.' }) }
})

app.post('/api/decks', async (req, res) => {
  try {
    const { name, format, deckText } = req.body
    if (!name || !deckText) return res.status(400).json({ error: 'Nome e lista são obrigatórios.' })
    const result = await createDeck(name, format, deckText)
    invalidateCache()
    res.json(result)
  } catch (error) { res.status(500).json({ error: 'Erro ao salvar o deck.' }) }
})

app.get('/api/decks', async (req, res) => {
  try { res.json(await getDecks()) } catch (error) { res.status(500).json({ error: 'Erro ao listar decks.' }) }
})

app.get('/api/decks/:id', async (req, res) => {
  try { res.json(await getDeckDetails(req.params.id)) } catch (error) { res.status(500).json({ error: 'Erro nos detalhes.' }) }
})

app.put('/api/decks/:id/cover', async (req, res) => {
  try {
    if (!req.body.imageUri) return res.status(400).json({ error: 'URL obrigatória.' })
    await updateDeckCover(req.params.id, req.body.imageUri)
    res.json({ success: true })
  } catch (error) { res.status(500).json({ error: 'Erro na capa.' }) }
})

app.put('/api/decks/:id/commander', async (req, res) => {
  try {
    if (!req.body.cardName) return res.status(400).json({ error: 'Nome obrigatório.' })
    await setCommander(req.params.id, req.body.cardName)
    res.json({ success: true })
  } catch (error) { res.status(500).json({ error: 'Erro no comandante.' }) }
})

app.get('/api/cards/history', async (req, res) => {
  try {
    const { name, set, num, extras } = req.query
    if (!name || !set) return res.status(400).json({ error: 'Nome e edição são obrigatórios.' })
    res.json(await getCardHistory(name, set, num, extras))
  } catch (error) {
    res.status(500).json({ error: 'Erro ao buscar histórico.' })
  }
})

app.get('/api/cards/prints', async (req, res) => {
  try {
    if (!req.query.name) return res.status(400).json({ error: 'Nome obrigatório.' })
    res.json(await getCardPrints(req.query.name))
  } catch (error) { res.status(500).json({ error: 'Erro nos prints.' }) }
})

app.put('/api/decks/:id/card-print', async (req, res) => {
  try {
    const { cardName, setCode, imageUri } = req.body
    if (!cardName || !imageUri) return res.status(400).json({ error: 'Dados incompletos.' })
    await updateDeckCardPrint(req.params.id, cardName, setCode, imageUri)
    res.json({ success: true })
  } catch (error) {
    console.error('Erro no override:', error)
    res.status(500).json({ error: 'Erro ao salvar override da carta.' })
  }
})

app.delete('/api/decks/:id', async (req, res) => {
  try { await deleteDeck(req.params.id); invalidateCache(); res.json({ success: true }) } catch (error) { res.status(500).json({ error: 'Erro ao deletar.' }) }
})

app.put('/api/inventory/override', async (req, res) => {
  try {
    const { name, setCode, num, extras, newScryfallSet, newImageUri } = req.body
    if (!name || !newImageUri) return res.status(400).json({ error: 'Dados incompletos para o override.' })
    await overrideInventoryCardPrint(name, setCode, num, extras, newScryfallSet, newImageUri)
    res.json({ success: true })
  } catch (error) {
    console.error('Erro no override:', error)
    res.status(500).json({ error: 'Erro ao salvar override da carta.' })
  }
})

await initDB()
app.listen(port, () => console.log(`Mercadia rodando em http://localhost:${port}`))
