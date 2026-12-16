// ==UserScript==
// @name         TTT Hub
// @namespace    https://torn.euphoric.live/
// @version      0.6.0
// @description  View TTT notices, daily reminders and price highlights. Torn PDA uses its configured key for public NPC and Export prices from Torn.
// @author       EuphoricAU
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @match        https://that-torn-tool.onrender.com/*
// @include      http://127.0.0.1:3003/*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/ttt-hub.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/ttt-hub.user.js
// @run-at       document-start
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @connect      euphoricau.github.io
// @connect      127.0.0.1
// ==/UserScript==

/*
 * Guide: README-hub.md. The hub never downloads or runs other scripts. TTT scripts that are
 * installed on their own announce themselves to it with page events (the "hub protocol" below),
 * and it lists the rest of the catalogue with links to their normal install pages.
 *
 * Hub protocol v1. Every event is dispatched on `document`, and its detail is a JSON string.
 *   hub    -> scripts  ttt-hub:ready       { protocol, version }       sent when the hub starts
 *   script -> hub      ttt-hub:register    { id, name, version, icon, actions: [{ id, label }] }
 *   hub    -> script   ttt-hub:registered  { id, ownButton }           also sent when ownButton changes
 *   hub    -> script   ttt-hub:action      { id, action }              the user pressed an action
 *   script -> hub      ttt-hub:badge       { id, count }               count shown on the hub button
 *   script -> hub      ttt-hub:hide-here   {}                          hide the hub on this page
 * The hub sets <html data-ttt-hub="1"> at document-start, before scripts at document-idle run.
 */

