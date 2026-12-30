import { readShelfHistory, recordShelfEvent } from './history-log.js';

const shelfView = document.getElementById('shelfView');
const chatView = document.getElementById('chatView');
const cards = document.getElementById('cards');
const emptyState = document.getElementById('emptyState');
const status = document.getElementById('status');
const talkButton = document.getElementById('talkButton');
const backButton = document.getElementById('backButton');
const settingsButton = document.getElementById('settingsButton');
const detailsDialog = document.getElementById('detailsDialog');
const detailsBody = document.getElementById('detailsBody');
const closeDetails = document.getElementById('closeDetails');
const chatMessages = document.getElementById('chatMessages');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const sendButton = document.getElementById('sendButton');
const chatError = document.getElementById('chatError');
const clearChatButton = document.getElementById('clearChatButton');
const suggestions = document.getElementById('suggestions');
const tokenMeter = document.getElementById('tokenMeter');
const tokenNext = document.getElementById('tokenNext');
const tokenDialogue = document.getElementById('tokenDialogue');
const tokenTotal = document.getElementById('tokenTotal');
const shareShelfButton = document.getElementById('shareShelfButton');
const checkoutHubButton = document.getElementById('checkoutHubButton');
const personaBar = document.getElementById('personaBar');
const chatPersonaTitle = document.getElementById('chatPersonaTitle');

// The Cloud Run deployment was taken down, so default to a local backend.
const DEFAULT_API_URL = 'http://localhost:8080';
const PERSONA_LABELS = {
  default: 'SideKick',
  expert: 'SideKick · Expert',
  bestie: 'SideKick · Bestie',
  mom: 'SideKick · Mom',
  financial_advisor: 'SideKick · Finance'
};

let currentItems = [];
let history = [];
let dealsByItem = {};
let tokenUsage = emptyTokenUsage();
let selectedPersona = 'default';
// System prompt and tool definitions the backend adds to every request, from /health.
let promptOverhead = null;
let backendModel = '';

function emptyTally() {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0, requests: 0 };
}

function emptyTokenUsage() {
  return { dialogue: emptyTally(), lifetime: emptyTally(), localAnswers: 0 };
}

function addTally(tally, usage) {
  for (const key of Object.keys(emptyTally())) tally[key] += Number(usage?.[key]) || 0;
}

