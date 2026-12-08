// ==UserScript==
// @name         TTT - Item Bulk Dump
// @namespace    local.torn.item-bulk-dump
// @version      1.0.2
// @description  Tick items (or every weapon at once) on the Items page, then dump them one click per item from a fixed button.
// @author       John
// @license      MIT
// @match        https://www.torn.com/item.php*
// @match        https://torn.com/item.php*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-item-dump.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-item-dump.user.js
// @run-at       document-idle
// @grant        none
// ==/UserScript==

/*
 * Torn's scripting rules allow one server action per user click, so this
 * script never loops over items on its own. Each click on "Dump next" opens
 * the native Dump control for ONE selected item and confirms it.
 */
(function () {
  'use strict';

  if (window.top !== window.self || window.__tornItemBulkDump) return;
  window.__tornItemBulkDump = true;

  const VERSION = '1.0.2';
  const P = 'tibd';
  const ROW_SELECTOR = 'li[data-item]';
  const WEAPON_LIST_SELECTOR = '#primary-items, #secondary-items, #melee-items, #temporary-items, [data-category="Primary"], [data-category="Secondary"], [data-category="Melee"], [data-category="Temporary"]';
  const DUMP_CONTROL_SELECTOR = [
    '[class*="dump" i]',
    '[class*="trash" i]',
    '[title*="dump" i]',
    '[title*="trash" i]',
    '[aria-label*="dump" i]',
    '[aria-label*="trash" i]',
    '[data-action*="dump" i]',
  ].join(', ');
  const CONFIRM_TEXT = /^(yes|confirm|dump|trash)$/i;
  const CONFIRM_TIMEOUT_MS = 2500;

  const state = {
    busy: false,
    panel: null,
    status: null,
    count: null,
    dumpButton: null,
    scanTimer: 0,
    dumped: 0,
  };

  // ---------- Row helpers ----------

  function isVisible(element) {
    if (!element || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  }

  function allRows() {
    const rows = Array.from(document.querySelectorAll(ROW_SELECTOR));
    return rows.filter((row) => !row.closest(`#${P}-panel`) && !rows.some((other) => other !== row && other.contains(row)));
  }

  function visibleRows() {
    return allRows().filter(isVisible);
  }

  function itemName(row) {
    const nameEl = row.querySelector('.name, [class*="name___"], .name-wrap, [class*="itemName"]');
    const text = (nameEl ? nameEl.textContent : row.getAttribute('data-name') || '').replace(/\s+/g, ' ').trim();
    return text || `item #${row.getAttribute('data-item')}`;
  }

  function isEquipped(row) {
    if (row.getAttribute('data-equipped') === 'true') return true;
    if (row.matches('.equipped, [class*="equipped" i]')) return true;
    return !!row.querySelector('.equipped, [class*="equipped" i], [title="Equipped" i]');
  }

  function isWeaponRow(row) {
    const category = (row.getAttribute('data-category') || '').toLowerCase();
    if (/^(primary|secondary|melee|temporary)$/.test(category)) return true;
    return !!row.closest(WEAPON_LIST_SELECTOR);
  }

  function isSelected(row) {
    return row.dataset.tibdSelected === 'true';
  }

  function setSelected(row, selected) {
    if (selected && isEquipped(row)) selected = false;
    if (selected) row.dataset.tibdSelected = 'true';
    else delete row.dataset.tibdSelected;
    const box = row.querySelector(`:scope > .${P}-pick input`);
    if (box) box.checked = selected;
  }

  function selectedRows() {
    return allRows().filter((row) => isSelected(row) && row.isConnected);
  }

  // ---------- Checkbox injection ----------

  function stop(event) {
    event.stopPropagation();
  }

  function decorateRow(row) {
    if (row.querySelector(`:scope > .${P}-pick`)) return;
    const pick = document.createElement('label');
    pick.className = `${P}-pick`;
    pick.title = isEquipped(row) ? 'Equipped items cannot be selected' : 'Select for bulk dump';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.disabled = isEquipped(row);
    box.checked = isSelected(row);
    pick.appendChild(box);
    ['click', 'mousedown', 'mouseup', 'touchstart', 'pointerdown'].forEach((type) => pick.addEventListener(type, stop));
    box.addEventListener('change', () => {
      setSelected(row, box.checked);
      refreshCount();
    });
    if (getComputedStyle(row).position === 'static') row.style.position = 'relative';
    row.prepend(pick);
  }

  function scan() {
    ensurePanel();
    allRows().forEach(decorateRow);
    refreshCount();
  }

  function scheduleScan() {
    if (state.scanTimer) return;
    state.scanTimer = window.setTimeout(() => {
      state.scanTimer = 0;
      scan();
    }, 150);
  }

  // ---------- Dumping one item ----------

  function sleep(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function clickable(element) {
    return element.closest('button, a, [role="button"], li, i, span') || element;
  }

  function findDumpControl(row) {
    const candidates = Array.from(row.querySelectorAll(DUMP_CONTROL_SELECTOR))
      .filter((el) => !el.closest(`.${P}-pick`) && isVisible(el));
    // Prefer an actual button/link over a wrapping element.
    const direct = candidates.find((el) => el.matches('button, a, [role="button"], i'));
    return direct || candidates[0] || null;
  }

  function confirmScopes(row) {
    const scopes = [row];
    let next = row.nextElementSibling;
    for (let i = 0; next && i < 2; i++, next = next.nextElementSibling) {
      if (next.matches(ROW_SELECTOR)) break;
      scopes.push(next);
    }
    return scopes;
  }

  function findConfirmButton(row) {
    for (const scope of confirmScopes(row)) {
      const buttons = Array.from(scope.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]'));
      const match = buttons.find((btn) => {
        if (!isVisible(btn) || btn.closest(`.${P}-pick`)) return false;
        const text = (btn.value || btn.textContent || '').replace(/\s+/g, ' ').trim();
        return CONFIRM_TEXT.test(text);
      });
      if (match) return match;
    }
    return null;
  }

  function setNativeValue(input, value) {
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    if (descriptor && descriptor.set) descriptor.set.call(input, String(value));
    else input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Stacked items may show an amount box in the confirm area: dump the whole stack.
  function fillWholeStack(row) {
    for (const scope of confirmScopes(row)) {
      const amount = Array.from(scope.querySelectorAll('input[type="text"], input[type="number"], input:not([type])'))
        .find((input) => isVisible(input) && !input.closest(`.${P}-pick`));
      if (!amount) continue;
      const max = Number(amount.max || amount.getAttribute('data-max') || row.getAttribute('data-qty') || 0);
      const fromText = (row.textContent.match(/\bx\s*([\d,]+)\b/i) || [])[1];
      const qty = max || Number(String(fromText || '').replace(/,/g, '')) || 0;
      if (qty > 0) setNativeValue(amount, qty);
      return;
    }
  }

  async function waitFor(fn, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const result = fn();
      if (result) return result;
      await sleep(50);
    }
    return null;
  }

  async function dumpNext() {
    if (state.busy) return;
    const row = selectedRows()[0];
    if (!row) {
      updateStatus('Nothing selected. Tick items or use "Select weapons".');
      return;
    }

    state.busy = true;
    state.dumpButton.disabled = true;
    const name = itemName(row);
    try {
      if (isEquipped(row)) {
        setSelected(row, false);
        updateStatus(`Skipped ${name}: it is equipped.`);
        return;
      }
      row.scrollIntoView({ block: 'center', behavior: 'auto' });

      // A confirm prompt might already be open from an earlier attempt.
      let yes = findConfirmButton(row);
      if (!yes) {
        const control = findDumpControl(row);
        if (!control) {
          updateStatus(`No Dump button found for ${name}. It may not be dumpable; deselected it.`);
          setSelected(row, false);
          return;
        }
        clickable(control).click();
        yes = await waitFor(() => findConfirmButton(row), CONFIRM_TIMEOUT_MS);
      }
      if (!yes) {
        updateStatus(`The dump confirmation for ${name} did not appear. Try again, or dump it manually.`);
        return;
      }

      fillWholeStack(row);
      yes.click();
      setSelected(row, false);
      state.dumped++;
      updateStatus(`Dumped ${name}. (${state.dumped} this session)`);
      // Give Torn a moment to remove the row before the next click is accepted.
      await waitFor(() => !row.isConnected || !isVisible(row), 1500);
    } finally {
      state.busy = false;
      state.dumpButton.disabled = false;
      refreshCount();
    }
  }

  // ---------- Panel ----------

  function refreshCount() {
    if (!state.count) return;
    const n = selectedRows().length;
    state.count.textContent = `${n} selected`;
    state.dumpButton.textContent = n ? `Dump next (${n} left)` : 'Dump next';
  }

  function updateStatus(message) {
    if (state.status) state.status.textContent = message;
  }

  function selectWhere(predicate, label) {
    let added = 0;
    for (const row of visibleRows()) {
      decorateRow(row);
      if (!isSelected(row) && !isEquipped(row) && predicate(row)) {
        setSelected(row, true);
        added++;
      }
    }
    refreshCount();
    updateStatus(added
      ? `Selected ${added} ${label}. Equipped items were skipped. Scroll down first if the list has more to load.`
      : `No unequipped ${label} found in the open tab.`);
  }

  function injectStyles() {
    if (document.getElementById(`${P}-style`)) return;
    const style = document.createElement('style');
    style.id = `${P}-style`;
    style.textContent = `
      .${P}-pick { position: absolute; left: 2px; top: 50%; transform: translateY(-50%); z-index: 5; display: flex; align-items: center; padding: 3px; cursor: pointer; }
      .${P}-pick input { width: 16px; height: 16px; margin: 0; cursor: pointer; accent-color: #c0392b; }
      .${P}-pick input:disabled { cursor: not-allowed; opacity: .35; }
      li[data-tibd-selected="true"] { box-shadow: inset 4px 0 0 #c0392b; background-color: rgba(192, 57, 43, .12) !important; }
      #${P}-panel {
        position: fixed; right: 14px; bottom: 14px; z-index: 2147482500;
        width: min(300px, calc(100vw - 28px)); box-sizing: border-box; padding: 10px 11px;
        border: 1px solid rgba(192, 57, 43, .7); border-radius: 8px;
        color: #ece9e7; background: rgba(28, 24, 24, .96); box-shadow: 0 8px 26px rgba(0,0,0,.38);
        font: 12px/1.35 Arial, sans-serif;
      }
      #${P}-panel .${P}-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      #${P}-panel .${P}-title { color: #f0a08f; font-weight: 700; }
      #${P}-panel .${P}-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
      #${P}-panel button { padding: 4px 8px; border: 1px solid #7a4a40; border-radius: 5px; color: #f6ebe8; background: #3d2a26; font: 700 11px Arial, sans-serif; cursor: pointer; }
      #${P}-panel button:hover:not(:disabled) { filter: brightness(1.15); }
      #${P}-panel button:disabled { opacity: .55; cursor: wait; }
      #${P}-panel .${P}-dump { width: 100%; margin-top: 8px; padding: 9px; font-size: 13px; border-color: #c0392b; background: #8e2a1f; }
      #${P}-status { margin-top: 6px; color: #c3bdb8; min-height: 1.35em; }
      #${P}-panel .${P}-version { display: block; margin-top: 3px; color: #a7a09d; font-size: 10px; text-align: right; }
      #${P}-panel.${P}-min .${P}-body { display: none; }
      @media (max-width: 500px) { #${P}-panel { bottom: 68px; } }
    `;
    document.head.appendChild(style);
  }

  function ensurePanel() {
    if (state.panel && state.panel.isConnected) return;
    injectStyles();
    const panel = document.createElement('section');
    panel.id = `${P}-panel`;
    panel.setAttribute('aria-label', 'Item bulk dump');
    panel.innerHTML = `
      <div class="${P}-head">
        <span class="${P}-title">Bulk dump</span>
        <span><span class="${P}-count">0 selected</span> <button type="button" class="${P}-toggle" title="Minimise">–</button></span>
      </div>
      <div class="${P}-body">
        <div class="${P}-row">
          <button type="button" class="${P}-weapons" title="Select every unequipped weapon in the open tab">Select weapons</button>
          <button type="button" class="${P}-all" title="Select every unequipped item in the open tab">Select all in tab</button>
          <button type="button" class="${P}-clear">Clear</button>
        </div>
        <button type="button" class="${P}-dump" title="Dumps ONE selected item per click">Dump next</button>
        <div id="${P}-status" role="status">Tick items, then click Dump next once per item.</div>
        <small class="${P}-version">v${VERSION}</small>
      </div>
    `;
    document.body.appendChild(panel);
    state.panel = panel;
    state.status = panel.querySelector(`#${P}-status`);
    state.count = panel.querySelector(`.${P}-count`);
    state.dumpButton = panel.querySelector(`.${P}-dump`);

    panel.querySelector(`.${P}-weapons`).addEventListener('click', () => selectWhere(isWeaponRow, 'weapons'));
    panel.querySelector(`.${P}-all`).addEventListener('click', () => selectWhere(() => true, 'items'));
    panel.querySelector(`.${P}-clear`).addEventListener('click', () => {
      allRows().forEach((row) => setSelected(row, false));
      refreshCount();
      updateStatus('Selection cleared.');
    });
    state.dumpButton.addEventListener('click', dumpNext);
    const toggle = panel.querySelector(`.${P}-toggle`);
    toggle.addEventListener('click', () => {
      const min = panel.classList.toggle(`${P}-min`);
      toggle.textContent = min ? '+' : '–';
      toggle.title = min ? 'Expand' : 'Minimise';
    });
  }

  function start() {
    scan();
    new MutationObserver((mutations) => {
      if (mutations.some(({ target }) => !state.panel || !state.panel.contains(target))) scheduleScan();
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
