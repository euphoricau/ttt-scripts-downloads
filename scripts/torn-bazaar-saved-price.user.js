// ==UserScript==
// @name         TTT - Bazaar Saved-Price Filler
// @namespace    local.torn.bazaar-saved-price
// @version      1.1.4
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

  const VERSION = '1.1.4';
  const IDS = {
    panel: 'tbspf-panel',
    status: 'tbspf-status',
    toggle: 'tbspf-toggle',
    fill: 'tbspf-fill',
    style: 'tbspf-style',
  };
  const AUTO_KEY = 'tbspf_auto_fill_v1';
  const ADJUSTMENT_KEY = 'tbspf_market_adjustment_v1';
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
      #${IDS.panel} {
        position: fixed;
        top: 14px;
        left: 14px;
        z-index: 2147482500;
        width: min(360px, calc(100vw - 28px));
        box-sizing: border-box;
        padding: 10px 11px;
        border: 1px solid rgba(130, 160, 95, .65);
        border-radius: 8px;
        color: #e9ece7;
        background: rgba(25, 28, 24, .96);
        box-shadow: 0 8px 26px rgba(0, 0, 0, .38);
        font: 12px/1.35 Arial, sans-serif;
      }
      #${IDS.panel} .tbspf-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      #${IDS.panel} .tbspf-title { color: #b9dd8a; font-weight: 700; }
      #${IDS.panel} .tbspf-actions { display: flex; align-items: center; gap: 8px; }
      #${IDS.panel} label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; user-select: none; }
      #${IDS.panel} button { padding: 4px 8px; border: 1px solid #668b40; border-radius: 5px; color: #eff8e4; background: #385523; font: 700 11px Arial, sans-serif; cursor: pointer; }
      #${IDS.panel} button:hover { filter: brightness(1.12); }
      #${IDS.panel} .tbspf-pricing { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
      #${IDS.panel} .tbspf-adjustment { width: 86px; padding: 4px 6px; border: 1px solid #668b40; border-radius: 5px; color: inherit; background: #292e25; font: inherit; }
      #${IDS.status} { margin-top: 6px; color: #bdc3b8; }
      #${IDS.panel} .tbspf-version { display: block; margin-top: 3px; color: #a4aea0; font-size: 10px; text-align: right; }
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
        <span class="tbspf-title">Bazaar saved-price fill</span>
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
      <small class="tbspf-version">v${VERSION}</small>
    `;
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