function formatTokens(value) {
  const count = Number(value) || 0;
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/** About four characters per token; the same rule the backend uses for its overhead. */
function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

/** Estimate what the next request costs: instructions, tools, recent history, and the draft. */
function estimateNextRequest(draft = chatInput.value) {
  const recent = history.slice(-20).map((message) => message.content).join('\n');
  const overhead = promptOverhead ? promptOverhead.systemTokens + promptOverhead.toolTokens : 0;
  return overhead + estimateTokens(recent) + estimateTokens(draft) + 4 * (Math.min(history.length, 20) + 1);
}

function renderTokenMeter() {
  tokenNext.textContent = `≈${formatTokens(estimateNextRequest())}`;
  tokenDialogue.textContent = formatTokens(tokenUsage.dialogue.totalTokens);
  tokenTotal.textContent = formatTokens(tokenUsage.lifetime.totalTokens);
  const { dialogue, lifetime, localAnswers } = tokenUsage;
  tokenMeter.title = [
    backendModel ? `Model: ${backendModel}` : '',
    `This chat: ${dialogue.promptTokens.toLocaleString()} in + ${dialogue.completionTokens.toLocaleString()} out over ${dialogue.requests} API call${dialogue.requests === 1 ? '' : 's'}`,
    `Total: ${lifetime.promptTokens.toLocaleString()} in + ${lifetime.completionTokens.toLocaleString()} out over ${lifetime.requests} API call${lifetime.requests === 1 ? '' : 's'}`,
    localAnswers ? `${localAnswers} question${localAnswers === 1 ? '' : 's'} answered locally for free` : '',
    promptOverhead ? '' : 'Next-message estimate excludes the backend prompt until the backend is reachable.'
  ].filter(Boolean).join('\n');
}

async function recordTokenUsage(data) {
  if (data.local) tokenUsage.localAnswers += 1;
  if (data.usage) {
    addTally(tokenUsage.dialogue, data.usage);
    addTally(tokenUsage.lifetime, data.usage);
  }
  await chrome.storage.local.set({ tokenUsage });
  renderTokenMeter();
}

/** Fetch the model name and prompt overhead once the chat opens. Best effort. */
async function loadBackendInfo() {
  try {
    const { apiBaseUrl, apiToken } = await getBackendConfig();
    const response = await fetch(`${apiBaseUrl}/health`, {
      headers: apiToken ? { Authorization: `Bearer ${apiToken}` } : {}
    });
    if (!response.ok) return;
    const data = await response.json().catch(() => ({}));
    promptOverhead = data.promptOverhead || null;
    backendModel = data.model || '';
  } catch {
    // The backend may not be running yet; the meter just omits the overhead.
  }
  renderTokenMeter();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatMoney(value, currency) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return 'Price unavailable';
  try {
    return new Intl.NumberFormat(undefined, {
      style: currency ? 'currency' : 'decimal',
      currency: currency || undefined,
      maximumFractionDigits: 2
    }).format(Number(value));
  } catch {
    return `${currency || ''} ${Number(value).toFixed(2)}`.trim();
  }
}

function formatPrice(item) {
  return formatMoney(item.price, item.currency);
}

function showStatus(message, kind = '') {
  status.textContent = message;
  status.className = `status ${kind}`.trim();
  setTimeout(() => status.classList.add('hidden'), 3500);
}

function renderPersonaBar() {
  if (!personaBar) return;
  for (const button of personaBar.querySelectorAll('button[data-persona]')) {
    button.classList.toggle('active', button.dataset.persona === selectedPersona);
  }
  if (chatPersonaTitle) {
    chatPersonaTitle.textContent = PERSONA_LABELS[selectedPersona] || 'SideKick';
  }
}

async function loadItems() {
  const data = await chrome.storage.local.get(['items', 'chatHistory', 'deals', 'tokenUsage', 'selectedPersona']);
  currentItems = Array.isArray(data.items) ? data.items : [];
  history = Array.isArray(data.chatHistory) ? data.chatHistory : [];
  dealsByItem = data.deals && typeof data.deals === 'object' ? data.deals : {};
  tokenUsage = { ...emptyTokenUsage(), ...(data.tokenUsage || {}) };
  selectedPersona = PERSONA_LABELS[data.selectedPersona] ? data.selectedPersona : 'default';
  renderPersonaBar();
  renderTokenMeter();
  renderCards();
  renderChat();
  scheduleMemorySync();
}

function bestDealFor(id) {
  const found = dealsByItem[id];
  if (!found?.offers?.length) return null;
  const priced = found.offers.filter((offer) => offer.landedPrice);
  if (!priced.length) return null;
  return { ...found, best: priced[0] };
}

function renderCards() {
  emptyState.classList.toggle('hidden', currentItems.length > 0);
  cards.innerHTML = currentItems.map((item) => {
    const image = item.image
      ? `<img class="product-image" src="${escapeHtml(item.image)}" alt="" referrerpolicy="no-referrer" />`
      : `<div class="product-image placeholder">S</div>`;

    const tags = Array.isArray(item.tags) && item.tags.length
      ? `<div class="tags">${item.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>`
      : '';
    const note = item.note ? `<div class="card-note">${escapeHtml(item.note)}</div>` : '';

    const deal = bestDealFor(item.id);
    const dealBadge = deal
      ? `<button class="deal-badge${deal.best.savings > 0 ? ' win' : ''}" data-action="details">
           ${deal.best.savings > 0
             ? `Found ${escapeHtml(formatMoney(deal.best.savings, deal.best.landedPrice.currency))} cheaper at ${escapeHtml(deal.best.site)}`
             : `${deal.offers.length} offer${deal.offers.length === 1 ? '' : 's'} checked — none cheaper`}
         </button>`
      : '';

    return `
      <article class="card" data-id="${escapeHtml(item.id)}">
        <div class="card-main">
          ${image}
          <div>
            <h2 class="product-title">${escapeHtml(item.name)}</h2>
            <div class="product-meta">${escapeHtml(item.brand || item.site || 'Saved product')}</div>
            <div class="price">${escapeHtml(formatPrice(item))}</div>
            ${tags}
            ${note}
            ${dealBadge}
          </div>
        </div>
        <div class="card-actions">
          <button data-action="cart">Add2Cart</button>
          <button data-action="deals">Find deals</button>
          <button data-action="details">Details</button>
          <button class="remove-button" data-action="remove">Remove</button>
        </div>
      </article>`;
  }).join('');
}

function renderChat() {
  chatMessages.innerHTML = '';
  if (!history.length) {
    addMessageElement('assistant', currentItems.length
      ? `I can see ${currentItems.length} saved item${currentItems.length === 1 ? '' : 's'}. I can compare them, organize the shelf, spot duplicates, or search the web for a better price.`
      : 'Add a few shopping items first, then I can compare, organize, and hunt for better deals on them.');
    return;
  }
  for (const message of history) addMessageElement(message.role, message.content, false, message.meta);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

/** Small footnote under an answer: what it cost and whether it reached the model. */
function describeCost(meta) {
  if (!meta) return '';
  if (meta.local) return 'Answered locally · 0 tokens';
  const total = Number(meta.totalTokens) || 0;
  return `${total.toLocaleString()} tokens${meta.toolsOffered === false ? ' · no tools needed' : ''}`;
}

function addMessageElement(role, content, pending = false, meta = null) {
  const div = document.createElement('div');
  div.className = `message ${role}${pending ? ' pending' : ''}`;
  div.textContent = content;
  const cost = describeCost(meta);
  if (cost) {
    const note = document.createElement('div');
    note.className = 'message-meta';
    note.textContent = cost;
    div.appendChild(note);
  }
  chatMessages.appendChild(div);
  div.scrollIntoView({ block: 'end' });
  return div;
}

function offerLine(offer) {
  const price = offer.landedPrice
    ? formatMoney(offer.landedPrice.value, offer.landedPrice.currency)
    : 'Price not readable';
  const savings = offer.savings === null || offer.savings === undefined
    ? ''
    : offer.savings > 0
      ? `<span class="offer-savings win">saves ${escapeHtml(formatMoney(offer.savings, offer.landedPrice?.currency))}${offer.savingsPercent ? ` (${escapeHtml(String(offer.savingsPercent))}%)` : ''}</span>`
      : `<span class="offer-savings">${escapeHtml(formatMoney(Math.abs(offer.savings), offer.landedPrice?.currency))} more</span>`;

  const flags = [
    offer.confirmed ? '<span class="chip ok">price confirmed</span>' : '<span class="chip warn">unconfirmed price</span>',
    offer.landedPrice?.approximate ? '<span class="chip">converted</span>' : ''
  ].filter(Boolean).join('');

  const caveats = (offer.caveats || []).length
    ? `<ul class="offer-caveats">${offer.caveats.map((caveat) => `<li>${escapeHtml(caveat)}</li>`).join('')}</ul>`
    : '';

  return `
    <li class="offer">
      <a class="offer-title" href="${escapeHtml(offer.url)}" target="_blank" rel="noreferrer">${escapeHtml(offer.title || offer.url)}</a>
      <div class="offer-meta">${escapeHtml(offer.site || '')}</div>
      <div class="offer-price">${escapeHtml(price)} ${savings}</div>
      <div class="chips">${flags}</div>
      ${caveats}
    </li>`;
}

function recommendationLine(entry) {
  const price = entry.price === null || entry.price === undefined
    ? ''
    : `<div class="offer-price">${escapeHtml(formatMoney(entry.price, entry.currency))}</div>`;
  const because = (entry.becauseYouSaved || []).length
    ? `<div class="offer-meta">Because you saved ${escapeHtml(entry.becauseYouSaved.join(', '))}</div>`
    : '';
  const title = entry.url
    ? `<a class="offer-title" href="${escapeHtml(entry.url)}" target="_blank" rel="noreferrer">${escapeHtml(entry.name || entry.url)}</a>`
    : `<div class="offer-title">${escapeHtml(entry.name || 'Unnamed product')}</div>`;

  return `
    <li class="offer">
      ${title}
      <div class="offer-meta">${escapeHtml(entry.site || '')}</div>
      ${price}
      ${because}
      <div class="chips">
        <span class="chip">${entry.source === 'web' ? 'new find' : 'from your history'}</span>
        <span class="chip">fit ${escapeHtml(String(Math.round((entry.fitScore || 0) * 100)))}</span>
      </div>
    </li>`;
}

function addRecommendationsElement(action) {
  const block = document.createElement('div');
  block.className = 'message assistant offers-block';
  block.innerHTML = `
    <div class="offers-head">Picked from your shelf history</div>
    ${action.query ? `<div class="offers-sub">matching “${escapeHtml(action.query)}”${action.profileStrength === 'thin' ? ' · thin profile' : ''}</div>` : ''}
    <ul class="offers">${action.items.map(recommendationLine).join('')}</ul>`;
  chatMessages.appendChild(block);
  block.scrollIntoView({ block: 'end' });
}

function addOffersElement(action) {
  const block = document.createElement('div');
  block.className = 'message assistant offers-block';
  block.innerHTML = `
    <div class="offers-head">Deals checked for ${escapeHtml(action.itemName || 'this item')}</div>
    ${action.provider ? `<div class="offers-sub">via ${escapeHtml(action.provider)}</div>` : ''}
    <ul class="offers">${(action.offers || []).map(offerLine).join('')}</ul>`;
  chatMessages.appendChild(block);
  block.scrollIntoView({ block: 'end' });
}

function showShelf() {
  chatView.classList.add('hidden');
  shelfView.classList.remove('hidden');
}

function showChat() {
  shelfView.classList.add('hidden');
  chatView.classList.remove('hidden');
  renderChat();
  renderTokenMeter();
  if (!promptOverhead) loadBackendInfo();
  setTimeout(() => chatInput.focus(), 0);
}

function detail(label, value, isUrl = false) {
  if (value === null || value === undefined || value === '') return '';
  const content = isUrl
    ? `<a href="${escapeHtml(value)}" target="_blank" rel="noreferrer">${escapeHtml(value)}</a>`
    : escapeHtml(value);
  return `<div class="detail-row"><div class="detail-label">${escapeHtml(label)}</div><div class="detail-value">${content}</div></div>`;
}

function showDetails(item) {
  const found = dealsByItem[item.id];
  const dealSection = found?.offers?.length
    ? `<div class="detail-deals">
         <h3>Deals SideKick found${found.checkedAt ? ` · ${escapeHtml(new Date(found.checkedAt).toLocaleDateString())}` : ''}</h3>
         <ul class="offers">${found.offers.map(offerLine).join('')}</ul>
       </div>`
    : '';

  detailsBody.innerHTML = [
    detail('Name', item.name),
    detail('Price', formatPrice(item)),
    detail('Brand', item.brand),
    detail('Seller', item.seller),
    detail('Store', item.site),
    detail('Availability', item.availability),
    detail('Rating', item.rating ? `${item.rating}${item.ratingCount ? ` (${item.ratingCount})` : ''}` : ''),
    detail('SKU', item.sku),
    detail('Tags', (item.tags || []).join(', ')),
    detail('Note', item.note),
    detail('Added', item.addedAt ? new Date(item.addedAt).toLocaleString() : ''),
    detail('URL', item.url, true)
  ].filter(Boolean).join('') + dealSection;
  detailsDialog.showModal();
}

async function removeItem(id) {
  const removed = currentItems.find((item) => item.id === id);
  currentItems = currentItems.filter((item) => item.id !== id);
  delete dealsByItem[id];
  await chrome.storage.local.set({ items: currentItems, deals: dealsByItem });
  // The card leaves the shelf but stays in SideKick's memory as a product
  // that was considered and dropped.
  if (removed) await recordShelfEvent('removed', removed);
  renderCards();
  scheduleMemorySync();
}

async function addToCart(item) {
  showStatus('Opening the product page…');
  const result = await chrome.runtime.sendMessage({ type: 'ADD_TO_CART', item });
  if (!result?.ok) return showStatus(result?.reason || 'Could not open this product.', 'error');
  if (result.clicked) showStatus('Add-to-cart control clicked on the product page.', 'success');
  else if (result.opened) showStatus('Product page opened. Choose options there, then add it to cart.');
  else showStatus('Product page focused. Use its Add to Cart control.');
}

cards.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const card = button.closest('[data-id]');
  const item = currentItems.find((entry) => entry.id === card?.dataset.id);
  if (!item) return;

  if (button.dataset.action === 'remove') await removeItem(item.id);
  if (button.dataset.action === 'details') showDetails(item);
  if (button.dataset.action === 'cart') await addToCart(item);
  if (button.dataset.action === 'deals') {
    await recordShelfEvent('deal', item);
    showChat();
    await sendToSideKick(`Search the web for a better deal on "${item.name}" (item id ${item.id}). Verify the prices you find and tell me whether any of them actually beats what I saved.`);
  }
});

