// Exporta as tabelas com dados do usuário para backups/<timestamp>/*.json.gz.
// scryfall_cards fica de fora: é espelho da API e se recria com sync-scryfall.
// Uso: npm run backup
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { fileURLToPath } from 'url'
import { pool } from './db.js'

const TABLES = ['historico_cartas', 'metadata_cartas', 'decks', 'deck_cards', 'set_translations']
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'backups')
const dir = path.join(root, new Date().toISOString().replace(/[:.]/g, '-'))

try {
  fs.mkdirSync(dir, { recursive: true })
  for (const t of TABLES) {
    const { rows } = await pool.query(`SELECT * FROM ${t}`)
    fs.writeFileSync(path.join(dir, `${t}.json.gz`), zlib.gzipSync(JSON.stringify(rows)))
    console.log(`💾 ${t}: ${rows.length} linhas`)
  }
  const { rows } = await pool.query(`SELECT COUNT(*) AS linhas, COUNT(DISTINCT date) AS dias, MAX(date)::text AS ultimo, SUM(total_price)::text AS soma FROM historico_cartas`)
  fs.writeFileSync(path.join(dir, 'checksum.json'), JSON.stringify(rows[0], null, 2))
  console.log(`✅ Backup em ${dir}`)
} catch (error) {
  console.error('❌ Falha no backup:', error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
