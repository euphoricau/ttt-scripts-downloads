// ==UserScript==
// @name         TTT - Bazaar Saved-Price Filler
// @namespace    local.torn.bazaar-saved-price
// @version      1.1.5
// @description  Fills only already-priced Bazaar Add rows, with optional market-value adjustments.
// @author       John
// @license      MIT
// @match        https://www.torn.com/bazaar.php*
// @match        https://torn.com/bazaar.php*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-bazaar-saved-price.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-bazaar-saved-price.user.js
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// ==/UserScript==

(function () {
  'use strict';

  if (window.top !== window.self || window.__tornBazaarSavedPriceFiller) return;
  window.__tornBazaarSavedPriceFiller = true;

  const VERSION = '1.1.5';
  const IDS = {
    panel: 'tbspf-panel',
    status: 'tbspf-status',
    toggle: 'tbspf-toggle',
    fill: 'tbspf-fill',
    style: 'tbspf-style',
  };
  const AUTO_KEY = 'tbspf_auto_fill_v1';
  const ADJUSTMENT_KEY = 'tbspf_market_adjustment_v1';
  // Theme: Clause (the original look) unless the player picked another one.
  const THEME_KEY = 'tbspf_theme_v1';
  const THEMES = { clause: 'Clause (default)', ttt: 'TTT', light: 'Light' };
  // TTT symbol, traced from branding/ttt-logo-reference.webp (README-branding.md).
  const TTT_MARK = '<svg viewBox="0 0 1080 550" aria-hidden="true" focusable="false"><path fill="#DBC2F7" d="M0 0H446V142H296V549H149V142H0ZM635 0H1080V142H931V549H784V142H635Z"/><path fill="#941CF1" fill-rule="evenodd" d="M448 0H633V398H782V549H299V398H448ZM467 19V417H318V530H763V417H614V19Z"/></svg>';

  function readTheme() {
    try {
      const value = GM_getValue(THEME_KEY, 'clause');
      return Object.prototype.hasOwnProperty.call(THEMES, value) ? value : 'clause';
    } catch (_) { return 'clause'; }
  }
  const MARKET_VALUE_SELECTOR = '[title="Market value" i], [aria-label="Market value" i], .rrp, [class*="rrp___"]';
  const ITEM_IMAGE_SELECTOR = 'img[src*="/items/"], img[src*="items/"]';
  const ROW_SELECTOR = [
    'ul.items-cont li.clearfix:not(.disabled)',
    'div[class*="itemsContainner___"] div[class*="item___"]',
    'div[class*="rowItems___"] div[class*="item___"]',
    'li[data-item]',
    '[class*="itemCard"]',
    '[class*="bazaarItem"]',
  ].join(', ');

  const state = {
    auto: readAutoSetting(),
    adjustment: readAdjustment(),
    filledRows: new WeakMap(),
    scanTimer: 0,
    panel: null,
    status: null,
    toggle: null,
    observer: null,
  };

  function readAutoSetting() {
    try { return GM_getValue(AUTO_KEY, true) !== false; } catch (_) { return true; }
  }

  function saveAutoSetting() {
    try { GM_setValue(AUTO_KEY, state.auto); } catch (_) { /* Storage can be unavailable. */ }
  }

  function readAdjustment() {
    try {
      const value = GM_getValue(ADJUSTMENT_KEY, null);
      return Number.isFinite(value) && value > -100 ? value : null;
    } catch (_) { return null; }
  }

  function isAddPage() {
    return /(?:^|[\/#?&])(?:p=)?add(?:[\/#?&]|$)/i.test(location.hash);
  }

  function numberFrom(value) {
    const digits = String(value == null ? '' : value).replace(/[^0-9]/g, '');
    if (!digits) return 0;
    const number = Number(digits);
    return Number.isSafeInteger(number) && number > 0 ? number : 0;
  }

  function fieldHint(input) {
    return [
      input.name,
      input.id,
      input.placeholder,
      input.getAttribute('aria-label'),
      input.getAttribute('data-testid'),
      input.className,
    ].join(' ');
  }

  function isQuantityInput(input) {
    return /(?:^|\W)(?:amount|quantity|qty)(?:\W|$)/i.test(fieldHint(input));
  }

  function isPriceInput(input) {
    return /(?:^|\W)(?:price|money|cost)(?:\W|$)/i.test(fieldHint(input));
  }

  function editableInputs(row) {
    return Array.from(row.querySelectorAll('input[type="text"], input[type="number"], input:not([type])'))
      .filter((input) => !input.disabled && !input.readOnly && !input.closest(`#${IDS.panel}`));
  }

  function findRowInputs(row) {
    const inputs = editableInputs(row);
    if (!inputs.length) return { price: null, quantity: null };

    let quantity = inputs.find(isQuantityInput) || null;
    let price = inputs.find((input) => input !== quantity && isPriceInput(input)) || null;

    if (!price) {
      price = inputs.find((input) => input !== quantity && input.closest(
        '.price, [class*="price___"], .input-money-group, [class*="inputMoney"], [class*="moneyGroup"]'
      )) || null;
    }
    if (price && !quantity && inputs.length === 2) quantity = inputs.find((input) => input !== price);

    return { price, quantity };
  }

  function readListingPrice(input) {
    const match = input.value.trim().match(/^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)$/);
    return match ? numberFrom(match[1]) : 0;
  }

  function readMarketValue(row) {
    const marked = row.querySelectorAll(MARKET_VALUE_SELECTOR);
    const fields = marked.length ? marked : row.querySelectorAll('.info-main-wrap .info-wrap');
    const values = new Set();
    for (const field of fields) {
      for (const match of field.textContent.matchAll(/\$\s*([\d,]+)(?![\d,.])/g)) {
        const value = numberFrom(match[1]);
        if (value) values.add(value);
      }
    }
    return values.size === 1 ? values.values().next().value : 0;
  }

  function findOwnedQuantity(row, quantityInput) {
    if (quantityInput) {
      const maximum = numberFrom(quantityInput.max) || numberFrom(quantityInput.getAttribute('data-max'));
      if (maximum > 0) return maximum;
    }

    const preferredText = Array.from(row.querySelectorAll('.t-hide, [class*="item-name"], [class*="itemName"], [class*="description"], [class*="desc"]'))
      .map((element) => element.textContent || '')
      .join(' ');
    const match = (preferredText || row.textContent || '').match(/(?:^|\s)x\s*([\d,]+)(?:\s|$)/i);
    return match ? numberFrom(match[1]) : 1;
  }

  function setNativeValue(input, value) {
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    if (descriptor && descriptor.set) descriptor.set.call(input, String(value));
    else input.value = String(value);
    input.setAttribute('value', String(value));
    if (input.hasAttribute('data-money')) input.setAttribute('data-money', String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: '0', keyCode: 48 }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setMoneyValue(input, value) {
    const group = input.closest('.input-money-group, [class*="inputMoney"], [class*="moneyGroup"]');
    const hiddenFields = group
      ? group.querySelectorAll('input[type="hidden"]')
      : input.parentElement.querySelectorAll('input[type="hidden"].input-money, input[type="hidden"][name="money"], input[type="hidden"][data-money]');
    for (const hidden of hiddenFields) setNativeValue(hidden, value);
    setNativeValue(input, value);
  }

  function setCheckbox(checkbox) {
    if (checkbox.checked || checkbox.disabled) return;
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked');
    if (descriptor && descriptor.set) descriptor.set.call(checkbox, true);
    else checkbox.checked = true;
    checkbox.dispatchEvent(new Event('input', { bubbles: true }));
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fillRow(row, reprice) {
    const previous = state.filledRows.get(row);
    const { price, quantity } = findRowInputs(row);
    if (!price || row.matches('.disabled, [aria-disabled="true"]') || !row.querySelector(ITEM_IMAGE_SELECTOR)) return null;

    // A market value is a reference price. Eligibility comes from the live listing editor.
    const current = readListingPrice(price);
    if (!current) {
      if (previous) {
        state.filledRows.delete(row);
        delete row.dataset.tbspfFilled;
      }
      return null;
    }
    if (previous && previous.adjustment === state.adjustment && !reprice) return 'already';

    const original = previous ? previous.original : current;
    let amount = original;
    if (state.adjustment !== null) {
      const market = readMarketValue(row);
      if (!market) return 'skipped';
      amount = Math.max(1, Math.round(market * (100 + state.adjustment) / 100));
    }
    if (!(amount > 0) || !Number.isSafeInteger(amount)) return 'skipped';

    state.filledRows.set(row, { original, adjustment: state.adjustment });
    if (!previous) {
      const owned = findOwnedQuantity(row, quantity);
      if (quantity && owned > 0) setNativeValue(quantity, owned);
      else row.querySelectorAll('input[type="checkbox"]').forEach(setCheckbox);
    }
    setMoneyValue(price, amount);

    row.dataset.tbspfFilled = 'true';
    return 'filled';
  }

  function findRows() {
    const root = document.querySelector('#bazaarRoot, .bazaar-main-wrap');
    if (!root) return [];
    const candidates = Array.from(root.querySelectorAll(ROW_SELECTOR));
    return candidates.filter((row) => (
      !row.closest(`#${IDS.panel}`) &&
      !candidates.some((other) => other !== row && row.contains(other))
    ));
  }

  function pricingLabel() {
    const value = state.adjustment;
    if (value === null) return 'saved prices';
    if (value === 0) return 'market value';
    return `${Math.abs(value)}% ${value > 0 ? 'above' : 'below'} market value`;
  }

  function scan({ reprice = false } = {}) {
    ensurePanel();
    if (!isAddPage()) {
      updateStatus("Open your Bazaar's Add Items tab.");
      return;
    }

    let ready = 0;
    let skipped = 0;
    for (const row of findRows()) {
      const result = fillRow(row, reprice);
      if (result === 'filled' || result === 'already') ready++;
      if (result === 'skipped') skipped++;
    }

    let message = ready
      ? `${ready} item${ready === 1 ? '' : 's'} filled using ${pricingLabel()}. Review before adding.`
      : 'No eligible items filled. A listing price must already be set.';
    if (skipped && state.adjustment !== null) {
      message += ` Skipped ${skipped} without a usable market-based price.`;
    }
    updateStatus(message);
  }

  function applyAdjustment(input) {
    const raw = input.value.trim();
    const value = raw === '' ? null : Number(raw.replace(/%$/, ''));
    if (value !== null && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)%?$/.test(raw) || !Number.isFinite(value) || value <= -100)) {
      input.setCustomValidity('Enter a percentage greater than -100%, or leave it blank for saved prices.');
      input.reportValidity();
      return;
    }
    input.setCustomValidity('');
    input.value = value ?? '';
    state.adjustment = value;
    try { GM_setValue(ADJUSTMENT_KEY, value); } catch (_) { /* Storage can be unavailable. */ }
    scan({ reprice: true });
  }

  function scheduleScan() {
    if (!state.auto || state.scanTimer) return;
    state.scanTimer = window.setTimeout(() => {
      state.scanTimer = 0;
      if (state.auto) scan();
    }, 120);
  }

  function updateStatus(message) {
    if (state.status && state.status.textContent !== message) state.status.textContent = message;
  }

  function injectStyles() {
    if (document.getElementById(IDS.style)) return;
    const style = document.createElement('style');
    style.id = IDS.style;
    style.textContent = `
      /* Clause: the original colours, and the default. Theme colours apply only inside this panel. */
      #${IDS.panel} {
        --text: #e9ece7; --bg: rgba(25, 28, 24, .96); --line: rgba(130, 160, 95, .65); --title: #b9dd8a;
        --btn-line: #668b40; --btn-text: #eff8e4; --btn-bg: #385523; --field-bg: #292e25; --status: #bdc3b8;
        --version: #a4aea0; --focus: #b9dd8a;
        position: fixed;
        top: 14px;
        left: 14px;
        z-index: 2147482500;
        width: min(360px, calc(100vw - 28px));
        box-sizing: border-box;
        padding: 10px 11px;
        border: 1px solid var(--line);
        border-radius: 8px;
        color: var(--text);
        background: var(--bg);
        box-shadow: 0 8px 26px rgba(0, 0, 0, .38);
        font: 12px/1.35 Arial, sans-serif;
      }
      #${IDS.panel}[data-theme="ttt"] {
        --text: #f3ecfd; --bg: #101118; --line: #4a4b6e; --title: #dbc2f7; --btn-line: #941cf1; --btn-text: #fff;
        --btn-bg: #941cf1; --field-bg: #191a26; --status: #bdb1d1; --version: #a397b9; --focus: #dbc2f7;
      }
      #${IDS.panel}[data-theme="light"] {
        --text: #16131f; --bg: #fff; --line: #a89cc0; --title: #5a0fa0; --btn-line: #7b14c9; --btn-text: #fff;
        --btn-bg: #7b14c9; --field-bg: #f5f2fa; --status: #514963; --version: #5f5772; --focus: #7b14c9;
      }
      #${IDS.panel} :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
      #${IDS.panel} .tbspf-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      #${IDS.panel} .tbspf-brand { display: inline-flex; align-items: center; gap: 8px; }
      #${IDS.panel} .tbspf-lockup { display: inline-grid; justify-items: center; gap: 4px; padding: 5px 7px 4px; border-radius: 6px; background: #101118; color: #dbc2f7; }
      #${IDS.panel} .tbspf-lockup svg { width: 40px; height: auto; display: block; }
      #${IDS.panel} .tbspf-lockup span { font: 800 7px/1 Arial, sans-serif; letter-spacing: .2em; margin-right: -.2em; white-space: nowrap; }
      #${IDS.panel} .tbspf-title { color: var(--title); font-weight: 700; }
      #${IDS.panel} .tbspf-actions { display: flex; align-items: center; gap: 8px; }
      #${IDS.panel} label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; user-select: none; }
      #${IDS.panel} button { padding: 4px 8px; border: 1px solid var(--btn-line); border-radius: 5px; color: var(--btn-text); background: var(--btn-bg); font: 700 11px Arial, sans-serif; cursor: pointer; }
      #${IDS.panel} button:hover { filter: brightness(1.12); }
      #${IDS.panel} .tbspf-pricing { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
      #${IDS.panel} .tbspf-adjustment, #${IDS.panel} .tbspf-theme select { width: 86px; padding: 4px 6px; border: 1px solid var(--btn-line); border-radius: 5px; color: inherit; background: var(--field-bg); font: inherit; }
      #${IDS.panel} .tbspf-theme select { width: auto; padding: 2px 4px; }
      #${IDS.status} { margin-top: 6px; color: var(--status); }
      #${IDS.panel} .tbspf-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 3px; }
      #${IDS.panel} .tbspf-theme { color: var(--status); font-size: 11px; }
      #${IDS.panel} .tbspf-version { display: block; margin-top: 3px; color: var(--version); font-size: 10px; text-align: right; }
      [data-tbspf-filled="true"] { box-shadow: inset 3px 0 0 rgba(126, 184, 77, .8); }
    `;
    document.head.appendChild(style);
  }

  function ensurePanel() {
    if (state.panel && state.panel.isConnected) return;
    injectStyles();
    const panel = document.createElement('section');
    panel.id = IDS.panel;
    panel.setAttribute('aria-label', 'Bazaar saved-price filler');
    panel.innerHTML = `
      <div class="tbspf-head">
        <span class="tbspf-brand">
          <span class="tbspf-lockup" role="img" aria-label="TTT Bazaar Filler">${TTT_MARK}<span aria-hidden="true">BAZAAR FILLER</span></span>
          <span class="tbspf-title">Bazaar saved-price fill</span>
        </span>
        <span class="tbspf-actions">
          <label><input id="${IDS.toggle}" type="checkbox"> Auto</label>
          <button id="${IDS.fill}" type="button">Fill now</button>
        </span>
      </div>
      <div class="tbspf-pricing">
        <label>Market adjustment (%) <input class="tbspf-adjustment" type="text" placeholder="Saved price" autocomplete="off"></label>
        <button class="tbspf-apply" type="button">Apply</button>
        <button class="tbspf-preset" type="button" title="Set prices 5% above market value">+5%</button>
      </div>
      <div id="${IDS.status}" role="status">Looking for priced items…</div>
      <div class="tbspf-foot">
        <label class="tbspf-theme">Theme <select>${Object.entries(THEMES).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
        <small class="tbspf-version">v${VERSION}</small>
      </div>
    `;
    panel.dataset.theme = readTheme();
    const theme = panel.querySelector('.tbspf-theme select');
    theme.value = panel.dataset.theme;
    theme.addEventListener('change', () => {
      panel.dataset.theme = theme.value;
      try { GM_setValue(THEME_KEY, theme.value); } catch (_) { /* Storage can be unavailable. */ }
    });
    document.body.appendChild(panel);
    state.panel = panel;
    state.status = panel.querySelector(`#${IDS.status}`);
    state.toggle = panel.querySelector(`#${IDS.toggle}`);
    const adjustment = panel.querySelector('.tbspf-adjustment');
    adjustment.value = state.adjustment ?? '';
    adjustment.addEventListener('input', () => adjustment.setCustomValidity(''));
    adjustment.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      applyAdjustment(adjustment);
    });
    panel.querySelector('.tbspf-apply').addEventListener('click', () => applyAdjustment(adjustment));
    panel.querySelector('.tbspf-preset').addEventListener('click', () => {
      adjustment.value = '5';
      applyAdjustment(adjustment);
    });
    state.toggle.checked = state.auto;
    state.toggle.addEventListener('change', () => {
      state.auto = state.toggle.checked;
      saveAutoSetting();
      if (state.auto) scan();
      else updateStatus('Automatic filling is off. Use Fill now when ready.');
    });
    panel.querySelector(`#${IDS.fill}`).addEventListener('click', () => scan());
  }

  function start() {
    ensurePanel();
    state.observer = new MutationObserver((mutations) => {
      if (mutations.some(({ target }) => !state.panel.contains(target))) scheduleScan();
    });
    state.observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('hashchange', () => {
      if (state.auto) scheduleScan();
      else updateStatus(isAddPage() ? 'Automatic filling is off. Use Fill now when ready.' : 'Open your Bazaar’s Add Items tab.');
    });
    if (state.auto) scan();
    else updateStatus('Automatic filling is off. Use Fill now when ready.');
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