closeDetails.addEventListener('click', () => detailsDialog.close());
talkButton.addEventListener('click', showChat);
backButton.addEventListener('click', showShelf);
settingsButton.addEventListener('click', () => chrome.runtime.openOptionsPage());

suggestions?.addEventListener('click', async (event) => {
  const chip = event.target.closest('button[data-prompt]');
  if (!chip) return;
  await sendToSideKick(chip.dataset.prompt);
});

clearChatButton.addEventListener('click', async () => {
  history = [];
  // Clearing starts a new dialogue; the all-time total keeps counting.
  tokenUsage.dialogue = emptyTally();
  await chrome.storage.local.set({ chatHistory: history, tokenUsage });
  renderChat();
  renderTokenMeter();
});

/** Apply the shelf mutations SideKick asked for: reordering, tagging, and deal results. */
async function applyActions(actions = []) {
  let itemsChanged = false;
  let dealsChanged = false;

  for (const action of actions) {
    if (action?.type === 'reorder' && Array.isArray(action.ids) && action.ids.length) {
      const byId = new Map(currentItems.map((item) => [item.id, item]));
      const ordered = action.ids.map((id) => byId.get(id)).filter(Boolean);
      const seen = new Set(action.ids);
      currentItems = [...ordered, ...currentItems.filter((item) => !seen.has(item.id))];
      itemsChanged = true;
    }

    if (action?.type === 'set_tags' && Array.isArray(action.updates)) {
      const updates = new Map(action.updates.map((update) => [update.id, update]));
      currentItems = currentItems.map((item) => {
        const update = updates.get(item.id);
        if (!update) return item;
        const existing = Array.isArray(item.tags) ? item.tags : [];
        const tags = update.mode === 'replace' ? update.tags : [...new Set([...existing, ...(update.tags || [])])];
        return { ...item, tags: tags.slice(0, 8), note: update.note || item.note || '' };
      });
      itemsChanged = true;
    }

    if (action?.type === 'recommendations' && Array.isArray(action.items)) {
      addRecommendationsElement(action);
    }

    if (action?.type === 'offers' && action.itemId) {
      dealsByItem[action.itemId] = {
        itemName: action.itemName || '',
        query: action.query || '',
        provider: action.provider || '',
        checkedAt: new Date().toISOString(),
        offers: action.offers || []
      };
      dealsChanged = true;
      addOffersElement(action);
    }
  }

  if (itemsChanged) await chrome.storage.local.set({ items: currentItems });
  if (dealsChanged) await chrome.storage.local.set({ deals: dealsByItem });
  if (itemsChanged || dealsChanged) renderCards();
}