(() => {
  'use strict';

  if (window.top !== window.self || window.__tttHub) return;
  window.__tttHub = true;

  // ---- Config ----
  const VERSION = '0.6.0';
  const PROTOCOL = 1;
  const PAGES_URL = 'https://euphoricau.github.io/ttt-scripts-downloads';
  const DASHBOARD_URL = 'https://that-torn-tool.onrender.com/';
  const DONATE_URL = 'https://www.torn.com/profiles.php?XID=4527535';
  const SELF_ID = 'ttt-hub';
  const SETTINGS_KEY = 'ttt.hub.settings.v1';
  const NOTICE_STATE_KEY = 'ttt.hub.noticeState.v1';
  const NOTICE_CACHE_KEY = 'ttt.hub.notices.v1';
  const CATALOGUE_CACHE_KEY = 'ttt.hub.catalogue.v1';
  const NOTICE_REFRESH = 10 * 60 * 1000;
  const CATALOGUE_REFRESH = 60 * 60 * 1000;
  const BUTTON = 48;
  const MARGIN = 8;
  const IS_PDA = Boolean(window.flutter_inappwebview) || /TornPDA/i.test(navigator.userAgent);

  // ---- TTT brand kit (canonical copy and rules: README-branding.md) ----
  // The TTT symbol, traced from branding/ttt-logo-reference.webp. It always sits on the brand's
  // near-black tile, so it looks the same in every theme.
  const TTT_MARK = '<svg class="ttt-mark" viewBox="0 0 1080 550" aria-hidden="true" focusable="false"><path fill="#DBC2F7" d="M0 0H446V142H296V549H149V142H0ZM635 0H1080V142H931V549H784V142H635Z"/><path fill="#941CF1" fill-rule="evenodd" d="M448 0H633V398H782V549H299V398H448ZM467 19V417H318V530H763V417H614V19Z"/></svg>';
  const THEMES = { clause: 'Clause', ttt: 'TTT', light: 'Light' };
  const DEFAULT_THEME = 'clause';

  // The catalogue and notices come from wherever this copy was installed from: localhost while
  // developing, GitHub Pages for releases.
  const BASE_URL = (() => {
    try {
      const match = /^(https?:\/\/[^?#]+)\/scripts\/[^/?#]+\.user\.js/.exec(GM_info.script.downloadURL || '');
      if (match) return match[1];
    } catch (_) { /* GM_info missing (Torn PDA) */ }
    return PAGES_URL;
  })();

  const DEFAULTS = {
    dock: 'right', // 'left' | 'right' | 'float'
    edgeY: 0.62, // centre of the button as a fraction of the window height
    floatX: 0.9,
    floatY: 0.62,
    desktopAlerts: false,
    ownButtons: {}, // script id -> true to keep that script's own button as well
    theme: DEFAULT_THEME, // no saved theme means Clause, the original look
  };

  // ---- Storage (GM storage, falling back to localStorage where it is missing) ----
  const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  function load(key, fallback) {
    try {
      if (hasGM) return GM_getValue(key, fallback);
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (_) { return fallback; }
  }
  function save(key, value) {
    try {
      if (hasGM) GM_setValue(key, value);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch (error) { console.warn('[TTT Hub] Could not save.', error); }
  }
  function onRemoteChange(key, callback) {
    if (typeof GM_addValueChangeListener !== 'function') return;
    GM_addValueChangeListener(key, (_name, _old, _new, remote) => { if (remote) callback(); });
  }

  function loadSettings() {
    const saved = load(SETTINGS_KEY, {}) || {};
    const fraction = (value, fallback) => (Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback);
    return {
      dock: ['left', 'right', 'float'].includes(saved.dock) ? saved.dock : DEFAULTS.dock,
      edgeY: fraction(saved.edgeY, DEFAULTS.edgeY),
      floatX: fraction(saved.floatX, DEFAULTS.floatX),
      floatY: fraction(saved.floatY, DEFAULTS.floatY),
      desktopAlerts: saved.desktopAlerts === true,
      ownButtons: saved.ownButtons && typeof saved.ownButtons === 'object' ? { ...saved.ownButtons } : {},
      theme: Object.hasOwn(THEMES, saved.theme) ? saved.theme : DEFAULT_THEME,
    };
  }
  let settings = loadSettings();
  const saveSettings = () => save(SETTINGS_KEY, settings);

  // ---- Small helpers ----
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }
  const parseDetail = (detail) => { try { return typeof detail === 'string' ? JSON.parse(detail) : null; } catch (_) { return null; } };
  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(detail) }));
  const cleanText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const validId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(id);
  const httpsUrl = (value) => { try { const url = new URL(value); return url.protocol === 'https:' || BASE_URL.startsWith('http://127.0.0.1') ? url.href : ''; } catch (_) { return ''; } };
  // Companion data lives in a separate, narrowly scoped store. Only the Dashboard
  // branch speaks these events. Never expose the manager's general storage to a page.
  const PREF = 'ttt.hub.companion.v1';
  const ITEMS = 'ttt.hub.items.v1';
  const destinations = new Set(['Mexico', 'Hawaii', 'South Africa', 'Japan', 'China', 'Argentina',
    'Switzerland', 'Canada', 'United Kingdom', 'UAE', 'Cayman Islands']);
  const countriesByName = new Map(Array.from(destinations, country => [country.toLowerCase(), country]));
  countriesByName.set('united arab emirates', 'UAE');
  const validExport = item => destinations.has(item?.exportCountry) && positive(item.exportSell);
  const hasQuotes = item => positive(item.sell) || validExport(item);
  const TODAY = 'ttt.hub.daily.v1';
  const MUTED = 'ttt.hub.dismissed.v1';
  const dayKey = () => new Date().toISOString().slice(0, 10);
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const itemId = id => /^[1-9]\d{0,15}$/.test(String(id)) && positive(Number(id));
  const timestamp = n => Number.isSafeInteger(n) && n >= 0 && n <= Date.now() + 60000;
  function preferences(data) {
    if (!timestamp(data?.updatedAt) || !['prayer', 'shops', 'npc'].every(k => typeof data[k] === 'boolean')
      || !data.targets || typeof data.targets !== 'object' || Array.isArray(data.targets)) return null;
    const entries = Object.entries(data.targets);
    if (entries.length > 200 || entries.some(([id, price]) => !itemId(id) || !positive(price))) return null;
    const { updatedAt, prayer, shops, npc } = data;
    return { updatedAt, prayer, shops, npc, targets: Object.fromEntries(entries) };
  }
  const readPrefs = () => preferences(load(PREF, null)) ||
    { updatedAt: 0, prayer: false, shops: false, npc: true, targets: {} };

  function bridge() {
    if (!hasGM) return;
    const reply = () => send('ttt-hub:state', { version: 1, settings: readPrefs() });
    const receive = (type, fn) => document.addEventListener('ttt-hub:' + type, event => {
      const data = parseDetail(event.detail);
      if (data) fn(data);
    });
    document.addEventListener('ttt-hub:pull', reply);
    onRemoteChange(PREF, reply);
    receive('save', data => {
      const next = preferences(data);
      if (next && next.updatedAt >= readPrefs().updatedAt) {
        save(PREF, next);
        if (readPrefs().updatedAt === next.updatedAt) reply();
      }
    });
    receive('catalog', data => {
      if (!timestamp(data.updatedAt) || !Array.isArray(data.items) || data.items.length > 10000 ||
          data.updatedAt <= (load(ITEMS, null)?.updatedAt || 0)) return;
      const items = data.items.filter(i => itemId(i?.id) && typeof i.name === 'string')
        .map(i => ({
          id: Number(i.id), name: cleanText(i.name, 100), sell: positive(i.sell) ? i.sell : 0,
          exportSell: validExport(i) ? i.exportSell : 0, exportCountry: validExport(i) ? i.exportCountry : ''
        }));
      if (items.length) save(ITEMS, { updatedAt: data.updatedAt, items });
    });
    receive('daily', data => {
      if (data.day !== dayKey()) return;
      const daily = {
        day: data.day, prayed: typeof data.prayed === 'boolean' ? data.prayed : null,
        buys: Number.isSafeInteger(data.buys) && data.buys >= 0 ? data.buys : null,
        cap: positive(data.cap) ? data.cap : 100
      };
      if (JSON.stringify(load(TODAY, null)) !== JSON.stringify(daily)) save(TODAY, daily);
    });
    reply();
  }

  if (['https://that-torn-tool.onrender.com', 'http://127.0.0.1:3003'].includes(location.origin)) {
    bridge();
    return;
  }
  if (!['https://www.torn.com', 'https://torn.com'].includes(location.origin)) return;
  let prefs = readPrefs();
  let daily = load(TODAY, {});
  let muted = load(MUTED, {});
  let catalogueData = load(ITEMS, {});
  let prices = new Map(catalogueData.items?.map(i => [i.id, i]));
  function nameIndex() {
    const index = new Map();
    for (const i of prices.values()) {
      const name = i.name.trim().toLowerCase();
      if (name) index.set(name, index.has(name) ? null : i.id);
    }
    return index;
  }
  let names = nameIndex();
  let today = dayKey();
  const companionUrl = (BASE_URL.startsWith('http://127.0.0.1:8765') ? 'http://127.0.0.1:3003/' : DASHBOARD_URL) + '#hub';
  // Torn PDA injects this placeholder at runtime. Keep it out of storage,
  // URLs, DOM events and the Dashboard. Only request Torn's public item list.
  const pdaKey = '###PDA-APIKEY###';
  const pdaAccess = /^[a-zA-Z0-9]{16}$/.test(pdaKey);
  const hasPayouts = () => catalogueData.items?.some(hasQuotes);
  let loadingPrices = false, priceMessage = '', retryAt = 0;
  function shopItems(items) {
    if (!Array.isArray(items)) return [];
    const result = [];
    for (const item of items) {
      if (!itemId(item?.id) || typeof item.name !== 'string') continue;
      const value = item.value || {};
      let sell = 0, exportSell = 0, exportCountry = '';
      if (Array.isArray(value.shops)) {
        for (const shop of value.shops) {
          if (!positive(shop?.sell_price)) continue;
          if (shop.country === 'Torn') sell = Math.max(sell, shop.sell_price);
          else if (shop.sell_price > exportSell) {
            const country = countriesByName.get(String(shop.country).trim().toLowerCase());
            if (!country) continue;
            exportSell = shop.sell_price;
            exportCountry = country;
          }
        }
      } else if (positive(value.sell_price)) sell = value.sell_price;
      result.push({ id: Number(item.id), name: cleanText(item.name, 100), sell, exportSell, exportCountry });
    }
    return result;
  }
  function useCatalog(data) {
    catalogueData = data;
    prices = new Map(data.items?.map(i => [i.id, i]));
    names = nameIndex();
    priceMessage = '';
    scheduleScan();
    scheduleRender();
  }
  async function refreshPrices(force = false) {
    if (!pdaAccess || loadingPrices || Date.now() < retryAt) return;
    if (!force && catalogueData.items?.[0]?.exportSell !== undefined && hasPayouts() && Date.now() - catalogueData.updatedAt < 86400000) return;
    loadingPrices = true;
    retryAt = Date.now() + 60000;
    try {
      const response = await fetch('https://api.torn.com/v2/torn/items?comment=TTTHub', {
        headers: { Authorization: 'ApiKey ' + pdaKey }, credentials: 'omit', redirect: 'error'
      });
      const data = await response.json();
      const items = shopItems(data?.items);
      if (!response.ok || !items.some(hasQuotes)) throw new Error();
      const next = { updatedAt: Date.now(), items };
      save(ITEMS, next);
      useCatalog(next);
    } catch {
      priceMessage = 'Could not load Torn shop prices. Check your PDA key and retry in a minute.';
    } finally {
      loadingPrices = false;
      scheduleRender();
    }
  }
  function priceStatus() {
    if (priceMessage) return priceMessage;
    if (loadingPrices) return 'Loading Torn shop prices…';
    if (hasPayouts()) return catalogueData.items.filter(i => i.sell > 0).length +
      ' NPC · ' + catalogueData.items.filter(validExport).length + ' Export · ' + new Date(catalogueData.updatedAt).toLocaleDateString();
    if (pdaAccess) return 'Open the Item Market or a bazaar to load shop prices.';
    if (IS_PDA) return 'No shop prices. Set a Torn key in PDA and reload this tab.';
    return 'Open the Hub dashboard and connect a Torn key to load shop prices.';
  }

  function updatePrefs(changes) {
    const current = readPrefs();
    prefs = { ...current, ...changes, updatedAt: Math.max(current.updatedAt + 1, Date.now()) };
    save(PREF, prefs);
    scheduleScan();
    scheduleRender();
    connectChanged();
  }
  function reminders() {
    const log = daily.day === today ? daily : {};
    const hidden = muted.day === today ? muted : {};
    const result = [];
    if (prefs.prayer && !hidden.prayer && !log.prayed)
      result.push(['prayer', log.prayed === false ? 'Prayer due today' : 'Check prayer for today · no log yet']);
    if (prefs.shops && !hidden.shops && (log.buys == null || log.buys < log.cap))
      result.push(['shops', log.buys == null ? 'Check city shop buys · no log yet' : (log.cap - log.buys) + ' city shop buys left']);
    return result;
  }
  function reminderRows() {
    return reminders().map(([key, text]) => el('div', { class: 'row' },
      el('div', { class: 'info' }, el('div', { class: 'name', text }),
        el('div', { class: 'desc', text: 'Resets at midnight TCT' })),
      el('button', { class: 'act', type: 'button', text: 'Dismiss today', onclick: () => {
        const last = load(MUTED, {});
        muted = { ...(last.day === today ? last : {}), day: today, [key]: true };
        save(MUTED, muted);
        scheduleRender();
      } })));
  }

  // Mark unit prices without editing Torn's text, inputs or click handlers.
  const rows = '[class*="sellerRow"], [class*="rowWrapper"], [class*="itemRow"], [class*="itemWrapper"], [class*="itemListing"], [class*="itemInfoWrapper"], [class*="bazaarItem"], [class*="itemCard"], li[data-item], [class*="item___"], [class*="row___"], .items-list > li, [data-item-id], [data-itemid]';
  const priceSelector = '[data-unit-price], .price, [class*="priceAndTotal"] > span:first-of-type, [class*="itemPrice___"], [class*="priceValue"], [class*="price___"], [class*="priceMobile___"], [class*="priceContainer"], [class*="unitPrice"]';
  const money = n => '$' + n.toLocaleString('en-US');
  function deal(id, unit) {
    if (!positive(unit) || !itemId(id)) return '';
    const item = prices.get(Number(id));
    const sell = item?.sell;
    const target = prefs.targets[id];
    const labels = [];
    if (prefs.npc && validExport(item) && unit < item.exportSell) {
      labels.push('Export ' + money(item.exportSell) + ' · +' + money(item.exportSell - unit));
    }
    if (prefs.npc && unit < sell) labels.push('NPC ' + money(sell) + ' · +' + money(sell - unit));
    if (unit < target) labels.push('Target ' + money(target));
    return labels.join(' / ');
  }
  function rowId(row) {
    const direct = row.dataset.itemId || row.dataset.itemid || row.dataset.item;
    if (itemId(direct)) return direct;
    const ids = new Set();
    for (const buy of row.querySelectorAll('[aria-label*="Buy item" i][aria-controls]')) {
      const id = buy.getAttribute('aria-controls').split('-').pop();
      if (itemId(id)) ids.add(id);
    }
    for (const child of row.querySelectorAll('[data-item-id],[data-itemid],img[src*="/items/"],img[data-src*="/items/"],img[srcset*="/items/"]')) {
      const id = child.getAttribute('data-item-id') || child.getAttribute('data-itemid') ||
        (child.dataset.src || child.currentSrc || child.src || child.srcset)?.match(/\/items\/(\d+)(?:\/|\.|$)/)?.[1];
      if (itemId(id)) ids.add(id);
    }
    if (!ids.size) {
      const labels = row.querySelectorAll('img[alt], [class*="itemName"], [class*="name___"], .item-name');
      for (const label of labels) {
        const name = (label.alt || label.textContent).trim().toLowerCase();
        const id = names.get(name);
        if (id) ids.add(String(id));
      }
    }
    if (ids.size > 1) return false;
    return ids.size ? [...ids][0] : null;
  }
  function listingId(node, selected) {
    // Nested price cells can be inside a layout row. Look for the item card
    // around it before falling back to a single-item market URL.
    let seller = false;
    for (let row = node.closest(rows); row; row = row.parentElement?.closest(rows)) {
      const id = rowId(row);
      if (id !== null) return id;
      seller ||= row.matches('[class*="sellerRow"]');
    }
    return seller && selected;
  }
  function unitPrice(node) {
    const raw = node.getAttribute('data-unit-price') || node.textContent.trim().replace(/^price\s*:?\s*/i, '').replace(/\s*(?:each|per item)$/i, '');
    if (!/^\$?\s*(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return 0;
    return Number(raw.replace(/[$,\s]/g, ''));
  }
  // A virtualized bazaar row can contain several unrelated item cards.
  // Keep the price and item ID inside one card, including the mobile layout.
  const bazaarCards = '[class*="itemDescription_"], [class^="item_"], [class*=" item_"], [class*="itemCard"], [class*="bazaarItem"], .items-list > li';
  const bazaarPrices = priceSelector + ', [class^="price_"], [class*=" price_"], [class*="priceMobile_"], [class*="itemPrice_"]';
  function bazaarUnitPrice(node) {
    if (node.hasAttribute('data-unit-price')) return unitPrice(node);
    // On mobile the first child holds the price. Later children can be
    // quantity, change indicators or the total. Never pick a later dollar value.
    const first = Array.from(node.childNodes).find(child => child.textContent.trim());
    const raw = first?.textContent.trim() || '';
    if (first?.matches?.('[class*="total" i], [class*="quantity" i], del, s')) return 0;
    const exact = unitPrice(node);
    if (exact) return exact;
    const match = raw.match(/^(?:price\s*:?\s*)?\$\s*((?:\d{1,3}(?:,\d{3})+|\d+))(?=\s*(?:$|each\b|per item\b|[×x]\s*\d|[([]|[+-]\d+%))/i);
    if (!match) return 0;
    const tail = node.textContent.trim().slice(raw.length).trimStart();
    if (/^[.,]|^\d+$/.test(tail)) return 0;
    return Number(match[1].replace(/,/g, ''));
  }
  function bazaarCard(node) {
    const card = node.closest(bazaarCards);
    if (card) return card;
    // Some layouts only expose the image and price, without a named card.
    const root = node.closest('[data-testid="bazaar-items"], #bazaarRoot, .bazaar-main-wrap');
    if (!root) return null;
    for (let parent = node.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (parent.querySelector('img[src*="/items/"],img[data-src*="/items/"]')) {
        return parent.querySelectorAll(bazaarPrices).length === 1 ? parent : null;
      }
    }
    return null;
  }
  function bazaarItemId(card) {
    const id = rowId(card);
    if (id !== null) return id;
    // A sibling image can sit outside the description. Never reach up
    // to a shared grid row to infer one item's identity from another.
    const outer = card.parentElement?.closest(bazaarCards + ',[data-item-id],[data-itemid],li[data-item]');
    return outer && outer.querySelectorAll('[class*="itemDescription_"]').length <= 1 ? rowId(outer) : null;
  }
  const markedCards = new Set();
  const marked = new Set();
  let scanTimer, observer;
  function scan() {
    scanTimer = null;
    const market = /[?&]sid=itemmarket(?:&|$)/i.test(location.search) && !/view=(?:add|sell|manage)/i.test(location.hash);
    const bazaar = (location.pathname === '/bazaar.php' || /[?&]sid=bazaar(?:&|$)/i.test(location.search)) && !/add|manage|edit/i.test(location.hash);
    if ((market || bazaar) && prefs.npc) refreshPrices();
    const found = new Set(), cards = new Set();
    if ((market || bazaar) && (Object.keys(prefs.targets).length || (prefs.npc && prices.size))) {
      observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['src', 'data-src', 'srcset', 'aria-controls', 'alt', 'data-item', 'data-item-id', 'data-itemid', 'data-unit-price'] });
      const selected = location.href.match(/[?&#/]itemID=(\d+)(?:[&#/]|$)/i)?.[1];
      const selector = bazaar ? bazaarPrices : priceSelector;
      for (const node of document.querySelectorAll(selector)) {
        if (node.matches('input') || node.querySelector('input,' + selector)) continue;
        const card = bazaar && bazaarCard(node);
        if (card && card.querySelector('[class*="isBlockedForBuying_"]')) continue;
        const id = card ? bazaarItemId(card) : listingId(node, market && selected);
        if (!id) continue;
        const label = deal(id, bazaar ? bazaarUnitPrice(node) : unitPrice(node));
        if (!label) continue;
        if (card) {
          cards.add(card);
          if (card.dataset.tttBazaarDeal !== label) card.dataset.tttBazaarDeal = label;
        }
        found.add(node);
        if (node.dataset.tttDeal !== label) node.dataset.tttDeal = label;
      }
    } else observer.disconnect();
    for (const old of markedCards) if (!cards.has(old)) delete old.dataset.tttBazaarDeal;
    markedCards.clear();
    for (const card of cards) markedCards.add(card);
    for (const old of marked) if (!found.has(old)) delete old.dataset.tttDeal;
    marked.clear();
    for (const node of found) marked.add(node);
  }
  function scheduleScan() {
    if (!scanTimer) scanTimer = setTimeout(scan, 150);
  }
  function startCompanion() {
    document.head.append(el('style', { text:
      '[data-ttt-bazaar-deal]{outline:2px solid #bb89ff!important;outline-offset:-2px;background-color:#8c44e429!important}' +
      '[data-ttt-bazaar-deal^="NPC"]{outline-color:#39d899!important;background-color:#12c98629!important}' +
      '[data-ttt-bazaar-deal^="Export"]{outline-color:#62bdff!important;background-color:#389eff29!important}' +
      '[data-ttt-deal]{background:#31204c!important;color:#f1ddff!important;outline:2px solid #bb89ff;border-radius:4px}' +
      '[data-ttt-deal^="NPC"]{background:#09382b!important;color:#acffda!important;outline-color:#39d899}' +
      '[data-ttt-deal^="Export"]{background:#102f52!important;color:#d4ecff!important;outline-color:#62bdff}' +
      '[data-ttt-deal]::after{content:attr(data-ttt-deal);display:block;font:600 11px/1.3 system-ui;white-space:normal;pointer-events:none}'
    }));
    observer = new MutationObserver(scheduleScan);
    scan();
    addEventListener('hashchange', scheduleScan);
    addEventListener('popstate', scheduleScan);
    onRemoteChange(PREF, () => { prefs = readPrefs(); scheduleScan(); scheduleRender(); connectChanged(true); });
    onRemoteChange(ITEMS, () => useCatalog(load(ITEMS, {})));
    onRemoteChange(TODAY, () => { daily = load(TODAY, {}); scheduleRender(); });
    onRemoteChange(MUTED, () => { muted = load(MUTED, {}); scheduleRender(); });
    let url = location.href;
    setInterval(() => {
      if (url !== location.href) { url = location.href; scheduleScan(); }
      if (today !== dayKey()) { today = dayKey(); scheduleRender(); }
    }, 3000);
  }

  // ---- TTT Connect: opt-in sync of the companion settings (local development builds only) ----
  // Only a copy installed from the local update server offers it, and it sends nothing until the
  // player reads the disclosure and chooses Sync preferences. That one request carries the Torn API
  // key (PDA's injected key, or one typed into a masked field) to TTT Connect, which passes it to
  // Account Manager to verify the player. The Hub never stores or logs the key; it is dropped as soon
  // as the request is sent. Just the "hub" preference is synced. Other keys on the server are sent
  // back unchanged, and TTT Connect's copy wins on linking and on a conflict. The device token lives
  // only in this script's Tampermonkey storage (in memory on Torn PDA). It goes only to TTT Connect,
  // in an Authorization header through GM_xmlhttpRequest, never to the page, localStorage or a URL.
  const CONNECT_URL = 'http://127.0.0.1:3005';
  const CONNECT_KEY = 'ttt.hub.connect.v1';
  const connectAvailable = BASE_URL === 'http://127.0.0.1:8765' && typeof GM_xmlhttpRequest === 'function';
  const connectPersists = hasGM && !IS_PDA;
  const PULL_EVERY = 5 * 60 * 1000;
  let connectMemory = null, connectBusy = false, connectMessage = '', pushTimer = 0, lastPull = 0;
  const blankConnect = () => ({ optIn: false, token: '', playerId: 0, lastPlayer: 0, revision: 0, synced: '', server: {} });
  let pendingLink = null; // { token, playerId } waiting for the player to confirm an account change (memory only)
  const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  function readConnect() {
    const raw = connectPersists ? load(CONNECT_KEY, null) : connectMemory;
    const c = { ...blankConnect(), ...(plainObject(raw) ? raw : {}) };
    c.optIn = c.optIn === true;
    if (typeof c.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(c.token)) c.token = '';
    if (!positive(c.playerId)) c.playerId = 0;
    if (!positive(c.lastPlayer)) c.lastPlayer = 0;
    if (!Number.isSafeInteger(c.revision) || c.revision < 0) c.revision = 0;
    if (typeof c.synced !== 'string') c.synced = '';
    if (!plainObject(c.server)) c.server = {};
    return c;
  }
  function writeConnect(c) {
    if (connectPersists) save(CONNECT_KEY, c);
    else connectMemory = c;
  }
  const linked = () => connectAvailable && readConnect().optIn && Boolean(readConnect().token);
  const validDoc = data => plainObject(data) && Number.isSafeInteger(data.revision) && data.revision >= 0 && plainObject(data.preferences);

  function connectRequest(method, path, { body, token } = {}) {
    return new Promise((resolve, reject) => {
      const headers = { Accept: 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = 'Bearer ' + token;
      GM_xmlhttpRequest({
        method, url: CONNECT_URL + path, headers, timeout: 10000, anonymous: true, redirect: 'error',
        data: body === undefined ? undefined : JSON.stringify(body),
        onload: (response) => {
          let data = null;
          try { data = response.responseText ? JSON.parse(response.responseText) : null; } catch (_) { data = null; }
          resolve({ status: response.status, data });
        },
        onerror: () => reject(new Error('TTT Connect is not reachable. Your settings stay on this device.')),
        ontimeout: () => reject(new Error('TTT Connect timed out. Your settings stay on this device.')),
      });
    });
  }

  // TTT Connect's copy wins. Returns false when the server has no usable Hub settings yet.
  function adoptServer(doc) {
    const c = readConnect();
    const hub = preferences(doc.preferences.hub);
    c.revision = doc.revision;
    c.server = doc.preferences;
    if (hub) c.synced = JSON.stringify(hub);
    writeConnect(c); // before saving PREF, so other tabs see it as already synced
    if (hub && JSON.stringify(readPrefs()) !== c.synced) {
      save(PREF, hub);
      prefs = hub;
      scheduleScan();
    }
    return Boolean(hub);
  }

  // Forget the session but remember which player this Hub last synced, to guard account changes.
  const unlinkedState = c => ({ ...blankConnect(), lastPlayer: c.playerId || c.lastPlayer });
  function lostLink() {
    writeConnect(unlinkedState(readConnect()));
    connectMessage = 'TTT Connect no longer accepts this device. Choose Sync preferences to link again.';
  }

  async function connectPull(depth = 0) {
    const c = readConnect();
    if (!c.optIn || !c.token) return;
    lastPull = Date.now();
    const response = await connectRequest('GET', '/v1/preferences', { token: c.token });
    if (response.status === 401) { lostLink(); return; }
    if (response.status !== 200 || !validDoc(response.data)) throw new Error(`TTT Connect sent an unexpected reply (HTTP ${response.status}).`);
    if (!adoptServer(response.data) && depth < 2) await connectPush(depth + 1);
  }

  async function connectPush(depth = 0) {
    const c = readConnect();
    if (!c.optIn || !c.token) return;
    const hub = readPrefs();
    const body = { revision: c.revision, preferences: { ...c.server, hub } };
    const response = await connectRequest('PUT', '/v1/preferences', { token: c.token, body });
    if (response.status === 401) { lostLink(); return; }
    if (response.status === 409) {
      connectMessage = 'Changed on another device. Using the TTT Connect copy.';
      if (depth < 2) await connectPull(depth + 1);
      return;
    }
    if (response.status !== 200 || !validDoc(response.data)) throw new Error(`TTT Connect sent an unexpected reply (HTTP ${response.status}).`);
    const next = readConnect();
    next.revision = response.data.revision;
    next.server = response.data.preferences;
    next.synced = JSON.stringify(hub);
    writeConnect(next);
  }

  async function connectRun(task) {
    if (!connectAvailable || connectBusy) return;
    connectBusy = true;
    scheduleRender();
    try {
      await task();
    } catch (error) {
      connectMessage = error.message;
    } finally {
      connectBusy = false;
      scheduleRender();
    }
  }

  const TORN_KEY = /^[A-Za-z0-9]{16}$/;
  // Only short error codes from TTT Connect are shown; nothing else from the reply reaches the page.
  const safeCode = data => (typeof data?.error === 'string' && /^[a-z_]{1,48}$/.test(data.error) ? ` (${data.error})` : '');

  async function finishLink(token, playerId) {
    writeConnect({ ...blankConnect(), optIn: true, token, playerId, lastPlayer: playerId });
    pendingLink = null;
    connectMessage = '';
    await connectPull(); // TTT Connect's copy wins on linking; an empty account gets this device's settings
    if (!connectMessage) connectMessage = `Syncing with player ${playerId}.`;
  }

  // The one request that carries the API key. `apiKey` is a local value the caller has already cleared from the form.
  async function connectSync(apiKey) {
    if (!TORN_KEY.test(apiKey)) { connectMessage = 'A Torn API key is 16 letters and digits.'; return; }
    let response;
    try {
      response = await connectRequest('POST', '/v1/sync', { body: { apiKey, device: 'Hub' } });
    } finally {
      apiKey = '';
    }
    const token = response.data?.token, playerId = response.data?.playerId;
    if (response.status < 200 || response.status >= 300) throw new Error(`TTT Connect could not verify that key (HTTP ${response.status})${safeCode(response.data)}. Nothing was synced.`);
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || !positive(playerId)) throw new Error('TTT Connect sent an unexpected reply. Nothing was synced.');
    const last = readConnect().lastPlayer;
    if (last && last !== playerId) {
      pendingLink = { token, playerId }; // held in memory until the player confirms or cancels
      connectMessage = '';
      return;
    }
    await finishLink(token, playerId);
  }

  async function cancelLink() {
    const pending = pendingLink;
    pendingLink = null;
    connectMessage = 'Account change cancelled. Nothing was synced.';
    if (pending) try { await connectRequest('DELETE', '/v1/session', { token: pending.token }); } catch (_) { /* expires on its own */ }
  }

  async function connectUnlink(message) {
    const c = readConnect();
    writeConnect(unlinkedState(c));
    connectMessage = message;
    if (c.token) {
      try { await connectRequest('DELETE', '/v1/session', { token: c.token }); }
      catch (_) { connectMessage = message + ' TTT Connect was not reachable, so the session ends when it expires.'; }
    }
  }

  // Local Hub settings changed. A hidden tab leaves changes made elsewhere to the tab you look at.
  function connectChanged(fromElsewhere = false) {
    if (!linked() || (fromElsewhere && document.hidden)) return;
    if (JSON.stringify(readPrefs()) === readConnect().synced) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => connectRun(connectPush), 1500);
  }

  function connectWake() {
    if (!linked() || document.hidden) return;
    if (JSON.stringify(readPrefs()) !== readConnect().synced) connectChanged();
    else if (Date.now() - lastPull > 60000) connectRun(connectPull);
  }

  function connectStart() {
    if (!connectAvailable) return;
    onRemoteChange(CONNECT_KEY, scheduleRender);
    document.addEventListener('visibilitychange', connectWake);
    setInterval(() => { if (Date.now() - lastPull >= PULL_EVERY) connectWake(); }, 60000);
    connectWake();
  }

  function connectControls() {
    if (!connectAvailable) return [];
    const c = readConnect();
    const note = text => el('p', { class: 'small muted', text });
    const nodes = [el('h3', { text: 'TTT Connect · local development' })];
    if (pendingLink) {
      nodes.push(el('p', { class: 'small', role: 'alert', text: `That key belongs to player ${pendingLink.playerId}, but this Hub last synced player ${c.lastPlayer}. ` +
          `Switching replaces this device's Hub settings with player ${pendingLink.playerId}'s copy, or uploads them if that account has none.` }),
        el('button', { class: 'act primary', type: 'button', text: `Switch to player ${pendingLink.playerId}`, disabled: connectBusy,
          onclick: () => { const { token, playerId } = pendingLink; connectRun(() => finishLink(token, playerId)); } }),
        el('button', { class: 'act', type: 'button', text: 'Cancel', disabled: connectBusy, onclick: () => connectRun(cancelLink) }));
    } else if (!c.token) {
      nodes.push(note('Sync your reminders, highlights and price targets with TTT Connect running on this computer.'),
        el('p', { class: 'small', text: 'Choosing Sync preferences sends your Torn API key once, through TTT Connect on this computer, to Account Manager to verify your Torn account. ' +
          'The key is never saved by the Hub or on the server, and nothing is sent until you choose it.' }));
      const busy = connectBusy ? 'Verifying…' : 'Sync preferences';
      if (pdaAccess) {
        nodes.push(note('Uses the API key set in Torn PDA.'),
          el('button', { class: 'act primary', type: 'button', text: busy, disabled: connectBusy, onclick: () => connectRun(() => connectSync(pdaKey)) }));
      } else {
        const key = el('input', { type: 'password', placeholder: 'Torn API key', 'aria-label': 'Torn API key', maxlength: 16, minlength: 16,
          autocomplete: 'off', spellcheck: 'false', required: true });
        nodes.push(el('form', { class: 'target', onsubmit: (event) => {
          event.preventDefault();
          const value = key.value.trim();
          key.value = '';
          connectRun(() => connectSync(value));
        } }, key, el('button', { class: 'act primary', type: 'submit', text: busy, disabled: connectBusy })),
        note('The key is used for this one check and then forgotten.'));
      }
    } else {
      nodes.push(note(`Syncing with player ${c.playerId} · revision ${c.revision}. Prayer, shop and price-target settings sync.`),
        el('button', { class: 'act', type: 'button', text: connectBusy ? 'Syncing…' : 'Sync now', disabled: connectBusy,
          onclick: () => connectRun(() => (JSON.stringify(readPrefs()) !== readConnect().synced ? connectPush() : connectPull())) }),
        el('button', { class: 'act', type: 'button', text: 'Stop syncing', disabled: connectBusy,
          onclick: () => connectRun(() => connectUnlink('Sync stopped. Your settings stay on this device.')) }));
      if (!connectPersists) nodes.push(note('On Torn PDA sync lasts until this tab reloads.'));
    }
    if (connectMessage) nodes.push(el('p', { class: 'small', role: 'status', text: connectMessage }));
    return nodes;
  }

  function companionControls(check) {
    const note = text => el('p', { class: 'small muted', text });
    const nodes = [
      el('h3', { text: 'TTT Hub · Companion' }),
      el('a', { class: 'act primary', href: companionUrl, target: '_blank', rel: 'noopener', text: 'Open Hub dashboard ↗' }),
      note(priceStatus()),
      pdaAccess ? el('button', { class: 'act', type: 'button', text: 'Refresh shop prices', onclick: () => {
        if (Date.now() < retryAt) { priceMessage = 'Please wait a minute between price checks.'; scheduleRender(); return; }
        priceMessage = ''; refreshPrices(true); scheduleRender();
      } }) : null,
      !hasGM ? note('Settings on this device are local to Torn.') : null,
      check(prefs.prayer, 'Prayer reminder', prayer => updatePrefs({ prayer })),
      check(prefs.shops, 'City shop buy reminder', shops => updatePrefs({ shops })),
      check(prefs.npc, 'Highlight NPC and Export deals', npc => updatePrefs({ npc })),
      note('Green for Torn shops. Blue for the best overseas payout. Gains are per item before travel costs.'),
      el('h3', { text: 'Standard sale prices' }),
      note('Highlight lower unit prices in the Item Market and bazaars.')
    ];
    const field = (placeholder, max) => el('input', { type: 'text', placeholder, 'aria-label': placeholder,
      inputmode: 'numeric', maxlength: max, required: true });
    const id = field('Item ID', 16), price = field('Sale price $', 22);
    const error = el('div', { role: 'alert', class: 'small' });
    const form = el('form', { class: 'target', onsubmit: e => {
      e.preventDefault();
      const key = id.value.trim(), value = Number(price.value.replace(/[$, ]/g, ''));
      const targets = readPrefs().targets;
      if (!itemId(key) || !positive(value) || !/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(price.value.trim())) {
        error.textContent = 'Enter an item ID and a positive whole-dollar price.';
      } else if (!targets[key] && Object.keys(targets).length >= 200) {
        error.textContent = 'Remove a target first. The limit is 200.';
      } else updatePrefs({ targets: { ...targets, [key]: value } });
    } }, id, price, el('button', { class: 'act', type: 'submit', text: 'Save' }));
    nodes.push(form, error);
    for (const [key, value] of Object.entries(prefs.targets)) {
      const name = prices.get(Number(key))?.name || 'Item #' + key;
      nodes.push(el('div', { class: 'row' },
        el('div', { class: 'info' }, el('div', { class: 'name', text: name }), money(value)),
        el('button', { class: 'act', text: 'Edit', onclick: () => {
          id.value = key; price.value = value; price.focus(); price.select();
        } }),
        el('button', { class: 'act', text: 'Remove', onclick: () => {
          const targets = readPrefs().targets;
          delete targets[key];
          updatePrefs({ targets });
        } })));
    }
    return nodes;
  }

  function newerVersion(a, b) {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i += 1) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    return false;
  }
  function request(url) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method: 'GET', url, timeout: 15000, headers: { 'Cache-Control': 'no-cache' },
          onload: (response) => {
            if (response.status < 200 || response.status >= 300) { reject(new Error(`HTTP ${response.status}`)); return; }
            try { resolve(JSON.parse(response.responseText)); } catch (error) { reject(error); }
          },
          onerror: () => reject(new Error('Network error')),
          ontimeout: () => reject(new Error('Timed out')),
        });
        return;
      }
      fetch(url, { cache: 'no-store' }).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }).then(resolve, reject);
    });
  }

  // Script icons arrive from page events, so only plain SVG shapes are kept.
  function iconNode(icon, name) {
    if (typeof icon === 'string' && /^\s*<svg[\s>]/i.test(icon) && icon.length < 8000) {
      // Without xmlns the parser doesn't treat the markup as SVG.
      const markup = /^\s*<svg[^>]*\sxmlns=/i.test(icon) ? icon : icon.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
      const svg = doc.documentElement;
      if (svg && svg.nodeName.toLowerCase() === 'svg' && !doc.querySelector('parsererror')
        && !svg.querySelector('script, foreignObject, a, use, image, iframe, style, animate, set')) {
        for (const node of [svg, ...svg.querySelectorAll('*')]) {
          for (const attr of [...node.attributes]) {
            if (/^on/i.test(attr.name) || /href$/i.test(attr.name) || /javascript:|url\(/i.test(attr.value)) node.removeAttribute(attr.name);
          }
        }
        svg.setAttribute('aria-hidden', 'true');
        return document.importNode(svg, true);
      }
    }
    const text = typeof icon === 'string' && icon && !icon.includes('<') ? [...icon].slice(0, 2).join('') : cleanText(name, 2).toUpperCase();
    return el('span', { class: 'glyph', text });
  }

  // ---- Registered scripts ----
  const scripts = new Map();
  let hiddenHere = false;
  const ownButton = (id) => settings.ownButtons[id] === true;

  document.addEventListener('ttt-hub:register', (event) => {
    const data = parseDetail(event.detail);
    if (!data || !validId(data.id) || data.id === SELF_ID) return;
    const actions = (Array.isArray(data.actions) ? data.actions : [])
      .filter((action) => action && validId(action.id))
      .slice(0, 4)
      .map((action) => ({ id: action.id, label: cleanText(action.label || action.id, 30) }));
    scripts.set(data.id, {
      id: data.id,
      name: cleanText(data.name || data.id, 60),
      version: cleanText(data.version, 20),
      icon: data.icon,
      actions,
      badge: scripts.get(data.id)?.badge || 0,
    });
    send('ttt-hub:registered', { id: data.id, ownButton: ownButton(data.id) });
    scheduleRender();
  });
  document.addEventListener('ttt-hub:badge', (event) => {
    const data = parseDetail(event.detail);
    const script = data && scripts.get(data.id);
    if (!script) return;
    script.badge = clamp(Math.floor(Number(data.count) || 0), 0, 9999);
    scheduleRender();
  });
  document.addEventListener('ttt-hub:hide-here', () => { hiddenHere = true; scheduleRender(); });

  // At document-start the <html> element can still be missing.
  function announce() {
    document.documentElement.dataset.tttHub = String(PROTOCOL);
    send('ttt-hub:ready', { protocol: PROTOCOL, version: VERSION });
  }
  if (document.documentElement) announce();
  else {
    new MutationObserver((_records, observer) => {
      if (!document.documentElement) return;
      observer.disconnect();
      announce();
    }).observe(document, { childList: true });
  }

  // ---- Catalogue (scripts available to install) ----
  let catalogue = { state: 'loading', scripts: [] };
  function cleanCatalogue(data) {
    const list = Array.isArray(data?.scripts) ? data.scripts : [];
    return list.filter((item) => item && validId(item.id) && httpsUrl(item.install)).map((item) => ({
      id: item.id,
      name: cleanText(item.name || item.id, 60),
      description: cleanText(item.description, 200),
      version: cleanText(item.version, 20),
      tags: Array.isArray(item.tags) ? item.tags.filter((tag) => typeof tag === 'string').slice(0, 6) : [],
      install: httpsUrl(item.install),
    }));
  }
  async function refreshCatalogue(force = false) {
    const cached = load(CATALOGUE_CACHE_KEY, null);
    const fresh = cached && cached.base === BASE_URL && Date.now() - cached.t < CATALOGUE_REFRESH;
    if (cached?.base === BASE_URL) catalogue = { state: 'ready', scripts: cleanCatalogue(cached.data) };
    if (fresh && !force) { scheduleRender(); return; }
    try {
      const data = await request(`${BASE_URL}/catalogue.json`);
      save(CATALOGUE_CACHE_KEY, { t: Date.now(), base: BASE_URL, data });
      catalogue = { state: 'ready', scripts: cleanCatalogue(data) };
    } catch (error) {
      console.warn('[TTT Hub] Could not load the script catalogue.', error);
      if (catalogue.state !== 'ready') catalogue = { state: 'error', scripts: [] };
    }
    scheduleRender();
  }

  // ---- Notices from TTT services ----
  const LEVELS = ['info', 'warning', 'critical'];
  let notices = [];
  let noticeState = loadNoticeState();
  function loadNoticeState() {
    const raw = load(NOTICE_STATE_KEY, {}) || {};
    const map = (value) => (value && typeof value === 'object' ? { ...value } : {});
    return { read: map(raw.read), dismissed: map(raw.dismissed), alerted: map(raw.alerted) };
  }
  function cleanNotices(data) {
    const list = Array.isArray(data?.notices) ? data.notices : [];
    const now = Date.now();
    return list.filter((item) => item && typeof item.id === 'string' && item.id && item.title).map((item) => ({
      id: cleanText(item.id, 80),
      title: cleanText(item.title, 120),
      body: String(item.body ?? '').trim().slice(0, 1200),
      level: LEVELS.includes(item.level) ? item.level : 'info',
      posted: Date.parse(item.posted) || 0,
      expires: Date.parse(item.expires) || 0,
      url: httpsUrl(item.url),
    })).filter((item) => !item.expires || item.expires > now)
      .sort((a, b) => b.posted - a.posted);
  }
  const visibleNotices = () => notices.filter((notice) => !noticeState.dismissed[notice.id]);
  const unreadNotices = () => visibleNotices().filter((notice) => !noticeState.read[notice.id]);
  function saveNoticeState() {
    // Forget notices that have left the feed so the state doesn't grow forever.
    const live = new Set(notices.map((notice) => notice.id));
    for (const group of Object.values(noticeState)) for (const id of Object.keys(group)) if (!live.has(id)) delete group[id];
    save(NOTICE_STATE_KEY, noticeState);
  }
  function markRead(ids) {
    let changed = false;
    for (const id of ids) if (!noticeState.read[id]) { noticeState.read[id] = Date.now(); changed = true; }
    if (changed) { saveNoticeState(); scheduleRender(); }
  }
  function alertNewNotices() {
    const fresh = unreadNotices().filter((notice) => !noticeState.alerted[notice.id]);
    if (!fresh.length) return;
    for (const notice of fresh) noticeState.alerted[notice.id] = Date.now();
    saveNoticeState();
    pulse = true;
    if (!settings.desktopAlerts || typeof GM_notification !== 'function') return;
    const title = fresh.length === 1 ? `TTT: ${fresh[0].title}` : `TTT: ${fresh.length} new notices`;
    const text = fresh.length === 1 ? (fresh[0].body || 'Open TTT Hub to read it.') : fresh.map((notice) => notice.title).join('\n');
    GM_notification({ title, text, silent: false, onclick: () => { window.focus(); openPanel('notices'); } });
  }
  async function refreshNotices(force = false) {
    const cached = load(NOTICE_CACHE_KEY, null);
    if (cached?.base === BASE_URL) notices = cleanNotices(cached.data);
    // One tab fetches for all of them: the others pick up the shared cache.
    if (!force && cached?.base === BASE_URL && Date.now() - cached.t < NOTICE_REFRESH) {
      alertNewNotices();
      scheduleRender();
      return;
    }
    try {
      const data = await request(`${BASE_URL}/notices.json`);
      save(NOTICE_CACHE_KEY, { t: Date.now(), base: BASE_URL, data });
      notices = cleanNotices(data);
      saveNoticeState();
    } catch (error) {
      console.warn('[TTT Hub] Could not load notices.', error);
    }
    alertNewNotices();
    scheduleRender();
  }

  // ---- UI ----
  let host = null;
  let hub = null; // the themed wrapper inside the shadow root
  let root = null;
  let button = null;
  let panel = null;
  let panelTab = null; // null when closed, else 'notices' | 'settings'
  let freshNotices = new Set(); // unread when Notices was opened; still marked as new while it stays open
  let scriptsOpen = false; // the collapsed TTT scripts section in Settings
  let pulse = false;
  let lastBadge = 0;
  let renderQueued = false;

  // Theme colours live on .hub inside the shadow root, so they never reach Torn's own page.
  // Clause is the original look and the default; its values are the ones the hub always had.
  const STYLES = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .hub {
      --bg: #080b10; --surface: #11161e; --raised: #1d2530; --line: #29323e; --line-strong: #344151;
      --text: #f4f7fb; --muted: #a8b5c3; --faint: #748292; --footer-link: #a9b6c4; --tag-text: #b7c9dc;
      --accent: #ff6d71; --accent-hover: #ff8b8e; --on-accent: #1b0a0c; --link: #98ccff; --focus: #98ccff;
      --info: #98ccff; --warning: #ffd487; --critical: #ff3b3b; --on-critical: #fff;
      --beta-bg: #392912; --beta-line: #795b2b; --beta-text: #ffd487;
      --pulse: rgba(255,109,113,.7); --pulse-end: rgba(255,109,113,0); --shadow: rgba(0,0,0,.55);
      position: fixed; inset: 0 auto auto 0; z-index: 2147480001; font: 13px/1.45 Inter, system-ui, sans-serif; color: var(--text);
    }
    .hub[data-theme="ttt"] {
      --bg: #101118; --surface: #191a26; --raised: #25263a; --line: #2f3047; --line-strong: #4a4b6e;
      --text: #f3ecfd; --muted: #bdb1d1; --faint: #a397b9; --footer-link: #dbc2f7; --tag-text: #d2c3e8;
      --accent: #941cf1; --accent-hover: #a63ff5; --on-accent: #fff; --link: #dbc2f7; --focus: #dbc2f7;
      --info: #b98af5; --warning: #f5c96b; --critical: #ff5d73; --on-critical: #101118;
      --beta-bg: #3a2b12; --beta-line: #8a6a2e; --beta-text: #f5c96b;
      --pulse: rgba(148,28,241,.75); --pulse-end: rgba(148,28,241,0); --shadow: rgba(0,0,0,.6);
    }
    .hub[data-theme="light"] {
      --bg: #ffffff; --surface: #f5f2fa; --raised: #ebe5f5; --line: #d9d0e8; --line-strong: #a89cc0;
      --text: #16131f; --muted: #514963; --faint: #5f5772; --footer-link: #3a3250; --tag-text: #3a3250;
      --accent: #7b14c9; --accent-hover: #6610aa; --on-accent: #fff; --link: #5a0fa0; --focus: #7b14c9;
      --info: #5a0fa0; --warning: #a35f00; --critical: #b4232c; --on-critical: #fff;
      --beta-bg: #fff1d6; --beta-line: #c98f2a; --beta-text: #5c3b00;
      --pulse: rgba(123,20,201,.6); --pulse-end: rgba(123,20,201,0); --shadow: rgba(22,19,31,.25);
    }
    .btn {
      position: fixed; width: ${BUTTON}px; height: ${BUTTON}px; padding: 5px 0 4px; display: grid; place-items: center; align-content: center; gap: 3px;
      border: 1px solid var(--line-strong); border-radius: 12px; background: #101118; color: #dbc2f7; cursor: pointer;
      box-shadow: 0 8px 22px rgba(0,0,0,.45); touch-action: none; user-select: none; -webkit-user-select: none;
      transition: transform .12s ease, border-color .12s ease;
    }
    .btn:hover { border-color: var(--accent); }
    .btn:focus-visible, button:focus-visible, a:focus-visible, input:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
    .btn.left { border-radius: 0 12px 12px 0; border-left: 0; }
    .btn.right { border-radius: 12px 0 0 12px; border-right: 0; }
    .btn.dragging { cursor: grabbing; transform: scale(1.06); transition: none; }
    .btn .ttt-mark { width: 36px; height: auto; pointer-events: none; }
    .btn .word { font: 800 8px/1 Inter, system-ui, sans-serif; letter-spacing: .2em; margin-right: -.2em; pointer-events: none; }
    .btn .count {
      position: absolute; top: -6px; right: -6px; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 999px;
      display: grid; place-items: center; background: var(--accent); color: var(--on-accent); font-size: 11px; font-weight: 800;
      box-shadow: 0 0 0 2px #101118;
    }
    .btn.right .count { right: auto; left: -6px; }
    .btn .count.critical { background: var(--critical); color: var(--on-critical); }
    .btn.pulse { animation: pulse 1s ease-out 3; }
    @keyframes pulse { 0% { box-shadow: 0 0 0 0 var(--pulse); } 100% { box-shadow: 0 0 0 14px var(--pulse-end); } }

    .panel {
      position: fixed; width: 340px; max-height: 520px; display: flex; flex-direction: column; overflow: hidden;
      border: 1px solid var(--line); border-radius: 14px; background: var(--bg); box-shadow: 0 16px 40px var(--shadow);
    }
    .brand { display: flex; align-items: center; gap: 10px; padding: 8px 10px; background: #101118; border-bottom: 1px solid var(--line); }
    .lockup { display: grid; justify-items: center; gap: 5px; color: #dbc2f7; }
    .lockup .ttt-mark { width: 58px; height: auto; }
    .lockup .word { font: 800 9px/1 Inter, system-ui, sans-serif; letter-spacing: .24em; margin-right: -.24em; white-space: nowrap; }
    .brand .tagline { flex: 1; min-width: 0; color: #bdb1d1; font-size: 11px; text-align: right; }
    .tabs { display: flex; gap: 2px; padding: 6px; border-bottom: 1px solid var(--line); background: var(--surface); }
    .tab {
      flex: 1; min-height: 34px; border: 0; border-radius: 8px; background: none; color: var(--muted);
      font: inherit; font-weight: 650; cursor: pointer;
    }
    .tab[aria-selected="true"] { background: var(--raised); color: var(--text); }
    .tab .n { display: inline-block; min-width: 18px; margin-left: 4px; padding: 0 5px; border-radius: 999px; background: var(--accent); color: var(--on-accent); font-size: 11px; }
    .body { overflow-y: auto; padding: 10px 12px 12px; }
    h3 { margin: 12px 0 6px; color: var(--muted); font-size: 11px; font-weight: 750; letter-spacing: .06em; text-transform: uppercase; }
    h3:first-child { margin-top: 2px; }
    .muted { color: var(--muted); }
    .small { font-size: 12px; }
    p { margin: 4px 0; }
    a { color: var(--link); text-underline-offset: .2em; }
    .row { display: flex; align-items: center; gap: 10px; padding: 8px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
    .row + .row { margin-top: 6px; }
    .icon { flex: 0 0 32px; width: 32px; height: 32px; display: grid; place-items: center; border-radius: 8px; background: var(--raised); color: var(--text); }
    .icon svg { width: 20px; height: 20px; fill: currentColor; }
    .icon.brand-tile { background: #101118; }
    .icon.brand-tile .ttt-mark { width: 26px; height: auto; }
    .glyph { font-size: 14px; font-weight: 800; }
    .info { flex: 1; min-width: 0; }
    .name { font-weight: 700; overflow-wrap: anywhere; }
    .meta { color: var(--muted); font-size: 11px; }
    .desc { color: var(--muted); font-size: 12px; }
    .actions { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
    .row.connected { flex-wrap: wrap; }
    .row.connected .actions { flex-basis: 100%; justify-content: flex-start; padding-left: 42px; }
    .act {
      min-height: 30px; padding: 0 10px; display: inline-flex; align-items: center; border: 1px solid var(--line-strong); border-radius: 8px;
      background: var(--raised); color: var(--text); font: inherit; font-size: 12px; font-weight: 650; text-decoration: none; cursor: pointer; white-space: nowrap;
    }
    .act:hover { border-color: var(--link); }
    .act.primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
    .act.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
    .badge { display: inline-block; min-width: 18px; padding: 0 5px; border-radius: 999px; background: var(--accent); color: var(--on-accent); font-size: 11px; font-weight: 800; text-align: center; }
    .tag { display: inline-block; margin: 3px 3px 0 0; padding: 0 6px; border: 1px solid var(--line-strong); border-radius: 999px; color: var(--tag-text); font-size: 10px; }
    .tag.beta { border-color: var(--beta-line); background: var(--beta-bg); color: var(--beta-text); font-weight: 750; }
    .notice { padding: 10px; border: 1px solid var(--line); border-left: 4px solid var(--info); border-radius: 10px; background: var(--surface); }
    .notice + .notice { margin-top: 6px; }
    .notice .new { padding: 0 6px; border-radius: 999px; background: var(--accent); color: var(--on-accent); font-size: 10px; font-weight: 800; text-transform: uppercase; }
    .section { margin-top: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
    .section > summary { display: flex; align-items: center; gap: 6px; padding: 9px 10px; cursor: pointer; font-weight: 700; list-style: none; }
    .section > summary::-webkit-details-marker { display: none; }
    .section > summary::before { content: '▸'; color: var(--muted); }
    .section[open] > summary::before { content: '▾'; }
    .section > summary .meta { flex: 1; font-weight: 400; }
    .section-body { padding: 0 10px 10px; }
    .notice.warning { border-left-color: var(--warning); }
    .notice.critical { border-left-color: var(--critical); }
    .notice.read { opacity: .7; }
    /* The new themes keep read notices at full contrast; Clause keeps its original fade. */
    .hub:not([data-theme="clause"]) .notice.read { opacity: 1; border-left-style: dashed; }
    .notice .head { display: flex; align-items: baseline; gap: 8px; }
    .notice .title { flex: 1; font-weight: 750; }
    .notice .level { font-size: 10px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; }
    .notice.warning .level { color: var(--warning); }
    .notice.critical .level { color: var(--critical); }
    .notice .text { white-space: pre-line; margin-top: 4px; }
    .x { border: 0; background: none; color: var(--muted); font: inherit; font-size: 16px; line-height: 1; cursor: pointer; padding: 2px 4px; }
    .x:hover { color: var(--text); }
    .target { display:grid; grid-template-columns: 1fr 1.4fr auto; gap:5px; margin-bottom:8px; }
    .target input { min-width:0; font:inherit; background:var(--surface); color:var(--text); border:1px solid var(--line-strong); border-radius:8px; padding:6px; }
    .choice { display: flex; align-items: center; gap: 8px; min-height: 32px; cursor: pointer; }
    .choice input { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); }
    .swatch { width: 18px; height: 18px; border-radius: 5px; border: 1px solid var(--line-strong); flex: 0 0 auto; }
    .footer { margin-top: 14px; color: var(--faint); font-size: .76rem; line-height: 1.5; }
    .footer a { color: var(--footer-link); font-weight: 700; }
  `;

  function buildUI() {
    if (host?.isConnected) return;
    if (!document.body) return;
    host = el('div', { id: 'ttt-hub-host' });
    root = host.attachShadow({ mode: 'closed' });
    const style = el('style', { text: STYLES });
    button = el('button', { class: 'btn', type: 'button', 'aria-haspopup': 'dialog' });
    button.innerHTML = TTT_MARK;
    button.append(el('span', { class: 'word', 'aria-hidden': 'true', text: 'HUB' }));
    panel = el('div', { class: 'panel', role: 'dialog', 'aria-label': 'TTT Hub', hidden: true });
    hub = el('div', { class: 'hub' }, button, panel);
    root.append(style, hub);
    document.body.append(host);
    wireButton();
    render();
  }

  // Dragging moves the button; a press without movement opens the panel. In edge mode the button
  // snaps to the nearer side when released.
  function wireButton() {
    let start = null;
    let dragged = false;
    let suppressClick = false;
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const rect = button.getBoundingClientRect();
      start = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, id: event.pointerId };
      dragged = false;
      // Capture now so a quick drag that leaves the button still moves it.
      try { button.setPointerCapture(event.pointerId); } catch (_) { /* pointer already gone */ }
    });
    button.addEventListener('pointermove', (event) => {
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x, dy = event.clientY - start.y;
      if (!dragged && Math.hypot(dx, dy) < 6) return;
      if (!dragged) {
        dragged = true;
        button.classList.add('dragging');
        closePanel();
      }
      const { width, height } = viewport();
      button.style.left = `${clamp(start.left + dx, 0, width - BUTTON)}px`;
      button.style.top = `${clamp(start.top + dy, 0, height - BUTTON)}px`;
    });
    const finish = (event) => {
      if (!start || event.pointerId !== start.id) return;
      start = null;
      if (!dragged) return;
      dragged = false;
      // The click that ends a drag comes straight after this; ignore only that one.
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      button.classList.remove('dragging');
      const rect = button.getBoundingClientRect();
      const { width, height } = viewport();
      const cx = (rect.left + BUTTON / 2) / width, cy = (rect.top + BUTTON / 2) / height;
      if (settings.dock === 'float') { settings.floatX = clamp(cx, 0, 1); settings.floatY = clamp(cy, 0, 1); } else {
        settings.dock = cx < 0.5 ? 'left' : 'right';
        settings.edgeY = clamp(cy, 0, 1);
      }
      saveSettings();
      render();
    };
    button.addEventListener('pointerup', finish);
    button.addEventListener('pointercancel', finish);
    button.addEventListener('click', (event) => {
      if (suppressClick) { suppressClick = false; event.preventDefault(); return; }
      if (panelTab) closePanel(); else openPanel('notices');
    });
  }

  function viewport() {
    return { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight };
  }

  function placeButton() {
    const { width, height } = viewport();
    let left, top;
    if (settings.dock === 'float') {
      left = settings.floatX * width - BUTTON / 2;
      top = settings.floatY * height - BUTTON / 2;
    } else {
      left = settings.dock === 'left' ? 0 : width - BUTTON;
      top = settings.edgeY * height - BUTTON / 2;
    }
    left = clamp(left, settings.dock === 'float' ? MARGIN : 0, width - BUTTON - (settings.dock === 'float' ? MARGIN : 0));
    top = clamp(top, MARGIN, height - BUTTON - MARGIN);
    button.style.left = `${left}px`;
    button.style.top = `${top}px`;
    button.classList.toggle('left', settings.dock === 'left');
    button.classList.toggle('right', settings.dock === 'right');
    return { left, top, width, height };
  }

  // The panel opens beside the button, towards the middle of the window. On narrow screens it
  // spans the width and sits above or below the button.
  function placePanel(spot) {
    if (panel.hidden) return;
    const { left, top, width, height } = spot;
    const panelWidth = Math.min(340, width - MARGIN * 2);
    panel.style.width = `${panelWidth}px`;
    panel.style.maxHeight = `${Math.min(520, height - MARGIN * 2)}px`;
    const panelHeight = panel.getBoundingClientRect().height;
    let x, y;
    if (width - BUTTON - MARGIN * 3 >= panelWidth) {
      x = left + BUTTON / 2 < width / 2 ? left + BUTTON + MARGIN : left - panelWidth - MARGIN;
      y = top + BUTTON / 2 - panelHeight / 2;
    } else {
      x = MARGIN;
      y = top + BUTTON + MARGIN + panelHeight <= height - MARGIN ? top + BUTTON + MARGIN : top - panelHeight - MARGIN;
    }
    panel.style.left = `${clamp(x, MARGIN, width - panelWidth - MARGIN)}px`;
    panel.style.top = `${clamp(y, MARGIN, height - panelHeight - MARGIN)}px`;
  }

  function openPanel(tab) {
    if (tab === 'notices' && panelTab !== 'notices') freshNotices = new Set(unreadNotices().map((notice) => notice.id));
    panelTab = tab;
    render();
    panel.querySelector('[aria-selected="true"]')?.focus();
  }
  function closePanel() {
    if (!panelTab) return;
    panelTab = null;
    render();
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  function render() {
    if (!button) return;
    host.style.display = hiddenHere ? 'none' : '';
    if (hiddenHere) return;

    // Notices on screen count as read, so mark them before counting.
    if (panelTab === 'notices') {
      const seen = unreadNotices().map((notice) => notice.id);
      for (const id of seen) freshNotices.add(id);
      markRead(seen);
    }
    const unread = unreadNotices();
    const total = unread.length + scriptBadgeTotal() + reminders().length;
    hub.dataset.theme = settings.theme;
    button.querySelector('.count')?.remove();
    if (total) {
      const critical = unread.some((notice) => notice.level === 'critical');
      button.append(el('span', { class: `count${critical ? ' critical' : ''}`, 'aria-hidden': 'true', text: total > 99 ? '99+' : String(total) }));
    }
    button.setAttribute('aria-label', `TTT Hub${total ? `, ${total} new` : ''}`);
    button.setAttribute('aria-expanded', String(Boolean(panelTab)));
    button.title = 'TTT Hub (drag to move)';
    if (pulse || total > lastBadge) {
      button.classList.remove('pulse');
      void button.offsetWidth; // restart the animation
      button.classList.add('pulse');
    }
    pulse = false;
    lastBadge = total;

    const spot = placeButton();
    panel.hidden = !panelTab;
    if (panelTab) {
      panel.replaceChildren(renderBrand(), renderTabs(), el('div', { class: 'body' }, ...renderBody()));
      placePanel(spot);
    }
  }

  // The TTT symbol with the surface name in capitals beneath it, as in the reference logo.
  function lockup(word) {
    const node = el('div', { class: 'lockup', role: 'img', 'aria-label': word });
    node.innerHTML = TTT_MARK;
    node.append(el('span', { class: 'word', 'aria-hidden': 'true', text: word.toUpperCase() }));
    return node;
  }

  function renderBrand() {
    return el('div', { class: 'brand' }, lockup('TTT Hub'), el('span', { class: 'tagline', text: 'That Torn Tool' }));
  }

  const scriptBadgeTotal = () => [...scripts.values()].reduce((sum, script) => sum + script.badge, 0);
  const shortCount = (n) => (n > 99 ? '99+' : String(n));

  // Notices counts unread notices and open reminders; Settings counts badges from connected scripts.
  function renderTabs() {
    const tab = (id, label, count, what) => el('button', {
      class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(panelTab === id),
      'aria-label': count ? `${label}, ${count} ${what}` : null,
      onclick: () => openPanel(id),
    }, label, count ? el('span', { class: 'n', 'aria-hidden': 'true', text: shortCount(count) }) : null);
    return el('div', { class: 'tabs', role: 'tablist' },
      tab('notices', 'Notices', unreadNotices().length + reminders().length, 'new'),
      tab('settings', 'Settings', scriptBadgeTotal(), 'from scripts'));
  }

  function renderBody() {
    return panelTab === 'settings' ? renderSettings() : renderNotices();
  }

  function tagNodes(tags) {
    const labels = { tampermonkey: 'Tampermonkey', pda: 'Torn PDA', beta: 'Beta' };
    return tags.filter((tag) => labels[tag]).map((tag) => el('span', { class: `tag ${tag}`, text: labels[tag] }));
  }

  // Top of Notices: reminders, the dashboard shortcut and a Hub update, above the notices themselves.
  function noticeHeader() {
    const nodes = reminderRows();
    nodes.push(el('div', { class: 'row' },
      (() => { const icon = el('div', { class: 'icon brand-tile' }); icon.innerHTML = TTT_MARK; return icon; })(),
      el('div', { class: 'info' }, el('div', { class: 'name', text: 'That Torn Tool' }), el('div', { class: 'desc', text: 'The TTT web dashboard' })),
      el('div', { class: 'actions' }, el('a', { class: 'act', href: DASHBOARD_URL, target: '_blank', rel: 'noopener', text: 'Open' }))));
    const hubRelease = catalogue.scripts.find((item) => item.id === SELF_ID);
    if (hubRelease && newerVersion(hubRelease.version, VERSION)) {
      nodes.push(el('div', { class: 'row' },
        el('div', { class: 'info' }, el('div', { class: 'name', text: `TTT Hub ${hubRelease.version} is out` }), el('div', { class: 'meta', text: `You have ${VERSION}` })),
        el('div', { class: 'actions' }, el('a', { class: 'act primary', href: hubRelease.install, target: '_blank', rel: 'noopener', text: 'Update' }))));
    }
    return nodes;
  }

  // Script management and the catalogue, inside a section of Settings that starts collapsed.
  function scriptsSection(check) {
    const byId = new Map(catalogue.scripts.map((item) => [item.id, item]));
    const installed = [...scripts.values()].sort((a, b) => a.name.localeCompare(b.name));
    const more = catalogue.scripts.filter((item) => item.id !== SELF_ID && !scripts.has(item.id));
    const updates = installed.filter((script) => byId.get(script.id) && script.version && newerVersion(byId.get(script.id).version, script.version)).length;
    const badges = scriptBadgeTotal();
    const nodes = [];

    nodes.push(el('h3', { text: 'Your TTT scripts' }));
    if (!installed.length) {
      nodes.push(el('p', { class: 'muted small', text: 'None connected on this page yet. TTT scripts that work with the hub appear here once installed.' }));
    }
    for (const script of installed) {
      const release = byId.get(script.id);
      const update = release && script.version && newerVersion(release.version, script.version);
      nodes.push(el('div', { class: 'row connected' },
        el('div', { class: 'icon' }, iconNode(script.icon, script.name)),
        el('div', { class: 'info' },
          el('div', { class: 'name' }, script.name, script.badge ? ' ' : null, script.badge ? el('span', { class: 'badge', text: script.badge > 99 ? '99+' : String(script.badge) }) : null),
          el('div', { class: 'meta', text: update ? `v${script.version} · v${release.version} available` : (script.version ? `v${script.version}` : '') })),
        el('div', { class: 'actions' },
          update ? el('a', { class: 'act primary', href: release.install, target: '_blank', rel: 'noopener', text: 'Update' }) : null,
          script.actions.map((action) => el('button', {
            class: 'act', type: 'button', text: action.label,
            onclick: () => { closePanel(); send('ttt-hub:action', { id: script.id, action: action.id }); },
          })))));
    }

    nodes.push(el('h3', { text: 'More TTT scripts' }));
    if (catalogue.state === 'loading') nodes.push(el('p', { class: 'muted small', text: 'Loading…' }));
    else if (catalogue.state === 'error') {
      nodes.push(el('p', { class: 'muted small' }, 'Could not load the script list. ',
        el('a', { href: `${BASE_URL}/`, target: '_blank', rel: 'noopener', text: 'Open the TTT Scripts page' })));
    } else if (!more.length) nodes.push(el('p', { class: 'muted small', text: 'You have every TTT script.' }));
    for (const item of more) {
      const blocked = IS_PDA && !item.tags.includes('pda');
      nodes.push(el('div', { class: 'row' },
        el('div', { class: 'info' },
          el('div', { class: 'name', text: item.name }),
          el('div', { class: 'desc', text: item.description }),
          el('div', {}, el('span', { class: 'meta', text: `v${item.version} ` }), tagNodes(item.tags))),
        el('div', { class: 'actions' }, blocked
          ? el('span', { class: 'meta', text: 'Not for Torn PDA' })
          : el('a', { class: 'act primary', href: item.install, target: '_blank', rel: 'noopener', text: 'Install' }))));
    }
    if (catalogue.state === 'ready') {
      nodes.push(el('p', { class: 'muted small' }, 'Install opens your script manager to confirm. Scripts installed before they supported the hub show under More until they update.'));
    }
    if (installed.length) {
      nodes.push(el('h3', { text: 'Script buttons' }),
        el('p', { class: 'muted small', text: 'Connected scripts move their buttons into the hub. Tick one to keep its own button too.' }));
      for (const script of installed) {
        nodes.push(check(ownButton(script.id), script.name, (value) => {
          if (value) settings.ownButtons[script.id] = true; else delete settings.ownButtons[script.id];
          saveSettings();
          send('ttt-hub:registered', { id: script.id, ownButton: value });
        }));
      }
    }
    const extra = [badges ? `${shortCount(badges)} new` : '', updates ? `${updates} update${updates > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ');
    const section = el('details', { class: 'section', open: scriptsOpen, ontoggle: () => { scriptsOpen = section.open; } },
      el('summary', {}, 'TTT scripts', el('span', { class: 'meta', text: ` ${installed.length} connected` }),
        extra ? el('span', { class: 'badge', text: extra }) : null),
      el('div', { class: 'section-body' }, ...nodes));
    return [section];
  }

  function renderNotices() {
    const list = visibleNotices();
    const nodes = noticeHeader();
    nodes.push(el('h3', { text: 'Notices' }));
    if (!list.length) nodes.push(el('p', { class: 'muted', text: 'No notices from TTT right now.' }));
    for (const notice of list) {
      const date = notice.posted ? new Date(notice.posted).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
      const fresh = freshNotices.has(notice.id) || !noticeState.read[notice.id];
      nodes.push(el('div', { class: `notice ${notice.level}${fresh ? '' : ' read'}` },
        el('div', { class: 'head' },
          el('span', { class: 'title', text: notice.title }),
          fresh ? el('span', { class: 'new', text: 'New' }) : null,
          notice.level !== 'info' ? el('span', { class: 'level', text: notice.level === 'critical' ? 'Urgent' : 'Warning' }) : null,
          el('span', { class: 'meta', text: date }),
          el('button', {
            class: 'x', type: 'button', 'aria-label': `Dismiss ${notice.title}`, title: 'Dismiss', text: '×',
            onclick: () => { noticeState.dismissed[notice.id] = Date.now(); saveNoticeState(); render(); },
          })),
        notice.body ? el('div', { class: 'text', text: notice.body }) : null,
        notice.url ? el('p', {}, el('a', { href: notice.url, target: '_blank', rel: 'noopener', text: 'More details' })) : null));
    }
    nodes.push(footer());
    return nodes;
  }

  function renderSettings() {
    // The panel is rebuilt on every change, so put focus back on the option just chosen.
    const refocus = (name) => panel.querySelector(`input[name="${name}"]:checked`)?.focus();
    const radio = (value, label) => el('label', { class: 'choice' },
      el('input', {
        type: 'radio', name: 'dock', value, checked: settings.dock === value,
        onchange: () => {
          if (settings.dock !== 'float' && value === 'float') { settings.floatX = settings.dock === 'left' ? 0.06 : 0.94; settings.floatY = settings.edgeY; }
          if (settings.dock === 'float' && value !== 'float') settings.edgeY = settings.floatY;
          settings.dock = value;
          saveSettings();
          render();
          refocus('dock');
        },
      }), label);
    const swatches = { clause: ['#080b10', '#ff6d71'], ttt: ['#101118', '#941cf1'], light: ['#ffffff', '#7b14c9'] };
    const themeChoice = (value) => el('label', { class: 'choice' },
      el('input', {
        type: 'radio', name: 'theme', value, checked: settings.theme === value,
        onchange: () => { settings.theme = value; saveSettings(); render(); refocus('theme'); },
      }),
      el('span', { class: 'swatch', 'aria-hidden': 'true', style: `background: linear-gradient(135deg, ${swatches[value][0]} 50%, ${swatches[value][1]} 50%)` }),
      value === DEFAULT_THEME ? `${THEMES[value]} (default)` : THEMES[value]);
    const check = (checked, label, onchange) => el('label', { class: 'choice' },
      el('input', { type: 'checkbox', checked, onchange: (event) => onchange(event.target.checked) }), label);

    const nodes = [
      ...companionControls(check),
      ...connectControls(),
      el('h3', { text: 'Theme' }),
      ...Object.keys(THEMES).map(themeChoice),
      el('h3', { text: 'Button position' }),
      radio('right', 'Right edge'),
      radio('left', 'Left edge'),
      radio('float', 'Floating'),
      el('p', { class: 'muted small', text: 'Drag the button to move it. On an edge it snaps to the nearer side.' }),
      el('button', {
        class: 'act', type: 'button', text: 'Reset position',
        onclick: () => { Object.assign(settings, { dock: DEFAULTS.dock, edgeY: DEFAULTS.edgeY, floatX: DEFAULTS.floatX, floatY: DEFAULTS.floatY }); saveSettings(); render(); },
      }),
    ];
    if (typeof GM_notification === 'function') {
      nodes.push(el('h3', { text: 'Notices' }), check(settings.desktopAlerts, 'Desktop alert for new TTT notices', (value) => { settings.desktopAlerts = value; saveSettings(); }));
    }
    nodes.push(...scriptsSection(check));
    nodes.push(el('p', { class: 'meta', text: `TTT Hub v${VERSION}` }), footer());
    return nodes;
  }

  function footer() {
    return el('div', { class: 'footer' }, 'Enjoying it? ', el('a', { href: DONATE_URL, target: '_blank', rel: 'noopener', text: 'Donate Xanax' }), ' 💊');
  }

  // ---- Start ----
  function start() {
    startCompanion();
    buildUI();
    // Torn sometimes rebuilds the page body; put the button back if it goes.
    setInterval(buildUI, 3000);
    window.addEventListener('resize', scheduleRender);
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && panelTab) { closePanel(); button.focus(); } });
    document.addEventListener('pointerdown', (event) => { if (panelTab && !event.composedPath().includes(host)) closePanel(); }, true);
    onRemoteChange(SETTINGS_KEY, () => {
      settings = loadSettings();
      for (const id of scripts.keys()) send('ttt-hub:registered', { id, ownButton: ownButton(id) });
      scheduleRender();
    });
    onRemoteChange(NOTICE_STATE_KEY, () => { noticeState = loadNoticeState(); scheduleRender(); });
    onRemoteChange(NOTICE_CACHE_KEY, () => refreshNotices());
    refreshCatalogue();
    refreshNotices();
    connectStart();
    setInterval(() => refreshNotices(), NOTICE_REFRESH);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshNotices(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
