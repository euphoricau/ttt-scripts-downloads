// ==UserScript==
// @name         Torn Faction Whereabouts
// @namespace    torn-faction-whereabouts
// @version      1.3.6
// @description  Adds a compact country/flag location column and live ETAs to Torn faction member pages.
// @match        https://www.torn.com/factions.php*
// @match        https://www.torn.com/faction.php*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/faction-whereabouts.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/faction-whereabouts.user.js
// @run-at       document-end
// @grant        GM_xmlhttpRequest
// @connect      api.torn.com
// ==/UserScript==

(function () {
  'use strict';

  if (window.top !== window.self || document.getElementById('tw-controls')) return;

  const STORAGE_KEY = 'torn_whereabouts_api_key';
  const REFRESH_MS = 60 * 1000;
  const TRAVEL_STATES = new Set(['traveling', 'travelling', 'abroad']);
  const COUNTRIES = [
    { name: 'Argentina', abbr: 'ARG', flag: '🇦🇷', aliases: ['argentina'] },
    { name: 'Canada', abbr: 'CAN', flag: '🇨🇦', aliases: ['canada'] },
    { name: 'Cayman Islands', abbr: 'CAY', flag: '🇰🇾', aliases: ['cayman islands', 'cayman island', 'caymans', 'cayman', 'cayman is', 'cay', 'cym'] },
    { name: 'China', abbr: 'CHN', flag: '🇨🇳', aliases: ['china'] },
    { name: 'Hawaii', abbr: 'HAW', flag: '🇺🇸', aliases: ['hawaii'] },
    { name: 'Japan', abbr: 'JPN', flag: '🇯🇵', aliases: ['japan'] },
    { name: 'Mexico', abbr: 'MEX', flag: '🇲🇽', aliases: ['mexico'] },
    { name: 'South Africa', abbr: 'SAF', flag: '🇿🇦', aliases: ['south africa'] },
    { name: 'Switzerland', abbr: 'SWI', flag: '🇨🇭', aliases: ['switzerland'] },
    { name: 'United Arab Emirates', abbr: 'UAE', flag: '🇦🇪', aliases: ['united arab emirates', 'uae'] },
    { name: 'United Kingdom', abbr: 'UK', flag: '🇬🇧', aliases: ['united kingdom', 'uk', 'england'] },
  ];

  let members = new Map();
  let loading = false;
  let lastLoad = 0;
  let annotateTimer = 0;
  let locationSort = '';

  const getKey = () => {
    try { return localStorage.getItem(STORAGE_KEY) || ''; } catch (e) { return ''; }
  };
  const saveKey = (key) => {
    try {
      if (key) localStorage.setItem(STORAGE_KEY, key);
      else localStorage.removeItem(STORAGE_KEY);
    } catch (e) { /* Storage can be disabled in some embedded browsers. */ }
  };
  const now = () => Math.floor(Date.now() / 1000);

  function requestText(url) {
    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: 'GET',
          url,
          anonymous: true,
          timeout: 20000,
          onload: (response) => resolve(response.responseText),
          onerror: () => reject(new Error('Could not contact the Torn API.')),
          ontimeout: () => reject(new Error('The Torn API request timed out.')),
          onabort: () => reject(new Error('The Torn API request was cancelled.')),
        });
      });
    }

    return fetch(url).then((response) => {
      if (!response.ok) throw new Error(`Torn API request failed (${response.status}).`);
      return response.text();
    });
  }

  function pageFactionId() {
    const url = new URL(location.href);
    const step = (url.searchParams.get('step') || '').toLowerCase();
    if (step === 'profile') {
      const id = url.searchParams.get('ID') || url.searchParams.get('id');
      if (/^\d+$/.test(id || '')) return id;
    }

    const hashMatch = location.hash.match(/(?:^|[?&/])(?:ID|id|factionID)=(\d+)/);
    return hashMatch ? hashMatch[1] : '';
  }

  async function fetchMembers() {
    const key = getKey();
    if (!key) throw new Error('Add a Torn API key to load whereabouts.');

    const factionId = pageFactionId();
    const endpoint = factionId ? `faction/${factionId}/members` : 'faction/members';
    const params = new URLSearchParams({
      key,
      striptags: 'true',
      comment: 'Torn Faction Whereabouts userscript',
    });
    const text = await requestText(`https://api.torn.com/v2/${endpoint}?${params}`);

    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('Torn returned an unreadable API response.'); }
    if (data && data.error) {
      const message = data.error.error || data.error.message || 'Unknown API error';
      throw new Error(`Torn API: ${message} (code ${data.error.code || '?'})`);
    }

    const list = Array.isArray(data && data.members)
      ? data.members
      : Object.entries((data && data.members) || {}).map(([id, member]) => Object.assign({ id }, member));
    if (!list.length) throw new Error('The API returned no faction members.');
    return new Map(list.map((member) => [String(member.id), member]));
  }

  function profileId(anchor) {
    try {
      const url = new URL(anchor.href, location.origin);
      return url.searchParams.get('XID') || url.searchParams.get('xid') || '';
    } catch (e) { return ''; }
  }

  function normalizedWords(value) {
    return String(value || '')
      .normalize('NFKD')
      .replace(/[’']/g, '')
      .toLowerCase()
      .replace(/&nbsp;|&#160;/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function countryInfo(status) {
    const state = String(status.state || '').toLowerCase();
    const description = String(status.description || '').trim();
    const details = String(status.details || '').trim();
    const text = ` ${normalizedWords(`${description} ${details} ${JSON.stringify(status)}`)} `;
    if (/returning\b|travel(?:l)?ing to torn\b/.test(text)) return { name: 'Torn City', abbr: 'TORN', flag: '🏠' };
    if (/\bcayman\w*\b/.test(text) || /\b(?:cay|cym)\b/.test(text)) return COUNTRIES.find((country) => country.name === 'Cayman Islands');
    const country = COUNTRIES.find((item) => item.aliases.some((alias) => text.includes(` ${normalizedWords(alias)} `)));
    if (country) return country;
    if (state === 'hospital') return { name: 'Torn City', abbr: 'TORN', flag: '🏠' };
    if (state === 'abroad') return { name: 'Abroad', abbr: 'ABR', flag: '🌍' };
    if (state === 'traveling' || state === 'travelling') return { name: 'In flight', abbr: 'AIR', flag: '✈️' };
    return null;
  }

  function duration(seconds) {
    seconds = Math.max(0, Math.ceil(seconds));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    if (minutes) return `${minutes}m ${secs}s`;
    return `${secs}s`;
  }

  function etaText(until, label) {
    const remaining = Number(until) - now();
    return remaining > 0 ? `${label || 'ETA'} ${duration(remaining)}` : (label === 'Out' ? 'Out now' : 'Arriving now');
  }

  function makeBadge(member) {
    const status = member.status || {};
    const state = String(status.state || '').toLowerCase();
    const country = countryInfo(status);
    const hospital = state === 'hospital';
    if (!TRAVEL_STATES.has(state) && !hospital) return null;

    const badge = document.createElement('span');
    badge.className = `tw-whereabouts tw-${state.replace('travelling', 'traveling')}${hospital ? ' tw-hospital' : ''}`;
    badge.dataset.memberId = String(member.id);
    badge.dataset.until = String(Number(status.until) || 0);
    badge.dataset.state = state;
    badge.dataset.etaLabel = hospital ? 'Out' : 'ETA';
    badge.dataset.locationSort = country.abbr;

    const location = document.createElement('span');
    location.className = 'tw-location';
    location.textContent = `${country.flag} ${country.abbr}`;
    location.title = country.name;
    badge.appendChild(location);

    if (state !== 'abroad' && Number(status.until) > 0) {
      const eta = document.createElement('span');
      eta.className = 'tw-eta';
      eta.textContent = etaText(status.until, hospital ? 'Out' : 'ETA');
      badge.appendChild(eta);
      badge.title = `${hospital ? 'Expected release' : 'Expected arrival'}: ${new Date(Number(status.until) * 1000).toLocaleString()}`;
    }

    return badge;
  }

  function updateLocationSortHeaders() {
    document.querySelectorAll('.tw-location-sort-indicator').forEach((indicator) => {
      indicator.textContent = locationSort === 'asc' ? '▲' : locationSort === 'desc' ? '▼' : '↕';
    });
  }

  function sortLocationRows() {
    const groups = new Map();
    document.querySelectorAll('.tw-location-cell').forEach((cell) => {
      const row = cell.parentElement;
      const container = row && row.parentElement;
      if (!row || !container) return;
      if (!groups.has(container)) groups.set(container, []);
      groups.get(container).push(row);
    });

    groups.forEach((rows, container) => {
      rows.sort((a, b) => {
        const aCell = [...a.children].find((child) => child.dataset && child.dataset.twLocationCell === '1');
        const bCell = [...b.children].find((child) => child.dataset && child.dataset.twLocationCell === '1');
        const aValue = (aCell && aCell.dataset.twSortValue) || '';
        const bValue = (bCell && bCell.dataset.twSortValue) || '';
        if (!aValue && !bValue) return ((aCell && aCell.dataset.twSortName) || '').localeCompare((bCell && bCell.dataset.twSortName) || '');
        if (!aValue) return 1;
        if (!bValue) return -1;
        const compared = aValue.localeCompare(bValue) || ((aCell && aCell.dataset.twSortName) || '').localeCompare((bCell && bCell.dataset.twSortName) || '');
        return locationSort === 'desc' ? -compared : compared;
      });
      rows.forEach((row) => container.appendChild(row));
    });
    updateLocationSortHeaders();
  }

  function makeLocationHeader(tagName) {
    const header = document.createElement(tagName);
    header.className = 'tw-location-header';
    header.dataset.twLocationHeader = '1';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tw-location-sort';
    button.title = 'Sort by location';
    button.append('Location ');
    const indicator = document.createElement('span');
    indicator.className = 'tw-location-sort-indicator';
    indicator.textContent = locationSort === 'asc' ? '▲' : locationSort === 'desc' ? '▼' : '↕';
    button.appendChild(indicator);
    button.addEventListener('click', () => {
      locationSort = locationSort === 'asc' ? 'desc' : 'asc';
      sortLocationRows();
    });
    header.appendChild(button);
    updateLocationSortHeaders();
    return header;
  }

  function findResponsiveHeaderRow(root) {
    const labels = [...root.querySelectorAll('div, span, li')].filter((element) => (
      element.children.length === 0 && /^status$/i.test(element.textContent.trim())
    ));
    for (const label of labels) {
      let node = label;
      for (let depth = 0; depth < 8 && node.parentElement; depth += 1) {
        const parent = node.parentElement;
        const columns = [...parent.children].map((child) => normalizedWords(child.textContent));
        if (columns.length >= 4
          && columns.some((text) => /^position\b/.test(text))
          && columns.some((text) => /^days?\b/.test(text))
          && columns.some((text) => /^status\b/.test(text))) return parent;
        node = parent;
      }
    }
    return null;
  }

  function ensureLocationHeader(row) {
    if (row.tagName === 'TR') {
      const table = row.closest('table');
      const headerRow = table && (table.querySelector('thead tr') || [...table.querySelectorAll('tr')].find((item) => item.querySelector('th')));
      if (headerRow && !headerRow.querySelector('[data-tw-location-header]')) {
        headerRow.appendChild(makeLocationHeader('th'));
      }
      return;
    }

    const scope = (row.parentElement && row.parentElement.parentElement) || document;
    const headerRow = findResponsiveHeaderRow(scope) || findResponsiveHeaderRow(document);
    if (!headerRow || headerRow.querySelector('[data-tw-location-header]')) return;
    headerRow.appendChild(makeLocationHeader('div'));
  }

  function placeBadge(anchor, badge) {
    const row = anchor.closest('tr')
      || anchor.closest('li')
      || anchor.closest('[class*="tableRow"]')
      || anchor.closest('[class*="table-row"]');
    if (!row) {
      if (badge) anchor.insertAdjacentElement('afterend', badge);
      return;
    }

    if ([...row.children].some((child) => child.dataset && child.dataset.twLocationCell === '1')) return;

    const cell = document.createElement(row.tagName === 'TR' ? 'td' : 'div');
    cell.className = 'tw-location-cell';
    cell.dataset.twLocationCell = '1';
    cell.dataset.twSortValue = badge ? badge.dataset.locationSort : '';
    cell.dataset.twSortName = anchor.textContent.trim().toLowerCase();
    if (badge) {
      badge.classList.add('tw-in-location');
      cell.appendChild(badge);
    } else {
      const empty = document.createElement('span');
      empty.className = 'tw-location-empty';
      empty.textContent = '—';
      cell.appendChild(empty);
    }
    row.appendChild(cell);
    ensureLocationHeader(row);
  }

  function annotatePage() {
    if (!members.size) return;

    document.querySelectorAll('a[href*="profiles.php"][href*="XID="]').forEach((anchor) => {
      if (anchor.closest('#tw-controls, #tw-settings') || anchor.dataset.twWhereabouts === '1') return;
      // Member rows can link both the avatar and the name. Annotate the readable name only.
      if (!anchor.textContent.trim()) return;
      const id = profileId(anchor);
      const member = members.get(String(id));
      if (!member) return;

      const badge = makeBadge(member);
      anchor.dataset.twWhereabouts = '1';
      placeBadge(anchor, badge);
    });
    if (locationSort) sortLocationRows();
  }

  function clearBadges() {
    document.querySelectorAll('.tw-whereabouts').forEach((badge) => badge.remove());
    document.querySelectorAll('.tw-location-cell, .tw-location-header').forEach((cell) => cell.remove());
    document.querySelectorAll('[data-tw-whereabouts]').forEach((anchor) => delete anchor.dataset.twWhereabouts);
  }

  function scheduleAnnotate() {
    clearTimeout(annotateTimer);
    annotateTimer = setTimeout(annotatePage, 80);
  }

  function setControlState(message, kind) {
    const label = document.querySelector('#tw-controls .tw-control-label');
    if (!label) return;
    label.textContent = message;
    label.dataset.kind = kind || '';
  }

  async function loadMembers(force) {
    if (loading || !getKey()) {
      if (!getKey()) setControlState('Whereabouts: set API key', 'warning');
      return;
    }
    if (!force && Date.now() - lastLoad < REFRESH_MS - 1000) return;

    loading = true;
    setControlState('Whereabouts: loading…', 'loading');
    try {
      members = await fetchMembers();
      lastLoad = Date.now();
      clearBadges();
      annotatePage();
      const located = [...members.values()].filter((member) => {
        const status = member.status || {};
        const state = String(status.state || '').toLowerCase();
        return TRAVEL_STATES.has(state) || state === 'hospital';
      }).length;
      setControlState(`Whereabouts: ${located} located`, 'success');
    } catch (error) {
      setControlState(error.message || 'Whereabouts failed to load', 'error');
    } finally {
      loading = false;
    }
  }

  function updateCountdowns() {
    document.querySelectorAll('.tw-whereabouts[data-until] .tw-eta').forEach((eta) => {
      const badge = eta.closest('.tw-whereabouts');
      const until = Number(badge.dataset.until) || 0;
      eta.textContent = etaText(until, badge.dataset.etaLabel || 'ETA');
    });
  }

  function closeSettings() {
    const panel = document.getElementById('tw-settings');
    if (panel) panel.hidden = true;
  }

  function openSettings() {
    const panel = document.getElementById('tw-settings');
    const input = document.getElementById('tw-key');
    if (!panel || !input) return;
    panel.hidden = false;
    input.value = getKey();
    input.placeholder = 'Your Torn API key';
    input.disabled = false;
    setTimeout(() => input.focus(), 0);
  }

  function installUi() {
    const style = document.createElement('style');
    style.textContent = `
      .tw-whereabouts { display:inline-flex; align-items:center; gap:5px; margin-left:6px; padding:2px 7px; border:1px solid rgba(88,166,255,.38); border-radius:999px; background:rgba(24,95,160,.14); color:#58a6ff; font-size:11px; font-weight:600; line-height:16px; vertical-align:middle; white-space:nowrap; }
      .tw-whereabouts.tw-abroad { border-color:rgba(63,185,80,.4); background:rgba(46,125,50,.14); color:#3fb950; }
      .tw-whereabouts.tw-hospital { color:#d85a63; }
      .tw-whereabouts .tw-eta { padding-left:5px; border-left:1px solid currentColor; opacity:.9; font-variant-numeric:tabular-nums; }
      .tw-location-header, .tw-location-cell { box-sizing:border-box !important; width:94px !important; min-width:94px !important; }
      .tw-location-header { text-align:left !important; }
      div.tw-location-header, li.tw-location-header { display:flex !important; flex:0 0 94px !important; align-items:center; justify-content:flex-start; padding:0 7px; }
      .tw-location-sort { display:inline-flex; align-items:center; gap:3px; margin:0; padding:0; border:0; background:transparent; color:inherit; font:inherit; font-weight:inherit; cursor:pointer; }
      .tw-location-sort:hover { text-decoration:underline; }
      .tw-location-sort-indicator { font-size:9px; opacity:.75; }
      td.tw-location-cell { vertical-align:middle; }
      div.tw-location-cell, li.tw-location-cell { display:flex; flex:0 0 94px !important; align-items:center; justify-content:flex-start; padding:0 7px; }
      .tw-location-empty { color:#888; opacity:.6; }
      .tw-whereabouts.tw-in-location { display:flex; flex-direction:column; align-items:flex-start; justify-content:center; gap:2px; box-sizing:border-box; width:100%; min-width:0; margin:0; padding:4px 0; border:0; border-radius:0; background:transparent; font-size:12px; font-weight:700; line-height:15px; white-space:normal; text-shadow:0 1px 0 rgba(255,255,255,.45); }
      .tw-whereabouts.tw-in-location .tw-location { display:block; max-width:100%; white-space:normal; overflow-wrap:anywhere; word-break:normal; }
      .tw-whereabouts.tw-in-location .tw-eta { padding:0; border:0; color:inherit; opacity:.78; font-size:11px; font-weight:600; line-height:13px; white-space:nowrap; text-shadow:none; }
      #tw-controls { position:fixed; left:12px; bottom:12px; z-index:99998; display:flex; gap:5px; align-items:center; padding:5px; border:1px solid rgba(127,127,127,.35); border-radius:9px; background:rgba(25,25,25,.94); box-shadow:0 3px 14px rgba(0,0,0,.35); font:12px Arial,sans-serif; }
      #tw-controls button { min-height:30px; padding:5px 9px; border:0; border-radius:6px; background:#3c3c3c; color:#eee; cursor:pointer; }
      #tw-controls button:hover { background:#4b4b4b; }
      #tw-controls .tw-control-label[data-kind="success"] { color:#65c466; }
      #tw-controls .tw-control-label[data-kind="warning"] { color:#e3b341; }
      #tw-controls .tw-control-label[data-kind="error"] { color:#f47067; max-width:240px; }
      #tw-settings[hidden] { display:none; }
      #tw-settings { position:fixed; inset:0; z-index:99999; display:flex; align-items:center; justify-content:center; padding:15px; background:rgba(0,0,0,.58); font:14px Arial,sans-serif; }
      #tw-settings .tw-card { width:min(390px, 100%); padding:16px; border:1px solid #555; border-radius:10px; background:#222; color:#eee; box-shadow:0 8px 30px rgba(0,0,0,.5); }
      #tw-settings h3 { margin:0 0 8px; font-size:17px; }
      #tw-settings p { margin:0 0 12px; color:#bbb; line-height:1.4; }
      #tw-settings input { box-sizing:border-box; width:100%; padding:9px; border:1px solid #666; border-radius:6px; background:#111; color:#fff; }
      #tw-settings .tw-actions { display:flex; justify-content:flex-end; gap:7px; margin-top:12px; }
      #tw-settings button { padding:7px 12px; border:0; border-radius:6px; background:#444; color:#fff; cursor:pointer; }
      #tw-settings button.tw-primary { background:#2878b9; }
      @media (max-width:600px) {
        #tw-controls { left:6px; bottom:6px; }
        #tw-controls .tw-control-label { max-width:145px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .tw-whereabouts { margin-left:4px; padding:1px 5px; font-size:11px; }
        .tw-location-header, .tw-location-cell { width:84px !important; min-width:84px !important; }
        div.tw-location-header, li.tw-location-header { flex-basis:84px !important; padding:0 4px; }
        div.tw-location-cell, li.tw-location-cell { flex-basis:84px !important; padding:0 4px; }
      }
    `;
    document.head.appendChild(style);

    const controls = document.createElement('div');
    controls.id = 'tw-controls';
    controls.innerHTML = '<button type="button" class="tw-control-label">Whereabouts</button><button type="button" class="tw-refresh" title="Refresh whereabouts">↻</button><button type="button" class="tw-config" title="API key settings">⚙</button>';
    document.body.appendChild(controls);

    const settings = document.createElement('div');
    settings.id = 'tw-settings';
    settings.hidden = true;
    settings.innerHTML = `
      <div class="tw-card" role="dialog" aria-modal="true" aria-labelledby="tw-title">
        <h3 id="tw-title">Faction whereabouts</h3>
        <p>A public Torn API key is sufficient. It is stored only in this browser.</p>
        <input id="tw-key" type="password" autocomplete="off" spellcheck="false" aria-label="Torn API key">
        <div class="tw-actions">
          <button type="button" class="tw-cancel">Cancel</button>
          <button type="button" class="tw-clear">Clear</button>
          <button type="button" class="tw-primary tw-save">Save &amp; load</button>
        </div>
      </div>`;
    document.body.appendChild(settings);

    controls.querySelector('.tw-control-label').addEventListener('click', () => {
      if (getKey()) loadMembers(true);
      else openSettings();
    });
    controls.querySelector('.tw-refresh').addEventListener('click', () => loadMembers(true));
    controls.querySelector('.tw-config').addEventListener('click', openSettings);
    settings.querySelector('.tw-cancel').addEventListener('click', closeSettings);
    settings.querySelector('.tw-clear').addEventListener('click', () => {
      saveKey('');
      members.clear();
      clearBadges();
      closeSettings();
      setControlState('Whereabouts: set API key', 'warning');
    });
    settings.querySelector('.tw-save').addEventListener('click', () => {
      saveKey(document.getElementById('tw-key').value.trim());
      closeSettings();
      lastLoad = 0;
      loadMembers(true);
    });
    settings.addEventListener('click', (event) => { if (event.target === settings) closeSettings(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeSettings(); });
  }

  installUi();

  const observer = new MutationObserver(scheduleAnnotate);
  observer.observe(document.body, { childList: true, subtree: true });

  if (getKey()) loadMembers(true);
  else setControlState('Whereabouts: set API key', 'warning');

  setInterval(updateCountdowns, 1000);
  setInterval(() => { if (!document.hidden) loadMembers(false); }, REFRESH_MS);
  window.addEventListener('hashchange', () => {
    lastLoad = 0;
    clearBadges();
    loadMembers(true);
  });
})();