let memorySyncTimer = null;

/**
 * Push the shelf and its event log to the backend so the vector index matches what
 * the panel holds. Best effort: the backend is often simply not running.
 */
async function syncMemory() {
  try {
    const { apiBaseUrl, apiToken } = await getBackendConfig();
    const response = await fetch(`${apiBaseUrl}/api/history/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiToken ? { Authorization: `Bearer ${apiToken}` } : {})
      },
      body: JSON.stringify({ items: currentItems, shelfHistory: await readShelfHistory() })
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => ({}));
    return data.memory || null;
  } catch {
    return null;
  }
}

function scheduleMemorySync() {
  clearTimeout(memorySyncTimer);
  memorySyncTimer = setTimeout(syncMemory, 1500);
}

async function getBackendConfig() {
  const { apiBaseUrl = DEFAULT_API_URL, apiToken = '' } = await chrome.storage.sync.get(['apiBaseUrl', 'apiToken']);
  return { apiBaseUrl: apiBaseUrl.replace(/\/$/, ''), apiToken };
}

async function openWebHub(tab = 'shelf') {
  const { apiBaseUrl } = await getBackendConfig();
  let targetUrl = `${apiBaseUrl}/?tab=${encodeURIComponent(tab)}`;
  if (currentItems.length) {
    try {
      const payload = JSON.stringify({ title: 'My SideBuySide Shelf', items: currentItems.slice(0, 30) });
      const encoded = encodeURIComponent(btoa(unescape(encodeURIComponent(payload))));
      targetUrl += `#import=${encoded}`;
    } catch {
      // Fall back to opening the web hub without inline import if payload is too large.
    }
  }
  chrome.tabs.create({ url: targetUrl });
}

