import * as cheerio from 'cheerio'
import { pool } from './db.js'
import { resolvePendingMetadata } from './metadataResolver.js'

// Parser e gravação únicos do retrato da coleção, usados pelo coletor agendado
// (index.js) e pelo sync manual do dashboard (/api/sync-liga).

function limparNomeCarta(nome) {
  return nome.replace(/\s*\(#\d+\)\s*$/, '').trim()
}

export function dataHojeSP() {
  return new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }).split('/').reverse().join('-')
}

// Extrai as cartas da tabela de impressão da coleção da LigaMagic.
export function parseColecaoHtml(html) {
  const $ = cheerio.load(html)
  const cartas = []

  $('table tr').each((i, el) => {
    const cols = $(el).find('td')
    if (cols.length < 11) return

    const precoStr = $(cols[10]).text().trim()
    if (!precoStr) return

    const qtd = parseInt($(cols[4]).text().trim().toLowerCase().replace('x', ''), 10) || 0
    const preco = parseFloat(precoStr.replace(/\./g, '').replace(',', '.'))
    if (isNaN(preco)) return

    cartas.push({
      nome: limparNomeCarta($(cols[8]).text().trim()),
      edicao: $(cols[0]).text().trim(),
      num: $(cols[1]).text().trim(),
      extras: $(cols[9]).text().trim(),
      qtd,
      preco,
      precoTotal: preco * qtd
    })
  })

  if (cartas.length === 0) {
    // Página veio sem a tabela (bloqueio, login, layout alterado) — nunca grava um retrato vazio
    throw new Error('Nenhuma carta encontrada no HTML (possível página de bloqueio ou layout alterado)')
  }
  return cartas
}

// Substitui o retrato do dia (e só dele) numa única transação: ou grava tudo, ou nada.
// Retorna quantas cartas mudaram de preço em relação ao retrato anterior.
export async function salvarRetrato(client, data, cartas) {
  const anterior = await client.query(`
    SELECT name, set_code, num, extras, unit_price FROM historico_cartas
    WHERE date = (SELECT MAX(date) FROM historico_cartas WHERE date < $1)
  `, [data])
  const precosAnteriores = new Map(anterior.rows.map(r => [`${r.name}|${r.set_code}|${r.num}|${r.extras}`, parseFloat(r.unit_price)]))
  const mudancas = cartas.filter(c => {
    const antigo = precosAnteriores.get(`${c.nome}|${c.edicao}|${c.num}|${c.extras}`)
    return antigo !== undefined && Math.abs(c.preco - antigo) >= 0.01
  }).length

  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM historico_cartas WHERE date = $1', [data])
    await client.query(`
      INSERT INTO historico_cartas (date, name, set_code, num, extras, qty, unit_price, total_price)
      SELECT $1::date, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::numeric[], $8::numeric[])
    `, [
      data,
      cartas.map(c => c.nome), cartas.map(c => c.edicao), cartas.map(c => c.num), cartas.map(c => c.extras),
      cartas.map(c => c.qtd), cartas.map(c => c.preco), cartas.map(c => c.precoTotal)
    ])
    await client.query('COMMIT')
  } catch (erro) {
    await client.query('ROLLBACK').catch(() => { })
    throw erro
  }

  return { mudancas }
}

// Sync manual pelo dashboard. Os metadados de cartas novas são resolvidos em
// segundo plano (podem envolver a API do Scryfall) e não seguram a requisição.
export async function syncLigaMagic(html, { onMetadataDone } = {}) {
  const cartas = parseColecaoHtml(html)
  const total = cartas.reduce((acc, c) => acc + c.precoTotal, 0)

  const client = await pool.connect()
  try {
    await salvarRetrato(client, dataHojeSP(), cartas)
  } finally {
    client.release()
  }

  ;(async () => {
    const metaClient = await pool.connect()
    try {
      await resolvePendingMetadata(metaClient)
    } catch (erro) {
      console.error('⚠️ Falha ao resolver metadados após sync:', erro.message)
    } finally {
      metaClient.release()
      onMetadataDone?.()
    }
  })()

  return { success: true, count: cartas.length, total }
}
