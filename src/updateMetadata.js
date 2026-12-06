import { pool, initDB } from './db.js'
import { resolvePendingMetadata } from './metadataResolver.js'

async function updateScryfallData() {
  console.log('🚀 Iniciando Resolução Determinística de Metadados (Pipeline em Cascata)...')

  await initDB()
  const client = await pool.connect()

  try {
    const { total, found, failed } = await resolvePendingMetadata(client, {
      onProgress: (done, of) => {
        if (done % 100 === 0) process.stdout.write(`\r⏳ Resolvidas: ${done} de ${of}...`)
      }
    })
    console.log(`\n✅ Concluído! ${total} pendentes, ${found} mapeadas, ${failed} sem correspondência.`)
  } catch (error) {
    console.error('\n❌ Erro fatal durante a resolução de metadados:', error)
    process.exitCode = 1
  } finally {
    client.release()
    await pool.end()
  }
}

updateScryfallData()