shareShelfButton?.addEventListener('click', () => openWebHub('shelf'));
checkoutHubButton?.addEventListener('click', () => openWebHub('checkout'));

personaBar?.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-persona]');
  if (!button) return;
  selectedPersona = button.dataset.persona;
  await chrome.storage.local.set({ selectedPersona });
  renderPersonaBar();
});

let sending = false;

async function sendToSideKick(content) {
  if (sending || !content.trim()) return;
  sending = true;

  chatError.classList.add('hidden');
  history.push({ role: 'user', content });
  await chrome.storage.local.set({ chatHistory: history });
  addMessageElement('user', content);
  chatInput.value = '';
  sendButton.disabled = true;
  chatInput.disabled = true;
  const pending = addMessageElement('assistant', `${PERSONA_LABELS[selectedPersona] || 'SideKick'} is checking your shelf…`, true);

  try {
    const { apiBaseUrl, apiToken } = await getBackendConfig();
    const response = await fetch(`${apiBaseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiToken ? { Authorization: `Bearer ${apiToken}` } : {})
      },
      body: JSON.stringify({
        history,
        items: currentItems,
        persona: selectedPersona,
        shelfHistory: await readShelfHistory()
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Server returned ${response.status}.`);

    pending.remove();
    const answer = data.message || 'No response returned.';
    const meta = {
      local: Boolean(data.local),
      toolsOffered: data.toolsOffered,
      totalTokens: data.usage?.totalTokens || 0
    };
    history.push({ role: 'assistant', content: answer, meta });
    await chrome.storage.local.set({ chatHistory: history });
    addMessageElement('assistant', answer, false, meta);
    if (data.model) backendModel = data.model;
    await recordTokenUsage(data);
    await applyActions(data.actions || []);
  } catch (error) {
    pending.remove();
    chatError.textContent = `${error.message} Check the backend URL in Settings.`;
    chatError.classList.remove('hidden');
  } finally {
    sending = false;
    sendButton.disabled = false;
    chatInput.disabled = false;
    chatInput.focus();
    renderTokenMeter();
  }
}

chatInput.addEventListener('input', renderTokenMeter);

chatForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await sendToSideKick(chatInput.value.trim());
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.items) currentItems = changes.items.newValue || [];
  if (changes.deals) dealsByItem = changes.deals.newValue || {};
  if (changes.items || changes.deals) renderCards();
  if (changes.items) scheduleMemorySync();
});

loadItems();
