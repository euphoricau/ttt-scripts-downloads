// ==UserScript==
// @name         TTT - Crime Success Tracker
// @namespace    local.torn.crime-odds
// @version      1.0.2
// @description  Records the outcome of every crime you commit and shows your observed success rate on each crime option.
// @author       John
// @license      MIT
// @match        https://www.torn.com/loader.php*
// @match        https://torn.com/loader.php*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-crime-odds.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-crime-odds.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

/*
 * Torn does not expose the true success chance of a crime. This script reads
 * the outcome Torn already returns for each attempt you make (no extra
 * requests) and shows your own success rate per crime option.
 */
(function () {
  'use strict';

  if (window.top !== window.self || window.__tornCrimeOdds) return;
  if (!/[?&]sid=crimes(?:&|$)/i.test(location.search)) return;
  window.__tornCrimeOdds = true;

  const VERSION = '1.0.2';
  const P = 'tcso';
  const STORE_KEY = 'tcso_stats_v1';
  const PENDING_MS = 8000;
  const ROW_SELECTOR = '[class*="crimeOptionWrapper___"], [class*="crimeOption___"], [class*="virtualItem___"] [class*="crimeOption"]';
  const TITLE_SELECTOR = '[class*="crimeOptionSection___"], [class*="title___"], [class*="name___"]';
  const COMMIT_SELECTOR = 'button[class*="commit" i], [class*="commitButton" i], button[aria-label*="commit" i]';

  // ---------- Storage ----------

  let stats = loadStats();
  const pending = [];

  function loadStats() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (_) { return {}; }
  }

  function saveStats() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(stats)); } catch (_) { /* Storage full or blocked. */ }
  }

  // ---------- Identifying the crime option ----------

  function crimeSlug() {
    const match = location.hash.match(/#\/?([^/?#]+)/);
    return match ? decodeURIComponent(match[1]).toLowerCase() : 'unknown';
  }

  function clean(text) {
    return String(text || '')
      .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '') // timers
      .replace(/\s+/g, ' ')
      .trim();
  }

  function findRow(element) {
    if (!element) return null;
    const row = element.closest(ROW_SELECTOR);
    if (row) return outermostRow(row);
    // Fallback: walk up until the container holds some non-button text.
    let node = element.closest('button') || element;
    for (let i = 0; node && i < 5; i++) {
      node = node.parentElement;
      if (node && rowLabelFrom(node)) return node;
    }
    return null;
  }

  function outermostRow(row) {
    let current = row;
    let parent = row.parentElement && row.parentElement.closest(ROW_SELECTOR);
    while (parent) {
      current = parent;
      parent = parent.parentElement && parent.parentElement.closest(ROW_SELECTOR);
    }
    return current;
  }

  function rowLabelFrom(row) {
    const title = row.querySelector(TITLE_SELECTOR);
    let text = '';
    if (title) {
      text = title.innerText || title.textContent;
    } else {
      const clone = row.cloneNode(true);
      clone.querySelectorAll(`button, .${P}-badge`).forEach((el) => el.remove());
      text = clone.textContent;
    }
    const firstLine = clean(String(text).split('\n').find((line) => clean(line)) || '');
    return firstLine.replace(/\s*\d+%\s*\(\d+\/\d+\).*$/, '').slice(0, 80);
  }

  function rowKey(row) {
    const label = rowLabelFrom(row);
    return label ? { key: `${crimeSlug()}|${label.toLowerCase()}`, label } : null;
  }

  // Remember which option was clicked so the next attempt response can be matched to it.
  function onCommitClick(event) {
    const button = event.target.closest && event.target.closest('button, [role="button"]');
    if (!button || button.closest(`#${P}-chip`)) return;
    if (!button.matches(COMMIT_SELECTOR) && !button.closest(ROW_SELECTOR)) return;
    const row = findRow(button);
    const id = row && rowKey(row);
    if (!id) return;
    pending.push({ ...id, at: Date.now() });
    while (pending.length > 20) pending.shift();
  }

  function takePending() {
    const now = Date.now();
    while (pending.length && now - pending[0].at > PENDING_MS) pending.shift();
    return pending.shift() || null;
  }

  // ---------- Reading attempt outcomes ----------

  function isAttemptUrl(url) {
    return /sid=crimesData/i.test(url) && /step=attempt/i.test(url);
  }

  function classify(value) {
    const text = String(value || '').toLowerCase();
    if (/crit/.test(text)) return 'crit';
    if (/success/.test(text)) return 'success';
    if (/fail/.test(text)) return 'fail';
    return null;
  }

  function findOutcome(data, depth = 0) {
    if (!data || typeof data !== 'object' || depth > 6) return null;
    if (data.outcome && typeof data.outcome === 'object') {
      const result = classify(data.outcome.result || data.outcome.type || data.outcome.status);
      if (result) return result;
    }
    if (typeof data.outcome === 'string') {
      const result = classify(data.outcome);
      if (result) return result;
    }
    for (const value of Object.values(data)) {
      const result = findOutcome(value, depth + 1);
      if (result) return result;
    }
    return null;
  }

  function record(text) {
    let data;
    try { data = JSON.parse(text); } catch (_) { return; }
    const outcome = findOutcome(data);
    const target = takePending();
    if (!outcome || !target) return;
    const entry = stats[target.key] || (stats[target.key] = { label: target.label, s: 0, f: 0, c: 0 });
    if (outcome === 'success') entry.s++;
    else if (outcome === 'crit') entry.c++;
    else entry.f++;
    entry.label = target.label;
    saveStats();
    scheduleRender();
  }

  function hookNetwork() {
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
      window.fetch = function (input, init) {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const promise = originalFetch.apply(this, arguments);
        if (isAttemptUrl(url)) {
          promise.then((response) => response.clone().text()).then(record).catch(() => {});
        }
        return promise;
      };
    }

    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      if (isAttemptUrl(String(url))) {
        this.addEventListener('load', () => {
          try { record(this.responseText); } catch (_) { /* Non-text response. */ }
        });
      }
      return originalOpen.apply(this, arguments);
    };
  }

  // ---------- Display ----------

  let renderTimer = 0;

  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = window.setTimeout(() => {
      renderTimer = 0;
      render();
    }, 200);
  }

  function rateColor(rate) {
    if (rate >= 0.8) return '#6fcf5a';
    if (rate >= 0.5) return '#e6c14a';
    return '#e5665a';
  }

  function badgeFor(row) {
    let badge = row.querySelector(`.${P}-badge`);
    if (!badge) {
      badge = document.createElement('span');
      badge.className = `${P}-badge`;
      const title = row.querySelector(TITLE_SELECTOR);
      (title || row).appendChild(badge);
    }
    return badge;
  }

  function render() {
    ensureChip();
    let total = 0;
    for (const entry of Object.values(stats)) total += entry.s + entry.f + entry.c;
    const rows = new Set(Array.from(document.querySelectorAll(ROW_SELECTOR)).map(outermostRow));
    for (const row of rows) {
      const id = rowKey(row);
      const entry = id && stats[id.key];
      const existing = row.querySelector(`.${P}-badge`);
      if (!entry) {
        if (existing) existing.remove();
        continue;
      }
      const attempts = entry.s + entry.f + entry.c;
      const rate = attempts ? entry.s / attempts : 0;
      const text = `${Math.round(rate * 100)}% (${entry.s}/${attempts})`;
      const badge = badgeFor(row);
      if (badge.textContent !== text) badge.textContent = text;
      badge.style.color = rateColor(rate);
      badge.style.opacity = attempts < 10 ? '0.7' : '1';
      badge.title = `Your results: ${entry.s} success, ${entry.f} fail, ${entry.c} critical fail.` +
        (attempts < 10 ? ' Small sample — keep committing for a reliable rate.' : '');
    }
    const count = document.querySelector(`#${P}-chip .${P}-total`);
    const label = `${total} attempt${total === 1 ? '' : 's'} logged`;
    if (count && count.textContent !== label) count.textContent = label;
  }

  function ensureChip() {
    if (document.getElementById(`${P}-chip`)) return;
    const style = document.createElement('style');
    style.textContent = `
      .${P}-badge { display: inline-block; margin-left: 6px; padding: 0 5px; border-radius: 4px; background: rgba(0,0,0,.45); font: 700 11px/16px Arial, sans-serif; white-space: nowrap; vertical-align: middle; }
      #${P}-chip { position: fixed; left: 14px; bottom: 14px; z-index: 2147482500; display: flex; gap: 8px; align-items: center; padding: 6px 9px; border: 1px solid #4a6a8a; border-radius: 7px; color: #e6ecf2; background: rgba(22, 26, 32, .95); font: 11px Arial, sans-serif; box-shadow: 0 6px 20px rgba(0,0,0,.35); }
      #${P}-chip b { color: #9cc4ec; }
      #${P}-chip button { padding: 2px 6px; border: 1px solid #4a6a8a; border-radius: 4px; color: inherit; background: #26323f; font: 700 10px Arial, sans-serif; cursor: pointer; }
      #${P}-chip small { color: #9aa4ae; }
      @media (max-width: 500px) { #${P}-chip { bottom: 68px; } }
    `;
    document.head.appendChild(style);
    const chip = document.createElement('div');
    chip.id = `${P}-chip`;
    chip.innerHTML = `<b>Crime success</b><span class="${P}-total"></span><button type="button" title="Delete all recorded crime results">Reset</button><small>v${VERSION}</small>`;
    chip.querySelector('button').addEventListener('click', () => {
      if (!window.confirm('Delete all recorded crime results?')) return;
      stats = {};
      saveStats();
      render();
    });
    document.body.appendChild(chip);
  }

  function startDom() {
    document.addEventListener('click', onCommitClick, true);
    render();
    new MutationObserver((mutations) => {
      const relevant = mutations.some(({ target }) => {
        const el = target.nodeType === 1 ? target : target.parentElement;
        return el && !el.closest(`.${P}-badge, #${P}-chip`);
      });
      if (relevant) scheduleRender();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('hashchange', scheduleRender);
    window.addEventListener('storage', (event) => {
      if (event.key === STORE_KEY) { stats = loadStats(); scheduleRender(); }
    });
  }

  hookNetwork();
  if (document.body) startDom();
  else document.addEventListener('DOMContentLoaded', startDom, { once: true });
})();
