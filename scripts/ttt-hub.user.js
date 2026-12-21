// ==UserScript==
// @name         TTT Hub
// @namespace    https://torn.euphoric.live/
// @version      0.13.14
// @description  TTT notices, reminders and price highlights. Optionally track merits, honors, medals, prayers and city shop buys directly from Torn.
// @author       EuphoricAU
// @match        https://www.torn.com/*
// @match        https://torn.com/*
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
// @connect      ttt-connect-production.up.railway.app
// @connect      127.0.0.1
// @connect      api.torn.com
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
  const VERSION = '0.13.14';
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

  // Device settings (position, theme, alerts, Auto Connect and the purchase toggles) stay on this device: they are
  // never synced and hold no key, token or other credential. Each save carries savedAt, so the newest copy wins.
  // Torn PDA: GM storage may be missing or empty in a new tab and gives no cross-tab change events, so the same
  // settings object is also mirrored in this origin's localStorage, and tabs re-read it on resume and while visible.
  const DEVICE_MIRROR = 'ttt.hub.device.v1';
  // GM helpers can be available in one PDA tab but absent in another.
  const mirrorDevice = IS_PDA;
  const plainSaved = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
  const savedStamp = (value) => (Number.isSafeInteger(value?.savedAt) && value.savedAt > 0 && value.savedAt <= Date.now() + 86400000 ? value.savedAt : 0);
  function readMirror() {
    if (!mirrorDevice) return null;
    try { return plainSaved(JSON.parse(localStorage.getItem(DEVICE_MIRROR))); } catch (_) { return null; }
  }
  function writeMirror(value) {
    if (!mirrorDevice) return;
    try { localStorage.setItem(DEVICE_MIRROR, JSON.stringify(value)); } catch (_) { /* GM storage still has it */ }
  }
  function storedSettings() {
    const gm = plainSaved(load(SETTINGS_KEY, null));
    const mirror = readMirror();
    return mirror && (!gm || savedStamp(mirror) > savedStamp(gm)) ? mirror : gm || {};
  }
  function loadSettings() {
    const saved = storedSettings();
    const fraction = (value, fallback) => (Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback);
    return {
      dock: ['left', 'right', 'float'].includes(saved.dock) ? saved.dock : DEFAULTS.dock,
      edgeY: fraction(saved.edgeY, DEFAULTS.edgeY),
      floatX: fraction(saved.floatX, DEFAULTS.floatX),
      floatY: fraction(saved.floatY, DEFAULTS.floatY),
      desktopAlerts: saved.desktopAlerts === true,
      ownButtons: saved.ownButtons && typeof saved.ownButtons === 'object' ? { ...saved.ownButtons } : {},
      theme: Object.hasOwn(THEMES, saved.theme) ? saved.theme : DEFAULT_THEME,
      // Device-local, never synced: resume a previously linked TTT Connect session and tracking on page open.
      autoConnect: saved.autoConnect !== false,
      // Device-local purchase assist, off unless the player turns it on here. Never synced.
      autoQty: saved.autoQty === true,
      desktopBazaar: saved.desktopBazaar !== false,
      // 1-Click Buy (No Confirmation): 'off' (default), 'eligible' (buy ceiling plus any resale source opted into below)
      // or 'all'. 0.13.5 called the restricted mode 'ceiling'; it becomes 'eligible' with both resale sources still off,
      // so nothing that wasn't eligible before becomes eligible. Device-local.
      oneClick: saved.oneClick === 'ceiling' ? 'eligible' : ['off', 'eligible', 'all'].includes(saved.oneClick) ? saved.oneClick : 'off',
      // Quick buy resale sources (Auto Populate QTY and the Eligible mode): profitable Torn NPC and overseas Export
      // deals. Each is off unless the player turns it on here. Device-local, never synced.
      resaleNpc: saved.resaleNpc === true,
      resaleExport: saved.resaleExport === true,
      savedAt: savedStamp(saved),
    };
  }
  let settings = loadSettings();
  // Seed from a pre-0.13.12 record only. Never publish a new tab's defaults.
  if (mirrorDevice && !settings.savedAt && Object.keys(storedSettings()).length) settings.savedAt = 1;
  // What this tab last read or wrote. A save writes only the fields this tab changed since then, over the latest
  // stored copy, so a stale tab (a drag in an old PDA tab, say) never puts back options changed elsewhere.
  let settingsBase = JSON.parse(JSON.stringify(settings));
  function saveSettings() {
    const latest = loadSettings();
    const next = { ...latest, ownButtons: { ...latest.ownButtons } };
    for (const key of Object.keys(settings)) {
      if (key !== 'ownButtons' && key !== 'savedAt' && settings[key] !== settingsBase[key]) next[key] = settings[key];
    }
    for (const id of new Set([...Object.keys(settings.ownButtons), ...Object.keys(settingsBase.ownButtons)])) {
      if (Boolean(settings.ownButtons[id]) === Boolean(settingsBase.ownButtons[id])) continue;
      if (settings.ownButtons[id]) next.ownButtons[id] = true; else delete next.ownButtons[id];
    }
    next.savedAt = Math.max(Date.now(), latest.savedAt + 1);
    settings = next;
    settingsBase = JSON.parse(JSON.stringify(next));
    save(SETTINGS_KEY, next);
    writeMirror(next);
  }
  // Transient PDA GM storage: put the newest copy back wherever it is missing or older.
  if (mirrorDevice && settings.savedAt) {
    if (savedStamp(plainSaved(load(SETTINGS_KEY, null))) !== settings.savedAt) save(SETTINGS_KEY, settings);
    if (savedStamp(readMirror()) !== settings.savedAt) writeMirror(settings);
  }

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
  // Companion data lives in a separate, narrowly scoped store. Shared preferences arrive only through a
  // verified TTT Connect session; no page (the Dashboard included) can read or write them through events.
  const PREF = 'ttt.hub.companion.v1';
  const ITEMS = 'ttt.hub.items.v1';
  const destinations = new Set(['Mexico', 'Hawaii', 'South Africa', 'Japan', 'China', 'Argentina',
    'Switzerland', 'Canada', 'United Kingdom', 'UAE', 'Cayman Islands']);
  const countriesByName = new Map(Array.from(destinations, country => [country.toLowerCase(), country]));
  countriesByName.set('united arab emirates', 'UAE');
  const validExport = item => destinations.has(item?.exportCountry) && positive(item.exportSell);
  const hasQuotes = item => positive(item.sell) || validExport(item);
  const LEGACY_DAILY = 'ttt.hub.daily.v1'; // 0.10 and older: progress the Dashboard pushed. Cleared on start.
  const MUTED = 'ttt.hub.dismissed.v1';
  const dayKey = () => new Date().toISOString().slice(0, 10);
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const itemId = id => /^[1-9]\d{0,15}$/.test(String(id)) && positive(Number(id));
  const timestamp = n => Number.isSafeInteger(n) && n >= 0 && n <= Date.now() + 60000;
  // Listing price rules (optional hub.pricing): item ID -> { market?, bazaar? }, each venue exactly
  // { flat: dollars }, { mv: basis points of market value, 1..1000000 (105% = 10500) } or
  // { avg: basis points of average cost, cost: the dollars the Dashboard last worked out from its Finance log }, or
  // for the Item Market only, the shared profit-after-fees rule { net: profit on cost in basis points (0..1000000),
  // cost?: whole dollars, fee: market fee in basis points (0..9999) }: gross = ceil(cost × (10000 + net) / (10000 − fee)),
  // exactly as TTT Connect's net_target. A rule whose price would pass Number.MAX_SAFE_INTEGER is invalid; without
  // cost (no purchase history yet) it fills nothing rather than assume zero.
  // Item counts match TTT Connect's MAX_ITEMS: a payload safety bound well above Torn's whole catalogue.
  const MAX_ITEMS = 10000;
  const isPlain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  function pricingVenue(venue, where) {
    if (!isPlain(venue)) return null;
    const keys = Object.keys(venue);
    if (keys.length === 2 && keys.includes('avg') && keys.includes('cost')) {
      return Number.isInteger(venue.avg) && venue.avg >= 1 && venue.avg <= 1000000 && positive(venue.cost) ? { avg: venue.avg, cost: venue.cost } : null;
    }
    if (keys.includes('net')) {
      if (where !== 'market' || !keys.includes('fee') || !keys.every(k => ['net', 'fee', 'cost'].includes(k))) return null;
      const { net, fee, cost } = venue;
      if (!Number.isSafeInteger(net) || net < 0 || net > 1000000 || !Number.isSafeInteger(fee) || fee < 0 || fee > 9999) return null;
      if (!keys.includes('cost')) return { net, fee };
      if (!positive(cost) || !netPrice({ net, cost, fee })) return null;
      return { net, cost, fee };
    }
    if (keys.length !== 1) return null;
    if (keys[0] === 'flat' && positive(venue.flat)) return { flat: venue.flat };
    if (keys[0] === 'mv' && Number.isInteger(venue.mv) && venue.mv >= 1 && venue.mv <= 1000000) return { mv: venue.mv };
    return null;
  }
  function pricingRules(data) {
    if (!isPlain(data)) return null;
    const entries = Object.entries(data);
    if (entries.length > MAX_ITEMS) return null;
    const rules = {};
    for (const [id, rule] of entries) {
      if (!/^[1-9]\d{0,9}$/.test(id) || !isPlain(rule)) return null;
      const venues = Object.keys(rule);
      if (!venues.length || venues.some(v => v !== 'market' && v !== 'bazaar')) return null;
      rules[id] = {};
      for (const v of venues) {
        const clean = pricingVenue(rule[v], v);
        if (!clean) return null;
        rules[id][v] = clean;
      }
    }
    return rules;
  }
  // ---- Per-item stamps (hub.stamps), shared with the Dashboard and TTT Connect ----
  // { prayer, shops, npc, targets: {id: t}, pricing: {id: t}, removed?: {targets?: {id: t}, pricing?: {id: t}} } in epoch ms.
  // Copies merge item by item and the newer time wins. A missing item never means "delete": only a newer tombstone in
  // `removed` does. So a lost or unreadable copy on this device can't wipe the settings saved in TTT Connect.
  const TOGGLES = ['prayer', 'shops', 'npc'];
  const LISTS = ['targets', 'pricing'];
  const TOMBSTONE_MS = 90 * 86400000;
  const MAX_TOMBSTONES = 2000;
  const timeOk = n => Number.isSafeInteger(n) && n >= 0;
  const byId = (a, b) => Number(a) - Number(b) || (a < b ? -1 : a > b ? 1 : 0);
  const sorted = map => Object.fromEntries(Object.keys(map).sort(byId).map(k => [k, map[k]]));
  const stableJson = v => Array.isArray(v) ? `[${v.map(stableJson).join(',')}]`
    : isPlain(v) ? `{${Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableJson(v[k])).join(',')}}` : JSON.stringify(v);
  // Clean stamps for a clean copy s: every live setting gets a time (updatedAt when it has none). A tombstone counts only
  // if it is newer than the copy's own item, which it then removes. Bad stamps are dropped, never fatal.
  function cleanStamps(raw, s) {
    const out = {};
    for (const k of TOGGLES) out[k] = timeOk(raw[k]) ? raw[k] : s.updatedAt;
    const removed = {};
    for (const list of LISTS) {
      const given = isPlain(raw[list]) ? raw[list] : {}, items = s[list] || {};
      out[list] = {};
      for (const id of Object.keys(items)) out[list][id] = timeOk(given[id]) ? given[id] : s.updatedAt;
      const gone = isPlain(raw.removed) && isPlain(raw.removed[list]) ? raw.removed[list] : {};
      const tombs = Object.entries(gone).filter(([id, t]) => /^[1-9]\d{0,15}$/.test(id) && timeOk(t) && !(id in items && t <= out[list][id]))
        .sort((x, y) => y[1] - x[1] || byId(x[0], y[0])).slice(0, MAX_TOMBSTONES);
      for (const [id, t] of tombs) {
        if (id in items) { delete items[id]; delete out[list][id]; }
        (removed[list] = removed[list] || {})[id] = t;
      }
      out[list] = sorted(out[list]);
      if (removed[list]) removed[list] = sorted(removed[list]);
    }
    if (Object.keys(removed).length) out.removed = removed;
    return out;
  }
  // Stamps for a copy saved before stamps existed: everything changed at its updatedAt.
  function fullStamps(s) {
    const out = {};
    for (const k of TOGGLES) out[k] = s.updatedAt;
    for (const list of LISTS) out[list] = Object.fromEntries(Object.keys(s[list] || {}).map(id => [id, s.updatedAt]));
    return out;
  }
  // A clean copy in one fixed key order (so JSON.stringify compares copies), or null if targets or pricing are invalid.
  // updatedAt may be ahead of this device's clock: TTT Connect sets it by its own clock.
  function preferences(data) {
    if (!timeOk(data?.updatedAt) || !TOGGLES.every(k => typeof data[k] === 'boolean')
      || !data.targets || typeof data.targets !== 'object' || Array.isArray(data.targets)) return null;
    const entries = Object.entries(data.targets);
    if (entries.length > MAX_ITEMS || entries.some(([id, price]) => !itemId(id) || !positive(price))) return null;
    const { updatedAt, prayer, shops, npc } = data;
    const result = { updatedAt, prayer, shops, npc, targets: sorted(Object.fromEntries(entries.map(([id, p]) => [String(Number(id)), p]))) };
    if (Object.hasOwn(data, 'pricing')) {
      const pricing = pricingRules(data.pricing);
      if (!pricing) return null;
      result.pricing = sorted(pricing);
    }
    if (isPlain(data.stamps)) result.stamps = cleanStamps(data.stamps, result);
    return result;
  }
  const readPrefs = () => preferences(load(PREF, null)) ||
    { updatedAt: 0, prayer: false, shops: false, npc: true, targets: {} };
  // Merge two copies setting by setting and item by item, as TTT Connect and the Dashboard do. `remote` is the saved
  // copy and wins ties. A copy without stamps counts as changed at its updatedAt, but only where its value differs,
  // and its missing items and removals say nothing. Tombstones older than 90 days are dropped.
  function mergeHub(local, remote, now = Date.now()) {
    const a = preferences(local) || readPrefsDefault(), b = preferences(remote) || readPrefsDefault();
    const aOld = !a.stamps, bOld = !b.stamps, oneOld = aOld !== bOld;
    const sa = a.stamps || fullStamps(a), sb = b.stamps || fullStamps(b);
    const pick = (x, y, same) => !x ? y : !y ? x : same && oneOld ? (aOld ? y : x) : x.t > y.t ? x : y;
    const out = { updatedAt: Math.max(a.updatedAt, b.updatedAt) };
    const stamps = {};
    for (const k of TOGGLES) {
      const w = pick({ v: a[k], t: sa[k] }, { v: b[k], t: sb[k] }, a[k] === b[k]);
      out[k] = w.v; stamps[k] = w.t; out.updatedAt = Math.max(out.updatedAt, w.t);
    }
    const removed = {};
    for (const list of LISTS) {
      const read = (c, st, old) => {
        const m = new Map(Object.entries(c[list] || {}).map(([id, v]) => [id, { v, t: st[list][id] }]));
        if (!old) for (const [id, t] of Object.entries(st.removed?.[list] || {})) if (!m.has(id) || t > m.get(id).t) m.set(id, { gone: true, t });
        return m;
      };
      const ma = read(a, sa, aOld), mb = read(b, sb, bOld);
      const live = [], tombs = [];
      for (const id of new Set([...mb.keys(), ...ma.keys()])) {
        const x = ma.get(id), y = mb.get(id);
        const w = pick(x, y, Boolean(x && y && !x.gone && !y.gone && stableJson(x.v) === stableJson(y.v)));
        (w.gone ? tombs : live).push([id, w]);
      }
      live.sort((x, y) => y[1].t - x[1].t); // over the limit, the newest items stay
      const values = {};
      stamps[list] = {};
      for (const [id, w] of live.slice(0, MAX_ITEMS)) { values[id] = w.v; stamps[list][id] = w.t; out.updatedAt = Math.max(out.updatedAt, w.t); }
      if (list === 'targets' || a.pricing || b.pricing || live.length) out[list] = values;
      const kept = tombs.filter(([, w]) => w.t >= now - TOMBSTONE_MS).sort((x, y) => y[1].t - x[1].t).slice(0, MAX_TOMBSTONES);
      if (kept.length) {
        removed[list] = Object.fromEntries(kept.map(([id, w]) => [id, w.t]));
        for (const [, w] of kept) out.updatedAt = Math.max(out.updatedAt, w.t);
      }
    }
    if (Object.keys(removed).length) stamps.removed = removed;
    out.stamps = stamps;
    return preferences(out);
  }
  function readPrefsDefault() { return { updatedAt: 0, prayer: false, shops: false, npc: true, targets: {} }; }
  // Stamp an edit made on this device: changed settings and items get time t, removed items get a tombstone.
  function stampEdit(current, next, t) {
    const st = JSON.parse(JSON.stringify(current.stamps || fullStamps(current)));
    for (const k of TOGGLES) if (next[k] !== current[k]) st[k] = t;
    for (const list of LISTS) {
      const before = current[list] || {}, after = next[list] || {};
      st[list] = st[list] || {};
      for (const [id, v] of Object.entries(after)) {
        if (id in before && stableJson(before[id]) === stableJson(v)) continue;
        st[list][id] = t;
        if (st.removed?.[list]) delete st.removed[list][id];
      }
      for (const id of Object.keys(before)) {
        if (id in after) continue;
        delete st[list][id];
        st.removed = st.removed || {};
        (st.removed[list] = st.removed[list] || {})[id] = t;
      }
      if (st.removed?.[list] && !Object.keys(st.removed[list]).length) delete st.removed[list];
    }
    if (st.removed && !Object.keys(st.removed).length) delete st.removed;
    return st;
  }

  if (!['https://www.torn.com', 'https://torn.com'].includes(location.origin)) return;
  let prefs = readPrefs();
  let muted = load(MUTED, {});
  // Shop prices come only from Torn itself. A catalogue the Dashboard handed over (0.10 and older) is dropped.
  const tornCatalogue = data => (data?.source === 'torn' ? data : {});
  if (load(ITEMS, null)?.items && load(ITEMS, null).source !== 'torn') save(ITEMS, {});
  if (load(LEGACY_DAILY, null)) save(LEGACY_DAILY, null);
  let catalogueData = tornCatalogue(load(ITEMS, {}));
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
  const dashboardBase = BASE_URL.startsWith('http://127.0.0.1:8765') ? 'http://127.0.0.1:3003/' : DASHBOARD_URL;
  const companionUrl = dashboardBase + '#hub';
  const pricingUrl = dashboardBase + '#pricing'; // Dashboard > Finance > Pricing
  // Torn PDA injects this placeholder at runtime. Keep it out of storage,
  // URLs and DOM events. Tracking requires separate opt-in.
  const pdaKey = '###PDA-APIKEY###';
  const pdaAccess = /^[a-zA-Z0-9]{16}$/.test(pdaKey);
  const hasPayouts = () => catalogueData.items?.some(hasQuotes);
  let loadingPrices = false, priceMessage = '', retryAt = 0;
  // Torn's API v2 torn/items: value.shops[] = { shop, country, buy_price, sell_price }. Country is matched without
  // regard to case or spaces and a price may arrive as a number or a numeric string, as the Dashboard reads them.
  // The shop paying the most is kept with its quote; on a tie the first listed shop keeps it.
  const quote = value => {
    const n = typeof value === 'string' && /^\s*\$?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*$/.test(value) ? Number(value.replace(/[$,\s]/g, '')) : value;
    return typeof n === 'number' && Number.isFinite(n) && n >= 1 ? (Number.isSafeInteger(Math.floor(n)) ? Math.floor(n) : 0) : 0;
  };
  const CATALOGUE_VERSION = 2; // 2: shop identity kept (sellShop, exportShop). Older caches refresh once a key allows.
  function shopItems(items) {
    if (!Array.isArray(items)) return [];
    const result = [];
    for (const item of items) {
      if (!itemId(item?.id) || typeof item.name !== 'string') continue;
      const value = item.value || {};
      let sell = 0, sellShop = '', exportSell = 0, exportCountry = '', exportShop = '';
      if (Array.isArray(value.shops)) {
        for (const shop of value.shops) {
          const price = quote(shop?.sell_price);
          if (!price) continue;
          const where = String(shop.country ?? '').trim().toLowerCase();
          const label = cleanText(shop.shop, 60);
          if (where === 'torn') {
            if (price > sell) { sell = price; sellShop = label; }
          } else if (price > exportSell) {
            const country = countriesByName.get(where);
            if (!country) continue;
            exportSell = price;
            exportCountry = country;
            exportShop = label;
          }
        }
      } else sell = quote(value.sell_price);
      result.push({ id: Number(item.id), name: cleanText(item.name, 100), sell, sellShop, exportSell, exportCountry, exportShop,
        ...(quote(value.market_price) ? {marketValue:quote(value.market_price)} : {}) });
    }
    return result;
  }
  function useCatalog(data) {
    catalogueData = data;
    prices = new Map(data.items?.map(i => [i.id, i]));
    if (listingVenue()) schedulePriceFill();
    names = nameIndex();
    priceMessage = '';
    scheduleScan();
    scheduleRender();
  }
  // Public item data straight from api.torn.com, with PDA's key or the player's own tracking key in the
  // Authorization header only. Nothing else supplies prices.
  const priceKey = () => (pdaAccess ? pdaKey : trackingOn() ? trackingKey() : '');
  async function refreshPrices(force = false) {
    const key = priceKey();
    const cached = () => hasPayouts() ? ` Using shop prices from ${new Date(catalogueData.updatedAt).toLocaleString()}.` : ' No shop prices on this device yet.';
    if (!tornKey(key)) {
      diagnose('quotes', (IS_PDA ? 'No Torn key from PDA for shop prices. Set it in PDA and reload.' : 'No Torn key for shop prices on this device. Add one in Settings › General.') + cached());
      return;
    }
    // Auto Connect off: no Torn request until the player starts tracking or asks for prices on this page.
    if (!force && !trackingActive) {
      if (!settings.autoConnect) diagnose('quotes', 'Auto Connect is off, so shop prices load only when you choose Refresh shop prices.' + cached());
      return;
    }
    if (loadingPrices || Date.now() < retryAt) return;
    if (!force && catalogueData.v === CATALOGUE_VERSION && hasPayouts() &&
        (!prefs.pricing || catalogueData.items.some(i=>i.marketValue)) && Date.now() - catalogueData.updatedAt < 86400000) {
      diagnose('quotes', 'Up to date.' + cached());
      return;
    }
    loadingPrices = true;
    retryAt = Date.now() + 60000;
    try {
      // Desktop userscript requests stay outside page fetch wrappers and page CSP.
      const data = await tornRead('torn/items', {}, key);
      if (key !== priceKey()) return;
      const items = shopItems(data?.items);
      if (!items.some(hasQuotes)) throw new Error();
      diagnose('quotes', `Loaded ${items.filter(i => i.sell > 0).length} NPC and ${items.filter(validExport).length} Export quotes from Torn.`);
      const next = { source: 'torn', v: CATALOGUE_VERSION, updatedAt: Date.now(), items };
      save(ITEMS, next);
      useCatalog(next);
    } catch {
      priceMessage = 'Could not load Torn shop prices. Check your Torn key and retry in a minute.';
      diagnose('quotes', 'Torn returned no usable shop prices. Check the key and its access level, then retry in a minute.' + cached());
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
    if (tornKey(priceKey())) return 'Open the Item Market or a bazaar to load shop prices.';
    if (IS_PDA) return 'No shop prices. Set a Torn key in PDA and reload this tab.';
    return 'No shop prices. Add a Torn API key in Settings › General to load them from Torn.';
  }

  function updatePrefs(changes) {
    const current = readPrefs();
    const t = Math.max(current.updatedAt + 1, Date.now());
    const next = { ...current, ...changes, updatedAt: t };
    next.stamps = stampEdit(current, next, t);
    prefs = preferences(next) || current;
    save(PREF, prefs);
    scheduleScan();
    scheduleRender();
    connectChanged();
  }
  // ---- Progress tracking with the player's own Torn key ----
  // The key lives in memory by default (PDA's injected key is used as is). Only with an explicit tick is it
  // remembered, and then only in this script's isolated Tampermonkey storage. Tracking uses api.torn.com
  // with the Authorization header and redirects refused. An explicit sync action also sends the key once
  // to Connect for verification. Never include it in a URL, log or page event.
  const TRACK_KEY = 'ttt.hub.tracking.v1'; // counts, access and log-type ids (no key)
  const TRACK_SECRET = 'ttt.hub.trackingKey.v1'; // the remembered key, isolated GM storage only
  const TRACK_API = 'https://api.torn.com/v2';
  const TRACK_STALE = 10 * 60 * 1000; // opening Notices refreshes data older than this
  const TRACK_GAP = 60 * 1000; // at most one refresh a minute, manual or not
  const TRACK_LOG_PAGES = 3; // per log filter, per refresh
  const canRemember = hasGM && !IS_PDA;
  const tornKey = (value) => typeof value === 'string' && /^[A-Za-z0-9]{16}$/.test(value);
  let trackMemoryKey = canRemember && tornKey(load(TRACK_SECRET, '')) ? load(TRACK_SECRET, '') : '';
  let trackRemembered = Boolean(trackMemoryKey); // this tab's key is the remembered one
  let trackBusy = false, trackMessage = '', trackLastRun = 0;

  function blankTracking() {
    return { player: 0, access: '', fetchedAt: 0, day: '', merits: null, honors: null, medals: null,
      prayed: null, prayedAt: 0, prayerCheckedAt: 0, buys: null, buysAtLeast: false, reasons: {}, usePda: false, cap: 100, types: null };
  }
  function loadTracking() {
    const raw = load(TRACK_KEY, null);
    const t = { ...blankTracking(), ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) };
    const pair = (v, a, b) => (v && Number.isSafeInteger(v[a]) && v[a] >= 0 && (v[b] === null || (Number.isSafeInteger(v[b]) && v[b] >= 0)) ? { [a]: v[a], [b]: v[b] } : null);
    t.player = positive(t.player) ? t.player : 0;
    t.access = typeof t.access === 'string' ? t.access.slice(0, 40) : '';
    t.fetchedAt = timestamp(t.fetchedAt) ? t.fetchedAt : 0;
    t.day = /^\d{4}-\d{2}-\d{2}$/.test(t.day) ? t.day : '';
    t.merits = pair(t.merits, 'available', 'used');
    t.honors = pair(t.honors, 'owned', 'total');
    t.medals = pair(t.medals, 'owned', 'total');
    t.prayed = typeof t.prayed === 'boolean' ? t.prayed : null;
    t.prayedAt = positive(t.prayedAt) && t.prayedAt * 1000 <= Date.now() + 60000 ? t.prayedAt : 0;
    t.prayerCheckedAt = positive(t.prayerCheckedAt) && t.prayerCheckedAt * 1000 <= Date.now() + 60000 ? t.prayerCheckedAt : 0;
    if (!t.prayerCheckedAt) { t.prayed = null; t.prayedAt = 0; } // 0.12 and older: "prayed today" carries no time
    if (!t.prayedAt && t.prayed === true) t.prayed = null; // 0.12 and older: "prayed today" carries no time
    t.buys = Number.isSafeInteger(t.buys) && t.buys >= 0 ? t.buys : null;
    t.buysAtLeast = t.buysAtLeast === true;
    t.reasons = t.reasons && typeof t.reasons === 'object' && !Array.isArray(t.reasons) ? t.reasons : {};
    t.usePda = t.usePda === true;
    t.cap = positive(t.cap) && t.cap <= 10000 ? t.cap : 100;
    if (!t.types || typeof t.types !== 'object' || !timestamp(t.types.at)) t.types = null;
    return t;
  }
  let tracking = loadTracking();
  function saveTracking(next) {
    tracking = next;
    // Tab-only keys and injected PDA keys must not leave player data for another account.
    save(TRACK_KEY, trackRemembered ? next : {
      ...blankTracking(), cap:next.cap, types:next.types, usePda:next.usePda
    });
  }

  // The key used for tracking: PDA's injected key when the player chose it, else the typed or remembered one.
  const trackingKey = () => (pdaAccess && tracking.usePda ? pdaKey : trackMemoryKey);
  const trackingOn = () => tornKey(trackingKey());

  // Forget the key everywhere and drop data that belonged to it. Log-type ids and the cap are public, so they stay.
  function forgetTrackingKey(message = 'Key forgotten. Tracking stopped.') {
    trackMemoryKey = '';
    trackRemembered = false;
    if (canRemember) save(TRACK_SECRET, '');
    saveTracking({ ...blankTracking(), cap: tracking.cap, types: tracking.types });
    trackMessage = message;
    scheduleRender();
  }
  // A new key: clear the old player's figures straight away, so nothing stale shows under the new key.
  function useTrackingKey(key, remember) {
    if (!tornKey(key)) { trackMessage = 'A Torn API key is 16 letters and digits.'; scheduleRender(); return; }
    trackMemoryKey = key;
    trackRemembered = canRemember && remember;
    if (canRemember) save(TRACK_SECRET, trackRemembered ? key : '');
    saveTracking({ ...blankTracking(), cap: tracking.cap, types: tracking.types });
    trackMessage = '';
    trackLastRun = 0;
    trackingActive = true;
    scheduleScan();
    return refreshTracking(true);
  }

  // One GET to api.torn.com. The key goes only in the Authorization header; query values come from this code.
  function tornTrack(path, params = {}) {
    const key = trackingKey();
    if (!tornKey(key) || key !== activeTrackKey) return Promise.reject(new Error('Tracking stopped'));
    return tornRead(path, params, key);
  }
  function tornRead(path, params, key) {
    const query = new URLSearchParams({ ...params, comment: 'TTTHub' });
    const url = `${TRACK_API}/${path}?${query}`;
    const fail = (code) => { const error = new Error('Torn API'); error.code = code; return error; };
    const parse = (status, text, finalUrl) => {
      if (finalUrl && !String(finalUrl).startsWith(TRACK_API + '/')) throw fail('redirect');
      let body;
      try { body = JSON.parse(text); } catch (_) { throw fail('unreadable'); }
      if (body?.error) throw fail(Number(body.error.code) || 'torn');
      if (status < 200 || status >= 300) throw fail('http');
      return body;
    };
    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise((resolve, reject) => GM_xmlhttpRequest({
        method: 'GET', url, timeout: 15000, anonymous: true, redirect: 'error',
        headers: { Authorization: 'ApiKey ' + key, Accept: 'application/json' },
        onload: (r) => { try { resolve(parse(r.status, r.responseText, r.finalUrl)); } catch (error) { reject(error); } },
        onerror: () => reject(fail('network')), ontimeout: () => reject(fail('network')),
      }));
    }
    return fetch(url, { headers: { Authorization: 'ApiKey ' + key }, credentials: 'omit', redirect: 'error', cache: 'no-store' })
      .catch(() => { throw fail('network'); })
      .then(async (r) => parse(r.status, await r.text(), r.url));
  }
  function trackReason(error) {
    const code = error?.code;
    if (code === 2) return 'Torn says this key is incorrect.';
    if (code === 16) return 'Needs a higher access level.';
    if (code === 5) return 'Too many requests. Try again in a minute.';
    if (code === 13 || code === 18) return 'Torn has paused this key.';
    if (code === 'network') return 'Torn could not be reached.';
    if (code === 'redirect') return 'Torn sent a redirect, so it was refused.';
    return 'Torn sent an unexpected reply.';
  }

  // Log filters, as the Dashboard finds them: log types titled "pray" (else the church category, checked by
  // title), and city shop purchases (a shop buy that is not abroad, bazaar, market, auction, points, faction,
  // company or travel). Log-type ids are public and cached for a week.
  const CITY_SHOP = (title) => /shop/i.test(title) && /buy|bought|purchase/i.test(title) && !/abroad|bazaar|market|auction|point|faction|company|travel/i.test(title);
  async function logFilters() {
    if (tracking.types && Date.now() - tracking.types.at < 7 * 86400000) return tracking.types;
    const titled = (list) => (Array.isArray(list) ? list : []).map((t) => ({ id: Number(t?.id), title: String(t?.title || '') })).filter((t) => positive(t.id));
    const types = titled((await tornTrack('torn/logtypes')).logtypes);
    let prayer = types.filter((t) => /pray/i.test(t.title)).map((t) => t.id);
    let prayerCat = 0;
    if (!prayer.length) {
      const cat = titled((await tornTrack('torn/logcategories')).logcategories).find((c) => /church|pray/i.test(c.title));
      prayerCat = cat ? cat.id : 0;
    }
    const shop = types.filter((t) => CITY_SHOP(t.title)).map((t) => t.id);
    const next = { at: Date.now(), prayer: prayer.slice(0, 50), prayerCat, shop: shop.slice(0, 50) };
    tracking = { ...tracking, types: next };
    return next;
  }
  // Older page of a log read: only the nanostamp or `to` cursor is taken from Torn's link, never the link itself.
  function olderPage(response) {
    try {
      const params = new URL(response?._metadata?.links?.prev || '', TRACK_API).searchParams;
      const stamp = params.get('nanostamp'), to = params.get('to');
      if (stamp && /^\d+$/.test(stamp)) return { nanostamp: stamp };
      if (to && /^\d+$/.test(to)) return { to };
    } catch (_) { /* no older page */ }
    return null;
  }
  // Items in one city shop purchase entry, without assuming one exact shape (as the Dashboard does).
  function shopQuantity(entry) {
    const data = entry?.data || {};
    for (const k of ['quantity', 'qty', 'items_bought', 'count']) { const n = Number(data[k]); if (Number.isSafeInteger(n) && n > 0) return n; }
    const list = Array.isArray(data.items) ? data.items : [];
    const sum = list.reduce((total, item) => total + (Number(item?.qty ?? item?.quantity ?? item?.amount) || 1), 0);
    return sum > 0 ? sum : 1;
  }
  // Read today's (TCT) entries for one filter, at most TRACK_LOG_PAGES pages. complete=false when cut short.
  async function readToday(filter, from) {
    const entries = [];
    const seen = new Set();
    let cursor = null;
    for (let page = 0; page < TRACK_LOG_PAGES; page++) {
      const response = await tornTrack('user/log', { ...filter, from, limit: 100, ...cursor });
      if (!Array.isArray(response?.log)) throw new Error('Missing log');
      for (const e of response.log) {
        if (!e?.id || !Number.isSafeInteger(e.timestamp)) throw new Error('Incomplete log');
        if (e.timestamp < from || seen.has(e.id)) continue;
        seen.add(e.id);
        entries.push(e);
      }
      cursor = olderPage(response);
      if (!cursor) return { entries, complete: !response._metadata?.links?.prev };
    }
    return { entries, complete: false };
  }
  // Prayer runs on a rolling 24 hours from the latest confirmed prayer, not the TCT day. The log is read back
  // PRAYER_LOOKBACK seconds, so "none found" is only certain for that span and only as of the read.
  const PRAYER_WINDOW = 86400, PRAYER_WARN = 7200, PRAYER_LOOKBACK = 2 * 86400;
  const latestPrayer = (entries, filter) => entries
    .filter((e) => (filter.log ? true : /pray/i.test(String(e?.details?.title || ''))))
    .reduce((latest, e) => Math.max(latest, e.timestamp), 0);
  // tracking -> { state, due, last, checked }: ok | soon (within 2 h) | overdue (read after the deadline, none
  // newer) | passed (deadline went by after the last read: not yet confirmed) | unknown (no usable read).
  // The latest prayer and log check known here: this device's own read for the key in use, joined (when this
  // device syncs that same player) with TTT Connect's copy, each field the later of the two.
  function prayerSource() {
    const t = tracking, c = linked() ? readConnect() : null;
    const local = trackingOn() && t.prayerCheckedAt && (!c || t.player === c.playerId)
      ? { prayedAt: t.prayedAt, checkedAt: t.prayerCheckedAt } : { prayedAt: 0, checkedAt: 0 };
    const remote = c ? prayerEntry(c.playerId).remote : { prayedAt: 0, checkedAt: 0 };
    return { prayedAt: Math.max(local.prayedAt, remote.prayedAt), checkedAt: Math.max(local.checkedAt, remote.checkedAt),
      synced: remote.checkedAt > local.checkedAt };
  }
  function prayerStatus(now = Date.now()) {
    const src = prayerSource(), nowS = Math.floor(now / 1000), checked = src.checkedAt; // last successful log read
    const from = { synced: src.synced };
    if (!checked) return { ...from, state: 'unknown', due: 0, last: 0, checked };
    if (!src.prayedAt) return { ...from, state: 'overdue', due: 0, last: 0, checked };
    const due = src.prayedAt + PRAYER_WINDOW, base = { ...from, due, last: src.prayedAt, checked };
    if (nowS >= due) return { ...base, state: checked >= due ? 'overdue' : 'passed' };
    return { ...base, state: nowS >= due - PRAYER_WARN ? 'soon' : 'ok' };
  }
  // A threshold went by since the last read (warning window or deadline): read again, a newer prayer may exist.
  // Once per threshold: a failed read also counts as the attempt, so a dead connection isn't retried every minute.
  function prayerRecheck(now = Date.now(), triedMs = tracking.fetchedAt) {
    const p = prayerStatus(now), tried = Math.floor(triedMs / 1000);
    if (p.state === 'passed') return tried < p.due;
    return p.state === 'soon' && tried < p.due - PRAYER_WARN;
  }
  // Seconds -> "14:05 TCT", with the TCT date when it is not today.
  function tctTime(sec, now = Date.now()) {
    const d = new Date(sec * 1000), iso = d.toISOString();
    const date = iso.slice(0, 10) === new Date(now).toISOString().slice(0, 10) ? ''
      : ` ${d.getUTCDate()} ${d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}`;
    return `${iso.slice(11, 16)} TCT${date}`;
  }
  // Which prayer a dismissal covers: the deadline it was dismissed for, never the calendar day.
  const prayerCycle = (p = prayerStatus()) => (p.last ? `at:${p.last}` : p.state === 'unknown' ? 'unknown' : `none:${p.checked}`);

  // Refresh everything once. Each part fails on its own, so a lower-access key still fills what it can.
  let activeTrackKey = '';
  async function refreshTracking(force = false) {
    if (!trackingOn() || trackBusy) return;
    if (!force && tracking.fetchedAt && Date.now() - tracking.fetchedAt < TRACK_STALE && tracking.day === dayKey() && !prayerRecheck()) return;
    if (Date.now() - trackLastRun < TRACK_GAP) { if (force) { trackMessage = 'Please wait a minute between refreshes.'; scheduleRender(); } return; }
    trackBusy = true;
    trackLastRun = Date.now();
    const usedKey = trackingKey();
    activeTrackKey = usedKey;
    trackMessage = '';
    scheduleRender();
    const day = dayKey(), from = Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000);
    const readAt = Math.floor(Date.now() / 1000);
    const next = { ...blankTracking(), usePda: tracking.usePda, cap: tracking.cap, types: tracking.types, day };
    const reasons = {};
    const attempt = async (name, task) => {
      if (usedKey !== trackingKey()) throw new Error('Key changed');
      try { await task(); } catch (error) {
        reasons[name] = trackReason(error);
        if ([2,5,13,18,'network','redirect'].includes(error.code)) throw error;
      }
    };
    try {
      await attempt('key', async () => {
        const info = (await tornTrack('key/info')).info;
        next.player = positive(info?.user?.id) ? info.user.id : 0;
        next.access = typeof info?.access?.type === 'string' ? info.access.type.slice(0, 40) : '';
        const logs = info?.access?.log;
        next.logs = next.access === 'Full Access' || (logs?.custom_permissions === true && Array.isArray(logs.available) && logs.available.length > 0);
      });
      // Merits already returns earned honors and medals. Avoid downloading
      // four more lists, including paginated totals that could be incomplete.
      await attempt('merits', async () => {
        const m = (await tornTrack('user/merits')).merits;
        for (const field of ['honors','medals']) {
          if (Number.isSafeInteger(m?.[field]) && m[field] >= 0) next[field] = {owned:m[field],total:null};
        }
        if (Number.isSafeInteger(m?.available) && Number.isSafeInteger(m?.used)) next.merits = { available: m.available, used: m.used };
        else throw new Error();
      });
      for (const name of ['honors','medals']) {
        if (next[name] || (name === 'honors' && next.access === 'Public Only')) continue;
        await attempt(name, async () => {
          const list = (await tornTrack('user/' + name))[name];
          if (!Array.isArray(list)) throw new Error();
          next[name] = { owned:list.length, total:null };
        });
      }
      if (next.logs === false) {
        reasons.prayer = reasons.shops = 'Needs a Full Access key to read your log.';
      } else {
        await attempt('prayer', async () => {
          const types = await logFilters();
          next.types = types;
          const filter = types.prayer.length ? { log: types.prayer.join(',') } : types.prayerCat ? { cat: String(types.prayerCat) } : null;
          if (!filter) { reasons.prayer = 'Torn lists no prayer log.'; return; }
          const { entries, complete } = await readToday(filter, readAt - PRAYER_LOOKBACK);
          // Entries come newest first, so a prayer found on a cut-short read is still the latest one.
          next.prayedAt = latestPrayer(entries, filter);
          next.prayed = next.prayedAt ? readAt - next.prayedAt < PRAYER_WINDOW : complete ? false : null;
          if (next.prayed !== null) next.prayerCheckedAt = readAt;
        });
        await attempt('shops', async () => {
          const types = await logFilters();
          next.types = types;
          if (!types.shop.length) { reasons.shops = 'Torn lists no city shop purchase log.'; return; }
          const { entries, complete } = await readToday({ log: types.shop.join(',') }, from);
          next.buys = entries.reduce((total, e) => total + shopQuantity(e), 0);
          next.buysAtLeast = !complete;
        });
      }
    } catch (error) {
      if (usedKey === trackingKey()) {
        if (error.code === 2) forgetTrackingKey(trackReason(error));
        else trackMessage = trackReason(error);
      }
    } finally {
      delete next.logs;
      // A failed prayer read keeps the same player's last confirmed prayer: it stays true, only possibly older.
      if (!next.prayedAt && next.prayed === null && tracking.prayedAt && (!next.player || next.player === tracking.player)) {
        next.prayedAt = tracking.prayedAt;
        next.prayerCheckedAt = tracking.prayerCheckedAt;
        next.prayed = Math.floor(Date.now() / 1000) - tracking.prayedAt < PRAYER_WINDOW;
      }
      next.reasons = reasons;
      next.fetchedAt = Date.now();
      // Only keep the result if the key did not change while it ran.
      if (usedKey === trackingKey()) {
        saveTracking({...next,cap:tracking.cap});
        // Share this read through TTT Connect only when it is fresh (made just now, not carried over) and Torn
        // confirmed the key belongs to the player this device syncs.
        if (next.prayerCheckedAt === readAt && positive(next.player)) offerPrayer(next.player, next.prayedAt, readAt);
      }
      activeTrackKey = '';
      trackBusy = false;
      scheduleRender();
      if (relinkPlayer() && connectActive && !linked()) autoRelink();
      if (usedKey !== trackingKey() && trackingOn()) return refreshTracking(true);
    }
  }

  // Today's progress comes only from this Hub's own Torn reads, for the key in use.
  function effectiveDaily() {
    const own = trackingOn() && tracking.day === today ? tracking : {};
    return {
      buys: Number.isSafeInteger(own.buys) && own.buys >= 0 ? own.buys : null,
      cap: tracking.cap,
    };
  }

  function prayerCell(cell, reason) {
    const p = prayerStatus();
    const value = { ok: '✓ Due ' + (p.due ? tctTime(p.due).replace(' TCT', '') : ''), soon: 'Due ' + (p.due ? tctTime(p.due).replace(' TCT', '') : ''),
      overdue: 'Overdue', passed: 'Checking', unknown: '?' }[p.state];
    const why = p.last ? `Last prayer ${tctTime(p.last)} · due ${tctTime(p.due)}` : p.state === 'overdue' ? 'No prayer in your log in the last 48 hours' : reason;
    return cell('Prayer', value, why);
  }
  // One line under Progress: the deadline, the last log check behind it and whether the reminder is on.
  // Shown on sync-only devices too, where the times come from TTT Connect.
  function prayerLine() {
    const p = prayerStatus();
    if (p.state === 'unknown' && !linked() && !trackingOn()) return [];
    const head = { ok: `Prayer due by ${p.due ? tctTime(p.due) : ''}`, soon: `Prayer due by ${p.due ? tctTime(p.due) : ''}`,
      overdue: 'Prayer overdue', passed: 'Prayer deadline passed · checking', unknown: 'Prayer deadline unknown' }[p.state];
    const check = p.checked ? `Last log check ${tctTime(p.checked)}${p.synced ? ' via TTT Connect' : ' on this device'}` : 'No log check yet';
    const parts = [check, `Reminder ${prefs.prayer ? 'on' : 'off'}`];
    if (linked() && prayerMessage) parts.push(prayerMessage);
    return [el('div', { class: 'row', 'data-ttt-prayer': p.state },
      el('div', { class: 'info' }, el('div', { class: 'name', text: head }), el('div', { class: 'desc', text: parts.join(' · ') })))];
  }
  // Compact progress for the top of Notices. Unknown shows as "?" with the reason; zero shows as 0.
  function trackingRows() {
    if (!trackingOn() && !tracking.fetchedAt) return [];
    const t = tracking, sameDay = t.day === today, r = t.reasons || {};
    const cell = (label, value, why) => el('div', { class: 'stat', title: why || null },
      el('span', { class: 'stat-label', text: label }), el('span', { class: 'stat-value', text: value }));
    const of = (v) => (v ? `${v.owned}${v.total !== null ? '/' + v.total : ''}` : '?');
    const d = effectiveDaily();
    const cells = [
      cell('Merits', t.merits ? `${t.merits.available} free · ${t.merits.used} used` : '?', r.merits),
      cell('Honors', of(t.honors), r.honors),
      cell('Medals', of(t.medals), r.medals),
      prayerCell(cell, r.prayer),
      cell('Shop buys', d.buys === null ? '?' : `${t.buysAtLeast && sameDay && d.buys === t.buys ? '≥' : ''}${d.buys}/${d.cap}`, sameDay ? r.shops : 'Not read since midnight TCT'),
    ];
    const when = t.fetchedAt ? `Updated ${new Date(t.fetchedAt).toISOString().slice(11, 16)} TCT` : 'Not loaded yet';
    const notes = [...new Set(Object.values(r))].join(' ');
    return [el('div', { class: 'track' },
      el('div', { class: 'track-head' }, el('span', { class: 'name', text: 'Progress' }),
        el('span', { class: 'meta', text: trackBusy ? 'Loading…' : when }),
        trackingOn() ? el('button', { class: 'act', type: 'button', text: 'Refresh', disabled: trackBusy, onclick: () => trackingResume(true) }) : null),
      el('div', { class: 'stats' }, ...cells),
      notes ? el('p', { class: 'small muted', text: notes }) : null,
      trackMessage ? el('p', { class: 'small', role: 'status', text: trackMessage }) : null)];
  }

  // Only a new, explicit submission can send a tracking key to Connect.
  async function useKeyAndSync(key, remember) {
    if (!tornKey(key)) return useTrackingKey(key, false);
    if (connectBusy || pendingLink) return;
    if (linked()) await connectRun(() => connectUnlink('Changing key.'));
    await Promise.all([useTrackingKey(key, remember), connectRun(() => connectSync(key))]);
  }

  // Settings: key entry, remember, PDA key, cap and forget.
  function trackingControls(check) {
    const note = (text) => el('p', { class: 'small muted', text });
    const nodes = [el('h3', { text: 'Torn API key' }),
      connectAvailable && note('Use key & sync loads your Dashboard settings and starts tracking. TTT Connect passes your key once to Account Manager to verify your Torn ID. No account login is needed. The server never saves your key. Sync only skips tracking. Tracking only sends your key directly to Torn.'),
      connectAvailable && note('While sync is on, each fresh log read for your synced player also sends TTT Connect two times: your latest prayer and when the log was checked. No log entries, IDs or keys are sent. Your other synced devices use them for the prayer timer.'),
      note('Minimal access shows merits, honors and medals. Prayer and city shop buys need log access.'),
      el('a', { href: 'https://www.torn.com/preferences.php#tab=api', target: '_blank', rel: 'noopener noreferrer', text: 'Manage keys on Torn' })];
    if (pdaAccess) {
      nodes.push(check(tracking.usePda, 'Use the API key set in Torn PDA', (value) => {
        saveTracking({ ...blankTracking(), cap: tracking.cap, types: tracking.types, usePda: value });
        trackMessage = '';
        trackLastRun = 0;
        if (value) trackingResume(true); else scheduleRender();
      }));
    }
    if (!(pdaAccess && tracking.usePda)) {
      const key = el('input', { type: 'password', placeholder: 'Torn API key', 'aria-label': 'Torn API key for tracking', maxlength: 16, minlength: 16,
        autocomplete: 'off', spellcheck: 'false', required: true });
      const remember = canRemember ? el('input', { type: 'checkbox' }) : null;
      const submitKey = sync => {
        const value = key.value.trim();
        key.value = '';
        return (sync ? useKeyAndSync : useTrackingKey)(value, Boolean(remember?.checked));
      };
      nodes.push(el('form', { class: 'target hub-key', onsubmit: event => {
        event.preventDefault();
        submitKey(connectAvailable);
      } }, key, el('button', { class: 'act primary', type: 'submit', disabled: connectBusy || !!pendingLink,
        text: connectAvailable ? 'Use key & sync' : 'Use key' })));
      if (connectAvailable && !linked()) nodes.push(el('button', { class: 'act', type: 'button', text: 'Sync only',
        disabled: connectBusy || !!pendingLink, onclick: () => {
          const value = key.value.trim();
          key.value = '';
          connectRun(() => connectSync(value));
        } }));
      if (connectAvailable) nodes.push(el('button', { class: 'act', type: 'button', text: 'Tracking only',
        disabled: connectBusy || !!pendingLink, onclick: () => submitKey(false) }));
      if (remember) nodes.push(el('label', { class: 'choice' }, remember, 'Remember the key on this device (Tampermonkey storage)'));
      nodes.push(note(canRemember ? 'Without the tick the key is kept only until this tab reloads.' : 'The key is kept only until this tab reloads.'));
    }
    if (trackingOn() || tracking.fetchedAt) {
      const kept = canRemember && tornKey(load(TRACK_SECRET, ''));
      nodes.push(note(trackingOn()
        ? `${tracking.player ? `Player ${tracking.player}` : 'Key in use'}${tracking.access ? ` · ${tracking.access}` : ''} · ${pdaAccess && tracking.usePda ? 'PDA key' : kept ? 'remembered on this device' : 'kept until this tab reloads'}`
        : 'Figures from an earlier key are shown until you forget them.'),
      el('button', { class: 'act', type: 'button', text: 'Forget key and figures', onclick: () => forgetTrackingKey() }));
    }
    const cap = el('input', { type: 'number', min: 1, max: 10000, step: 1, value: tracking.cap, 'aria-label': 'Daily city shop item cap', inputmode: 'numeric',
      onchange: () => {
        const n = Math.floor(Number(cap.value));
        if (n > 0 && n <= 10000) { saveTracking({ ...tracking, cap: n }); scheduleRender(); } else cap.value = tracking.cap;
      } });
    nodes.push(el('label', { class: 'choice' }, 'Daily city shop item cap ', cap));
    if (trackMessage) nodes.push(el('p', { class: 'small', role: 'status', text: trackMessage }));
    return nodes;
  }

  // [key, text, detail]. Prayer follows the rolling 24 hours; shop buys still reset at midnight TCT.
  function prayerReminder(p) {
    const checked = p.checked ? ` · log checked ${tctTime(p.checked)}` : '';
    if (p.state === 'soon') return [`Prayer due by ${tctTime(p.due)}`, `24 hours from your last prayer at ${tctTime(p.last)}`];
    if (p.state === 'passed') return [`Prayer deadline ${tctTime(p.due)} has passed`, `Last confirmed prayer ${tctTime(p.last)} · checking your log for a newer one`];
    if (p.state === 'overdue') return p.last
      ? [`Prayer overdue since ${tctTime(p.due)}`, `Last confirmed prayer ${tctTime(p.last)}${checked}`]
      : ['Prayer overdue', `No prayer in your log in the last 48 hours${checked}`];
    if (p.state === 'unknown') return ['Check prayer · no log yet', tracking.reasons?.prayer || 'The Hub can\'t read your log, so your 24-hour deadline is unknown.'];
    return null;
  }
  function reminders() {
    const log = effectiveDaily();
    const result = [];
    const p = prayerStatus();
    const prayer = prefs.prayer && muted.prayer !== prayerCycle(p) && prayerReminder(p);
    if (prayer) result.push(['prayer', ...prayer]);
    if (prefs.shops && !(muted.day === today && muted.shops) && (log.buys == null || log.buys < log.cap))
      result.push(['shops', log.buys == null ? 'Check city shop buys · no log yet' : (log.cap - log.buys) + ' city shop buys left', 'Resets at midnight TCT']);
    return result;
  }
  function reminderRows() {
    return reminders().map(([key, text, detail]) => el('div', { class: 'row' },
      el('div', { class: 'info' }, el('div', { class: 'name', text }),
        el('div', { class: 'desc', text: detail })),
      el('button', { class: 'act', type: 'button', text: key === 'prayer' ? 'Dismiss' : 'Dismiss today',
        title: key === 'prayer' ? 'Hide until your next prayer or a new log result' : null, onclick: () => {
        const last = load(MUTED, {});
        // Shop dismissals end at midnight TCT; a prayer dismissal lasts for that prayer's deadline.
        const kept = last.day === today ? last : { prayer: last.prayer };
        muted = key === 'prayer' ? { ...kept, day: today, prayer: prayerCycle() } : { ...kept, day: today, shops: true };
        save(MUTED, muted);
        scheduleRender();
      } })));
  }

  // Mark unit prices without editing Torn's text, inputs or click handlers.
  const rows = '[class*="sellerRow"], [class*="rowWrapper"], [class*="itemRow"], [class*="itemWrapper"], [class*="itemListing"], [class*="itemInfoWrapper"], [class*="bazaarItem"], [class*="itemCard"], li[data-item], [class*="item___"], [class*="row___"], .items-list > li, [data-item-id], [data-itemid]';
  // TornW3B "Bazaars in Item Market" (Weav3r, 4.1.x) adds bazaar cards to the Item Market: price in
  // .bazaar-card-price ("$1,234" then a "×5" quantity span), item ID on the .bazaar-info-container[data-itemid].
  const COMPANION_PRICE = '.bazaar-listing-card .bazaar-card-price';
  const priceSelector = COMPANION_PRICE + ', [data-unit-price], .price, [class*="priceAndTotal"] > span:first-of-type, [class*="itemPrice___"], [class*="priceValue"], [class*="price___"], [class*="priceMobile___"], [class*="priceContainer"], [class*="unitPrice"]';
  const money = n => '$' + n.toLocaleString('en-US');
  const countOf = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
  // ---- Device-local diagnostics ----
  // The latest outcome of listing detection, shop quote loading, quantity selection and Buy confirmation, so a
  // failure on a real page can be reported. Fixed wording and counts only: no keys, tokens, player details or page text.
  const DIAG = 'ttt.hub.diag.v1';
  const DIAG_AREAS = [['listings', 'Listings'], ['quotes', 'Shop prices'], ['quantity', 'Auto Populate QTY'], ['confirm', '1-Click Buy']];
  let diagnostics = load(DIAG, {}) || {};
  function diagnose(area, text) {
    text = cleanText(text, 200);
    if (diagnostics[area]?.text === text) return;
    diagnostics = { ...diagnostics, [area]: { at: Date.now(), text } };
    save(DIAG, diagnostics);
  }
  // Quick buy only trusts Torn shop quotes read within the last 24 hours. Highlights keep using an older copy.
  const QUOTE_MAX_AGE = 86400000;
  const freshQuotes = () => catalogueData.source === 'torn' && Number.isFinite(catalogueData.updatedAt) &&
    Date.now() - catalogueData.updatedAt < QUOTE_MAX_AGE && catalogueData.updatedAt <= Date.now() + 60000;
  // The single best resale for one unit: the larger gain strictly above the listing price, Torn's own shops on a tie.
  function bestResale(item, unit, npc = true, abroad = true) {
    if (!item || !positive(unit)) return null;
    const torn = npc && positive(item.sell) && item.sell > unit ? item.sell - unit : 0;
    const away = abroad && validExport(item) && item.exportSell > unit ? item.exportSell - unit : 0;
    if (!torn && !away) return null;
    return torn >= away ? { where: 'Torn', shop: item.sellShop || '', gain: torn } : { where: item.exportCountry, shop: item.exportShop || '', gain: away };
  }
  // Quick buy eligibility (Auto Populate QTY and the Eligible deals mode): strictly below the buy ceiling, or a
  // profitable resale from a source the player opted into on this device, with fresh quotes. Highlights don't matter.
  const resaleAssist = () => (settings.resaleNpc || settings.resaleExport) && (settings.autoQty || settings.oneClick === 'eligible');
  function assistable(id, unit) {
    if (!positive(unit) || !itemId(id)) return false;
    if (unit < prefs.targets[id]) return true;
    if (!(settings.resaleNpc || settings.resaleExport) || !freshQuotes()) return false;
    return Boolean(bestResale(prices.get(Number(id)), unit, settings.resaleNpc, settings.resaleExport));
  }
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
    if (unit < target) labels.push('Buy ceiling ' + money(target));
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
      seller ||= row.matches('[class*="sellerRow"]') || (IS_PDA && row.matches('li[class*="rowWrapper"]') &&
        !!row.querySelector('[class*="buyButton_"],[class*="buyActions_"],[aria-label="Buy" i]'));
    }
    if (!seller) return null;
    return selected || expandedItem(node);
  }
  // Desktop category view: the seller list opens under the item tile the player expanded, and the URL has no
  // itemID. Use that tile only when exactly one expanded tile with one item sits beside the list.
  function expandedItem(node) {
    const open = '[aria-expanded="true"],[class*="expanded"],[class*="active___"],[class*="selected___"]';
    for (let box = node.parentElement, depth = 0; box && box !== document.body && depth < 8; box = box.parentElement, depth++) {
      const tiles = [...box.querySelectorAll(open)].filter(n => !n.contains(node) && !node.contains(n) &&
        n.querySelector('img[src*="/items/"],img[data-src*="/items/"],img[srcset*="/items/"]'));
      if (!tiles.length) continue;
      const ids = new Set(tiles.map(rowId));
      if (ids.size !== 1) return null;
      const [id] = ids;
      return itemId(id) ? id : null;
    }
    return null;
  }
  function unitPrice(node) {
    const raw = node.getAttribute('data-unit-price') || node.textContent.trim().replace(/^price\s*:?\s*/i, '').replace(/\s*(?:each|per item)$/i, '');
    if (!/^\$?\s*(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return 0;
    return Number(raw.replace(/[$,\s]/g, ''));
  }
  // A virtualized bazaar row can contain several unrelated item cards.
  // Keep the price and item ID inside one card, including the mobile layout.
  const bazaarCards = '[data-testid="item"], [class*="itemDescription_"], [class^="item_"], [class*=" item_"], [class*="itemCard"], [class*="bazaarItem"], .items-list > li';
  const bazaarPrices = priceSelector + ', [data-testid="price"], [data-testid="buy-item-price"], [class^="price_"], [class*=" price_"], [class*="priceMobile_"], [class*="itemPrice_"]';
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
    const siblingId = outer && outer.querySelectorAll('[class*="itemDescription_"]').length <= 1 ? rowId(outer) : null;
    if (siblingId !== null) return siblingId;
    const name = (outer || card).querySelector('[data-testid="name"],[data-testid="buy-item-name"]')?.textContent;
    return name && names.get(name.trim().toLowerCase()) ? String(names.get(name.trim().toLowerCase())) : null;
  }
  const markedCards = new Set();
  const marked = new Set();
  let scanTimer, observer;

  // ---- Auto Populate QTY (device setting, off by default) ----
  // On buy pages, a listing strictly below the player's buy ceiling gets the most they can afford, up to the
  // listed stock and the field's own limit, in its quantity field. Only an untouched field is filled; a field
  // the player typed in is theirs. Missing price, stock, money or an ambiguous field means no change. It never
  // clicks, submits or sends anything: the player still presses Buy and confirms on Torn.
  const typedQty = new WeakSet();
  const filledQty = new Map(); // quantity input -> the value this Hub wrote
  const wholeNumber = text => { const m = String(text ?? '').trim().match(/^(\d{1,3}(?:,\d{3})+|\d+)$/); return m ? Number(m[1].replace(/,/g, '')) : NaN; };
  function walletMoney() {
    const node = document.querySelector('#user-money[data-money], [data-money][id*="user-money"]');
    const raw = node?.getAttribute('data-money') || document.querySelector('#user-money')?.textContent ||
      document.querySelector('#sidebarroot [aria-label^="Money:" i], #sidebarroot [title^="Money:" i]')?.getAttribute('aria-label') ||
      document.querySelector('#sidebarroot [title^="Money:" i]')?.title;
    const money = wholeNumber(raw?.trim().replace(/^(?:Money:\s*)?\$\s*/i, ''));
    return Number.isSafeInteger(money) && money >= 0 ? money : NaN;
  }
  function quantityInput(container) {
    const inputs = [...container.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"])')]
      .filter(input => !input.disabled && !input.readOnly && input.getClientRects().length && !input.hasAttribute(PRICE_RULE_ATTR) && !input.closest('[data-ttt-pda-order]'));
    return inputs.length === 1 ? inputs[0] : null;
  }
  const sellerRowSelector = '[class*="sellerRow"],[class*="itemListing"],[class*="rowWrapper"]';
  function listingPrices(row, selector) {
    return [...row.querySelectorAll(selector)].filter(n => !n.matches('input') && !n.querySelector('input,' + selector)
      && n.getClientRects().length && getComputedStyle(n).visibility === 'visible');
  }
  // Stock on offer: the field's max, else one "N available / in stock / left" or "xN" in the listing. Else unknown.
  function listedStock(container, input) {
    const max = wholeNumber(input?.max || input?.getAttribute('max'));
    const stockLabel = container.querySelector('[data-testid="amount-value"],[data-testid="buy-item-amount"]');
    if (stockLabel) {
      const available = wholeNumber(stockLabel.textContent.match(/[\d,]+/)?.[0]);
      if (Number.isSafeInteger(available)) return Math.min(available,positive(max) ? max : Infinity);
    }
    if (container.matches(sellerRowSelector)) {
      // Compact Item Market rows can present only a number or "Available: 12".
      const available = new Set();
      const mobileQty = IS_PDA ? ',[class*="quantity_" i],[class*="qty_" i],[class*="amount_" i],[class*="availableMobile_" i],[class*="quantityMobile_" i],[class*="amountMobile_" i],[class*="qtyMobile_" i]' : '';
      for (const n of container.querySelectorAll('[class*="available_"],[data-available],[class*="stock_"]' + mobileQty)) {
        if (!n.getClientRects().length) continue;
        const raw = n.dataset.available || n.innerText || n.getAttribute('aria-label') || '';
        const m = raw.trim().match(/^(?:(?:available|stock|in stock)\s*:?\s*|[x×]\s*)?([\d,]+)(?:\s*(?:available|in stock|left|[x×]))?$/i);
        if (m && positive(wholeNumber(m[1]))) available.add(wholeNumber(m[1]));
      }
      if (available.size > 1) return NaN;
      if (available.size) return Math.min(...available, positive(max) ? max : Infinity);
    }
    if (positive(max)) return max;
    // Text pieces joined with spaces, so "$900" and "5 available" in neighbouring cells never read as 9005.
    const pieces = [], walk = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) pieces.push(walk.currentNode.nodeValue);
    const text = pieces.join(' ').replace(/\s+/g, ' ');
    const found = new Set([...text.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)\s*(?:available|in stock|left)\b/gi), ...text.matchAll(/\bx\s?(\d{1,3}(?:,\d{3})+|\d+)\b/gi)]
      .map(m => Number(m[1].replace(/,/g, ''))).filter(positive));
    return found.size === 1 ? [...found][0] : NaN;
  }
  // The smallest box around one listing that holds its quantity field: a bazaar card's buy menu can sit beside
  // the description that holds the price. It must contain exactly one price, so it never spans two listings.
  function listingBox(start, priceSel) {
    if (priceSel === bazaarPrices) {
      const outer = start.closest('[class^="item_"],[class*=" item_"],[class*="itemCard"],[class*="bazaarItem"],.items-list > li');
      if (outer && listingPrices(outer, priceSel).length === 1 && quantityInput(outer)) return outer;
    }
    const seller = marketRow(start);
    if (seller && priceSel === priceSelector) {
      const visible = listingPrices(seller, priceSel);
      return visible.length === 1 && visible[0] === start ? seller : null;
    }
    for (let box = start, depth = 0; box && box !== document.body && depth < 5; box = box.parentElement, depth++) {
      if (box.querySelectorAll(priceSel).length > 1 && box !== start) return null;
      if (quantityInput(box)) return box;
    }
    return null;
  }
  const untouched = input => !typedQty.has(input) && (input.value === '' || input.value === input.defaultValue || input.value === '0' || filledQty.get(input) === input.value);
  function populateQuantities(hits) {
    const live = new Set();
    if (settings.autoQty) {
      const money = walletMoney();
      let filled = 0;
      const skipped = { 'no visible quantity field': 0, 'quantity typed by you': 0, 'stock unknown': 0, 'money unknown': 0, 'cannot afford one': 0 };
      for (const { container, unit } of hits) {
        if (!positive(unit)) continue;
        const input = container && quantityInput(orderPanel(container));
        if (!input) { skipped['no visible quantity field']++; continue; }
        if (!untouched(input)) { skipped['quantity typed by you']++; continue; }
        const stock = listedStock(container, input);
        if (!positive(stock)) { skipped['stock unknown']++; continue; }
        if (!Number.isSafeInteger(money)) { skipped['money unknown']++; continue; }
        const qty = Math.min(stock, Math.floor(money / unit));
        if (!positive(qty)) { skipped['cannot afford one']++; continue; }
        live.add(input);
        filled++;
        if (input.value !== String(qty)) setValue(input, qty);
        filledQty.set(input, String(qty));
      }
      if (hits.length) {
        const why = Object.entries(skipped).filter(([, n]) => n).map(([reason, n]) => `${n} ${reason}`).join(', ');
        diagnose('quantity', `Filled ${countOf(filled, 'listing')} of ${hits.length} eligible${why ? ' · skipped: ' + why : ''}`);
      }
    }
    // A fill that no longer applies (price rose, ceiling changed, setting off) goes back to Torn's own value.
    for (const [input, value] of filledQty) {
      if (live.has(input)) continue;
      if (input.isConnected && !typedQty.has(input) && input.value === value) setValue(input, input.defaultValue);
      filledQty.delete(input);
    }
  }
  // ---- Best resale badge ----
  // A small corner flag (overseas Export) or Torn City shop icon on a profitable listing. Inline SVG, so no image
  // request, page CSP or emoji font is involved (flag emoji don't render on Windows). It holds no text, so price,
  // stock and item parsing never see it, and pointer-events:none lets every tap and click reach Torn.
  const UNION = (w, h) => `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#012169"/>` +
    `<path d="M0 0L${w} ${h}M${w} 0L0 ${h}" stroke="#fff" stroke-width="${h / 5}"/><path d="M0 0L${w} ${h}M${w} 0L0 ${h}" stroke="#C8102E" stroke-width="${h / 15}"/>` +
    `<path d="M${w / 2} 0V${h}M0 ${h / 2}H${w}" stroke="#fff" stroke-width="${h / 3}"/><path d="M${w / 2} 0V${h}M0 ${h / 2}H${w}" stroke="#C8102E" stroke-width="${h / 5}"/></svg>`;
  const BADGES = {
    Torn: '<rect width="18" height="12" rx="2" fill="#0B6B4F"/><path d="M3.5 4.5h11l-1.2-2.3H4.7z" fill="#ACFFDA"/><rect x="4.5" y="5.2" width="9" height="5" fill="#ACFFDA"/><rect x="8" y="7" width="2" height="3.2" fill="#0B6B4F"/>',
    Mexico: '<rect width="6" height="12" fill="#006847"/><rect x="6" width="6" height="12" fill="#fff"/><rect x="12" width="6" height="12" fill="#CE1126"/><circle cx="9" cy="6" r="1.6" fill="#8C5A2B"/>',
    Hawaii: [0, 1, 2, 3, 4, 5, 6, 7].map(i => `<rect y="${i * 1.5}" width="18" height="1.5" fill="${['#fff', '#C8102E', '#012169'][i % 3]}"/>`).join('') + UNION(9, 6),
    'South Africa': '<rect width="18" height="12" fill="#fff"/><rect width="18" height="4" fill="#E03C31"/><rect y="8" width="18" height="4" fill="#001489"/>' +
      '<path d="M0 1L6.5 6L0 11M6.5 6H18" stroke="#fff" stroke-width="4" fill="none"/><path d="M0 1L6.5 6L0 11M6.5 6H18" stroke="#007749" stroke-width="2.4" fill="none"/>' +
      '<path d="M0 2.6L5 6L0 9.4z" fill="#FFB81C"/><path d="M0 3.6L3.6 6L0 8.4z" fill="#000"/>',
    Japan: '<rect width="18" height="12" fill="#fff"/><circle cx="9" cy="6" r="3.6" fill="#BC002D"/>',
    China: '<rect width="18" height="12" fill="#DE2910"/><path d="M3.6 1.2l.9 2.7h2.8l-2.3 1.7.9 2.7-2.3-1.7-2.3 1.7.9-2.7-2.3-1.7h2.8z" fill="#FFDE00"/>',
    Argentina: '<rect width="18" height="12" fill="#74ACDF"/><rect y="4" width="18" height="4" fill="#fff"/><circle cx="9" cy="6" r="1.3" fill="#F6B40E"/>',
    Switzerland: '<rect width="18" height="12" fill="#DA291C"/><path d="M7.5 2.5h3v2h2v3h-2v2h-3v-2h-2v-3h2z" fill="#fff"/>',
    Canada: '<rect width="18" height="12" fill="#fff"/><rect width="4.5" height="12" fill="#D80621"/><rect x="13.5" width="4.5" height="12" fill="#D80621"/>' +
      '<path d="M9 2.2l.8 1.6 1-.4-.4 2.4 1.2-1 .4.9 1-.2-.4 1.3.6.4-2.1 1.5.2.8-2-.3V10h-.6V9.2l-2 .3.2-.8-2.1-1.5.6-.4-.4-1.3 1 .2.4-.9 1.2 1-.4-2.4 1 .4z" fill="#D80621"/>',
    'United Kingdom': UNION(18, 12),
    UAE: '<rect width="18" height="4" fill="#00732F"/><rect y="4" width="18" height="4" fill="#fff"/><rect y="8" width="18" height="4" fill="#000"/><rect width="4.5" height="12" fill="#FF0000"/>',
    'Cayman Islands': '<rect width="18" height="12" fill="#012169"/>' + UNION(9, 6) + '<circle cx="13.5" cy="6" r="2.2" fill="#fff"/><circle cx="13.5" cy="6" r="1.3" fill="#C8102E"/>',
  };
  const badgeArt = new Map();
  function badgeSvg(where) {
    if (!badgeArt.has(where)) {
      const doc = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 12" width="18" height="12" aria-hidden="true" focusable="false">${BADGES[where] || BADGES.Torn}</svg>`, 'image/svg+xml');
      badgeArt.set(where, doc.documentElement);
    }
    return document.importNode(badgeArt.get(where), true);
  }
  const liveBadges = new Map(); // listing host -> badge
  function placeBadge(host, best) {
    const label = `Best resale: ${best.where === 'Torn' ? (best.shop ? 'Torn City, ' + best.shop : 'Torn City shop') : best.where + (best.shop ? ', ' + best.shop : '')}, +${money(best.gain)} each`;
    let badge = liveBadges.get(host);
    if (!badge || badge.parentElement !== host) {
      badge?.remove();
      badge = document.createElement('span');
      badge.setAttribute('data-ttt-resale-badge', '');
      badge.setAttribute('role', 'img');
      host.setAttribute('data-ttt-resale-host', '');
      host.append(badge);
      liveBadges.set(host, badge);
    }
    if (badge.dataset.tttResale !== best.where) { badge.dataset.tttResale = best.where; badge.replaceChildren(badgeSvg(best.where)); }
    if (badge.getAttribute('aria-label') !== label) badge.setAttribute('aria-label', label);
  }
  function placeBadges(wanted) {
    for (const [host, badge] of liveBadges) {
      if (wanted.has(host)) continue;
      badge.remove();
      host.removeAttribute('data-ttt-resale-host');
      liveBadges.delete(host);
    }
    for (const [host, best] of wanted) placeBadge(host, best);
  }
  // The desktop grid virtualizes rows. Keep the controls inside each card, without changing row heights.
  const desktopCards = new Map();
  const pdaStrips = new Map();
  function renderPdaStrips(cards) {
    for (const [card,strip] of pdaStrips) if (!cards.has(card) || !card.isConnected) {
      strip.remove();
      card.removeAttribute('data-ttt-pda-card');
      card.removeAttribute('data-ttt-quotes');
      pdaStrips.delete(card);
    }
    // A recycled virtual row can keep a strip from an earlier card: only one strip per card, ours.
    for (const stray of document.querySelectorAll('[data-ttt-pda-card] [data-ttt-price-strip]')) {
      const owner = stray.parentElement;
      if (pdaStrips.get(owner) !== stray) stray.remove();
    }
    for (const [card,id] of cards) {
      if (!pdaStrips.has(card)) {
        card.setAttribute('data-ttt-pda-card','');
        pdaStrips.set(card,el('div',{'data-ttt-price-strip':'',role:'group'}));
      }
      updatePriceStrip(card,pdaStrips.get(card),id);
    }
  }
  const desktopCss = `
    [data-ttt-pda-card]{position:relative!important;box-sizing:border-box!important}
    [data-ttt-pda-card][data-ttt-quotes]{padding-bottom:24px!important}
    [data-ttt-pda-card][data-ttt-quotes] > :is([class*="buyMenu_"],[data-testid="buy-menu"]){align-self:flex-start!important}
    [data-ttt-pda-card] > [data-ttt-price-strip]{pointer-events:none;left:4px;right:48px;bottom:4px;height:16px;line-height:15px}
    [data-ttt-inline-card]{position:relative!important;box-sizing:border-box!important;padding-right:49px!important}
    [data-ttt-inline-card] [data-testid="description"]{min-width:0!important;max-width:100%;overflow:hidden}
    [data-ttt-inline-card] [data-testid="name"]{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    [data-ttt-inline-card] [data-ttt-resale-badge]{left:4px!important;right:auto!important;top:4px!important}
    [data-ttt-inline-card][data-ttt-quotes]{padding-top:3px!important;padding-bottom:21px!important}
    [data-ttt-price-strip]{position:absolute;left:3px;right:50px;bottom:2px;height:17px;box-sizing:border-box;
      display:flex;align-items:center;justify-content:space-evenly;white-space:nowrap;overflow:hidden;
      font:600 10px/16px Arial,sans-serif;background:#11131acc;border-radius:3px;color:#898997;z-index:2}
    [data-ttt-price-strip] span:nth-child(1){color:#dfbdff}
    [data-ttt-price-strip] span:nth-child(2){color:#81eac1}
    [data-ttt-price-strip] span:nth-child(3){color:#96d7ff}
    [data-ttt-inline-cart]{position:absolute;inset:1px 1px 1px auto;width:46px;display:grid;grid-template-rows:minmax(21px,1fr) 22px 20px;
      background:#15171c;border-left:1px solid #ffffff22;z-index:4;align-items:stretch;border-radius:0 4px 4px 0}
    [data-ttt-inline-cart] :is(button,input){box-sizing:border-box!important;padding:0!important;margin:0!important;width:100%!important;
      min-width:0!important;min-height:0!important;height:100%!important;text-align:center;line-height:1!important;
      font:600 12px Arial,sans-serif!important;color:#fff!important;background:#0c0d11!important;border:0!important;border-radius:0!important}
    [data-ttt-inline-cart] button{cursor:pointer;color:#99d8ff!important;background:#293445!important}
    [data-ttt-inline-cart] button:last-child{color:#ffbd69!important;background:#242429!important;font-size:10px!important}
    [data-ttt-inline-cart] button:hover{filter:brightness(1.35)}
    [data-ttt-inline-cart] button:disabled{opacity:.45;cursor:default}
    [data-ttt-inline-cart] :focus-visible{outline:2px solid #ae91ff!important;outline-offset:-2px}
  `;
  const desktopEnabled = () => settings.desktopBazaar && !IS_PDA && innerWidth >= 800 &&
    (location.pathname === '/bazaar.php' || /[?&]sid=bazaar(?:&|$)/i.test(location.search)) &&
    !/add|manage|edit/i.test(location.hash);
  function cardDetails(card) {
    const menu = card.querySelector('[data-testid="buy-menu"]');
    const price = menu && listingPrices(menu,bazaarPrices).length ? listingPrices(menu,bazaarPrices) : listingPrices(card, bazaarPrices);
    if (price.length !== 1) return null;
    const name = (menu?.querySelector('[data-testid="buy-item-name"]') || card.querySelector('[data-testid="name"],[class*="itemName"]'))?.textContent.trim()
      || card.querySelector('img[alt]')?.alt.trim();
    const id = bazaarItemId(card);
    const unit = bazaarUnitPrice(price[0]);
    const stockText = (menu?.querySelector('[data-testid="buy-item-amount"]') || card.querySelector('[data-testid="amount-value"]'))?.textContent;
    const stock = stockText ? wholeNumber(stockText.match(/[\d,]+/)?.[0]) : listedStock(card, {getAttribute:()=>null});
    if (!name || !positive(unit) || !positive(stock) || id === false) return null;
    return { name, id, unit, stock, key:JSON.stringify([location.href,name,id,unit,stock]) };
  }
  function unmountCart(card) {
    desktopCards.get(card)?.bar.remove();
    desktopCards.get(card)?.strip.remove();
    card.removeAttribute('data-ttt-quotes');
    desktopCards.delete(card);
    card.removeAttribute('data-ttt-inline-card');
  }
  function updatePriceStrip(card, strip, id) {
    const quote = prefs.npc && prices.get(Number(id));
    const values = [prefs.targets[id], quote?.sell, validExport(quote) ? quote.exportSell : null];
    if (!values.some(positive)) {
      strip.remove();
      card.removeAttribute('data-ttt-quotes');
      return;
    }
    const amounts = values.map(n => positive(n) ? money(n) : '—');
    const labels = ['Ceiling', 'NPC', 'Export'];
    const full = amounts.map((amount,i) => amount + ' ' + labels[i]).join(' | ');
    if (strip.parentElement === card && strip.dataset.full === full && strip.dataset.width === String(card.clientWidth) &&
        card.hasAttribute('data-ttt-quotes')) return;
    card.setAttribute('data-ttt-quotes','');
    if (strip.parentElement !== card) card.append(strip);
    strip.dataset.width = String(card.clientWidth);
    strip.dataset.full = full;
    if (IS_PDA) strip.removeAttribute('title'); else strip.title = full;
    strip.setAttribute('aria-label',full);
    const draw = (names, numbers) => strip.replaceChildren(...numbers.flatMap((amount,i) =>
      [...(i ? [' | '] : []), el('span',{text:amount + ' ' + names[i]})]));
    draw(labels, amounts);
    if (strip.scrollWidth > strip.clientWidth) draw(['Ceil','NPC','Exp'], amounts);
    if (strip.scrollWidth > strip.clientWidth) {
      const compact = new Intl.NumberFormat('en-US',{notation:'compact',maximumSignificantDigits:3});
      draw(['Ceil','NPC','Exp'],values.map((n,i)=> positive(n) && n >= 10000 ? '$'+compact.format(n) : amounts[i]));
    }
  }
  function renderDesktopCards(enabled) {
    const keep = new Set();
    if (enabled) for (const open of document.querySelectorAll('#bazaarRoot [data-testid="activate-buy-button"],[data-testid="bazaar-items"] [data-testid="activate-buy-button"]')) {
      const card = open.closest('[data-testid="item"]') || open.closest(bazaarCards);
      if (!card || open.matches(':disabled,[aria-disabled="true"]') || card.querySelectorAll('[data-testid="activate-buy-button"]').length !== 1 ||
          card.querySelector('[data-testid="buy-menu"],[data-testid="buy-confirmation"],[data-testid="loading-indicator"],[class*="isBlockedForBuying_"]')) continue;
      const info = cardDetails(card);
      if (!info) continue;
      keep.add(card);
      const old = desktopCards.get(card);
      if (old?.key === info.key && old.open === open && old.bar.parentNode === card) { old.update(); continue; }
      if (old) unmountCart(card);
      const qty = el('input',{type:'text',inputmode:'numeric',maxlength:10,'aria-label':'Quantity for '+info.name});
      qty.defaultValue = '1';
      const buy = el('button',{type:'button',text:'Buy','aria-label':'Buy '+info.name});
      const max = el('button',{type:'button',text:'MAX','aria-label':'Max quantity for '+info.name});
      const bar = el('div',{'data-ttt-inline-cart':'',role:'group','aria-label':info.name},qty,buy,max);
      const strip = el('div',{'data-ttt-price-strip':'',role:'group'});
      const limit = () => Math.min(info.stock,Math.floor(walletMoney()/info.unit));
      function update() {
        updatePriceStrip(card,strip,info.id);
        const n = wholeNumber(qty.value), capacity = limit();
        const unavailable = !positive(n) || n > info.stock || (Number.isFinite(capacity) && n > capacity);
        if (max.disabled !== !positive(capacity)) max.disabled = !positive(capacity);
        if (buy.disabled !== unavailable) buy.disabled = unavailable;
        buy.title = positive(n) ? 'Buy '+n+' × '+info.name+' for '+money(n*info.unit) : 'Enter a quantity';
      }
      qty.addEventListener('input',update);
      bar.addEventListener('click', e => {
        e.stopPropagation();
        if (!e.isTrusted || e.detail > 1 || e.button || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        if (!desktopEnabled() || cardDetails(card)?.key !== info.key || !card.contains(open)) { scheduleScan(); return; }
        if (e.target === max && positive(limit())) {
          typedQty.add(qty); qty.value = String(limit()); update();
        } else if (e.target === buy && !buy.disabled) {
          const n = wholeNumber(qty.value);
          if (positive(n) && n <= info.stock && n <= limit()) openDesktopOrder(e,card,open,info,n);
          else if (!Number.isFinite(limit())) { unmountCart(card); open.click(); }
        }
      });
      card.setAttribute('data-ttt-inline-card','');
      card.append(bar);
      desktopCards.set(card,{bar,open,key:info.key,update,strip});
      update();
    }
    for (const card of desktopCards.keys()) if (!keep.has(card)) unmountCart(card);
  }
  let desktopOrder = 0;
  function openDesktopOrder(event,card,open,info,n) {
    if (open.matches(':disabled,[aria-disabled="true"]') || document.hidden || performance.now()-lastPurchase < 750) return;
    const serial = ++desktopOrder, start = performance.now();
    unmountCart(card);
    open.click();
    function transfer() {
      if (serial !== desktopOrder || !desktopEnabled() || document.hidden || !card.isConnected || performance.now()-start > 700) return;
      const menu = card.querySelector('[data-testid="buy-menu"]');
      const native = menu?.querySelector('[data-testid="buy-button"]');
      const input = menu && quantityInput(menu);
      if (!input || !native) { requestAnimationFrame(transfer); return; }
      const current = cardDetails(card);
      if (!current || current.key !== info.key || !(n <= walletMoney()/info.unit) || typedQty.has(input) ||
          (positive(wholeNumber(input.max)) && n > wholeNumber(input.max))) return;
      typedQty.add(input);
      if (wholeNumber(input.value) !== n) setValue(input,n);
      requestAnimationFrame(() => {
        if (serial !== desktopOrder || !desktopEnabled() || document.hidden || performance.now()-start > 800 ||
            !card.contains(native) || !card.contains(input) || !usableBuy(native) || wholeNumber(input.value) !== n ||
            cardDetails(card)?.key !== info.key || !(n <= walletMoney()/info.unit)) return;
        manualBuy(event,native);
        native.click();
      });
    }
    transfer();
  }
  // The compact market mounts one order panel at a time. Keep inert, local
  // controls in each eligible row until a real tap requests that seller's form.
  const marketBars = new Map();
  const failedCarts = new WeakSet();
  const pdaMarketCss = `
    [data-ttt-pda-seller="static"]{position:relative}
    [data-ttt-pda-order]{position:absolute;right:0;top:0;bottom:0;z-index:3;display:flex;align-items:stretch;
      width:var(--ttt-order-width);background:#202124;color:#fff;box-sizing:border-box}
    [data-ttt-pda-order] :is(input,button){min-width:0!important;padding:0!important;margin:0!important;
      height:100%!important;border:0!important;box-sizing:border-box!important;text-align:center!important;
      font:700 12px/1 Arial,sans-serif!important;color:white!important;background:#101114!important}
    [data-ttt-pda-order] input{flex:1;width:0!important;background:#08090b!important}
    [data-ttt-pda-order] button:first-child{width:23%!important;background:linear-gradient(#565656,#282828)!important}
    [data-ttt-pda-order] button:last-child{width:38%!important;background:#383c40!important;border-radius:4px!important}
    [data-ttt-pda-order] button[data-ready]{background:linear-gradient(#198553,#07532f)!important;box-shadow:inset 0 0 0 2px #55ed99!important}
    [data-ttt-pda-order] button:disabled{opacity:.5}
    [data-ttt-pda-seller] [data-ttt-deal]::after{margin-left:4px}
  `;
  function sellerKey(row) {
    return [row.dataset.id,row.dataset.listingId,row.dataset.userId,row.querySelector('a[href*="profiles.php"]')?.href,
      row.querySelector('[class*="userInfoBox"]')?.textContent,row.querySelector('img[src*="sig"]')?.src].join('|');
  }
  function mobileOffer(row) {
    if (!row.isConnected || row.querySelector('[class*="isBlockedForBuying_"]')) return;
    const prices = listingPrices(row,priceSelector);
    if (prices.length !== 1) return;
    const price = prices[0], unit = unitPrice(price);
    const id = listingId(price,location.href.match(/[?&#/]itemID=(\d+)(?:[&#/]|$)/i)?.[1]);
    const stock = listedStock(row,null);
    if (!itemId(id) || !positive(stock) || !positive(unit)) return;
    const deal = assistable(id,unit);
    const quick = settings.oneClick === 'all' || (settings.oneClick === 'eligible' && deal);
    const fill = settings.autoQty && deal;
    const limit = Math.min(stock,Math.floor(walletMoney()/unit));
    if ((!quick && !fill) || !positive(limit)) return;
    const key = JSON.stringify([location.href,id,unit,stock,sellerKey(row),quick,fill]);
    return {id,unit,stock,limit,quick,fill,price,key};
  }
  function removeMarketBar(row) {
    marketBars.get(row)?.bar.remove();
    row.removeAttribute('data-ttt-pda-seller');
    marketBars.delete(row);
  }
  function renderMarketBars(enabled) {
    const keep = new Set();
    if (enabled && (settings.autoQty || oneClickActive('market'))) {
      const seen = new Set();
      for (const seller of document.querySelectorAll(sellerRowSelector)) {
        const row = marketRow(seller);
        if (seen.has(row)) continue;
        seen.add(row);
        if (quantityInput(orderPanel(row)) || /do you want to buy|buy\s*[\d,]+\s*[x×]/i.test(row.innerText)) continue;
        const carts = [...row.querySelectorAll(buyControls+',a[class*="cart" i],[class*="cartButton_" i],[class*="buyButton_"]')].filter(b => !b.closest('[data-ttt-pda-order]') &&
          usableBuy(b) && !failedCarts.has(b) && !b.textContent.trim() &&
          !b.matches('[class*="disabled" i]') && typeof b.click === 'function' &&
          (isBuy(b) || /cart|buy/i.test(b.className+' '+controlText(b)) || b.querySelector('[class*="cart" i]')));
        if (carts.length !== 1) continue;
        const cart = carts[0], info = mobileOffer(row);
        if (!info || !(info.price.compareDocumentPosition(cart) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        const width = Math.round(row.getBoundingClientRect().right - info.price.getBoundingClientRect().right);
        if (width < 70 || width > row.clientWidth * .55) continue;
        keep.add(row);
        const old = marketBars.get(row);
        if (old?.cart === cart && old.key === info.key && old.bar.parentElement === row) {
          old.update(width);
          continue;
        }
        if (old) removeMarketBar(row);
        const max = el('button',{type:'button',text:'↑','aria-label':'Maximum affordable quantity'});
        const qty = el('input',{type:'text',inputmode:'numeric',maxlength:10,'aria-label':'Order quantity, '+info.stock+' available'});
        const buy = el('button',{type:'button',text:'BUY'});
        const bar = el('div',{'data-ttt-pda-order':'',role:'group','aria-label':'Buy at '+money(info.unit)+' each'},max,qty,buy);
        let edited = false;
        function update(size) {
          if (size && bar.style.getPropertyValue('--ttt-order-width') !== size+'px') bar.style.setProperty('--ttt-order-width',size+'px');
          const limit = Math.min(info.stock,Math.floor(walletMoney()/info.unit));
          if (!edited) qty.value = String(info.fill ? limit : 1);
          const n = wholeNumber(qty.value);
          const disabled = !positive(n) || !(n <= limit);
          if (buy.disabled !== disabled) buy.disabled = disabled;
          buy.toggleAttribute('data-ready',info.quick && !disabled);
          // No title on PDA: a touch tooltip can linger after Torn removes the row.
          const label = disabled ? 'Buy, check quantity' : 'Buy '+n+' for '+money(n*info.unit);
          if (buy.getAttribute('aria-label') !== label) buy.setAttribute('aria-label',label);
          buy.removeAttribute('title');
        }
        qty.addEventListener('input',()=>{edited=true;update();});
        bar.addEventListener('click',e=>{
          e.stopPropagation();
          if (!e.isTrusted || e.detail > 1 || e.button || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          const current = mobileOffer(row);
          if (current?.key !== info.key || !row.contains(cart) || !usableBuy(cart) || cart.matches('[class*="disabled" i]')) { scheduleScan(); return; }
          if (e.target === max) { edited=true; qty.value=String(current.limit); update(); return; }
          const n = wholeNumber(qty.value);
          if (e.target !== buy || !positive(n) || n > current.limit || document.hidden ||
              performance.now()-lastPurchase < 750 || quantityInput(orderPanel(row))) return;
          removeMarketBar(row);
          openMobileOrder(e,row,cart,info,n);
        });
        row.setAttribute('data-ttt-pda-seller',getComputedStyle(row).position);
        row.append(bar);
        marketBars.set(row,{cart,key:info.key,bar,update});
        update(width);
      }
    }
    for (const row of marketBars.keys()) if (!keep.has(row)) removeMarketBar(row);
  }
  function openMobileOrder(event,row,cart,info,n) {
    const serial = ++desktopOrder, start = performance.now();
    pdaCart = {row,next:row.nextElementSibling,url:location.href};
    const valid = () => serial === desktopOrder && !document.hidden && performance.now()-start < 1200 &&
      mobileOffer(row)?.key === info.key && n*info.unit <= walletMoney();
    failedCarts.add(cart);
    cart.click();
    function transfer() {
      if (!valid()) { scheduleScan(); return; }
      const panel = orderPanel(row), input = quantityInput(panel);
      const question = input && pdaQuestion(panel,input);
      if (!question) { requestAnimationFrame(transfer); return; }
      failedCarts.delete(cart);
      const buttons = [...question.box.querySelectorAll(buyControls)].filter(b => b !== cart && isBuy(b) &&
        (input.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
      if (buttons.length !== 1 || typedQty.has(input) || n > listedStock(row,input)) return;
      const native = buttons[0];
      typedQty.add(input);
      if (wholeNumber(input.value) !== n) setValue(input,n);
      requestAnimationFrame(()=>{
        if (!valid() || !usableBuy(native) || !panel.contains(native) || quantityInput(panel) !== input ||
            (prices.get(Number(info.id))?.name || question.name).trim().toLowerCase() !== question.name ||
            wholeNumber(input.value) !== n || pdaQuestion(panel,input)?.name !== question.name) return;
        if (info.quick) {
          paintQuickBuys(true,panel);
          if (!native.hasAttribute('data-ttt-quick-buy')) return;
          manualBuy(event,native);
        }
        native.click();
      });
    }
    requestAnimationFrame(transfer);
  }
  function scan() {
    scanTimer = null;
    const market = /[?&]sid=itemmarket(?:&|$)/i.test(location.search) && !/view=(?:add|sell|manage)/i.test(location.hash);
    const bazaar = (location.pathname === '/bazaar.php' || /[?&]sid=bazaar(?:&|$)/i.test(location.search)) && !/add|manage|edit/i.test(location.hash);
    const assist = resaleAssist();
    if (((market || bazaar) && (prefs.npc || assist)) || (listingVenue() && Object.values(prefs.pricing || {}).some(r=>r[listingVenue()]?.mv))) refreshPrices();
    const found = new Set(), cards = new Set(), hits = [], badges = new Map();
    const pdaCards = new Map();
    let checked = 0, unmatched = 0, flagged = 0;
    const desktop = bazaar && desktopEnabled();
    renderDesktopCards(desktop);
    const active = (market || bazaar) && (Object.keys(prefs.targets).length || prefs.npc || assist || desktop || (market && oneClickActive('market')));
    if (active) {
      observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['src', 'data-src', 'srcset', 'aria-controls', 'alt', 'data-item', 'data-item-id', 'data-itemid', 'data-unit-price', 'data-money', 'data-available', 'max', 'disabled', 'hidden', 'aria-expanded', 'aria-hidden'] });
      const selected = location.href.match(/[?&#/]itemID=(\d+)(?:[&#/]|$)/i)?.[1];
      const selector = bazaar ? bazaarPrices : priceSelector;
      for (const node of document.querySelectorAll(selector)) {
        if (node.matches('input') || node.querySelector('input,' + selector)) continue;
        const card = bazaar && bazaarCard(node);
        if (card && card.querySelector('[class*="isBlockedForBuying_"]')) continue;
        const unit = bazaar || node.matches(COMPANION_PRICE) ? bazaarUnitPrice(node) : unitPrice(node);
        if (!positive(unit)) continue;
        const id = card ? bazaarItemId(card) : listingId(node, market && selected);
        const shown = node.getClientRects().length > 0;
        if (!id) { if (shown) unmatched++; continue; }
        if (shown) checked++;
        const label = deal(id, unit);
        // PDA: one outer card carries both the price strip and the deal outline, so the strip sits inside it.
        let pdaCard = null;
        if (IS_PDA && card) {
          const host = card.closest('[data-testid="item"],[class^="item_"],[class*=" item_"],[class*="itemCard"],[class*="bazaarItem"]');
          pdaCard = host && host.querySelectorAll('[class*="itemDescription_"]').length <= 1 ? host : card;
          if (shown) pdaCards.set(pdaCard,id);
        }
        const eligible = assistable(id, unit);
        if ((label || eligible) && shown) flagged++;
        if (eligible) hits.push({ container: listingBox(card || node, selector), unit });
        const best = prefs.npc && bestResale(prices.get(Number(id)), unit);
        if (best) {
          const host = card || node.closest('.bazaar-listing-card') || node.closest(sellerRowSelector) || node.closest(rows) || node.parentElement;
          if (host && !badges.has(host)) badges.set(host, best);
        }
        if (!label) continue;
        if (card) {
          const target = pdaCard || card;
          cards.add(target);
          if (target.dataset.tttBazaarDeal !== label) target.dataset.tttBazaarDeal = label;
          if (IS_PDA || card.closest('[data-ttt-inline-card]')) continue;
        }
        found.add(node);
        if (node.dataset.tttDeal !== label) node.dataset.tttDeal = label;
      }
    } else observer.disconnect();
    if (market || bazaar) {
      let text;
      if (!active) text = 'Nothing to look for: deal highlights, buy ceilings and resale quick buy are all off.';
      else if (!checked && !unmatched) text = 'No listing prices found on this page yet.';
      else if (!prices.size && (prefs.npc || assist)) text = `${countOf(checked, 'listing')} checked · no shop prices loaded, so NPC and Export deals can't be found` +
        (flagged ? ` · ${flagged} under a buy ceiling` : '');
      else text = `${countOf(checked, 'listing')} checked · ${flagged ? flagged + ' with deals' : 'none profitable'}`;
      if (active && unmatched) text += ` · ${countOf(unmatched, 'price')} not matched to one item`;
      if (active && assist && prices.size && !freshQuotes()) text += ' · shop prices are over 24 hours old, so resale quick buy is paused';
      diagnose('listings', text);
    }
    if (IS_PDA) renderPdaStrips(pdaCards);
    populateQuantities(hits);
    if (IS_PDA) renderMarketBars(market && !/view=edit/i.test(location.hash));
    paintQuickBuys(market);
    placeBadges(badges);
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
    document.head.append(el('style',{text:desktopCss}));
    if (IS_PDA) document.head.append(el('style',{text:pdaMarketCss}));
    document.head.append(el('style',{text:
      '[data-ttt-quick-buy]{background:linear-gradient(#198553,#07532f)!important;color:white!important;outline:2px solid #55ed99!important;outline-offset:-2px;box-shadow:inset 0 0 0 30px #00874455!important}' +
      '[data-ttt-quick-buy]:hover{filter:brightness(1.2)}'}));
    addEventListener('resize',scheduleScan);
    document.addEventListener('click',e=>{ if(e.isTrusted) ++desktopOrder; },true);
    document.addEventListener('keydown',e=>{ if(e.isTrusted && e.key === 'Escape') ++desktopOrder; },true);
    document.head.append(el('style', { text:
      '[data-ttt-bazaar-deal]{outline:2px solid #bb89ff!important;outline-offset:-2px;background-color:#8c44e429!important}' +
      '[data-ttt-bazaar-deal^="NPC"]{outline-color:#39d899!important;background-color:#12c98629!important}' +
      '[data-ttt-bazaar-deal^="Export"]{outline-color:#62bdff!important;background-color:#389eff29!important}' +
      '[data-ttt-deal]{background:#31204c!important;color:#f1ddff!important;outline:2px solid #bb89ff;border-radius:4px}' +
      '[data-ttt-deal^="NPC"]{background:#09382b!important;color:#acffda!important;outline-color:#39d899}' +
      '[data-ttt-deal^="Export"]{background:#102f52!important;color:#d4ecff!important;outline-color:#62bdff}' +
      '[data-ttt-deal]::after{content:attr(data-ttt-deal);display:block;font:600 11px/1.3 system-ui;white-space:normal;pointer-events:none}' +
      ':where([data-ttt-resale-host]){position:relative}' +
      '[data-ttt-resale-badge]{position:absolute!important;top:2px!important;right:2px!important;left:auto!important;bottom:auto!important;width:18px!important;height:12px!important;' +
      'margin:0!important;padding:0!important;display:block!important;line-height:0!important;pointer-events:none!important;z-index:3;border-radius:2px;overflow:hidden;box-shadow:0 0 0 1px #0009}' +
      '[data-ttt-resale-badge] svg{display:block;width:18px;height:12px}'
    }));
    observer = new MutationObserver(scheduleScan);
    if (IS_PDA) document.addEventListener('click', rememberCart, true);
    document.addEventListener('click', manualBuy, true);
    // A quantity the player typed is theirs: Auto Populate QTY never touches it again.
    document.addEventListener('input', event => {
      const input = event.composedPath()[0];
      if (event.isTrusted && input instanceof HTMLInputElement) typedQty.add(input);
      if (input.closest?.('[data-ttt-pda-order]')) return;
      const row = marketRow(input);
      if (row && oneClickActive('market') && /[?&]sid=itemmarket(?:&|$)/i.test(location.search)) {
        if (event.isTrusted) paintQuickBuys(true,orderPanel(row));
        else scheduleScan();
      }
    }, true);
    scan();
    // Desktop cards can reveal an already mounted input on hover or after a CSS transition.
    const onReveal = event => {
      if (!settings.autoQty || !event.target.closest?.(sellerRowSelector + ',' + bazaarCards + ',#bazaarRoot')) return;
      scheduleScan();
    };
    for (const type of ['click','focusin','pointerover','transitionend','animationend']) document.addEventListener(type, onReveal, true);
    const visibilityObserver = new MutationObserver(records => {
      if (settings.autoQty && records.some(r => r.target.closest?.('#bazaarRoot,' + sellerRowSelector + ',' + bazaarCards) &&
          (r.target.matches('input') || r.target.querySelector('input')))) scheduleScan();
    });
    visibilityObserver.observe(document.body, { subtree:true, attributes:true, attributeFilter:['class','style'] });
    addEventListener('hashchange', scheduleScan);
    addEventListener('popstate', scheduleScan);
    onRemoteChange(PREF, () => { prefs = readPrefs(); scheduleScan(); scheduleRender(); connectChanged(true); });
    onRemoteChange(ITEMS, () => useCatalog(tornCatalogue(load(ITEMS, {}))));
    onRemoteChange(MUTED, () => { muted = load(MUTED, {}); scheduleRender(); });
    onRemoteChange(TRACK_KEY, () => {
      if (!trackRemembered || load(TRACK_SECRET,'') !== trackMemoryKey) return;
      tracking = loadTracking();
      scheduleRender();
    });
    // Another tab forgot or replaced the remembered key: follow it, unless this tab was given its own key.
    onRemoteChange(TRACK_SECRET, () => {
      if (!trackRemembered) return;
      const stored = load(TRACK_SECRET, '');
      trackMemoryKey = tornKey(stored) ? stored : '';
      trackRemembered = Boolean(trackMemoryKey);
      tracking = loadTracking();
      scheduleScan();
      scheduleRender();
    });
    let url = location.href, prayerState = prayerStatus().state;
    setInterval(() => {
      if (url !== location.href) { url = location.href; scheduleScan(); }
      // Prayer thresholds pass by the clock, not by midnight: redraw on a change and re-read the log once.
      const state = prayerStatus().state;
      if (state !== prayerState) { prayerState = state; scheduleRender(); }
      if (prefs.prayer && !document.hidden && trackingActive && trackingOn() && prayerRecheck()) refreshTracking();
      if (prefs.prayer && !document.hidden && linked() && prayerRecheck(Date.now(), prayerTriedAt)) prayerSync();
      if (today !== dayKey()) {
        today = dayKey();
        scheduleRender();
        if (panelTab === 'notices' && !document.hidden && trackingActive) refreshTracking();
      }
    }, 3000);
  }

  // ---- TTT Connect: opt-in sync of the companion settings ----
  // The local and hosted services have separate sessions. Nothing is sent until the
  // player reads the disclosure and chooses Load preferences. That one request carries the Torn API
  // key (PDA's injected key, or one typed into a masked field) to TTT Connect, which passes it to
  // Account Manager to verify the player. Sync never stores or logs the key; its copy is dropped as soon
  // as the request is sent. Just the "hub" preference is synced. Other keys on the server are sent
  // back unchanged, and TTT Connect's copy wins on linking and on a conflict. The device token lives
  // in Tampermonkey storage or encrypted for Torn PDA when supported. It goes only to TTT Connect,
  // in an Authorization header through GM_xmlhttpRequest, never to the page, localStorage or a URL.
  const localConnect = BASE_URL === 'http://127.0.0.1:8765';
  const CONNECT_URL = localConnect ? 'http://127.0.0.1:3005' : 'https://ttt-connect-production.up.railway.app';
  const CONNECT_KEY = localConnect ? 'ttt.hub.connect.v1' : 'ttt.hub.connect.railway.v1';
  // Torn PDA normally provides GM_xmlhttpRequest through its GMforPDA layer. When that layer is missing
  // (older PDA, or skipped because another script defined GM first), PDA's own HTTP handlers are used.
  const hasGMRequest = typeof GM_xmlhttpRequest === 'function';
  const pdaHttp = !hasGMRequest && IS_PDA;
  const connectAvailable = (localConnect || BASE_URL === PAGES_URL) && (hasGMRequest || pdaHttp);
  const connectPersists = hasGM && !IS_PDA && !pdaAccess;
  const PULL_EVERY = 5 * 60 * 1000;
  let connectMemory = null, connectBusy = false, connectMessage = '', pushTimer = 0, lastPull = 0;
  // Auto Connect: whether this page may talk to TTT Connect on its own. On at start when the device setting is on,
  // or once the player chooses Connect, Sync now or links. Turning the setting off takes effect on the next open.
  let connectActive = false, trackingActive = false;
  // A session that expired (not one the player stopped) may be re-linked once, for the same player only.
  // Stores just that player's ID: never a key or a token.
  const RELINK_KEY = CONNECT_KEY + '.relink.v1';
  const relinkPlayer = () => { const v = load(RELINK_KEY, null); return positive(v?.playerId) ? v.playerId : 0; };
  let relinkTried = false;
  // One-way fingerprint of the key the player last submitted to TTT Connect themselves (Load preferences or
  // Use key & sync): SHA-256 over a fixed label, the Connect URL and the key. Only a key with this exact print may
  // re-link an expired session; a key used only for tracking never qualifies, even for the same player.
  const PRINT_KEY = CONNECT_KEY + '.keyprint.v1';
  async function keyPrint(key) {
    if (!tornKey(key) || !globalThis.crypto?.subtle) return '';
    try {
      const bytes = new TextEncoder().encode('ttt-hub-connect-key\n' + CONNECT_URL + '\n' + key);
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (_) { return ''; }
  }
  const savedPrint = () => { const v = load(PRINT_KEY, null); return positive(v?.playerId) && /^[0-9a-f]{64}$/.test(v?.print) ? v : null; };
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
  // Where the session itself cannot be stored in plain form (PDA), keep only the last synced copy, its
  // revision and player, so pending edits survive a reload. Preferences only: never the key or the token.
  const BASE_KEY = CONNECT_KEY + '.base.v1';
  function writeConnect(c) {
    if (connectPersists) { save(CONNECT_KEY, c); return; }
    connectMemory = c;
    if (!hasGM) return;
    const base = c.token && c.playerId && c.synced ? { playerId: c.playerId, revision: c.revision, synced: c.synced, server: c.server } : null;
    if (JSON.stringify(load(BASE_KEY, null)) !== JSON.stringify(base)) save(BASE_KEY, base);
  }
  // The saved base for a restored session, only if it belongs to the same player.
  function savedBase(playerId) {
    const base = hasGM && !connectPersists ? load(BASE_KEY, null) : null;
    if (!plainObject(base) || base.playerId !== playerId || typeof base.synced !== 'string' ||
        !Number.isSafeInteger(base.revision) || base.revision < 0 || !plainObject(base.server)) return {};
    return { revision: base.revision, synced: base.synced, server: base.server };
  }
  // PDA may back GM storage with page storage. Seal just the revocable session
  // with the injected key; never persist the API key or a plaintext bearer.
  const pdaSlot = CONNECT_KEY + '.pda.v1';
  const nativeStore = typeof PDA_storage !== 'undefined' ? PDA_storage : null;
  const pdaRemember = pdaAccess && Boolean(globalThis.crypto?.subtle) && Boolean(nativeStore || hasGM);
  let pdaSaved = false;
  async function pdaSessionKey(salt) {
    const utf8 = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', utf8.encode(pdaKey), 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({name:'HKDF', hash:'SHA-256', salt, info:utf8.encode(pdaSlot + CONNECT_URL)},
      key, {name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
  }
  async function savePdaSession(token, playerId) {
    pdaSaved = false;
    if (!pdaRemember) return;
    try {
      const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
      const bytes = new TextEncoder().encode(JSON.stringify({token,playerId}));
      const sealed = await crypto.subtle.encrypt({name:'AES-GCM',iv}, await pdaSessionKey(salt), bytes);
      const record = {salt:[...salt],iv:[...iv],data:[...new Uint8Array(sealed)]};
      if (nativeStore) await nativeStore.set(pdaSlot,record);
      else GM_setValue(pdaSlot,record);
      const check = await readPdaRecord();
      pdaSaved = check?.data?.join() === record.data.join();
    } catch (_) { /* keep this tab connected if persistence is unavailable */ }
  }
  const readPdaRecord = () => nativeStore ? nativeStore.get(pdaSlot,null) : GM_getValue(pdaSlot,null);
  async function forgetPdaSession() {
    pdaSaved = false;
    if (!pdaRemember) return;
    try {
      if (nativeStore) await nativeStore.delete(pdaSlot);
      else GM_setValue(pdaSlot,null);
    } catch (_) { connectMessage = 'Could not clear the saved session on this device. Revoke it in Account Manager.'; }
  }
  async function restorePdaSession() {
    if (!pdaRemember) return;
    let session;
    try {
      const record = await readPdaRecord();
      if (!record) return;
      if (record.salt?.length !== 16 || record.iv?.length !== 12 || !Array.isArray(record.data) || record.data.length > 256) throw Error();
      const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(record.iv)},
        await pdaSessionKey(new Uint8Array(record.salt)), new Uint8Array(record.data));
      session = JSON.parse(new TextDecoder().decode(bytes));
      if (!positive(session.playerId) || !/^[A-Za-z0-9_-]{43}$/.test(session.token)) throw Error();
    } catch (_) {
      connectMessage = 'Could not restore this session with the current PDA key. Choose Load preferences to reconnect.';
      return;
    }
    pdaSaved = true;
    writeConnect({...blankConnect(),optIn:true,token:session.token,playerId:session.playerId,lastPlayer:session.playerId,
      ...savedBase(session.playerId)});
    await connectPull();
  }
  const linked = () => connectAvailable && readConnect().optIn && Boolean(readConnect().token);
  // A saved device token alone doesn't tell us whether this tab can still sync.
  let confirmedToken = '', confirmedAt = 0, syncFailed = false;
  function syncStatus(now = Date.now()) {
    if (!connectAvailable) return 'Sync unavailable';
    if (connectBusy) return 'Syncing…';
    const c = readConnect();
    if (pendingLink) return 'Confirm account';
    if (!c.optIn || !c.token) return 'Sync off';
    if (navigator.onLine === false) return 'Sync offline';
    if (syncFailed) return 'Sync failed';
    if (JSON.stringify(readPrefs()) !== c.synced) return 'Sync pending';
    if (confirmedToken !== c.token || !confirmedAt || now - confirmedAt > PULL_EVERY + 60000) return 'Sync unverified';
    return 'Sync connection active';
  }
  function confirmSync(token) {
    confirmedToken = token;
    confirmedAt = Date.now();
    syncFailed = false;
  }
  const validDoc = data => plainObject(data) && Number.isSafeInteger(data.revision) && data.revision >= 0 && plainObject(data.preferences);

  const PDA_HANDLERS = { GET: 'PDA_httpGet', POST: 'PDA_httpPost', PUT: 'PDA_httpPut', DELETE: 'PDA_httpDelete', PATCH: 'PDA_httpPatch' };
  async function pdaRequest(method, url, headers, data, timeout) {
    if (window.__PDA_platformReadyPromise) await window.__PDA_platformReadyPromise;
    const bridge = window.flutter_inappwebview;
    if (typeof bridge?.callHandler !== 'function') throw new Error('Torn PDA did not offer network access. Update Torn PDA.');
    const args = method === 'GET' || method === 'DELETE' ? [url, headers] : [url, headers, data ?? ''];
    let timer = 0;
    const timedOut = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('TTT Connect timed out. Your settings stay on this device.')), timeout); });
    try {
      const response = await Promise.race([bridge.callHandler(PDA_HANDLERS[method], ...args), timedOut]);
      if (!response || typeof response.status !== 'number') throw new Error(`This Torn PDA version can't send ${method} requests. Update Torn PDA.`);
      return response;
    } finally { clearTimeout(timer); }
  }

  function connectRequest(method, path, { body, token } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const parse = (response) => {
      let data = null;
      try { data = response.responseText ? JSON.parse(response.responseText) : null; } catch (_) { data = null; }
      return { status: response.status, data };
    };
    if (pdaHttp) {
      return pdaRequest(method, CONNECT_URL + path, headers, body === undefined ? undefined : JSON.stringify(body), 10000).then(parse, (error) => {
        throw new Error(/Update Torn PDA|timed out/.test(error?.message) ? error.message : 'TTT Connect is not reachable. Your settings stay on this device.');
      });
    }
    return new Promise((resolve, reject) => {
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

  function usePrefs(next) {
    save(PREF, next);
    prefs = next;
    scheduleScan();
    schedulePriceFill();
    scheduleRender();
  }
  // A copy without stamps (saved by an older Hub, or from an older server) gets them from the last synced copy:
  // what matches it keeps that copy's times, and what differs counts as changed at the copy's updatedAt. Items it
  // lacks are kept from the synced copy, never removed: an older Hub that lost its settings and then saved one
  // switch holds empty lists with a fresh time, and must not wipe anything.
  function withBase(copy, base) {
    if (!copy || copy.stamps || !base || !copy.updatedAt) return copy;
    const to = { ...copy };
    for (const list of LISTS) if (base[list]) to[list] = { ...base[list], ...(copy[list] || {}) };
    return preferences({ ...copy, ...to, stamps: stampEdit(base, to, copy.updatedAt) }) || copy;
  }
  const valuesOf = ({ stamps, updatedAt, ...rest }) => stableJson(rest);
  // TTT Connect's copy merged with this device's, item by item (see mergeHub). Anything newer here stays and is
  // pushed afterwards; a blank or unreadable copy here removes nothing. `sent` is the copy this device just PUT:
  // when nothing changed here meanwhile, the server's reply is taken as it is, so its clock-capped times replace
  // ours and a device whose clock runs ahead can't keep pushing. Returns false when the server has no Hub settings yet.
  function adoptServer(doc, sent = '') {
    const c = readConnect();
    const local = readPrefs();
    const hub = preferences(doc.preferences.hub);
    let base = null;
    try { base = c.synced ? preferences(JSON.parse(c.synced)) : null; } catch (_) { base = null; }
    const next = !hub ? null : sent && JSON.stringify(local) === sent ? hub
      : mergeHub(withBase(local, base), withBase(hub, base)) || hub;
    c.revision = doc.revision;
    c.server = doc.preferences;
    // An older server's copy has no stamps: when the merge only adds them, there is nothing new to send.
    if (hub) c.synced = JSON.stringify(!hub.stamps && valuesOf(next) === valuesOf(hub) ? next : hub);
    writeConnect(c); // before saving PREF, so other tabs see it as already synced
    if (next && JSON.stringify(local) !== JSON.stringify(next)) usePrefs(next);
    return Boolean(hub);
  }

  // Forget the session but remember which player this Hub last synced, to guard account changes.
  const unlinkedState = c => ({ ...blankConnect(), lastPlayer: c.playerId || c.lastPlayer });
  async function lostLink() {
    const c = readConnect();
    writeConnect(unlinkedState(c));
    if (c.playerId) save(RELINK_KEY, { playerId: c.playerId });
    logConnect('Session ended by TTT Connect', 'failed', 'Expired or revoked');
    connectMessage = 'TTT Connect no longer accepts this device. Choose Load preferences to link again.';
    await forgetPdaSession();
  }
  // Expired session, Auto Connect on: link again only with exactly the key the player submitted to TTT Connect
  // for that player before (fingerprint match). Any other key, tracking keys included, waits for a manual link.
  async function autoRelink() {
    const player = relinkPlayer(), print = savedPrint();
    if (!player || relinkTried || !connectActive || !settings.autoConnect || linked() || pendingLink || connectBusy) return false;
    if (!print || print.playerId !== player || readConnect().lastPlayer !== player) return false;
    const candidates = [...new Set([pdaAccess ? pdaKey : '', trackingKey()].filter(tornKey))];
    let match = '';
    for (const key of candidates) if (await keyPrint(key) === print.print) { match = key; break; }
    if (!match || relinkTried || linked()) return false;
    relinkTried = true;
    await connectRun(() => connectSync(match));
    return linked();
  }

  async function connectPull(depth = 0) {
    const c = readConnect();
    if (!c.optIn || !c.token) return;
    lastPull = Date.now();
    const response = await connectRequest('GET', '/v1/preferences', { token: c.token });
    if (readConnect().token !== c.token) return;
    if (response.status === 401) { await lostLink(); return; }
    if (response.status !== 200 || !validDoc(response.data)) throw new Error(`TTT Connect sent an unexpected reply (HTTP ${response.status}).`);
    const adopted = adoptServer(response.data);
    logConnect('Fetched preferences', 'ok', `Revision ${response.data.revision}`);
    if (depth === 0) prayerSync(); // its own request: preferences never wait on it or fail with it
    if (adopted && JSON.stringify(readPrefs()) === readConnect().synced) confirmSync(c.token);
    else if (depth < 2) await connectPush(depth + 1); // local edits on top of the server copy, or a first upload
    else throw new Error('Could not confirm settings. Try Sync now.');
  }

  async function connectPush(depth = 0) {
    const c = readConnect();
    if (!c.optIn || !c.token) return;
    // A new or restored session must read the remote revision before uploading.
    if (!c.synced && depth === 0) return connectPull();
    const hub = readPrefs();
    const body = { revision: c.revision, preferences: { ...c.server, hub } };
    const response = await connectRequest('PUT', '/v1/preferences', { token: c.token, body });
    if (readConnect().token !== c.token) return;
    if (response.status === 401) { await lostLink(); return; }
    if (response.status === 409) {
      // Changed elsewhere since this device's last sync: read it, keep non-clashing edits, then retry.
      logConnect('Saved preferences', 'skipped', 'Changed on another device · merging');
      if (depth < 2) await connectPull(depth + 1);
      else throw new Error('Settings changed again. Try Sync now.');
      return;
    }
    if (response.status !== 200 || !validDoc(response.data)) throw new Error(`TTT Connect sent an unexpected reply (HTTP ${response.status}).`);
    // The server merged our copy with its own; take its reply (an older server echoes what we sent).
    if (!adoptServer(response.data, JSON.stringify(hub))) {
      const next = readConnect();
      next.synced = JSON.stringify(hub);
      writeConnect(next);
    }
    logConnect('Saved preferences', 'ok', `Revision ${response.data.revision}`);
    confirmSync(c.token);
    connectMessage = '';
  }

  // ---- Connect activity: a short local log of what sync did, newest first ----
  // Fixed action names and outcomes written by this code only: never keys, tokens, preference values or server text.
  const ACTIVITY_KEY = CONNECT_KEY + '.activity.v1';
  const ACTIVITY_KEEP = 20;
  function connectActivity() {
    const raw = load(ACTIVITY_KEY, []);
    return (Array.isArray(raw) ? raw : []).filter(e => plainObject(e) && timestamp(e.at) && typeof e.action === 'string'
      && ['ok', 'failed', 'skipped'].includes(e.outcome) && (e.detail === undefined || typeof e.detail === 'string'))
      .map(e => ({ at: e.at, action: e.action.slice(0, 60), outcome: e.outcome, ...(e.detail ? { detail: e.detail.slice(0, 120) } : {}) }))
      .sort((a, b) => b.at - a.at).slice(0, ACTIVITY_KEEP);
  }
  function logConnect(action, outcome = 'ok', detail = '') {
    const entry = { at: Date.now(), action, outcome, ...(detail ? { detail: String(detail).slice(0, 120) } : {}) };
    const list = connectActivity();
    // A repeat (a routine pull with nothing new) replaces its earlier copy, so the log keeps distinct events.
    const same = e => e.action === entry.action && e.outcome === entry.outcome && e.detail === entry.detail;
    save(ACTIVITY_KEY, [entry, ...list.filter(e => !same(e))].slice(0, ACTIVITY_KEEP));
    scheduleRender();
  }

  // ---- Prayer sync: the latest prayer and log check, per player, on its own Connect route ----
  // GET/PUT /v1/prayer carry exactly { prayedAt, checkedAt } in UNIX seconds (0 = none). TTT Connect keeps the
  // later of each. Only this device's own fresh Torn log reads for the linked player are sent: never log entries,
  // IDs, keys, typed times, older stored figures, or values that came from the server. Preferences sync never
  // waits on it, and an unavailable route leaves preferences untouched.
  const PRAYER_SYNC = CONNECT_KEY + '.prayer.v1';
  const PRAYER_PLAYERS = 5;
  let prayerBusy = false, prayerTriedAt = 0, prayerRetryAt = 0, prayerMessage = '';
  const prayerPair = (v, slack = 300) => plainObject(v) && Number.isSafeInteger(v.prayedAt) && Number.isSafeInteger(v.checkedAt)
    && v.prayedAt >= 0 && v.checkedAt >= 0 && v.prayedAt <= v.checkedAt && v.checkedAt <= Math.floor(Date.now() / 1000) + slack;
  const zeroPrayer = () => ({ prayedAt: 0, checkedAt: 0 });
  const laterPrayer = (a, b) => ({ prayedAt: Math.max(a.prayedAt, b.prayedAt), checkedAt: Math.max(a.checkedAt, b.checkedAt) });
  function prayerBook() {
    const raw = load(PRAYER_SYNC, {});
    const book = {};
    if (plainObject(raw)) for (const [id, e] of Object.entries(raw)) {
      if (!itemId(id) || !plainObject(e)) continue;
      book[id] = { remote: prayerPair(e.remote) ? { prayedAt: e.remote.prayedAt, checkedAt: e.remote.checkedAt } : zeroPrayer(),
        pending: prayerPair(e.pending) && e.pending.checkedAt > 0 ? { prayedAt: e.pending.prayedAt, checkedAt: e.pending.checkedAt } : null,
        at: timestamp(e.at) ? e.at : 0 };
    }
    return book;
  }
  const prayerEntry = playerId => prayerBook()[playerId] || { remote: zeroPrayer(), pending: null, at: 0 };
  function savePrayerEntry(playerId, entry) {
    const book = { ...prayerBook(), [playerId]: { ...entry, at: Date.now() } };
    const keep = Object.entries(book).sort((a, b) => b[1].at - a[1].at).slice(0, PRAYER_PLAYERS);
    save(PRAYER_SYNC, Object.fromEntries(keep));
  }
  const pendingPrayer = () => linked() && Boolean(prayerEntry(readConnect().playerId).pending);
  // A fresh read by a key Torn tied to `player`: queued, then sent if this device syncs that player. The last
  // fresh read of this tab is also held in memory, so linking right after it (Use key & sync) can still share it.
  let freshPrayer = null;
  function offerPrayer(player, prayedAt, checkedAt) {
    freshPrayer = { player, prayedAt, checkedAt };
    const c = readConnect();
    if (!linked() || c.playerId !== player) return;
    const value = { prayedAt, checkedAt };
    if (!prayerPair(value, 60) || !checkedAt) return;
    const entry = prayerEntry(player);
    savePrayerEntry(player, { ...entry, pending: entry.pending ? laterPrayer(entry.pending, value) : value });
    prayerRetryAt = 0;
    prayerSync({ pull: false }); // waits in the queue while this page isn't connected
  }
  // Send any queued read, else (pull) read Connect's copy. Never throws; a failure keeps the queue for later.
  async function prayerSync({ pull = true } = {}) {
    if (!linked() || !connectActive || prayerBusy || Date.now() < prayerRetryAt) return;
    const c = readConnect(), token = c.token, player = c.playerId;
    const sent = prayerEntry(player).pending;
    if (!sent && !pull) return;
    prayerBusy = true;
    prayerTriedAt = Date.now();
    try {
      const response = sent
        ? await connectRequest('PUT', '/v1/prayer', { token, body: { prayedAt: sent.prayedAt, checkedAt: sent.checkedAt } })
        : await connectRequest('GET', '/v1/prayer', { token });
      // Unlinked, relinked or switched player while it ran: drop the reply.
      if (readConnect().token !== token || readConnect().playerId !== player) return;
      // A read queued while this request ran is kept: after a GET, or when it differs from what this PUT sent.
      const queued = () => {
        const pending = prayerEntry(player).pending;
        return pending && (!sent || JSON.stringify(pending) !== JSON.stringify(sent)) ? pending : null;
      };
      if (response.status !== 200 || !prayerPair(response.data)) {
        // Connect refused this exact value: drop it, but never a newer read queued meanwhile.
        if (sent && [400, 422].includes(response.status)) savePrayerEntry(player, { ...prayerEntry(player), pending: queued() });
        throw new Error(String(response.status));
      }
      const entry = prayerEntry(player);
      const remote = laterPrayer(entry.remote, { prayedAt: response.data.prayedAt, checkedAt: response.data.checkedAt });
      const still = queued();
      savePrayerEntry(player, { remote, pending: still });
      logConnect(sent ? 'Sent prayer check' : 'Fetched prayer check', 'ok');
      prayerMessage = '';
      prayerRetryAt = 0;
      if (still) setTimeout(() => prayerSync({ pull: false }), 0);
    } catch (error) {
      logConnect(sent ? 'Sent prayer check' : 'Fetched prayer check', 'failed', /^\d{3}$/.test(error?.message) ? `HTTP ${error.message}` : 'Not reachable');
      prayerMessage = sent ? 'Prayer sync is unavailable. This device\'s latest check is kept and sent later.' : 'Prayer sync is unavailable right now.';
      prayerRetryAt = Date.now() + 60000;
    } finally {
      prayerBusy = false;
      scheduleRender();
    }
  }

  let connectQueued = false;
  async function connectRun(task) {
    if (!connectAvailable) return;
    if (connectBusy) { connectQueued = true; return; }
    connectBusy = true;
    connectMessage = '';
    scheduleRender();
    try {
      await task();
    } catch (error) {
      syncFailed = true;
      connectMessage = error.message;
      logConnect('Sync', 'failed', error.message);
    } finally {
      connectBusy = false;
      scheduleRender();
      // Edits made while a request ran are saved next, without waiting for a manual Sync now.
      if (connectQueued) { connectQueued = false; if (pendingEdits()) connectChanged(); }
      // The session just expired: try the one safe re-link, now that this request is done.
      if (relinkPlayer() && connectActive && !linked() && !relinkTried) autoRelink();
    }
  }
  const pendingEdits = () => linked() && JSON.stringify(readPrefs()) !== readConnect().synced;

  const TORN_KEY = /^[A-Za-z0-9]{16}$/;
  // Only short error codes from TTT Connect are shown; nothing else from the reply reaches the page.
  const safeCode = data => (typeof data?.error === 'string' && /^[a-z_]{1,48}$/.test(data.error) ? ` (${data.error})` : '');

  async function finishLink(token, playerId, print = '') {
    writeConnect({ ...blankConnect(), optIn: true, token, playerId, lastPlayer: playerId });
    logConnect('Linked this device', 'ok', `Player ${playerId}`);
    save(RELINK_KEY, null);
    save(PRINT_KEY, print ? { playerId, print } : null);
    connectActive = true;
    pendingLink = null;
    connectMessage = '';
    await savePdaSession(token,playerId);
    await connectPull(); // TTT Connect's copy wins on linking; an empty account gets this device's settings
    // Use key & sync: the Torn read may have finished before the link did. Share it if it is this player's.
    if (freshPrayer?.player === playerId && readConnect().playerId === playerId) offerPrayer(playerId, freshPrayer.prayedAt, freshPrayer.checkedAt);
  }

  // The only Connect request that carries the API key. `apiKey` is a local value the caller has already cleared from the form.
  async function connectSync(apiKey) {
    if (!connectAvailable) return;
    if (!TORN_KEY.test(apiKey)) { connectMessage = 'A Torn API key is 16 letters and digits.'; return; }
    let response, print = '';
    try {
      print = await keyPrint(apiKey);
      response = await connectRequest('POST', '/v1/sync', { body: { apiKey, device: 'Hub' } });
    } finally {
      apiKey = '';
    }
    const token = response.data?.token, playerId = response.data?.playerId;
    if (response.status < 200 || response.status >= 300) {
      if (response.data?.error === 'torn_key_rejected') throw new Error('Torn declined this key. Check that it is active.');
      if (['accounts_origin_refused','sync_route_unavailable','sync_request_invalid'].includes(response.data?.error))
        throw new Error('Sync service configuration error' + safeCode(response.data) + '. Your settings are unchanged.');
      throw new Error(`TTT Connect could not verify that key (HTTP ${response.status})${safeCode(response.data)}. Nothing was synced.`);
    }
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || !positive(playerId)) throw new Error('TTT Connect sent an unexpected reply. Nothing was synced.');
    const last = readConnect().lastPlayer;
    if (last && last !== playerId) {
      pendingLink = { token, playerId, print }; // held in memory until the player confirms or cancels
      connectMessage = '';
      return;
    }
    await finishLink(token, playerId, print);
  }

  async function cancelLink() {
    const pending = pendingLink;
    pendingLink = null;
    connectMessage = 'Account change cancelled. Nothing was synced.';
    if (pending) try { await connectRequest('DELETE', '/v1/session', { token: pending.token }); } catch (_) { /* expires on its own */ }
  }

  async function connectUnlink(message) {
    const c = readConnect();
    confirmedToken = '';
    confirmedAt = 0;
    writeConnect(unlinkedState(c));
    save(RELINK_KEY, null); // the player chose to stop: never re-link by itself
    logConnect('Stopped syncing', 'ok');
    save(PRINT_KEY, null);
    // Stopping sync drops any prayer check still waiting to be sent for this player.
    if (c.playerId && prayerEntry(c.playerId).pending) savePrayerEntry(c.playerId, { ...prayerEntry(c.playerId), pending: null });
    connectMessage = message;
    await forgetPdaSession();
    if (c.token) {
      try { await connectRequest('DELETE', '/v1/session', { token: c.token }); }
      catch (_) { connectMessage = message + ' TTT Connect was not reachable, so the session ends when it expires.'; }
    }
  }

  // Local Hub settings changed. A hidden tab leaves changes made elsewhere to the tab you look at.
  function connectChanged(fromElsewhere = false) {
    if (!linked() || !connectActive || (fromElsewhere && document.hidden)) return;
    if (JSON.stringify(readPrefs()) === readConnect().synced) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => connectRun(connectPush), 1500);
  }

  // Reopening, reconnecting or starting reads the server copy first, then uploads any edits kept here.
  function connectWake() {
    if (!linked() || !connectActive || document.hidden) return;
    if (pendingEdits() || Date.now() - lastPull > 60000) return connectRun(connectPull);
  }

  function connectStart() {
    if (!connectAvailable) return;
    onRemoteChange(CONNECT_KEY, () => {
      if (readConnect().token !== confirmedToken) {
        confirmedToken = '';
        confirmedAt = lastPull = 0;
        syncFailed = false;
        connectMessage = '';
        connectWake();
      }
      scheduleRender();
    });
    window.addEventListener('offline', () => {
      if (linked()) { lastPull = 0; scheduleRender(); }
    });
    window.addEventListener('online', () => { if (linked()) { prayerRetryAt = 0; connectWake(); scheduleRender(); } });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && pdaAccess) lastPull = 0;
      connectWake();
    });
    // Unsaved edits (after an outage, say) retry every minute; otherwise check for changes every few minutes.
    setInterval(() => {
      if (pendingEdits() || Date.now() - lastPull >= PULL_EVERY) connectWake();
      else if (pendingPrayer() && !document.hidden) prayerSync({ pull: false });
    }, 60000);
    if (settings.autoConnect) connectResume();
  }
  // Page open with Auto Connect on, or the player chose Connect: resume the saved session (PDA: decrypt it with
  // the current PDA key), else read the server copy. Never links an account that wasn't linked before.
  async function connectResume() {
    if (!connectAvailable) return;
    connectActive = true;
    if (pdaRemember && !readConnect().token) await connectRun(restorePdaSession);
    else if (linked()) { lastPull = 0; await connectRun(connectPull); }
    if (!linked()) await autoRelink();
  }
  // Tracking on page open (Auto Connect on) or on Connect: one refresh, skipped while recent figures exist.
  function trackingResume(force = false) {
    trackingActive = true;
    scheduleScan();
    return refreshTracking(force);
  }

  function connectControls() {
    if (!connectAvailable) return [el('p', { class:'small', text:'TTT Connect needs userscript network access. Update Torn PDA or check your script permissions.' })];
    const c = readConnect();
    const note = text => el('p', { class: 'small muted', text });
    const nodes = [el('h3', { text: localConnect ? 'TTT Connect (local)' : 'TTT Connect' })];
    const auto = el('input', { type: 'checkbox', 'data-ttt-auto-connect': '1', onchange: () => {
      settings.autoConnect = auto.checked;
      saveSettings();
      scheduleRender();
    } });
    auto.checked = settings.autoConnect;
    nodes.push(el('label', { class: 'choice' }, auto, 'Auto Connect on this device'),
      note(settings.autoConnect
        ? 'When a Torn page opens, Hub resumes the sync you already linked and refreshes tracking. It never links an account by itself. If the session expires, Hub links again only with the exact key you used to link, recognised by a one-way fingerprint kept on this device; otherwise choose Load preferences. Kept on this device only and never synced.'
        : 'Off: from the next page open, Hub starts no sync or tracking until you choose Connect. Kept on this device only and never synced.'));
    // Auto Connect off (or turned off before this page opened): a saved session waits for the player.
    const savedSession = (c.token && c.optIn) || (pdaRemember && !c.token);
    if (!connectActive && savedSession && !pendingLink) {
      nodes.push(note(c.token ? `Not connected on this page · Player ${c.playerId}` : 'A saved PDA session may be waiting on this device.'),
        el('button', { class: 'act primary', type: 'button', text: connectBusy ? 'Connecting…' : 'Connect', disabled: connectBusy,
          'data-ttt-connect': '1', onclick: () => { connectResume(); if (trackingOn()) trackingResume(); } }));
      if (connectMessage) nodes.push(el('p', { class: 'small', role: 'status', text: connectMessage }));
      if (c.token) return nodes;
    }
    if (pendingLink) {
      nodes.push(el('p', { class: 'small', role: 'alert', text: `That key belongs to player ${pendingLink.playerId}, but this Hub last synced player ${c.lastPlayer}. ` +
          `Switching replaces this device's Hub settings with player ${pendingLink.playerId}'s copy, or uploads them if that account has none.` }),
        el('button', { class: 'act primary', type: 'button', text: `Switch to player ${pendingLink.playerId}`, disabled: connectBusy,
          onclick: () => { const { token, playerId, print } = pendingLink; connectRun(() => finishLink(token, playerId, print)); } }),
        el('button', { class: 'act', type: 'button', text: 'Cancel', disabled: connectBusy, onclick: () => connectRun(cancelLink) }));
    } else if (!c.token) {
      const availableKey = pdaAccess ? pdaKey : trackingKey();
      nodes.push(note('On Dashboard, choose Tools > TTT Hub > Setup Sync. Use a key for that Torn player here to load reminders, highlights and prices. Dashboard can be closed.'));
      if (tornKey(availableKey)) {
        nodes.push(note('Loading preferences sends this key once through TTT Connect to Account Manager for verification. The server never stores the key. Any valid key for this player can access these preferences. Sync also keeps your latest prayer time and last log check, so the prayer timer works on every synced device.'),
          el('button', { class: 'act primary', type: 'button', disabled: connectBusy,
            text: connectBusy ? 'Verifying...' : pdaAccess ? 'Load preferences with PDA key' : 'Load preferences with current key',
            onclick: () => connectRun(() => connectSync(availableKey)) }));
      }
    } else {
      const last = confirmedToken === c.token && confirmedAt ? new Date(confirmedAt).toLocaleString() : '';
      nodes.push(note(`${syncStatus()} · Player ${c.playerId} · Revision ${c.revision}`),
        note(last ? 'Last successful sync on this tab: ' + last : 'No confirmed sync on this tab yet.'),
        el('button', { class: 'act', type: 'button', text: connectBusy ? 'Syncing…' : 'Sync now', disabled: connectBusy,
          onclick: () => { connectActive = true; connectRun(() => (JSON.stringify(readPrefs()) !== readConnect().synced ? connectPush() : connectPull())); } }),
        el('button', { class: 'act', type: 'button', text: 'Stop syncing', disabled: connectBusy,
          onclick: () => connectRun(() => connectUnlink('Sync stopped. Your settings stay on this device.')) }));
      if (!connectPersists) nodes.push(note(pdaSaved ? 'Saved on this device. Sync resumes when you reopen Torn with the same PDA key.' : 'Session only. Set a key in Torn PDA and allow storage to keep sync after a reload.'));
    }
    if (connectMessage) nodes.push(el('p', { class: 'small', role: 'status', text: connectMessage }));
    return nodes;
  }

  // General: the Hub dashboard link and reminders. Pricing lives in its own section.
  function companionControls(check) {
    const note = text => el('p', { class: 'small muted', text });
    return [
      el('h3', { text: 'TTT Hub · Companion' }),
      el('a', { class: 'act primary', href: companionUrl, target: '_blank', rel: 'noopener', text: 'Open Hub dashboard ↗' }),
      !hasGM ? note('Settings on this device are local to Torn.') : null,
      check(prefs.prayer, 'Prayer reminder', prayer => updatePrefs({ prayer })),
      check(prefs.shops, 'City shop buy reminder', shops => updatePrefs({ shops })),
    ];
  }

  // ---- 1-Click Buy (No Confirmation) ----
  // Only a player's Buy click can arm one short, listing-scoped confirmation.
  const ONE_CLICK_SURFACES = [{ id: 'market' }, { id: 'bazaar' }];
  const oneClickActive = surface => settings.oneClick !== 'off' && ONE_CLICK_SURFACES.some(x => x.id === surface);
  const buyControls = 'button, [role="button"], input[type="button"], input[type="submit"], a.buy-link, a[class*="buyButton_"], [data-testid="buy-button"], a[class*="confirmButton_"], a[class*="cancelButton_"]';
  const controlText = b => ((b.matches('input') ? b.value : b.textContent.trim()) || b.getAttribute('aria-label') || b.title || '').trim();
  let purchaseStatus = '';
  const buyStatus = text => { purchaseStatus = text; diagnose('confirm', text); };
  const usableBuy = b => b.isConnected && b.getClientRects().length && !b.matches(':disabled,[aria-disabled="true"]')
    && !b.closest('[hidden],[inert],[aria-hidden="true"]') && getComputedStyle(b).visibility === 'visible';
  let buySequence = 0, lastPurchase = -Infinity;
  // PDA keeps the seller visible and mounts the order form underneath it.
  // Only associate a separate sibling if a tap inserted it in this exact gap.
  let pdaCart;
  function orderPanel(row) {
    if (!pdaCart || pdaCart.row !== row || pdaCart.url !== location.href || !row.isConnected) return row;
    const panel = row.nextElementSibling;
    return panel && panel !== pdaCart.next && panel.nextElementSibling === pdaCart.next &&
      !listingPrices(panel,priceSelector).length && /do you want to buy/i.test(panel.innerText) ? panel : row;
  }
  function marketRow(node) {
    if (IS_PDA && pdaCart && orderPanel(pdaCart.row).contains(node)) return pdaCart.row;
    return (IS_PDA && node.closest?.('[class*="rowWrapper"]')) || node.closest?.(sellerRowSelector);
  }
  function rememberCart(event) {
    if (event.target.closest?.('[data-ttt-pda-order]')) return;
    if (!event.isTrusted || !/[?&]sid=itemmarket(?:&|$)/i.test(location.search)) return;
    const row = marketRow(event.target);
    if (!row || quantityInput(orderPanel(row)) || listingPrices(row,priceSelector).length !== 1) return;
    pdaCart = {row,next:row.nextElementSibling,url:location.href};
    scheduleScan();
  }
  function pdaQuestion(panel,input) {
    for (let box = input.parentElement; box && panel.contains(box); box = box.parentElement) {
      const name = box.innerText.replace(/\s+/g,' ').match(/do you want to buy\s+(.+?)\s*\?/i)?.[1];
      if (name) return {box,name:name.trim().toLowerCase()};
    }
  }
  const isBuy = b => /^buy(?: now| item(?:s)?| this item)?$/i.test(controlText(b)) ||
    (b.matches('[class*="buyButton_"],[data-testid="buy-button"],a.buy-link') && /^buy\b/i.test(controlText(b) || 'Buy'));
  function paintQuickBuys(market, scope = document) {
    const ready = new Set();
    if (market && oneClickActive('market') && !/view=(?:add|sell|manage|edit)/i.test(location.hash)) {
      for (const row of scope === document ? document.querySelectorAll(sellerRowSelector) : [scope]) {
        const panel = orderPanel(row);
        for (const b of panel.querySelectorAll(buyControls)) {
          if (b.closest('[data-ttt-pda-order]') || (scope === document && marketRow(b) !== row) || !isBuy(b) || !usableBuy(b)) continue;
          const plan = buyPlan(b,true,false,location.href,settings.oneClick);
          if (!plan) continue;
          ready.add(b);
          b.dataset.tttQuickBuy = plan.id + '/' + plan.unit + '/' + plan.qty;
          if (!b.hasAttribute('aria-description') || b.hasAttribute('data-ttt-quick-label')) {
            b.dataset.tttQuickLabel = 'One-click Buy, ' + plan.qty + ' for $' + plan.total.toLocaleString('en-US');
            b.setAttribute('aria-description',b.dataset.tttQuickLabel);
          }
        }
      }
    }
    for (const b of scope.querySelectorAll('[data-ttt-quick-buy]')) if (!ready.has(b)) {
      if (b.getAttribute('aria-description') === b.dataset.tttQuickLabel) b.removeAttribute('aria-description');
      delete b.dataset.tttQuickBuy;
      delete b.dataset.tttQuickLabel;
    }
  }
  function manualBuy(event, forwardedBuy) {
    if (!event.isTrusted || settings.oneClick === 'off') return;
    if (event.detail > 1) return;
    const sequence = ++buySequence;
    if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
        document.hidden || performance.now() - lastPurchase < 750) return;
    if (!forwardedBuy && event.target.closest?.('[data-ttt-inline-cart],[data-ttt-pda-order]')) return;
    const buy = forwardedBuy || event.target.closest?.(buyControls);
    if (!buy || !usableBuy(buy) || !isBuy(buy)) return;
    const url = location.href, mode = settings.oneClick;
    const market = /[?&]sid=itemmarket(?:&|$)/i.test(location.search);
    const bazaar = location.pathname === '/bazaar.php' || /[?&]sid=bazaar(?:&|$)/i.test(location.search);
    if (!(market || bazaar) || /view=(?:add|sell|manage|edit)/i.test(location.hash) ||
        (bazaar && /add|manage|edit/i.test(location.hash))) return;
    buyStatus('Could not match Buy to a single listing.');
    const plan = buyPlan(buy,market,bazaar,url,mode,buyStatus);
    if (!plan) return;
    if (market && buy.dataset.tttQuickBuy !== plan.id + '/' + plan.unit + '/' + plan.qty) {
      scheduleScan();
      return buyStatus('Quick Buy was not ready for this order. Confirm manually.');
    }
    watchConfirmation(event,forwardedBuy,buy,market,url,mode,sequence,plan);
  }
  function buyPlan(buy,market,bazaar,url,mode,report = () => {}) {
    const row = market ? marketRow(buy) : buy.closest('[data-testid="item"]') ||
      buy.closest('[class^="item_"],[class*=" item_"],[class*="itemCard"],[class*="bazaarItem"],.items-list > li') || buy.closest(bazaarCards);
    if (!row || row.querySelector('[class*="isBlockedForBuying_"]')) return;
    const menu = bazaar && buy.closest('[data-testid="buy-menu"]');
    const prices = menu && listingPrices(menu,bazaarPrices).length ? listingPrices(menu,bazaarPrices) :
      listingPrices(row, market ? priceSelector : bazaarPrices);
    const panel = market ? orderPanel(row) : row;
    const input = quantityInput(panel);
    if (!input || prices.length !== 1) {
      report(!input ? 'Waiting for a visible quantity field.' : 'Could not identify a single listing price.');
      return;
    }
    const price = prices[0], selected = url.match(/[?&#/]itemID=(\d+)(?:[&#/]|$)/i)?.[1];
    const identify = () => market ? listingId(price, selected) : bazaarItemId(row);
    const readPrice = () => market ? unitPrice(price) : bazaarUnitPrice(price);
    const amount = () => wholeNumber(input.value || input.dataset.money);
    const id = identify(), unit = readPrice(), qty = amount(), stock = listedStock(row, input);
    const total = unit * qty, under = () => mode === 'all' || assistable(id, unit);
    if (!itemId(id) || !positive(unit) || !positive(qty) || !positive(total) || !positive(stock) ||
        qty > stock || !(total <= walletMoney()) || !under()) {
      report(!under() ? 'Listing is not eligible: not below your buy ceiling and no opted-in resale deal with fresh quotes.' : 'Check the quantity, item, price, available stock and your money.');
      return;
    }
    const question = market && IS_PDA && pdaQuestion(panel,input);
    // The cart icon precedes the quantity field. Only the form's Buy may submit.
    if (question && (!question.box.contains(buy) || !(input.compareDocumentPosition(buy) & Node.DOCUMENT_POSITION_FOLLOWING))) return;
    if (question && names.get(question.name) && names.get(question.name) !== Number(id)) return;
    if (panel !== row && !question) return;
    return {row,input,price,identify,readPrice,amount,id,unit,qty,stock,total,under,panel,question};
  }
  function watchConfirmation(event,forwardedBuy,buy,market,url,mode,sequence,plan) {
    const {row,input,price,identify,readPrice,amount,id,unit,qty,stock,total,under,panel,question} = plan;
    buyStatus('No matching confirmation appeared for this listing.');
    const product = ((market && prices.get(Number(id))?.name) || row.querySelector('img[alt], [class*="itemName"]')?.alt ||
      catalogueData.items?.find(i => String(i.id) === String(id))?.name || '').trim().toLowerCase();
    const identity = () => [row.dataset.id, row.dataset.listingId, row.dataset.userId,
      row.querySelector('a[href*="profiles.php"]')?.href, row.querySelector('[class*="userInfoBox"]')?.textContent].join('|');
    const seller = identity(), started = performance.now();
    // Item Market may replace the whole seller row, including its seller and price.
    // Pin the position between the original neighbours. Never search other sellers for Yes.
    const wrapper = market && row.closest('li[class*="rowWrapper"]');
    const anchor = wrapper || row;
    if (!question && wrapper && [...wrapper.querySelectorAll(buyControls)].filter(b => isBuy(b) && usableBuy(b)).length !== 1) return;
    const list = anchor.parentElement, prev = anchor.previousElementSibling, next = anchor.nextElementSibling;
    const slotControls = 'button, a, [role="button"], input[type="button"], input[type="submit"]';
    const oldControls = new Set([...anchor.querySelectorAll(slotControls),...panel.querySelectorAll(slotControls)].filter(usableBuy));
    // Buy ceilings also work before a shop catalogue has been fetched.
    const imageNames = market && !names.get(product) ? new Set([...document.querySelectorAll(
      'img[alt][src*="/items/' + id + '/"],img[alt][data-src*="/items/' + id + '/"]'
    )].filter(n => n.getClientRects().length).map(n => n.alt.trim().toLowerCase()).filter(Boolean)) : new Set();
    const itemName = market && names.get(product) === Number(id) ? product :
      imageNames.size === 1 ? [...imageNames][0] : '';
    function marketStrip() {
      if (!market || !list?.isConnected || !itemName || (prev && prev.parentElement !== list)) return;
      let slot = prev ? prev.nextElementSibling : list.firstElementChild;
      if (slot === anchor && !anchor.getClientRects().length) slot = anchor.nextElementSibling;
      if (!slot || slot === next || slot.nextElementSibling !== next ||
          (anchor.isConnected && slot !== anchor && (anchor.getClientRects().length || slot.previousElementSibling !== anchor)) ||
          quantityInput(slot)) return;
      const shownId = rowId(slot);
      if (shownId === false || (shownId && String(shownId) !== String(id))) return;
      return matchingYes(slot,itemName);
    }
    function matchingYes(slot,expectedName) {
      const messages = [...slot.querySelectorAll('[class*="confirmMessage_"]')].filter(usableBuy);
      if (messages.length > 1) return;
      let message = messages[0] || slot;
      const controls = [...message.querySelectorAll(slotControls)].filter(usableBuy);
      const yes = controls.filter(b => /^yes$/i.test(controlText(b)));
      if (yes.length !== 1 || oldControls.has(yes[0]) ||
          controls.filter(b => /^no$/i.test(controlText(b))).length !== 1) return;
      if (question && !messages.length) {
        message = yes[0].parentElement;
        while (message !== slot && !/buy\s*[\d,]+\s*[x×]/i.test(message.innerText)) message = message.parentElement;
        if (!controls.some(b => message.contains(b) && /^no$/i.test(controlText(b)))) return;
      }
      const text = message.innerText.replace(/\s+/g, ' ').trim();
      const prompt = text.match(/^buy\s*([\d,]+)\s*[x×]\s*(.+?)\s*for\s*\$\s*([\d,]+)\s*\?\s*yes\s*no(?:\s*[×✕x])?$/i);
      if (!prompt || wholeNumber(prompt[1]) !== qty || prompt[2].trim().toLowerCase() !== expectedName ||
          wholeNumber(prompt[3]) !== total) return;
      return yes[0];
    }
    const dialogs = 'dialog,[role="dialog"],[aria-modal="true"],[class*="confirmDialog"],[class*="confirmationModal"],[class*="confirmWrapper_"],[class*="confirmation_"],[class*="confirmPurchase_"]';
    const existing = new Set([...document.querySelectorAll(dialogs)].filter(usableBuy));
    const candidates = root => [...root.querySelectorAll(buyControls)].filter(b => usableBuy(b) &&
      (/^(yes|confirm|confirm purchase|yes,? buy|yes,? buy now)$/i.test(controlText(b)) ||
       (b.matches('[class*="confirmButton_"]') && /^(?:yes\b|confirm\b|$)/i.test(controlText(b)))));
    if (candidates(row).length) return;
    const afterPanel = panel.nextElementSibling;
    function finish() {
      if (sequence !== buySequence || mode !== settings.oneClick || document.hidden || location.href !== url ||
          performance.now() - started > 2000 || !under() || !(total <= walletMoney())) return;
      if (question) {
        if (!row.isConnected || identity() !== seller || !row.contains(price) || identify() !== id ||
            readPrice() !== unit || amount() !== qty || listedStock(row,input) !== stock ||
            (itemName && question.name !== itemName)) return;
        const slot = panel === row ? row : row.nextElementSibling;
        if (!slot || slot.nextElementSibling !== afterPanel || (panel !== row && listingPrices(slot,priceSelector).length)) return;
        const shown = rowId(slot);
        if (shown === false || (shown && String(shown) !== String(id))) return;
        const yes = matchingYes(slot,question.name);
        if (yes && !quantityInput(slot)) return submitOnce(yes);
        requestAnimationFrame(finish);
        return;
      }
      if (market && (!row.isConnected || (!price.getClientRects().length && !input.getClientRects().length))) {
        const yes = marketStrip();
        if (yes) return submitOnce(yes);
        if (!row.isConnected || identity() !== seller) {
          buyStatus('The seller row was replaced. Check the item, quantity and total manually.');
          requestAnimationFrame(finish);
          return;
        }
      }
      if (!row.isConnected || identity() !== seller) return;
      const currentInput = quantityInput(row);
      const replaced = !row.contains(input) || !row.contains(price);
      if ((currentInput && currentInput !== input) || (row.contains(input) && amount() !== qty) ||
          (row.contains(price) && (identify() !== id || readPrice() !== unit)) ||
          (positive(listedStock(row, input)) && listedStock(row, input) !== stock)) {
        buyStatus('The listing changed after Buy. Check it manually.');
        return;
      }
      const matches = new Set(candidates(row));
      for (const dialog of document.querySelectorAll(dialogs)) {
        if (!existing.has(dialog) && usableBuy(dialog)) for (const b of candidates(dialog)) matches.add(b);
      }
      if (!matches.size) { requestAnimationFrame(finish); return; }
      buyStatus('Confirmation details did not match this listing. Check them manually.');
      if (matches.size !== 1) return;
      const [yes] = matches;
      if (yes === buy) return;
      const outside = !row.contains(yes);
      const group = yes.closest(dialogs) || yes.parentElement.closest('[class*="confirm" i]') ||
        yes.parentElement.closest('[class*="buyActions"],[class*="buyMenu"]') || yes.parentElement;
      if (existing.has(group) || (!outside && !row.contains(group))) return;
      const paired = [...group.querySelectorAll(buyControls)].some(b => usableBuy(b) && /^(no|cancel)$/i.test(controlText(b)));
      if (!paired && !yes.matches('[class*="confirmButton_"],.confirm')) return;
      const text = group.innerText || '';
      const amounts = [...text.matchAll(/\$\s*([\d,]+(?:\.\d+)?)/g)].map(m => wholeNumber(m[1]));
      const count = text.match(/(?:buy|purchase|qty:?|buying)\s*([\d,]+)\b/i) || text.match(/\b([\d,]+)\s*[x×]/i);
      // Torn can show the unit price beside the total ("for $4,000 ($800 each)"). Any other amount is a mismatch.
      if ((amounts.length && !amounts.includes(total)) || amounts.some(n => n !== total && n !== unit) ||
          (count && wholeNumber(count[1]) !== qty)) return;
      // A detached prompt needs explicit matching purchase details, never just a generic Yes.
      if (outside || replaced) {
        if (!paired || !amounts.includes(total) || !count || !/\b(buy|buying|purchase)\b/i.test(text)) return;
        const promptId = rowId(group);
        if (promptId === false || (promptId && String(promptId) !== String(id))) return;
        const promptName = text.replace(/\s+/g, ' ').match(/\b(?:buy|buying|purchase)\s*[\d,]+\s*(?:[x×]\s+)?(.+?)\s+for\s+\$/i)?.[1]?.trim().toLowerCase();
        if (product && promptName && promptName !== product) return;
        const named = product && names.get(product) === Number(id) && promptName === product;
        if (outside && !promptId && !named && !(group.id && buy.getAttribute('aria-controls') === group.id)) return;
      }
      submitOnce(yes);
    }
    function submitOnce(yes) {
      ++buySequence;
      lastPurchase = performance.now();
      // If Confirm replaces Buy under the cursor, ignore the second half of a double click.
      const suppressRepeat = e => {
        if (e.isTrusted && e.detail > 1) { e.preventDefault(); e.stopImmediatePropagation(); }
      };
      yes.addEventListener('click', suppressRepeat, true);
      setTimeout(() => yes.removeEventListener('click', suppressRepeat, true), 750);
      buyStatus('Sent once through Torn. Check the listing for the result.');
      yes.click();
    }
    // Run as the original Buy click bubbles out of Torn, before the next paint.
    // If Torn stopped propagation or rendered later, the frame callback shares the same one-use token.
    let ran = false;
    const afterBuy = e => {
      if (e !== event || ran) return;
      ran = true;
      window.removeEventListener('click', afterBuy);
      finish();
    };
    if (!forwardedBuy) window.addEventListener('click', afterBuy);
    requestAnimationFrame(() => afterBuy(event));
  }
  function oneClickControls(note) {
    const modes = [['off', 'Off (default)'], ['eligible', 'Eligible deals only (buy ceiling and opted-in resale)'], ['all', 'All listings']];
    const nodes = [el('h3', { text: '1-Click Buy (No Confirmation)' }),
      ...modes.map(([value, label]) => el('label', { class: 'choice' },
        el('input', { type: 'radio', name: 'one-click', value, checked: settings.oneClick === value, 'data-ttt-one-click': value,
          onchange: () => { settings.oneClick = value; saveSettings(); scheduleScan(); scheduleRender(); } }), label)),
      note('This device only, never synced. Even when on, a purchase still needs your own click on one visible listing, and Hub never retries or buys in the background.')];
    if (purchaseStatus) nodes.push(note('Last Buy on this page — ' + purchaseStatus));
    nodes.push(note('A green Item Market Buy button means one click can spend your money. Bazaar purchases can also be immediate. Eligible deals only requires a price strictly below your buy ceiling, or a resale deal you opted into below with fresh Torn shop quotes. Unrecognised or changed listings keep normal confirmation.'));
    return nodes;
  }

  // Pricing: everything about prices, read-only here. Rules and buy ceilings are edited on the Dashboard
  // (Finance > Pricing) and arrive through TTT Connect; the Hub applies them.
  function pricingControls(check) {
    const note = text => el('p', { class: 'small muted', text });
    const ceilings = Object.keys(prefs.targets).length, rules = Object.keys(prefs.pricing || {}).length;
    const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
    const nodes = [
      el('h3', { text: 'Pricing' }),
      !IS_PDA ? check(settings.desktopBazaar, 'Show quantity, Buy and Max on desktop Bazaar cards', value => {
        settings.desktopBazaar = value; saveSettings(); scheduleScan();
      }) : null,
      el('a', { class: 'act primary', href: pricingUrl, target: '_blank', rel: 'noopener', 'data-ttt-pricing-link': '1', text: 'Edit in Dashboard · Finance › Pricing ↗' }),
      note('Buy ceilings and listing prices are set on the Dashboard and arrive here through TTT Connect sync.'),
      el('h3', { text: 'NPC and Export prices' }),
      note('Buy ceilings work without a Torn key. Shop prices come from Torn on this device. Sync only brings over your settings and price rules.'),
      note(priceStatus()),
      !tornKey(priceKey()) ? el('button', { class: 'act', type: 'button', 'data-ttt-shop-setup': '1',
        text: 'Set up shop prices in General', onclick: () => {
          settingsSection = 'general';
          render();
          const field = panel.querySelector('.hub-key input');
          field?.scrollIntoView({ block: 'center' });
          field?.focus();
        } }) : null,
      tornKey(priceKey()) ? el('button', { class: 'act', type: 'button', text: 'Refresh shop prices', onclick: () => {
        if (Date.now() < retryAt) { priceMessage = 'Please wait a minute between price checks.'; scheduleRender(); return; }
        priceMessage = ''; refreshPrices(true); scheduleRender();
      } }) : null,
      check(prefs.npc, 'Highlight NPC and Export deals', npc => updatePrefs({ npc })),
      note('Green for Torn shops (NPC). Blue for the best overseas payout (Export). Purple for listings under your buy ceiling. A corner flag or Torn shop icon shows the best place to resell; Torn wins a tie. Gains are per item before travel costs.'),
      el('h3', { text: 'Buy ceilings' }),
      note(ceilings ? `${plural(ceilings, 'buy ceiling')} synced. Item Market and bazaar listings below a ceiling are flagged.` : 'No buy ceilings yet.'),
      check(settings.autoQty, 'Auto Populate QTY (this device)', value => { settings.autoQty = value; saveSettings(); scheduleScan(); }),
      note('Off by default. On Item Market and bazaar buy pages, fills an untouched quantity for an eligible listing (strictly below your buy ceiling, or a resale deal you opted into below): the most you can afford, up to what is listed. It never buys, never changes a quantity you typed, makes no requests, and skips listings when the price, stock or your money can\'t be read.'),
      el('h3', { text: 'Quick buy resale deals' }),
      check(settings.resaleNpc, 'Profitable Torn NPC shop deals (this device)', value => { settings.resaleNpc = value; saveSettings(); scheduleScan(); }),
      check(settings.resaleExport, 'Profitable overseas Export deals (this device)', value => { settings.resaleExport = value; saveSettings(); scheduleScan(); }),
      note('Both off by default, each on its own. When on, Auto Populate QTY and Eligible deals only also cover listings priced strictly below a Torn shop quote read within the last 24 hours. Missing or older quotes never count, whether or not deal highlights are shown. Gains are per item before travel costs.'),
      ...oneClickControls(note),
      el('h3', { text: 'Listing prices' }),
      note(rules ? `${plural(rules, 'item')} with synced listing prices. Hub fills empty prices on Item Market and Bazaar add pages, and TTT AutoFill applies them all at once. Review and submit the listing yourself.`
        : 'No listing prices yet. Set them on the Dashboard; they arrive here through TTT Connect sync.'),
      el('h3', { text: 'Recent TTT Connect activity' }),
    ];
    const recent = connectAvailable ? connectActivity().slice(0, 7) : [];
    if (!recent.length) nodes.push(note(connectAvailable ? 'No sync activity on this device yet.' : 'TTT Connect is not available here.'));
    for (const e of recent) {
      nodes.push(el('div', { class: 'row activity', 'data-outcome': e.outcome },
        el('div', { class: 'info' },
          el('div', { class: 'name', text: `${e.action} · ${e.outcome === 'ok' ? 'Done' : e.outcome === 'skipped' ? 'Retried' : 'Failed'}` }),
          el('div', { class: 'desc', text: `${new Date(e.at).toLocaleString()}${e.detail ? ' · ' + e.detail : ''}` }))));
    }
    nodes.push(note('Kept on this device only: the newest entries, without keys, tokens or your settings.'));
    nodes.push(el('h3', { text: 'Diagnostics on this device' }));
    const seen = DIAG_AREAS.filter(([key]) => diagnostics[key]?.text);
    if (!seen.length) nodes.push(note('Nothing recorded yet. Open an Item Market or bazaar page.'));
    for (const [key, name] of seen) {
      nodes.push(el('div', { class: 'row activity', 'data-ttt-diag': key },
        el('div', { class: 'info' }, el('div', { class: 'name', text: name }),
          el('div', { class: 'desc', text: `${new Date(diagnostics[key].at).toLocaleTimeString()} · ${diagnostics[key].text}` }))));
    }
    if (seen.length) nodes.push(el('button', { class: 'act', type: 'button', text: 'Clear diagnostics', onclick: () => { diagnostics = {}; save(DIAG, {}); scheduleRender(); } }));
    nodes.push(note('The latest result for each step, kept on this device only. No keys, player details or page contents.'));
    return nodes;
  }

  // ---- Listing price autofill (synced hub.pricing rules) ----
  // Fills the price field of Item Market "Add listing" rows and Bazaar "Add items" rows from the player's
  // synced rules. It never submits, touches quantity only when the player presses AutoFill, never touches buy inputs, and never overwrites a price it
  // did not put there. Each controlled field is marked data-ttt-price-rule="<itemId>:<venue>", or "manual"
  // once the player types in it (the standalone Bazaar helper skips marked fields).
  const PRICE_RULE_ATTR = 'data-ttt-price-rule';
  const BAZAAR_ROWS = ['ul.items-cont li.clearfix:not(.disabled)', 'div[class*="itemsContainner___"] div[class*="item___"]',
    'div[class*="rowItems___"] div[class*="item___"]', 'li[data-item]', '[class*="itemCard"]', '[class*="bazaarItem"]'].join(', ');
  const MARKET_ROWS = '[class*="itemRow___"]';
  const MARKET_VALUE = '[title="Market value" i], [aria-label="Market value" i], .rrp, [class*="rrp___"], [class*="marketValue"]';
  const filledPrices = new WeakMap(); // price input -> { item, venue, amount } this Hub wrote
  const priceOffers = new WeakMap();
  function clearOffer(input) {
    priceOffers.get(input)?.remove();
    priceOffers.delete(input);
  }
  // A saved price may already be present. Let the player decide whether to replace it.
  function offerPrice(input, row, venue, id, amount) {
    const previous = priceOffers.get(input);
    const signature = [venue,id,amount].join(':');
    if (previous?.isConnected && previous.dataset.tttOffer === signature) return;
    clearOffer(input);
    const button = el('button', { type:'button', text:'Use ' + money(amount), title:'Apply TTT listing price' });
    button.dataset.tttOffer = signature;
    button.style.cssText = 'display:block;font:600 11px sans-serif;color:#dbc2f7;background:#181420;border:1px solid #786190;border-radius:4px;padding:3px 6px;margin:3px 0;cursor:pointer';
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (!input.isConnected || priceTarget(input)?.row !== row || venue !== listingVenue() || String(rowId(row)) !== id) return;
      applyPriceRule(input,row,venue,amount);
    });
    (input.closest('.input-money-group') || input).after(button);
    priceOffers.set(input,button);
  }
  let priceTimer = 0, priceObserver = null;

  // Which add page this is: 'market', 'bazaar' or ''.
  function listingVenue() {
    if (/[?&]sid=itemmarket(?:&|$)/i.test(location.search) && /addlisting|view=add/i.test(location.hash)) return 'market';
    if (location.pathname === '/bazaar.php' && /(?:^|[/#?&])(?:p=)?add(?:[/#?&]|$)/i.test(location.hash)) return 'bazaar';
    return '';
  }
  const inputHint = (input) => [input.name, input.id, input.placeholder, input.getAttribute('aria-label'), input.getAttribute('data-testid'), input.className].join(' ');
  const quantityField = (input) => /(?:^|\W)(?:amount|quantity|qty)(?:\W|$)/i.test(inputHint(input));
  function priceRows(venue) {
    if (venue === 'market') return [...document.querySelectorAll(MARKET_ROWS)].filter((row) => !row.parentElement?.closest(MARKET_ROWS));
    const root = document.querySelector('#bazaarRoot, .bazaar-main-wrap');
    if (!root) return [];
    const rows = [...root.querySelectorAll(BAZAAR_ROWS)];
    return rows.filter((row) => !rows.some((other) => other !== row && row.contains(other)));
  }
  // The single visible price field of a row, or null when it can't be told apart from other inputs.
  function rowPriceInput(row, venue) {
    const visible = (scope) => [...scope.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')]
      .filter((input) => !input.disabled && !input.readOnly && !quantityField(input));
    let found;
    if (venue === 'market') {
      const group = row.querySelector('[class*="priceAndTotal___"] .input-money-group, [class*="price___"] .input-money-group')
        || row.querySelector('[class*="priceAndTotal___"], [class*="price___"]');
      found = group ? visible(group) : [];
      if (!found.length) found = visible(row).filter((input) => input.hasAttribute('data-money'));
    } else {
      const all = visible(row);
      found = all.filter((input) => /(?:^|\W)(?:price|money|cost)(?:\W|$)/i.test(inputHint(input)));
      if (!found.length) found = all.filter((input) => input.closest('.price, [class*="price___"], .input-money-group, [class*="inputMoney"], [class*="moneyGroup"]'));
    }
    return found.length === 1 ? found[0] : null;
  }
  function rowMarketValue(row) {
    const marked = row.querySelectorAll(MARKET_VALUE);
    const fields = marked.length ? marked : row.querySelectorAll('.info-main-wrap .info-wrap');
    const values = new Set();
    for (const field of fields) {
      for (const match of field.textContent.matchAll(/\$\s*([\d,]+)(?![\d,.])/g)) {
        const value = Number(match[1].replace(/,/g, ''));
        if (positive(value)) values.add(value);
      }
    }
    return values.size === 1 ? [...values][0] : 0;
  }
  // A venue rule to whole dollars: flat as is, market value × basis points / 10000, or the saved average cost ×
  // basis points / 10000; nearest dollar, at least 1.
  // Profit after fees, in whole dollars rounded up: TTT Connect's net_target in BigInt (exact for every safe cost).
  // 0 when there is no cost or the price would pass Number.MAX_SAFE_INTEGER.
  function netPrice(rule) {
    if (!positive(rule?.cost) || !Number.isSafeInteger(rule.net) || rule.net < 0 || !Number.isSafeInteger(rule.fee) || rule.fee < 0 || rule.fee >= 10000) return 0;
    const top = BigInt(rule.cost) * BigInt(10000 + rule.net), bottom = BigInt(10000 - rule.fee);
    const amount = (top + bottom - 1n) / bottom;
    return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : 0;
  }
  function rulePrice(rule, marketValue) {
    if (positive(rule?.flat)) return rule.flat;
    if (rule && Object.hasOwn(rule, 'net')) return netPrice(rule);
    if (Number.isInteger(rule?.avg) && positive(rule?.cost)) {
      const amount = Math.max(1, Math.round(rule.cost * rule.avg / 10000));
      return Number.isSafeInteger(amount) ? amount : 0;
    }
    if (!Number.isInteger(rule?.mv) || !positive(marketValue)) return 0;
    const amount = Math.max(1, Math.round(marketValue * rule.mv / 10000));
    return Number.isSafeInteger(amount) ? amount : 0;
  }
  const fieldPrice = (input) => {
    const match = input.value.trim().match(/^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)$/);
    const value = match ? Number(match[1].replace(/,/g, '')) : 0;
    return positive(value) ? value : 0;
  };
  function writePrice(input, value) {
    const text = value ? String(value) : '';
    const set = (field) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(field, text); else field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const group = input.closest('.input-money-group, [class*="inputMoney"], [class*="moneyGroup"]');
    if (group) for (const hidden of group.querySelectorAll('input[type="hidden"]')) {
      if (!quantityField(hidden) && (/^(price|money)$/i.test(hidden.name) || (!hidden.name && hidden.classList.contains('input-money')))) set(hidden);
    }
    set(input);
  }
  function forgetPrice(input) {
    filledPrices.delete(input);
    if (input.getAttribute(PRICE_RULE_ATTR) !== 'manual') input.removeAttribute(PRICE_RULE_ATTR);
  }

  // One row. Returns 'filled', 'kept', 'manual', 'occupied', 'no-rule', 'no-mv' or 'skipped'.
  // force: the player pressed AutoFill, so a rule price replaces whatever is in the field, typed or not.
  function applyPriceRule(input, row, venue, approvedAmount = null, force = false) {
    if (!input || !row) return 'skipped';
    if (input.getAttribute(PRICE_RULE_ATTR) === 'manual') {
      if (!force) return 'manual';
      input.removeAttribute(PRICE_RULE_ATTR);
    }
    const raw = rowId(row);
    const id = itemId(raw) ? String(raw) : '';
    const current = fieldPrice(input);
    let ours = filledPrices.get(input);
    // React reused the field for another item: remove the price this Hub put there for the old one.
    if (ours && (ours.item !== id || ours.venue !== venue)) {
      if (current === ours.amount) writePrice(input, 0);
      forgetPrice(input);
      ours = null;
      if (current) return applyPriceRule(input, row, venue);
    }
    if (!id) { clearOffer(input); return 'skipped'; }
    const rule = prefs.pricing?.[id]?.[venue];
    const mine = Boolean(ours) && current === ours.amount;
    if (!rule) {
      clearOffer(input);
      if (mine) { writePrice(input, 0); forgetPrice(input); }
      return 'no-rule';
    }
    const cached = Date.now() - catalogueData.updatedAt < 86400000 && prices.get(Number(id))?.marketValue;
    const amount = rulePrice(rule, cached || rowMarketValue(row));
    if (!amount) {
      clearOffer(input);
      if (mine) { writePrice(input, 0); forgetPrice(input); }
      return 'no-mv';
    }
    if (!force && !mine && input.value.trim() && input.value.trim() !== '0' && amount !== approvedAmount) {
      if (current !== amount) offerPrice(input,row,venue,id,amount);
      else clearOffer(input);
      return 'occupied';
    }
    clearOffer(input);
    if (current === amount) return 'kept';
    writePrice(input, amount);
    filledPrices.set(input, { item: id, venue, amount });
    input.setAttribute(PRICE_RULE_ATTR, `${id}:${venue}`);
    return 'filled';
  }

  // TTT AutoFill button beside Torn's "Add to market": applies every rule now, replacing typed prices too.
  const normalText = node => (node.textContent || node.value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const addToMarketButton = () => [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a')]
    .find(node => normalText(node) === 'add to market' && node.getClientRects().length);
  let autoFillButton = null, autoFillResize = null;
  // Max quantity for a row: Torn's own "max" control next to Qty when there is one, else the "xN" count in the
  // item's name (no count means one). Unique items (a checkbox instead of Qty) are ticked. Page-only changes.
  function setValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, String(value)); else input.value = String(value);
    if (input.hasAttribute('data-money')) input.setAttribute('data-money', String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: '0', keyCode: 48 }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function rowCount(row, qty = null) {
    const limit = Number(qty?.max || qty?.getAttribute('data-max') || 0);
    if (positive(limit)) return limit;
    const label = row.querySelector('[class*="name___"], [class*="title___"], [class*="itemName"], [class*="item-name"], .name, .t-hide');
    const match = (label?.textContent.match(/\bx\s?([\d,]+)\b/i)) || row.textContent.match(/\bx\s?([\d,]+)\b/i);
    const count = match ? Number(match[1].replace(/,/g, '')) : 1;
    return positive(count) ? count : 0;
  }
  // Torn's Qty is the same money-style input as Price: a group with an arrow "max" symbol on the left, a visible
  // text field and a hidden field that holds the value. The arrow fills the whole stack.
  const MONEY_GROUP = '.input-money-group, [class*="inputMoney"], [class*="moneyGroup"]';
  function fillMaxQty(row, venue = 'market') {
    const price = rowPriceInput(row, venue);
    const priceGroup = price?.closest(MONEY_GROUP) || price?.parentElement;
    const fields = [...row.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')]
      .filter(input => input !== price && !input.disabled && !input.readOnly && !(priceGroup && priceGroup.contains(input)));
    const qty = fields.find(quantityField) || (fields.length === 1 ? fields[0] : null);
    if (!qty) {
      const box = [...row.querySelectorAll('input[type="checkbox"]')]
        .find(input => !input.disabled && !input.closest('.input-money-symbol, [class*="symbol"]'));
      if (box && !box.checked) box.click();
      return Boolean(box);
    }
    const count = rowCount(row, qty);
    const read = () => Number(qty.value.replace(/[^\d]/g, ''));
    const group = qty.closest(MONEY_GROUP) || qty.parentElement?.closest('[class*="amount"], [class*="quantity"], [class*="qty"]') || qty.parentElement;
    const max = group && !(priceGroup && group.contains(priceGroup))
      && [...group.querySelectorAll('.input-money-symbol, [class*="symbol"], button, [role="button"]')].find(node => !node.disabled && node !== qty);
    if (max && read() !== count) (max.querySelector('input[type="checkbox"]') || max).click();
    if (count && read() !== count) {
      if (group) for (const hidden of group.querySelectorAll('input[type="hidden"]')) setValue(hidden, count);
      setValue(qty, count);
    }
    return !count || read() === count;
  }
  function autoFillAll(button) {
    const venue = listingVenue();
    if (!venue) return;
    if (!Object.keys(prefs.pricing || {}).length) {
      button.lastChild.textContent = 'No price rules';
      button.title = 'Set listing prices in Dashboard > Finance > Pricing, then sync.';
    } else {
      let filled = 0;
      const missed = [];
      for (const row of priceRows(venue)) {
        const result = applyPriceRule(rowPriceInput(row, venue), row, venue, null, true);
        if (result !== 'filled' && result !== 'kept') continue;
        filled += 1;
        if (!fillMaxQty(row, venue)) missed.push(row);
      }
      // Torn changes this page without notice: leave the markup in the console so a miss can be reported.
      if (missed.length) console.warn('[TTT Hub] AutoFill could not set Qty on', missed.length, 'row(s). First row:', missed[0].outerHTML.slice(0, 4000));
      button.lastChild.textContent = filled ? `Filled ${filled}` : 'Nothing to fill';
    }
    clearTimeout(button._reset);
    button._reset = setTimeout(() => { button.lastChild.textContent = 'AutoFill'; }, 2500);
  }
  // The box Torn's "Add to market" sits in: the widest ancestor before the item list begins.
  function autoFillBox(anchor) {
    const list = document.querySelector(MARKET_ROWS);
    let box = anchor.parentElement;
    for (let i = 0; i < 6 && box?.parentElement && box.parentElement !== document.body; i += 1) {
      if (list && box.parentElement.contains(list)) break;
      if (box.getBoundingClientRect().width >= anchor.closest('[class*="itemMarket"], main, #mainContainer, body').getBoundingClientRect().width * 0.9) break;
      box = box.parentElement;
    }
    return box;
  }
  function positionAutoFill(anchor, box) {
    const a = anchor.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (!a.height || !b.width) return;
    autoFillButton.style.top = `${Math.max(4, Math.round(a.top - b.top + (a.height - 34) / 2))}px`;
  }
  // Bazaar add page: a slim bar of its own just above the item list, button on the right.
  function bazaarAutoFillBar() {
    const rows = priceRows('bazaar');
    if (!rows.length) return null;
    const list = rows[0].closest('ul.items-cont, [class*="itemsContainner___"], [class*="rowItems___"]') || rows[0].parentElement;
    let bar = list.previousElementSibling;
    if (!bar?.hasAttribute('data-ttt-autofill-bar')) {
      document.querySelector('[data-ttt-autofill-bar]')?.remove();
      bar = el('div');
      bar.setAttribute('data-ttt-autofill-bar', '1');
      bar.style.cssText = 'display:flex;justify-content:flex-end;padding:8px 12px;';
      list.before(bar);
    }
    return bar;
  }
  function placeAutoFill(venue) {
    if (venue !== 'market' && venue !== 'bazaar') {
      autoFillButton?.remove();
      document.querySelector('[data-ttt-autofill-bar]')?.remove();
      return;
    }
    let anchor = null, box;
    if (venue === 'market') {
      anchor = addToMarketButton();
      if (!anchor) return;
      box = autoFillBox(anchor);
    } else {
      box = bazaarAutoFillBar();
      if (!box) return;
    }
    if (autoFillButton?.isConnected && autoFillButton.parentElement === box) { if (anchor) positionAutoFill(anchor, box); return; }
    autoFillButton?.remove();
    const button = el('button', { type: 'button', title: 'Fill every listing price and maximum quantity from your TTT pricing rules' });
    button.dataset.tttAutofill = '1';
    button.innerHTML = TTT_MARK;
    button.append(el('span', { text: 'AutoFill' }));
    button.style.cssText = 'position:absolute;right:12px;z-index:2;display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 12px;'
      + 'background:#101118;color:#dbc2f7;border:1px solid #941cf1;border-radius:6px;font:700 13px Arial,sans-serif;'
      + 'letter-spacing:.04em;text-transform:uppercase;cursor:pointer;box-shadow:0 0 0 1px #000';
    button.querySelector('svg').style.cssText = 'width:30px;height:auto;display:block';
    button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); autoFillAll(button); });
    autoFillButton = button;
    if (!autoFillResize) {
      autoFillResize = () => { const at = autoFillButton?.isConnected && listingVenue() === 'market' && addToMarketButton(); if (at) positionAutoFill(at, autoFillButton.parentElement); };
      addEventListener('resize', autoFillResize);
    }
    if (!anchor) { button.style.position = 'static'; box.append(button); return; }
    if (getComputedStyle(box).position === 'static') box.style.position = 'relative';
    box.append(button);
    positionAutoFill(anchor, box);
  }

  function fillListingPrices() {
    priceTimer = 0;
    const venue = listingVenue();
    placeAutoFill(venue);
    if (!venue || (!Object.keys(prefs.pricing || {}).length && !document.querySelector(`[${PRICE_RULE_ATTR}],[data-ttt-offer]`))) return [];
    const results = [];
    for (const row of priceRows(venue)) results.push(applyPriceRule(rowPriceInput(row, venue), row, venue));
    return results;
  }
  function schedulePriceFill() {
    if (!priceTimer) priceTimer = setTimeout(fillListingPrices, 150);
  }
  // The price field (and its row) a trusted keystroke or the Bazaar helper's event came from, on an add page.
  function priceTarget(node) {
    const venue = listingVenue();
    if (!venue || !(node instanceof HTMLInputElement)) return null;
    const row = node.closest(venue === 'market' ? MARKET_ROWS : BAZAAR_ROWS);
    return row && rowPriceInput(row, venue) === node ? { row, venue } : null;
  }
  function startPriceFill() {
    // The player typed in a price field: it is theirs from now on.
    document.addEventListener('input', (event) => {
      const input = event.composedPath()[0];
      if (event.isTrusted && priceTarget(input)) { clearOffer(input); filledPrices.delete(input); input.setAttribute(PRICE_RULE_ATTR, 'manual'); }
    }, true);
    // The standalone Bazaar helper asks first, synchronously, before it changes a price field.
    document.addEventListener('ttt-hub:before-bazaar-fill', (event) => {
      const input = event.composedPath()[0];
      const target = priceTarget(input);
      if (target && target.venue === 'bazaar') applyPriceRule(input, target.row, 'bazaar');
    });
    priceObserver = new MutationObserver(() => { if (listingVenue()) schedulePriceFill(); });
    priceObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'data-src', 'data-item', 'data-item-id', 'data-itemid'] });
    addEventListener('hashchange', schedulePriceFill);
    addEventListener('popstate', schedulePriceFill);
    onRemoteChange(PREF, schedulePriceFill);
    onRemoteChange(ITEMS, schedulePriceFill);
    schedulePriceFill();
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
    .brand .sync-state { display: block; margin-top: 3px; font-weight: 700; color: #bcc3d1; }
    .brand .sync-state::before { content: ''; display: inline-block; width: 7px; height: 7px; background: currentColor; border-radius: 50%; margin-right: 5px; }
    .brand .sync-state.active { color: #55dfa7; }
    .brand .sync-state.waiting { color: #ffd487; }
    .tabs { display: flex; gap: 2px; padding: 6px; border-bottom: 1px solid var(--line); background: var(--surface); }
    .tab {
      flex: 1; min-height: 34px; border: 0; border-radius: 8px; background: none; color: var(--muted);
      font: inherit; font-weight: 650; cursor: pointer;
    }
    .tab[aria-selected="true"] { background: var(--raised); color: var(--text); }
    .tabs.sections { margin: -4px 0 8px; padding: 4px; border: 1px solid var(--line); border-radius: 10px; }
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
    .track { margin-bottom: 6px; padding: 8px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
    .track-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .track-head .meta { flex: 1; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(92px, 1fr)); gap: 4px 10px; }
    .stat { display: flex; flex-direction: column; min-width: 0; }
    .stat-label { color: var(--muted); font-size: 11px; }
    .stat-value { font-weight: 700; font-size: 13px; overflow-wrap: anywhere; }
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
    .target.hub-key { grid-template-columns:minmax(0,1fr) auto; }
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
    if (tab === 'notices' && panelTab !== 'notices') {
      freshNotices = new Set(unreadNotices().map((notice) => notice.id));
      if (trackingActive) refreshTracking();
    }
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
    const status = syncStatus();
    const tone = status === 'Sync connection active' ? 'active' : linked() ? 'waiting' : '';
    return el('div', { class: 'brand' }, lockup('TTT Hub'),
      el('span', { class: 'tagline', text: 'That Torn Tool' },
        el('span', { class: 'sync-state ' + tone, role: 'status', text: status })));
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
    const nodes = [...trackingRows(), ...prayerLine(), ...reminderRows()];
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

  let settingsSection = 'general';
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

    // Sections: add one here to extend Settings. Each renders its own nodes.
    const sections = [
      { id: 'general', label: 'General' },
      { id: 'pricing', label: 'Pricing', render: () => pricingControls(check) },
    ];
    if (!sections.some(x => x.id === settingsSection)) settingsSection = 'general';
    const switcher = el('div', { class: 'tabs sections', role: 'tablist', 'aria-label': 'Settings sections' },
      ...sections.map(x => el('button', { class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(settingsSection === x.id),
        'data-section': x.id, onclick: () => { settingsSection = x.id; render(); panel.querySelector(`[data-section="${x.id}"]`)?.focus(); } }, x.label)));
    const current = sections.find(x => x.id === settingsSection);
    if (current.render) return [switcher, ...current.render(), el('p', { class: 'meta', text: `TTT Hub v${VERSION}` }), footer()];
    const nodes = [
      switcher,
      ...connectControls(),
      ...trackingControls(check),
      ...companionControls(check),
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
    startPriceFill();
    buildUI();
    // Torn sometimes rebuilds the page body; put the button back if it goes.
    setInterval(buildUI, 3000);
    window.addEventListener('resize', scheduleRender);
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && panelTab) { closePanel(); button.focus(); } });
    document.addEventListener('pointerdown', (event) => { if (panelTab && !event.composedPath().includes(host)) closePanel(); }, true);
    // Another tab saved device settings. Follow only a copy newer than this tab's.
    const refreshSettings = () => {
      const next = loadSettings();
      if (next.savedAt <= settingsBase.savedAt) return;
      settings = next;
      settingsBase = JSON.parse(JSON.stringify(next));
      scheduleScan();
      for (const id of scripts.keys()) send('ttt-hub:registered', { id, ownButton: ownButton(id) });
      scheduleRender();
    };
    onRemoteChange(SETTINGS_KEY, refreshSettings);
    // Where GM change events are missing (Torn PDA), localStorage events, resuming the tab and a light check while
    // visible pick up changes from other tabs.
    window.addEventListener('storage', (event) => {
      if (event.key === null || event.key === DEVICE_MIRROR || String(event.key).includes(SETTINGS_KEY)) refreshSettings();
    });
    window.addEventListener('pageshow', refreshSettings);
    window.addEventListener('focus', refreshSettings);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSettings(); });
    if (mirrorDevice) setInterval(() => { if (!document.hidden) refreshSettings(); }, 3000);
    onRemoteChange(NOTICE_STATE_KEY, () => { noticeState = loadNoticeState(); scheduleRender(); });
    onRemoteChange(NOTICE_CACHE_KEY, () => refreshNotices());
    refreshCatalogue();
    refreshNotices();
    if (settings.autoConnect) trackingResume();
    connectStart();
    setInterval(() => refreshNotices(), NOTICE_REFRESH);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshNotices(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
