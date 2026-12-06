let currentDecks = []
let activeDeckId = null
let currentPreviewImage = null
let currentPreviewName = null

// ==========================================
// CONTROLE DE VIEWS
// ==========================================
function showLibrary() {
  document.getElementById('libraryView').classList.remove('d-none')
  document.getElementById('deckDetailView').classList.add('d-none')
  activeDeckId = null
  loadDecks()
}

function showDeckDetail() {
  document.getElementById('libraryView').classList.add('d-none')
  document.getElementById('deckDetailView').classList.remove('d-none')
}

// ==========================================
// PREVIEW E SELEÇÕES
// ==========================================
function setPreviewCard(imgUrl, cardName) {
  if (imgUrl && imgUrl !== 'null') {
    document.getElementById('livePreviewImage').src = imgUrl
    currentPreviewImage = imgUrl
  }
  if (cardName) currentPreviewName = cardName
}

function openCardModal(imgUrl) {
  if (imgUrl && imgUrl !== 'null') {
    document.getElementById('scryfallImage').src = imgUrl
    new bootstrap.Modal(document.getElementById('imagePreviewModal')).show()
  }
}

async function setAsCover() {
  if (!activeDeckId || !currentPreviewImage) return mercadiaToast("Selecione uma carta com imagem válida primeiro.", 'info')

  const artCropUri = currentPreviewImage.replace(/\/(normal|large|small|png)\//, '/art_crop/')
  const btn = document.getElementById('btnSetCover')
  const originalText = btn.innerHTML
  btn.innerHTML = '<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span>...'

  try {
    const req = await apiFetch(`/api/decks/${activeDeckId}/cover`, {
      method: 'PUT', body: JSON.stringify({ imageUri: artCropUri })
    })
    if (!req.ok) throw new Error("Erro")

    btn.innerHTML = '<i class="bi bi-check-lg text-success"></i> Capa Salva!'
    const coverEl = document.getElementById('activeDeckCover')
    if (coverEl) coverEl.style.backgroundImage = `url('${artCropUri}')`
    setTimeout(() => btn.innerHTML = originalText, 2000)
  } catch (e) {
    btn.innerHTML = originalText
    mercadiaToast("Erro ao alterar a capa do deck.", 'error')
  }
}

async function setAsCommander() {
  if (!activeDeckId || !currentPreviewName) return mercadiaToast("Selecione uma carta primeiro.", 'info')

  const btn = document.getElementById('btnSetCommander')
  const originalText = btn.innerHTML
  btn.innerHTML = '<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span>...'

  try {
    const req = await apiFetch(`/api/decks/${activeDeckId}/commander`, {
      method: 'PUT', body: JSON.stringify({ cardName: currentPreviewName })
    })
    if (!req.ok) throw new Error("Erro")

    btn.innerHTML = '<i class="bi bi-check-lg text-success"></i> Salvo!'
    setTimeout(() => { btn.innerHTML = originalText; loadDeckData(activeDeckId) }, 1000)
  } catch (e) {
    btn.innerHTML = originalText
    mercadiaToast("Erro ao definir o comandante.", 'error')
  }
}

// ==========================================
// MUDAR A ARTE DA CARTA (PRINT SELECTOR)
// ==========================================
async function openPrintSelector() {
  if (!currentPreviewName) return mercadiaToast("Selecione uma carta primeiro.", 'info')

  document.getElementById('printSelectorTitle').innerText = currentPreviewName
  const grid = document.getElementById('printSelectorGrid')
  grid.innerHTML = ''

  document.getElementById('printSelectorLoading').classList.remove('d-none')
  new bootstrap.Modal(document.getElementById('printSelectorModal')).show()

  try {
    const req = await apiFetch(`/api/cards/prints?name=${encodeURIComponent(currentPreviewName)}`)
    const prints = await req.json()

    document.getElementById('printSelectorLoading').classList.add('d-none')

    if (prints.length === 0) {
      grid.innerHTML = '<div class="col-12 text-center text-muted">Nenhuma variação de arte encontrada.</div>'
      return
    }

    prints.forEach(p => {
      grid.innerHTML += `
        <div class="col-6 col-md-4 col-lg-3 col-xl-2">
          <div class="print-option text-center" ${act('click', 'selectPrint', p.set, p.image_uri)}>
            <img src="${escapeHTML(p.image_uri)}" class="img-fluid rounded-3 mb-2 shadow-sm" alt="${escapeHTML(p.set)}" loading="lazy">
            <div class="badge-tech d-inline-block">${escapeHTML(p.set)} #${escapeHTML(p.collector_number)}</div>
          </div>
        </div>
      `
    })
  } catch (e) {
    document.getElementById('printSelectorLoading').classList.add('d-none')
    grid.innerHTML = '<div class="col-12 text-center text-danger">Erro ao buscar artes no Scryfall.</div>'
  }
}

async function selectPrint(setCode, imageUri) {
  try {
    const req = await apiFetch(`/api/decks/${activeDeckId}/card-print`, {
      method: 'PUT', body: JSON.stringify({ cardName: currentPreviewName, setCode, imageUri })
    })

    if (!req.ok) throw new Error("Erro ao salvar")

    bootstrap.Modal.getInstance(document.getElementById('printSelectorModal')).hide()
    setPreviewCard(imageUri, currentPreviewName)
    loadDeckData(activeDeckId)
  } catch (e) {
    mercadiaToast("Erro ao aplicar a nova versão da carta.", 'error')
  }
}

// ==========================================
// CRUD DA BIBLIOTECA
// ==========================================
function decksSkeletonGrid(count = 8) {
  return Array.from({ length: count }).map(() => `
    <div class="col-12 col-sm-6 col-lg-4 col-xl-3">
      <div class="ui-panel p-0 h-100" style="min-height: 220px;">
        <div class="skeleton-block" style="height: 140px; border-radius: var(--radius-lg) var(--radius-lg) 0 0; border: none;"></div>
        <div class="p-3">
          <div class="skeleton-block" style="height: 14px; width: 70%; margin-bottom: 8px;"></div>
          <div class="skeleton-block" style="height: 10px; width: 40%;"></div>
        </div>
      </div>
    </div>
  `).join('')
}

async function loadDecks() {
  const grid = document.getElementById('decksGrid')
  if (!grid) return

  grid.innerHTML = decksSkeletonGrid()

  try {
    const req = await apiFetch('/api/decks')
    currentDecks = await req.json()

    grid.innerHTML = ''
    if (currentDecks.length === 0) {
      grid.innerHTML = '<div class="col-12 text-center py-5 text-muted">Você ainda não tem nenhum deck salvo. Clique em "Novo Deck" lá em cima.</div>'
      return
    }

    currentDecks.forEach(deck => {
      const cover = deck.cover_image_uri || 'https://cards.scryfall.io/art_crop/front/1/7/17b3a9bb-8152-474d-bbbb-cc748dae321b.jpg'
      const date = new Date(deck.created_at).toLocaleDateString('pt-BR')

      grid.innerHTML += `
        <div class="col-12 col-sm-6 col-lg-4 col-xl-3">
          <div class="ui-panel p-0 deck-card h-100" ${act('click', 'loadDeckData', deck.id)}>
            <div class="deck-cover" style="background-image: url('${escapeHTML(encodeURI(cover))}'); background-position: center; border-bottom: none;"></div>
            <div class="deck-info" style="border-top: 1px solid var(--border-color);">
              <div class="d-flex justify-content-between align-items-center mb-1">
                <span class="badge-tech">${window.escapeHTML(deck.format)}</span>
                <span class="text-muted" style="font-size: 0.65rem;">${date}</span>
              </div>
              <h5 class="fw-bold text-main mb-0 text-truncate">${window.escapeHTML(deck.name)}</h5>
            </div>
          </div>
        </div>
      `
    })
  } catch (e) {
    console.error(e)
    grid.innerHTML = '<div class="col-12 text-center py-5 text-danger">Erro ao carregar a biblioteca de decks.</div>'
  }
}

// ==========================================
// RENDERIZAÇÃO MOXFIELD (MASONRY)
// ==========================================
function deckItemsSkeleton(count = 6) {
  return Array.from({ length: count }).map(() => `
    <div class="skeleton-block" style="height: 34px; margin-bottom: 6px;"></div>
  `).join('')
}

async function loadDeckData(id) {
  const sameDeck = activeDeckId === id
  activeDeckId = id
  showDeckDetail()

  const container = document.getElementById('deckMasonryContainer')
  if (!container) return

  container.innerHTML = deckItemsSkeleton()

  try {
    const req = await apiFetch(`/api/decks/${id}`)
    if (!req.ok) throw new Error("Erro na API")
    const data = await req.json()

    const cover = data.deck.cover_image_uri || 'https://cards.scryfall.io/art_crop/front/1/7/17b3a9bb-8152-474d-bbbb-cc748dae321b.jpg'
    const coverEl = document.getElementById('activeDeckCover')
    if (coverEl) coverEl.style.backgroundImage = `url('${cover}')`

    // Abre já com o comandante; sem ele, a primeira carta com imagem; sem
    // nenhuma, a capa do deck. O painel nunca fica vazio esperando um clique.
    // Num recarregamento do mesmo deck (trocou print/comandante), mantém a carta.
    const allCards = Object.values(data.categorized).flat()
    const keep = sameDeck && allCards.find(c => c.name === currentPreviewName && c.image_uri)
    currentPreviewImage = null
    currentPreviewName = null
    const previewCard = keep || data.categorized.commander.find(c => c.image_uri) || allCards.find(c => c.image_uri)
    if (previewCard) setPreviewCard(previewCard.image_uri, previewCard.name)
    else document.getElementById('livePreviewImage').src = cover

    document.getElementById('activeDeckName').innerText = data.deck.name
    document.getElementById('activeDeckFormat').innerText = data.deck.format

    document.getElementById('kpiDeckOwnedCards').innerText = `${data.summary.ownedCards} / ${data.summary.totalCards}`
    // setNumericText (em vez de innerText direto): esse valor é
    // recalculado toda vez que você troca a capa, o comandante ou o print
    // de uma carta — é o único ponto do app que re-renderiza um valor
    // financeiro sem reload de página, então é onde o flash de mudança
    // (verde subiu / vermelho desceu) realmente aparece.
    // Carta sem preço conhecido não pode virar R$ 0: os totais viram um piso.
    const unpriced = data.summary.missingUnpricedCards || 0
    const floor = unpriced > 0 ? '≥ ' : ''
    setNumericText('kpiDeckValue', floor + BRL.format(data.summary.totalValue), data.summary.totalValue)
    const missingText = unpriced > 0 && data.summary.missingValue === 0 ? 'Sem preço' : floor + BRL.format(data.summary.missingValue)
    setNumericText('kpiDeckMissingValue', missingText, data.summary.missingValue)
    const unpricedEl = document.getElementById('kpiDeckUnpriced')
    if (unpricedEl) {
      unpricedEl.innerText = `${unpriced} ${unpriced === 1 ? 'carta' : 'cartas'} sem preço`
      unpricedEl.classList.toggle('d-none', unpriced === 0)
    }

    container.innerHTML = ''

    const categories = [
      { key: 'commander', label: 'Comandante', icon: 'bi-star-fill text-warning' },
      { key: 'planeswalker', label: 'Planeswalkers', icon: 'bi-person-fill-up' },
      { key: 'creature', label: 'Criaturas', icon: 'bi-emoji-angry-fill' },
      { key: 'sorcery', label: 'Feitiços', icon: 'bi-magic' },
      { key: 'instant', label: 'Instantâneas', icon: 'bi-lightning-charge-fill' },
      { key: 'artifact', label: 'Artefatos', icon: 'bi-cup-hot-fill' },
      { key: 'enchantment', label: 'Encantamentos', icon: 'bi-stars' },
      { key: 'land', label: 'Terrenos', icon: 'bi-tree-fill' }
    ]

    categories.forEach(cat => {
      const group = data.categorized[cat.key]
      if (group && group.length > 0) {
        const groupCount = group.reduce((acc, c) => acc + c.qty, 0)

        let htmlBlock = `<div class="deck-group"><div class="deck-group-header"><i class="bi ${cat.icon} text-muted me-1"></i> ${cat.label} (${groupCount})</div><div class="d-flex flex-column gap-1">`

        group.forEach(c => {
          let cssClass = ''
          if (c.status === 'missing') cssClass = 'missing'
          else if (c.status === 'partial') cssClass = 'partial'

          const imageUrl = c.image_uri || 'null'
          const manaCostSvg = c.mana_cost ? formatManaCost(c.mana_cost) : ''
          let priceDisplay = ''
          if (c.priceSource === 'basic') priceDisplay = ''
          else if (!(c.unitPrice > 0)) priceDisplay = '<span class="fw-normal fst-italic" title="Nenhuma cópia dessa carta passou pela sua coleção">sem preço</span>'
          else if (c.priceSource === 'history') priceDisplay = `<span title="Referência: último preço LigaMagic no seu histórico">~${BRL.format(c.unitPrice)}</span>`
          else priceDisplay = BRL.format(c.unitPrice)

          htmlBlock += `
            <div class="deck-item ${cssClass}" ${act('click', 'setPreviewCard', imageUrl, c.name)} ${act('dblclick', 'openCardModal', imageUrl)}>
              <span class="fw-bold" style="width: 20px; text-align: right;">${c.qty}</span>
              <span class="text-truncate flex-grow-1">${window.escapeHTML(c.name)}</span>
              ${manaCostSvg ? `<span class="ms-1 d-flex align-items-center">${manaCostSvg}</span>` : ''}
              <span class="fw-bold ms-2" style="font-size: 0.75rem; opacity: 0.7; text-align: right; min-width: 60px;">${priceDisplay}</span>
            </div>
          `
        })
        htmlBlock += `</div></div>`
        container.innerHTML += htmlBlock
      }
    })

  } catch (e) {
    console.error(e)
    mercadiaToast("Erro ao carregar os dados detalhados deste deck.", 'error')
    showLibrary()
  }
}

async function confirmDeleteDeck() {
  if (await mercadiaConfirm("Quer deletar esse deck?")) {
    try {
      await apiFetch(`/api/decks/${activeDeckId}`, { method: 'DELETE' })
      showLibrary()
    } catch (e) {
      mercadiaToast("Erro ao apagar o deck.", 'error')
    }
  }
}

function openNewDeckModal() {
  document.getElementById('newDeckName').value = ''
  document.getElementById('newDeckList').value = ''
  document.getElementById('btnSaveDeck').classList.remove('d-none')
  document.getElementById('newDeckLoading').classList.add('d-none')
  new bootstrap.Modal(document.getElementById('newDeckModal')).show()
}

async function submitNewDeck() {
  const name = document.getElementById('newDeckName').value.trim()
  const format = document.getElementById('newDeckFormat').value
  const list = document.getElementById('newDeckList').value.trim()

  if (!name || !list) return mercadiaToast("Preencha o nome do deck e cole a lista de cartas.", 'info')

  document.getElementById('btnSaveDeck').classList.add('d-none')
  document.getElementById('newDeckLoading').classList.remove('d-none')

  try {
    const req = await apiFetch('/api/decks', {
      method: 'POST', body: JSON.stringify({ name, format, deckText: list })
    })

    if (!req.ok) throw new Error("Erro na API")
    const res = await req.json()
    bootstrap.Modal.getInstance(document.getElementById('newDeckModal')).hide()
    loadDeckData(res.deckId)
  } catch (e) {
    console.error(e)
    mercadiaToast("Erro ao salvar. Verifique se o formato das linhas está correto (1 Nome [Edição]).", 'error')
    document.getElementById('btnSaveDeck').classList.remove('d-none')
    document.getElementById('newDeckLoading').classList.add('d-none')
  }
}

document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('libraryView')) loadDecks()
})
