// ==UserScript==
// @name         TTT - Chat Popout
// @namespace    https://torn.euphoric.live/
// @version      0.2.0
// @description  Torn chat in its own window, with themes, alerts, sounds, GIFs, quick replies and more.
// @author       EuphoricAU
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/ttt-chat-popout.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/ttt-chat-popout.user.js
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_notification
// @grant        GM_xmlhttpRequest
// @connect      giphy.com
// @connect      tenor.com
// @connect      imgur.com
// ==/UserScript==

/*
 * Plan: README-chat-popout.md. Principles: restyle Torn's own chat only, never send a message,
 * never press Torn's Send, no private chat endpoints, fail closed if Torn's layout changes.
 *
 * Selectors for Torn Chat 3.x come from torn-chat-dock.user.js (#chatRoot, chat_panel_button,
 * root___ boxes). Selectors marked UNVERIFIED are guesses to check against the live page (M0).
 */

(() => {
  'use strict';

  if (window.top !== window.self || window.__tttChatPopout) return;
  window.__tttChatPopout = true;
  // Desktop only: Torn PDA can't open popout windows and has its own chat.
  if (window.flutter_inappwebview || /TornPDA/i.test(navigator.userAgent)) return;

  // ---- Config ----
  // Option 1 (for now): a GIPHY key built into the script, shared by every user (beta keys allow
  // about 100 calls an hour in total). Paste it here before publishing.
  // Option 3 (later): set GIF_PROXY_URL to the TTT GIF Proxy, clear GIPHY_KEY, then rotate the key.
  const GIPHY_KEY = 'amKsXP5PoR8clnMRr9RR5iyAvqrTcpwh';
  const GIF_PROXY_URL = '';
  const VERSION = '0.2.0';

  const POPOUT_NAME = 'ttt-chat-popout';
  const POPOUT_HASH = 'ttt-chat-popout';
  const SETTINGS_KEY = 'ttt.chatpopout.settings.v1';
  const HEARTBEAT_KEY = 'ttt.chatpopout.heartbeat.v1';
  const HEARTBEAT_EVERY = 2000;
  const HEARTBEAT_STALE = 7000;
  const NARROW_WIDTH = 620;
  const CHAT_TYPES = ['faction', 'private', 'company', 'global', 'trade', 'hospital', 'travel'];
  const TYPE_LABELS = { faction: 'Faction', private: 'Private', company: 'Company', global: 'Global', trade: 'Trade', hospital: 'Hospital', travel: 'Travel' };
  const SOUNDS = { none: 'None', chime: 'Chime', pop: 'Pop', ping: 'Ping', bell: 'Bell', soft: 'Soft' };
  const THEMES = {
    torn: { bg: '#17191c', panel: '#222529', text: '#e9ebee', muted: '#a8adb5', accent: '#2ca36c', link: '#7cc4ff', mention: '#6b4b12', mine: '#1f3a2c', theirs: '#24272c' },
    pda: { bg: '#121821', panel: '#1b2430', text: '#e6edf5', muted: '#9fb0c3', accent: '#3d8bfd', link: '#8cc8ff', mention: '#5a3f12', mine: '#1d3557', theirs: '#1f2833' },
    contrast: { bg: '#000000', panel: '#111111', text: '#ffffff', muted: '#d0d0d0', accent: '#ffd400', link: '#7fdcff', mention: '#7a5a00', mine: '#003a1f', theirs: '#1a1a1a' },
  };
  const COLOUR_LABELS = { bg: 'Background', panel: 'Panels', text: 'Text', muted: 'Secondary text', accent: 'Accent', link: 'Links', mention: 'Mention highlight', mine: 'Your messages', theirs: 'Their messages' };
  const ICON_POSITIONS = { 'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right', 'middle-left': 'Middle left', 'middle-right': 'Middle right' };
  const CHAT_COLOURS = ['', '#2ca36c', '#3d8bfd', '#e5a50a', '#d84b4b', '#a35bd8', '#1fb5b5'];
  const EMOJIS = '😀 😂 🤣 😊 😍 😘 😎 🤔 😏 😴 😭 😡 🤯 🥳 😇 🙃 😬 🙄 😅 😱 👍 👎 👏 🙏 💪 👀 🤝 ✌️ 🤞 👋 🔥 💯 ⭐ ✨ 💥 💀 ☠️ 🎯 🛡️ ⚔️ 🔫 💣 🏥 💊 💉 🩸 ✈️ 🏝️ 💰 💸 🎁 🍺 ☕ 🍕 ❤️ 💔 ✅ ❌ ⚠️ ⏰ 📈 📉'.split(' ');

  const DEFAULTS = {
    popoutPage: '/calendar.php',
    autoOpen: false,
    hideElsewhere: true,
    showLauncher: true,
    iconPosition: 'bottom-left',
    theme: 'torn',
    colours: {},
    fontSize: 13,
    density: 'comfortable',
    timestamps: true,
    notify: false,
    sound: 'chime',
    volume: 0.6,
    rules: {
      faction: { mode: 'all', sound: 'default' }, private: { mode: 'all', sound: 'default' },
      company: { mode: 'all', sound: 'default' }, global: { mode: 'mentions', sound: 'default' },
      trade: { mode: 'mute', sound: 'default' }, hospital: { mode: 'mute', sound: 'default' },
      travel: { mode: 'mute', sound: 'default' },
    },
    quiet: { on: false, from: '23:00', to: '07:00' },
    keywords: [],
    quickReplies: ['On my way', 'Can someone med me?', 'Revive please', 'Thanks!'],
    gifInline: true,
    gifClickToShow: true,
    gifRating: 'pg-13',
    giphyKey: '',
    savedGifs: [],
    pins: [],
    chatColours: {},
  };

  // ---- Small helpers ----
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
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
  const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function normalise(value) {
    return String(value || '').toLowerCase().replace(/[_-]+/g, ' ')
      .replace(/\b(public|private|chat|panel|button)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function cleanLabel(value) {
    return String(value || '').replace(/\s+/g, ' ').replace(/^open\s+/i, '').replace(/\s+chat$/i, '').replace(/\s+\d+$/, '').trim();
  }

  // ---- Settings ----
  function loadSettings() {
    let saved = {};
    try {
      const raw = GM_getValue(SETTINGS_KEY, {});
      saved = typeof raw === 'string' ? JSON.parse(raw) : raw || {};
    } catch (_) { saved = {}; }
    const rules = {};
    for (const type of CHAT_TYPES) {
      const rule = saved.rules?.[type] || {};
      rules[type] = {
        mode: ['all', 'mentions', 'mute'].includes(rule.mode) ? rule.mode : DEFAULTS.rules[type].mode,
        sound: rule.sound === 'default' || Object.hasOwn(SOUNDS, rule.sound) ? rule.sound : 'default',
      };
    }
    const list = (value, fallback) => Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()) : fallback;
    return {
      popoutPage: /^\/[\w./-]*(\?[\w=&.-]*)?$/.test(saved.popoutPage || '') ? saved.popoutPage : DEFAULTS.popoutPage,
      autoOpen: saved.autoOpen === true,
      hideElsewhere: saved.hideElsewhere !== false,
      showLauncher: saved.showLauncher !== false,
      iconPosition: Object.hasOwn(ICON_POSITIONS, saved.iconPosition) ? saved.iconPosition : DEFAULTS.iconPosition,
      theme: Object.hasOwn(THEMES, saved.theme) ? saved.theme : DEFAULTS.theme,
      colours: Object.fromEntries(Object.entries(saved.colours || {}).filter(([key, value]) => Object.hasOwn(COLOUR_LABELS, key) && /^#[0-9a-f]{6}$/i.test(value))),
      fontSize: clamp(Number(saved.fontSize) || DEFAULTS.fontSize, 11, 18),
      density: saved.density === 'compact' ? 'compact' : 'comfortable',
      timestamps: saved.timestamps !== false,
      notify: saved.notify === true,
      sound: Object.hasOwn(SOUNDS, saved.sound) ? saved.sound : DEFAULTS.sound,
      volume: clamp(Number.isFinite(Number(saved.volume)) ? Number(saved.volume) : DEFAULTS.volume, 0, 1),
      rules,
      quiet: {
        on: saved.quiet?.on === true,
        from: /^\d\d:\d\d$/.test(saved.quiet?.from || '') ? saved.quiet.from : DEFAULTS.quiet.from,
        to: /^\d\d:\d\d$/.test(saved.quiet?.to || '') ? saved.quiet.to : DEFAULTS.quiet.to,
      },
      keywords: list(saved.keywords, []).slice(0, 50),
      quickReplies: list(saved.quickReplies, DEFAULTS.quickReplies).slice(0, 30),
      gifInline: saved.gifInline !== false,
      gifClickToShow: saved.gifClickToShow !== false,
      gifRating: ['g', 'pg', 'pg-13', 'r'].includes(saved.gifRating) ? saved.gifRating : DEFAULTS.gifRating,
      giphyKey: typeof saved.giphyKey === 'string' ? saved.giphyKey.trim() : '',
      savedGifs: list(saved.savedGifs, []).filter(isHttpsUrl).slice(0, 200),
      pins: list(saved.pins, []),
      chatColours: Object.fromEntries(Object.entries(saved.chatColours || {}).filter(([, value]) => CHAT_COLOURS.includes(value) && value)),
    };
  }
  function saveSettings() {
    try { GM_setValue(SETTINGS_KEY, settings); } catch (error) { console.warn('[TTT Chat Popout] Could not save settings.', error); }
  }
  function isHttpsUrl(value) {
    try { return new URL(value).protocol === 'https:'; } catch (_) { return false; }
  }

  let settings = loadSettings();
  const isPopout = window.name === POPOUT_NAME
    || new RegExp(`(^|[#&/])${POPOUT_HASH}(\\b|$)`).test(location.hash)
    || window.matchMedia?.('(display-mode: standalone)').matches === true;
  if (isPopout) window.name = POPOUT_NAME;

  // ---- Heartbeat: other tabs know the popout is open while this is fresh ----
  const instanceId = Math.random().toString(36).slice(2);
  function readHeartbeat() {
    try { return GM_getValue(HEARTBEAT_KEY, null); } catch (_) { return null; }
  }
  function popoutAlive() {
    const beat = readHeartbeat();
    return Boolean(beat && Number(beat.t) && Date.now() - Number(beat.t) < HEARTBEAT_STALE);
  }
  function beat(alive = true, unread = 0) {
    try { GM_setValue(HEARTBEAT_KEY, alive ? { t: Date.now(), id: instanceId, unread } : { t: 0, id: instanceId, unread: 0 }); } catch (_) { /* storage blocked */ }
  }

  function popoutUrl() {
    return `${location.origin}${settings.popoutPage}#${POPOUT_HASH}`;
  }
  // Opens the popout, or focuses it if it's already open. Must run from a click unless the
  // player has allowed pop-ups for Torn.
  function openPopout() {
    const width = 460, height = 820;
    const left = Math.max(0, (window.screenX || 0) + (window.outerWidth || 1200) - width - 20);
    const top = Math.max(0, (window.screenY || 0) + 40);
    let win = null;
    try {
      win = window.open('', POPOUT_NAME, `popup,width=${width},height=${height},left=${left},top=${top}`);
      if (win) {
        let blank = true;
        try { blank = win.location.href === 'about:blank'; } catch (_) { blank = false; }
        if (blank) win.location.href = popoutUrl();
        win.focus();
      }
    } catch (_) { win = null; }
    return Boolean(win);
  }

  // ---- Sounds (generated, no files) ----
  let audioContext = null;
  function audio() {
    if (!audioContext) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return null;
      audioContext = new Context();
    }
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    return audioContext;
  }
  document.addEventListener('pointerdown', () => audio(), { once: true, capture: true });
  function playSound(name) {
    if (!name || name === 'none' || settings.volume <= 0) return;
    const ctx = audio();
    if (!ctx || ctx.state !== 'running') return;
    const notes = {
      chime: [[880, 0, 0.16, 'sine'], [1320, 0.12, 0.28, 'sine']],
      pop: [[620, 0, 0.09, 'triangle']],
      ping: [[1760, 0, 0.18, 'sine']],
      bell: [[660, 0, 0.9, 'sine'], [1320, 0, 0.5, 'sine']],
      soft: [[440, 0, 0.35, 'sine']],
    }[name] || [];
    const start = ctx.currentTime + 0.01;
    for (const [frequency, offset, length, type] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(0.25 * settings.volume, start + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + length);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start + offset);
      osc.stop(start + offset + length + 0.05);
    }
  }

  // ---- Styles ----
  function themeVars() {
    const colours = { ...THEMES[settings.theme], ...settings.colours };
    return Object.entries(colours).map(([key, value]) => `--tcp-${key}: ${value};`).join(' ')
      + ` --tcp-font: ${settings.fontSize}px;`;
  }
  function injectStyles() {
    let style = document.getElementById('tcp-styles');
    if (!style) {
      style = el('style', { id: 'tcp-styles' });
      (document.head || document.documentElement).append(style);
    }
    style.textContent = `
      :root { ${themeVars()} --tcp-top: 0px; --tcp-left: 0px; }
      .tcp-ui, .tcp-ui * { box-sizing: border-box; }
      .tcp-ui { font: 13px/1.4 system-ui, -apple-system, Segoe UI, Arial, sans-serif; color: var(--tcp-text); }
      .tcp-ui button, .tcp-ui input, .tcp-ui select, .tcp-ui textarea { font: inherit; color: inherit; }
      .tcp-btn { border: 1px solid rgba(127,127,127,.35); background: var(--tcp-panel); color: var(--tcp-text);
        border-radius: 8px; padding: 5px 10px; cursor: pointer; }
      .tcp-btn:hover { filter: brightness(1.15); }
      .tcp-btn.primary { background: var(--tcp-accent); border-color: transparent; color: #fff; font-weight: 700; }
      .tcp-icon { width: 32px; height: 32px; padding: 0; display: inline-grid; place-items: center; font-size: 16px; }
      .tcp-input { background: rgba(0,0,0,.25); border: 1px solid rgba(127,127,127,.35); border-radius: 8px; padding: 5px 8px; min-width: 0; }

      /* Docked chat icon on normal Torn tabs */
      #tcp-launcher { position: fixed; z-index: 2147480000; display: flex; align-items: center; gap: 6px; }
      #tcp-launcher[hidden] { display: none; }
      #tcp-launcher[data-pos="bottom-left"] { left: 12px; bottom: 12px; }
      #tcp-launcher[data-pos="bottom-right"] { right: 12px; bottom: 64px; flex-direction: row-reverse; }
      #tcp-launcher[data-pos="middle-left"] { left: 8px; top: 50%; transform: translateY(-50%); }
      #tcp-launcher[data-pos="middle-right"] { right: 8px; top: 50%; transform: translateY(-50%); flex-direction: row-reverse; }
      .tcp-dock { position: relative; width: 52px; height: 52px; border-radius: 50%; border: 2px solid rgba(255,255,255,.18);
        background: var(--tcp-accent); color: #fff; cursor: pointer; display: grid; place-items: center;
        box-shadow: 0 8px 22px rgba(0,0,0,.45); transition: transform .12s; }
      .tcp-dock:hover { transform: scale(1.06); }
      .tcp-dock svg { width: 26px; height: 26px; }
      .tcp-dock.off { background: var(--tcp-panel); color: var(--tcp-text); }
      .tcp-dock-count { position: absolute; top: -4px; right: -4px; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 999px;
        background: #d84b4b; color: #fff; font: 700 11px/20px system-ui, sans-serif; text-align: center; border: 2px solid var(--tcp-bg); }
      .tcp-dock.pulse { animation: tcp-pulse 1s ease-out 2; }
      @keyframes tcp-pulse { 0% { box-shadow: 0 0 0 0 rgba(216,75,75,.7); } 100% { box-shadow: 0 0 0 16px rgba(216,75,75,0); } }
      .tcp-dock-extra { display: none; gap: 4px; }
      #tcp-launcher:hover .tcp-dock-extra, #tcp-launcher:focus-within .tcp-dock-extra { display: flex; }
      .tcp-dock-extra .tcp-btn { box-shadow: 0 6px 18px rgba(0,0,0,.35); padding: 4px 8px; font-size: 12px; }
      html.tcp-hidden #chatRoot { display: none !important; }

      /* Settings modal (both modes) */
      #tcp-settings { position: fixed; inset: 0; z-index: 2147482000; display: grid; place-items: center; background: rgba(0,0,0,.55); }
      #tcp-settings[hidden] { display: none; }
      .tcp-modal { width: min(560px, calc(100vw - 20px)); max-height: calc(100vh - 30px); overflow: auto; background: var(--tcp-bg);
        border: 1px solid rgba(127,127,127,.35); border-radius: 14px; padding: 16px; box-shadow: 0 18px 50px rgba(0,0,0,.6); }
      .tcp-modal h2 { margin: 0; font-size: 18px; }
      .tcp-modal h3 { margin: 16px 0 6px; font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--tcp-accent); }
      .tcp-modal p, .tcp-note { margin: 4px 0; color: var(--tcp-muted); font-size: 12px; }
      .tcp-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 6px 0; }
      .tcp-row label { display: inline-flex; align-items: center; gap: 6px; }
      .tcp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 6px 10px; }
      .tcp-grid label { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .tcp-grid input[type=color] { width: 40px; height: 26px; border: 0; background: none; padding: 0; }
      .tcp-rules { width: 100%; border-collapse: collapse; }
      .tcp-rules td { padding: 3px 4px; }
      .tcp-modal textarea { width: 100%; min-height: 70px; }
      .tcp-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }

      /* Toast */
      #tcp-toast { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 2147483000; padding: 8px 12px;
        border-radius: 8px; background: rgba(15,17,20,.95); color: #fff; font: 13px system-ui, sans-serif; opacity: 0;
        transition: opacity .15s; pointer-events: none; }
      #tcp-toast.show { opacity: 1; }

      /* Inline GIFs and mentions (any tab where chat shows) */
      .tcp-gif { display: block; margin: 4px 0; }
      .tcp-gif img { display: block; max-width: min(240px, 100%); max-height: 200px; border-radius: 8px; }
      .tcp-gif-actions { display: flex; gap: 4px; margin-top: 2px; }
      .tcp-gif-actions button { font: 11px system-ui, sans-serif; padding: 1px 6px; border-radius: 6px; cursor: pointer;
        border: 1px solid rgba(127,127,127,.4); background: rgba(0,0,0,.25); color: inherit; }
      .tcp-mention { background: var(--tcp-mention) !important; border-radius: 6px; }
      .tcp-filtered { display: none !important; }

      /* ---- Popout window ---- */
      html.tcp-popout, html.tcp-popout body { overflow: hidden !important; }
      #tcp-app { position: fixed; inset: 0; z-index: 2147481000; display: grid; grid-template-columns: 220px 1fr; background: var(--tcp-bg); }
      .tcp-side { display: flex; flex-direction: column; min-height: 0; background: var(--tcp-panel); border-right: 1px solid rgba(127,127,127,.25); }
      .tcp-brand { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 10px; border-bottom: 1px solid rgba(127,127,127,.2); }
      .tcp-brand strong { font-size: 15px; }
      .tcp-brand small { display: block; color: var(--tcp-muted); font-size: 10px; letter-spacing: .08em; text-transform: uppercase; }
      .tcp-list { flex: 1; overflow: auto; padding: 6px; }
      .tcp-chat { display: flex; align-items: center; gap: 6px; width: 100%; padding: 8px; border: 0; border-left: 4px solid transparent;
        border-radius: 8px; background: transparent; color: var(--tcp-text); cursor: pointer; text-align: left; }
      .tcp-chat:hover { background: rgba(255,255,255,.06); }
      .tcp-chat[aria-current="true"] { background: rgba(255,255,255,.1); }
      .tcp-chat .tcp-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tcp-chat .tcp-type { color: var(--tcp-muted); font-size: 10px; text-transform: uppercase; }
      .tcp-chat .tcp-badge { min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: #d84b4b; color: #fff;
        font-size: 11px; font-weight: 700; display: inline-grid; place-items: center; }
      .tcp-chat .tcp-mini { opacity: 0; border: 0; background: none; color: var(--tcp-muted); cursor: pointer; padding: 0 2px; font-size: 13px; }
      .tcp-chat:hover .tcp-mini, .tcp-chat .tcp-mini.on { opacity: 1; }
      .tcp-chat .tcp-mini.on { color: #ffd400; }
      .tcp-chat.dragging { opacity: .5; }
      .tcp-divider { margin: 8px 6px 4px; color: var(--tcp-muted); font-size: 10px; text-transform: uppercase; letter-spacing: .08em; }
      .tcp-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
      .tcp-bar { display: flex; align-items: center; gap: 6px; padding: 6px 8px; background: var(--tcp-panel); border-bottom: 1px solid rgba(127,127,127,.2); }
      .tcp-bar .tcp-title { flex: 1; min-width: 0; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tcp-bar .tcp-input { width: 140px; }
      .tcp-back { display: none; }
      .tcp-stage { position: relative; flex: 1; min-height: 0; }
      .tcp-empty { position: absolute; inset: 0; display: grid; place-content: center; gap: 6px; padding: 24px; text-align: center; color: var(--tcp-muted); }
      .tcp-empty strong { color: var(--tcp-text); font-size: 15px; }
      #tcp-app.has-active .tcp-empty { display: none; }
      .tcp-pop { position: fixed; z-index: 2147481500; top: calc(var(--tcp-top) + 4px); left: calc(var(--tcp-left) + 8px); right: 8px; max-height: 60vh; overflow: auto; padding: 8px;
        background: var(--tcp-panel); border: 1px solid rgba(127,127,127,.35); border-radius: 12px; box-shadow: 0 12px 30px rgba(0,0,0,.5); }
      .tcp-pop[hidden] { display: none; }
      .tcp-emoji { display: grid; grid-template-columns: repeat(auto-fill, minmax(34px, 1fr)); gap: 2px; }
      .tcp-emoji button { font-size: 20px; border: 0; background: none; cursor: pointer; border-radius: 6px; padding: 3px; }
      .tcp-emoji button:hover { background: rgba(255,255,255,.1); }
      .tcp-gifs { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 6px; margin-top: 6px; }
      .tcp-gifs figure { position: relative; margin: 0; border-radius: 8px; overflow: hidden; background: rgba(0,0,0,.3); min-height: 60px; cursor: pointer; }
      .tcp-gifs img { display: block; width: 100%; height: 90px; object-fit: cover; }
      .tcp-gifs figure button { position: absolute; top: 2px; right: 2px; border: 0; border-radius: 6px; background: rgba(0,0,0,.6); color: #fff; cursor: pointer; }
      .tcp-replies { display: grid; gap: 4px; }
      .tcp-replies button { text-align: left; }
      .tcp-tabs { display: flex; gap: 4px; margin-bottom: 6px; }
      .tcp-tabs button[aria-pressed="true"] { background: var(--tcp-accent); color: #fff; border-color: transparent; }
      .tcp-giphy { margin-top: 6px; color: var(--tcp-muted); font-size: 11px; text-align: right; }

      html.tcp-popout #chatRoot { position: relative !important; z-index: 2147481001 !important; pointer-events: none !important; }
      html.tcp-popout #chatRoot [id*="chat_panel_button:"] { visibility: hidden !important; pointer-events: none !important; }
      html.tcp-popout #chatRoot .tcp-item { position: fixed !important; top: var(--tcp-top) !important; left: var(--tcp-left) !important;
        right: 0 !important; bottom: 0 !important; width: auto !important; height: auto !important; max-width: none !important;
        max-height: none !important; margin: 0 !important; transform: none !important; transition: none !important;
        opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; font-size: var(--tcp-font) !important; }
      html.tcp-popout #chatRoot .tcp-item.tcp-active { opacity: 1 !important; visibility: visible !important; pointer-events: auto !important; }
      html.tcp-popout.tcp-overlay #chatRoot .tcp-item.tcp-active,
      html.tcp-popout.tcp-narrow-list #chatRoot .tcp-item.tcp-active { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; }
      html.tcp-popout #chatRoot .tcp-item > *,
      html.tcp-popout #chatRoot .tcp-item [class*="root___"] { width: 100% !important; height: 100% !important; max-width: none !important;
        max-height: none !important; box-sizing: border-box !important; }
      html.tcp-popout #chatRoot .tcp-item [class*="root___"] { display: flex !important; flex-direction: column !important; background: var(--tcp-bg) !important; color: var(--tcp-text) !important; border-radius: 0 !important; }
      html.tcp-popout #chatRoot .tcp-item [class*="content___"] { flex: 1 1 auto !important; min-height: 0 !important; max-height: none !important; background: var(--tcp-bg) !important; }
      html.tcp-popout #chatRoot .tcp-item [class*="scrollWrapper___"],
      html.tcp-popout #chatRoot .tcp-item [class*="viewport___"] { max-height: none !important; }
      html.tcp-popout #chatRoot .tcp-item a { color: var(--tcp-link) !important; }
      html.tcp-popout #chatRoot .tcp-item textarea { font-size: var(--tcp-font) !important; }
      /* UNVERIFIED Torn class names: message rows, own/other messages, timestamps. */
      html.tcp-popout #chatRoot .tcp-item [class*="self___"] { background: var(--tcp-mine) !important; }
      html.tcp-popout #chatRoot .tcp-item [class*="message___"]:not([class*="self___"]) { background: var(--tcp-theirs); }
      html.tcp-popout.tcp-compact #chatRoot .tcp-item [class*="message___"] { padding-top: 1px !important; padding-bottom: 1px !important; margin-top: 0 !important; margin-bottom: 0 !important; }
      html.tcp-popout.tcp-no-time #chatRoot .tcp-item [class*="time___"],
      html.tcp-popout.tcp-no-time #chatRoot .tcp-item time { display: none !important; }

      /* Narrow popout: one pane at a time */
      #tcp-app.narrow { grid-template-columns: 1fr; }
      #tcp-app.narrow.view-chat .tcp-side, #tcp-app.narrow.view-list .tcp-main { display: none; }
      #tcp-app.narrow .tcp-back { display: inline-grid; }
    `;
    document.documentElement.classList.toggle('tcp-compact', settings.density === 'compact');
    document.documentElement.classList.toggle('tcp-no-time', !settings.timestamps);
  }

  // ---- Toast ----
  let toastTimer = 0;
  function toast(message) {
    let node = document.getElementById('tcp-toast');
    if (!node) { node = el('div', { id: 'tcp-toast', role: 'status' }); document.body.append(node); }
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2400);
  }

  // ---- Torn chat discovery (from torn-chat-dock.user.js) ----
  const UTILITY_PANEL_IDS = new Set(['people_panel', 'notes_panel', 'settings_panel']);
  function chatType(key, label) {
    const words = `${normalise(key)} ${normalise(label)}`;
    for (const type of ['faction', 'company', 'global', 'trade', 'hospital', 'travel']) {
      if (new RegExp(`\\b${type}\\b`).test(words)) return type;
    }
    return 'private';
  }
  function getTabs(root) {
    const seen = new Set();
    const tabs = [];
    for (const button of $$('[id*="chat_panel_button:"]', root)) {
      const rawId = button.id || '';
      const colon = rawId.indexOf(':');
      const key = (colon >= 0 ? rawId.slice(colon + 1) : rawId).trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const titleNode = $('[class*="title___"], [title]', button);
      const label = cleanLabel(button.getAttribute('aria-label') || button.getAttribute('title')
        || titleNode?.getAttribute('title') || titleNode?.textContent || button.textContent)
        || TYPE_LABELS[normalise(key).split(' ')[0]] || `Chat ${key}`;
      const unreadNode = $('[class*="counter___"], [class*="badge___"], [data-count]', button);
      const match = String(unreadNode?.dataset.count || unreadNode?.textContent || '').match(/\d+/);
      tabs.push({ key, label, unread: match ? Number(match[0]) : 0, type: chatType(key, label), button });
    }
    return tabs;
  }
  function isUtilityBox(box) {
    const id = String(box.id || '').toLowerCase();
    if (UTILITY_PANEL_IDS.has(id)) return true;
    return [...UTILITY_PANEL_IDS].some((utility) => box.querySelector(`#${utility}`));
  }
  function getChatItems(root) {
    const boxes = new Set();
    $$('[class*="root___Ex8tg"][id], [class*="root___IOJWq"][id], [id^="public_"], [id^="private-"], [id^="faction-"], [id^="company-"]', root)
      .forEach((box) => { if (!isUtilityBox(box)) boxes.add(box); });
    const items = [];
    const seen = new Set();
    for (const box of boxes) {
      const item = box.closest('[class*="item___"]') || box.parentElement;
      if (!item || item === root || seen.has(item)) continue;
      seen.add(item);
      const titleNode = $('[class*="title___"], button[class*="header___"] [title]', item);
      const expanded = /visible/i.test(String(box.className || '')) || Boolean($('textarea, [class*="scrollWrapper___"], [class*="viewport___"]', box));
      items.push({ item, box, id: String(box.id || ''), title: cleanLabel(titleNode?.getAttribute('title') || titleNode?.textContent || ''), expanded });
    }
    return items;
  }
  function matchScore(tab, chat) {
    const key = normalise(tab.key), label = normalise(tab.label), id = normalise(chat.id), title = normalise(chat.title);
    if (!key && !label) return 0;
    if (id === key) return 120;
    if (id && key && (id.includes(key) || key.includes(id))) return 100;
    if (title && label && title === label) return 90;
    if (title && key && (title.includes(key) || key.includes(title))) return 75;
    if (title && label && (title.includes(label) || label.includes(title))) return 65;
    return 0;
  }
  function assignItems(tabs, chats) {
    const assignments = new Map();
    const claimed = new Set();
    for (const tab of tabs) {
      let best = null, bestScore = 0;
      for (const chat of chats) {
        if (claimed.has(chat.item)) continue;
        const score = matchScore(tab, chat);
        if (score > bestScore) { best = chat; bestScore = score; }
      }
      if (best) { assignments.set(tab.key, best); claimed.add(best.item); }
    }
    return assignments;
  }

  // ---- Message enhancements: inline GIFs and mention highlights ----
  const processed = new WeakSet();
  let keywordPattern = null;
  function buildKeywordPattern() {
    keywordPattern = settings.keywords.length
      ? new RegExp(`(^|[^\\p{L}\\p{N}])(${settings.keywords.map(escapeRegex).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu')
      : null;
  }
  function gifMediaUrl(href) {
    let url;
    try { url = new URL(href); } catch (_) { return ''; }
    if (url.protocol !== 'https:') return '';
    const host = url.hostname.toLowerCase();
    const path = url.pathname;
    if (/^(media\d*|i)\.giphy\.com$/.test(host) && /\.(gif|webp)$/i.test(path)) return url.href;
    if (/^(www\.)?giphy\.com$/.test(host)) {
      const match = path.match(/^\/(?:gifs|stickers)\/(?:[\w-]*-)?([A-Za-z0-9]{6,})\/?$/);
      return match ? `https://media.giphy.com/media/${match[1]}/giphy.gif` : '';
    }
    if (/^(media|c)\.tenor\.com$/.test(host) && /\.(gif|webp)$/i.test(path)) return url.href;
    if (host === 'i.imgur.com' && /\.gif$/i.test(path)) return url.href;
    return '';
  }
  // Loads an image directly; if Torn's page blocks it, fetch it through Tampermonkey instead.
  function loadImage(img, src, onFail) {
    let triedFetch = false;
    img.addEventListener('error', () => {
      if (triedFetch || typeof GM_xmlhttpRequest !== 'function') { onFail?.(); return; }
      triedFetch = true;
      GM_xmlhttpRequest({
        method: 'GET', url: src, responseType: 'blob', timeout: 15000,
        onload: (response) => {
          if (response.status >= 200 && response.status < 300 && response.response) img.src = URL.createObjectURL(response.response);
          else onFail?.();
        },
        onerror: () => onFail?.(), ontimeout: () => onFail?.(),
      });
    });
    img.src = src;
  }
  function saveGif(url) {
    if (!isHttpsUrl(url)) return;
    settings.savedGifs = [url, ...settings.savedGifs.filter((item) => item !== url)].slice(0, 200);
    saveSettings();
    toast('GIF saved');
  }
  function gifPreview(media) {
    const box = el('span', { class: 'tcp-gif' });
    const actions = el('span', { class: 'tcp-gif-actions' });
    const show = () => {
      const img = el('img', { alt: 'GIF', loading: 'lazy', referrerpolicy: 'no-referrer' });
      loadImage(img, media, () => { img.replaceWith(el('span', { class: 'tcp-note', text: 'GIF could not be loaded.' })); });
      box.prepend(img);
      showButton?.remove();
    };
    const showButton = settings.gifClickToShow ? el('button', { type: 'button', text: '▶ Show GIF', onclick: (event) => { event.stopPropagation(); show(); } }) : null;
    actions.append(...[showButton, el('button', { type: 'button', text: '☆ Save', title: 'Save to your GIFs', onclick: (event) => { event.stopPropagation(); saveGif(media); } })].filter(Boolean));
    box.append(actions);
    if (!settings.gifClickToShow) show();
    return box;
  }
  // Returns true when the element mentions a keyword.
  function enhance(node) {
    if (!(node instanceof HTMLElement) || processed.has(node) || node.closest('.tcp-ui, .tcp-gif')) return false;
    processed.add(node);
    let mention = false;
    if (keywordPattern && keywordPattern.test(node.textContent || '')) {
      // Mark the smallest element that holds the text, so whole chat boxes are never highlighted.
      // A big re-render (e.g. a chat opening) is split into its children.
      const leafish = node.childElementCount <= 6 && (node.textContent || '').length < 600 && !node.querySelector('textarea');
      if (leafish) { node.classList.add('tcp-mention'); mention = true; }
      else for (const child of node.children) mention = enhance(child) || mention;
    }
    if (settings.gifInline) {
      for (const link of node.matches('a[href]') ? [node] : $$('a[href]', node)) {
        if (link.dataset.tcpGif) continue;
        const media = gifMediaUrl(link.href);
        if (!media) continue;
        link.dataset.tcpGif = '1';
        link.after(gifPreview(media));
      }
    }
    return mention;
  }

  // Native value setter, so Torn's chat (React) sees text the script inserts. The player still
  // presses Send.
  function insertIntoTextarea(textarea, text) {
    if (!textarea) { toast('Open a chat first.'); return; }
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    const spacer = before && !/\s$/.test(before) ? ' ' : '';
    const value = `${before}${spacer}${text}${after}`;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(textarea, value); else textarea.value = value;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    const caret = before.length + spacer.length + text.length;
    textarea.focus();
    try { textarea.setSelectionRange(caret, caret); } catch (_) { /* not focusable */ }
  }

  // ---- GIF search (option 1: built-in GIPHY key; option 3: TTT GIF Proxy) ----
  function gifSearchAvailable() { return Boolean(GIF_PROXY_URL || settings.giphyKey || GIPHY_KEY); }
  function gifSearch(query) {
    return new Promise((resolve, reject) => {
      const q = query.trim().slice(0, 50);
      let url, headers = {};
      if (GIF_PROXY_URL && !settings.giphyKey) {
        url = `${GIF_PROXY_URL.replace(/\/$/, '')}/v1/${q ? `search?q=${encodeURIComponent(q)}` : 'trending'}`;
        headers = { 'X-TTT-Client': `chat-popout/${VERSION}` };
      } else {
        const key = settings.giphyKey || GIPHY_KEY;
        if (!key) { reject(new Error('GIF search is not set up.')); return; }
        url = `https://api.giphy.com/v1/gifs/${q ? 'search' : 'trending'}?api_key=${encodeURIComponent(key)}&limit=24&rating=${encodeURIComponent(settings.gifRating)}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
      }
      GM_xmlhttpRequest({
        method: 'GET', url, headers, responseType: 'json', timeout: 15000,
        onload: (response) => {
          if (response.status === 429) { reject(new Error('GIF search is busy. Try again soon.')); return; }
          if (response.status < 200 || response.status >= 300) { reject(new Error(`GIF search failed (${response.status}).`)); return; }
          let body = response.response;
          if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
          const list = Array.isArray(body?.results) ? body.results
            : Array.isArray(body?.data) ? body.data.map((gif) => ({
              id: gif.id, title: gif.title,
              preview: gif.images?.fixed_width_small?.url || gif.images?.fixed_width?.url,
              url: gif.images?.original?.url,
            })) : [];
          resolve(list.filter((gif) => isHttpsUrl(gif.url) && isHttpsUrl(gif.preview)));
        },
        onerror: () => reject(new Error('GIF search could not be reached.')),
        ontimeout: () => reject(new Error('GIF search timed out.')),
      });
    });
  }

  // ---- Settings modal (both modes) ----
  function openSettings() {
    document.getElementById('tcp-settings')?.remove();
    document.documentElement.classList.add('tcp-overlay');
    const close = () => { wrap.remove(); document.documentElement.classList.remove('tcp-overlay'); };
    const update = (change) => { change(); saveSettings(); applySettings(); };
    const check = (label, key, note) => el('label', {},
      el('input', { type: 'checkbox', checked: settings[key], onchange: (event) => update(() => { settings[key] = event.target.checked; }) }), label,
      note ? el('span', { class: 'tcp-note', text: note }) : null);
    const select = (options, value, onchange) => {
      const node = el('select', { class: 'tcp-input', onchange: (event) => onchange(event.target.value) });
      for (const [key, label] of Object.entries(options)) node.append(el('option', { value: key, text: label }));
      node.value = value;
      return node;
    };

    const pageInput = el('input', { class: 'tcp-input', value: settings.popoutPage, size: 22, onchange: (event) => {
      const value = event.target.value.trim();
      if (/^\/[\w./-]*(\?[\w=&.-]*)?$/.test(value)) update(() => { settings.popoutPage = value; });
      else { event.target.value = settings.popoutPage; toast('Use a Torn page path, e.g. /calendar.php'); }
    } });

    const colours = el('div', { class: 'tcp-grid' }, Object.entries(COLOUR_LABELS).map(([key, label]) => el('label', {}, label,
      el('input', { type: 'color', value: settings.colours[key] || THEMES[settings.theme][key],
        oninput: (event) => update(() => { settings.colours[key] = event.target.value; }) }))));

    const soundOptions = { default: 'Default', ...SOUNDS };
    const rules = el('table', { class: 'tcp-rules' }, CHAT_TYPES.map((type) => el('tr', {},
      el('td', { text: TYPE_LABELS[type] }),
      el('td', {}, select({ all: 'All messages', mentions: 'Mentions only', mute: 'Muted' }, settings.rules[type].mode,
        (value) => update(() => { settings.rules[type].mode = value; }))),
      el('td', {}, select(soundOptions, settings.rules[type].sound, (value) => update(() => { settings.rules[type].sound = value; }))))));

    const lines = (key, placeholder) => el('textarea', { class: 'tcp-input', placeholder,
      onchange: (event) => update(() => { settings[key] = event.target.value.split(/\n|,/).map((line) => line.trim()).filter(Boolean); }) },
    settings[key].join('\n'));

    const usingBuiltIn = !settings.giphyKey && (GIF_PROXY_URL || GIPHY_KEY);
    const wrap = el('div', { id: 'tcp-settings', class: 'tcp-ui', onclick: (event) => { if (event.target === wrap) close(); } },
      el('div', { class: 'tcp-modal', role: 'dialog', 'aria-label': 'Chat Popout settings' },
        el('div', { class: 'tcp-head' }, el('div', {}, el('small', { class: 'tcp-note', text: 'TTT · That Torn Tool' }), el('h2', { text: 'Chat Popout settings' })),
          el('button', { class: 'tcp-btn tcp-icon', type: 'button', 'aria-label': 'Close', text: '×', onclick: close })),

        el('h3', { text: 'Popout window' }),
        el('div', { class: 'tcp-row' }, el('label', {}, 'Torn page to load', pageInput),
          el('button', { class: 'tcp-btn primary', type: 'button', text: 'Open popout', onclick: () => { if (!openPopout()) toast('Your browser blocked the pop-up.'); } })),
        el('div', { class: 'tcp-row' }, check('Open automatically when Torn loads', 'autoOpen')),
        el('p', { text: 'Automatic opening only works if you allow pop-ups for torn.com (padlock icon → Site settings → Pop-ups and redirects → Allow).' }),
        el('div', { class: 'tcp-row' }, check('Hide chat in other Torn tabs while the popout is open', 'hideElsewhere')),
        el('div', { class: 'tcp-row' }, check('Show the chat icon on Torn pages', 'showLauncher'),
          el('label', {}, 'Position', select(ICON_POSITIONS, settings.iconPosition, (value) => update(() => { settings.iconPosition = value; })))),
        el('p', { text: 'The icon brings the chat window to the front, or opens it if it is closed. It shows your unread count.' }),
        el('p', { text: 'Own taskbar icon: open the popout, then in Chrome use ⋮ → Cast, save and share → Create shortcut (tick "Open as window"), or in Edge ⋯ → Apps → Install this site as an app. Pin it and launch chat from there.' }),
        el('p', { text: 'Always on top: Microsoft PowerToys → Always On Top, then press Win + Ctrl + T on the popout.' }),

        el('h3', { text: 'Look' }),
        el('div', { class: 'tcp-row' }, el('label', {}, 'Theme', select({ torn: 'Torn dark', pda: 'PDA', contrast: 'High contrast' }, settings.theme,
          (value) => update(() => { settings.theme = value; settings.colours = {}; }))),
        el('button', { class: 'tcp-btn', type: 'button', text: 'Reset colours', onclick: () => { update(() => { settings.colours = {}; }); openSettings(); } })),
        colours,
        el('div', { class: 'tcp-row' },
          el('label', {}, 'Text size', el('input', { type: 'range', min: 11, max: 18, value: settings.fontSize,
            oninput: (event) => update(() => { settings.fontSize = Number(event.target.value); }) })),
          el('label', {}, 'Spacing', select({ comfortable: 'Comfortable', compact: 'Compact' }, settings.density,
            (value) => update(() => { settings.density = value; }))),
          check('Show timestamps', 'timestamps')),

        el('h3', { text: 'Alerts' }),
        el('p', { text: 'Alerts come from the popout window only, so you never get them twice.' }),
        el('div', { class: 'tcp-row' }, check('Desktop notifications', 'notify'),
          el('button', { class: 'tcp-btn', type: 'button', text: 'Test', onclick: () => notify('TTT Chat Popout', 'Notifications are working.') })),
        el('div', { class: 'tcp-row' },
          el('label', {}, 'Default sound', select(SOUNDS, settings.sound, (value) => update(() => { settings.sound = value; }))),
          el('label', {}, 'Volume', el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: settings.volume,
            oninput: (event) => update(() => { settings.volume = Number(event.target.value); }) })),
          el('button', { class: 'tcp-btn', type: 'button', text: 'Play', onclick: () => playSound(settings.sound) })),
        el('p', { text: 'Browsers only allow sounds after you click somewhere in the popout once.' }),
        rules,
        el('div', { class: 'tcp-row' },
          el('label', {}, el('input', { type: 'checkbox', checked: settings.quiet.on, onchange: (event) => update(() => { settings.quiet.on = event.target.checked; }) }), 'Quiet hours'),
          el('input', { class: 'tcp-input', type: 'time', value: settings.quiet.from, onchange: (event) => update(() => { settings.quiet.from = event.target.value || '23:00'; }) }),
          'to',
          el('input', { class: 'tcp-input', type: 'time', value: settings.quiet.to, onchange: (event) => update(() => { settings.quiet.to = event.target.value || '07:00'; }) })),
        el('p', { text: 'Keywords count as mentions (one per line), e.g. your name, med, revive.' }),
        lines('keywords', 'your name\nmed\nrevive'),

        el('h3', { text: 'Quick replies' }),
        el('p', { text: 'One per line. Clicking one puts it in the message box. You still press Send.' }),
        lines('quickReplies', 'On my way'),

        el('h3', { text: 'GIFs' }),
        el('div', { class: 'tcp-row' }, check('Show GIF links as images', 'gifInline'), check('Only when I click Show', 'gifClickToShow')),
        el('p', { text: 'Images load from GIPHY, Tenor or Imgur, which can see your IP address. Only people with this script see the image; everyone else sees the link.' }),
        el('div', { class: 'tcp-row' }, el('label', {}, 'Search rating', select({ g: 'G', pg: 'PG', 'pg-13': 'PG-13', r: 'R' }, settings.gifRating,
          (value) => update(() => { settings.gifRating = value; })))),
        el('div', { class: 'tcp-row' }, el('label', {}, 'Your own GIPHY key (optional)',
          el('input', { class: 'tcp-input', type: 'password', value: settings.giphyKey, autocomplete: 'off',
            onchange: (event) => update(() => { settings.giphyKey = event.target.value.trim(); }) }))),
        el('p', { text: usingBuiltIn
          ? (GIF_PROXY_URL ? 'Searches go through the TTT GIF service to GIPHY. Leave the key blank to use it.' : 'Searches use the shared TTT key, which has a small hourly limit for everyone. Add your own free key from developers.giphy.com if it runs out.')
          : 'GIF search needs a GIPHY key. Saved GIFs work without one.' }),
        el('div', { class: 'tcp-row' }, el('span', { class: 'tcp-note', text: `${settings.savedGifs.length} saved GIFs` }),
          el('button', { class: 'tcp-btn', type: 'button', text: 'Clear saved GIFs', onclick: () => {
            if (!confirm('Remove all saved GIFs?')) return;
            update(() => { settings.savedGifs = []; }); openSettings();
          } })),
        el('p', { text: `TTT Chat Popout v${VERSION} · Restyles Torn's own chat. It never sends messages for you.` }),
      ));
    document.body.append(wrap);
    wrap.querySelector('button')?.focus();
  }

  function notify(title, text, onclick) {
    if (typeof GM_notification === 'function') {
      GM_notification({ title, text, silent: true, onclick: () => { window.focus(); onclick?.(); } });
    } else if ('Notification' in window) {
      Notification.requestPermission().then((permission) => {
        if (permission === 'granted') new Notification(title, { body: text }).onclick = () => { window.focus(); onclick?.(); };
      });
    }
  }

  function inQuietHours() {
    if (!settings.quiet.on) return false;
    const minutes = (value) => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
    const now = new Date();
    const current = now.getHours() * 60 + now.getMinutes();
    const from = minutes(settings.quiet.from), to = minutes(settings.quiet.to);
    return from <= to ? current >= from && current < to : current >= from || current < to;
  }

  // ---- Normal Torn tab: launcher, hiding chat while popped out, auto-open ----
  function runTab() {
    let launcher = null;
    let showHere = false;
    let lastAlive = null;

    function buildLauncher() {
      launcher = el('div', { id: 'tcp-launcher', class: 'tcp-ui' });
      document.body.append(launcher);
    }
    const chatSvg = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm3 6.5a1.5 1.5 0 1 0 0 .01zm5 0a1.5 1.5 0 1 0 0 .01zm5 0a1.5 1.5 0 1 0 0 .01z"/></svg>';
    let lastUnread = 0;
    // Clicking brings the chat window to the front, or opens it. Browsers sometimes refuse to switch
    // windows; then say so instead of retrying.
    function bringUpChat() {
      if (!openPopout()) { toast('Your browser blocked the pop-up. Allow pop-ups for torn.com.'); return; }
      setTimeout(() => {
        if (document.hasFocus() && popoutAlive()) toast('Chat is open in its own window. Use its taskbar icon if it did not come to the front.');
        render(true);
      }, 600);
    }
    function render(force = false) {
      const beat = readHeartbeat();
      const alive = Boolean(beat && Number(beat.t) && Date.now() - Number(beat.t) < HEARTBEAT_STALE);
      const unread = alive ? Math.max(0, Number(beat.unread) || 0) : 0;
      const hide = alive && settings.hideElsewhere && !showHere;
      document.documentElement.classList.toggle('tcp-hidden', hide);
      if (!launcher?.isConnected) buildLauncher();
      launcher.dataset.pos = settings.iconPosition;
      launcher.hidden = !settings.showLauncher && !hide;
      const key = `${alive}:${hide}:${unread}:${settings.hideElsewhere}:${showHere}`;
      if (!force && key === lastAlive) return;
      lastAlive = key;
      const dock = el('button', { class: `tcp-dock${alive ? '' : ' off'}`, type: 'button',
        title: alive ? 'Bring up chat' : 'Pop out chat', 'aria-label': alive ? `Bring up chat${unread ? `, ${unread} unread` : ''}` : 'Pop out chat',
        onclick: bringUpChat });
      dock.innerHTML = chatSvg;
      if (unread) dock.append(el('span', { class: 'tcp-dock-count', text: unread > 99 ? '99+' : String(unread) }));
      if (unread > lastUnread) dock.classList.add('pulse');
      lastUnread = unread;
      const extra = el('div', { class: 'tcp-dock-extra' },
        alive && settings.hideElsewhere ? el('button', { class: 'tcp-btn', type: 'button', text: showHere ? 'Hide chat here' : 'Show chat here',
          onclick: () => { showHere = !showHere; render(true); } }) : null,
        el('button', { class: 'tcp-btn tcp-icon', type: 'button', 'aria-label': 'Chat Popout settings', title: 'Chat Popout settings', text: '⚙', onclick: openSettings }));
      launcher.replaceChildren(dock, extra);
    }

    buildLauncher();
    render(true);
    setInterval(() => render(), 2000);
    window.addEventListener('focus', () => render());

    // Auto-open once per browser session, and only if nothing is open yet.
    if (settings.autoOpen && !popoutAlive()) {
      let tried = false;
      try { tried = sessionStorage.getItem('ttt.chatpopout.autoTried') === '1'; sessionStorage.setItem('ttt.chatpopout.autoTried', '1'); } catch (_) { /* blocked */ }
      if (!tried && !openPopout()) toast('Allow pop-ups for torn.com to open chat automatically.');
    }

    // Inline GIFs and mention highlights in this tab's chat too (no alerts here).
    watchChatMessages(() => {});
    return () => render(true);
  }

  // Observes Torn's chat for new messages. Calls onMessage(node, mentioned) for each new element.
  function watchChatMessages(onMessage) {
    let root = null;
    let observer = null;
    function attach() {
      const found = document.getElementById('chatRoot');
      if (found === root) return;
      observer?.disconnect();
      root = found;
      if (!root) return;
      $$('a[href], [class*="message___"]', root).forEach((node) => enhance(node));
      observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof HTMLElement) || node.closest('.tcp-ui, .tcp-gif') || node.matches('.tcp-gif')) continue;
            const mentioned = enhance(node);
            onMessage(node, mentioned);
          }
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    }
    attach();
    // #chatRoot can be replaced when Torn re-renders. Check cheaply instead of watching the page.
    setInterval(attach, 4000);
    return () => root;
  }

  // ---- Popout window ----
  function runPopout() {
    document.documentElement.classList.add('tcp-popout');
    const state = {
      root: null, tabs: [], assignments: new Map(), itemKeys: new WeakMap(), selected: null,
      previousUnread: new Map(), recentMention: new Map(), lastAlert: new Map(), quietUntil: Date.now() + 4000,
      narrowView: 'list', blinkOn: false, latestLabel: '', scanTimer: 0, signature: '', foundChat: false,
    };

    // Layout
    const list = el('div', { class: 'tcp-list', role: 'list' });
    const title = el('div', { class: 'tcp-title', text: 'Choose a chat' });
    const search = el('input', { class: 'tcp-input', type: 'search', placeholder: 'Search chat', 'aria-label': 'Search this chat', oninput: () => applySearch() });
    const stage = el('div', { class: 'tcp-stage' },
      el('div', { class: 'tcp-empty' }, el('strong', { text: 'Your chats live here' }), el('span', { class: 'tcp-empty-text', text: 'Waiting for Torn chat to load…' })));
    // Outside #tcp-app so it can sit above Torn's chat box, which is layered over the app.
    const pop = el('div', { class: 'tcp-pop tcp-ui', hidden: true });
    document.body.append(pop);
    const app = el('div', { id: 'tcp-app', class: 'tcp-ui view-list' },
      el('aside', { class: 'tcp-side' },
        el('div', { class: 'tcp-brand' }, el('div', {}, el('small', { text: 'TTT · That Torn Tool' }), el('strong', { text: 'Chat' })),
          el('button', { class: 'tcp-btn tcp-icon', type: 'button', title: 'Settings', 'aria-label': 'Settings', text: '⚙', onclick: openSettings })),
        list),
      el('section', { class: 'tcp-main' },
        el('div', { class: 'tcp-bar' },
          el('button', { class: 'tcp-btn tcp-icon tcp-back', type: 'button', 'aria-label': 'Back to chats', text: '‹', onclick: () => setNarrowView('list') }),
          title, search),
        el('div', { class: 'tcp-bar' },
          el('button', { class: 'tcp-btn tcp-icon', type: 'button', title: 'Emoji', 'aria-label': 'Emoji', text: '😊', onclick: () => togglePop('emoji') }),
          el('button', { class: 'tcp-btn', type: 'button', title: 'GIFs', text: 'GIF', onclick: () => togglePop('gif') }),
          el('button', { class: 'tcp-btn tcp-icon', type: 'button', title: 'Quick replies', 'aria-label': 'Quick replies', text: '💬', onclick: () => togglePop('replies') }),
          el('span', { style: 'flex:1' }),
          el('button', { class: 'tcp-btn', type: 'button', title: 'Previous mention', text: '@ ↑', onclick: () => jumpMention() }),
          el('button', { class: 'tcp-btn', type: 'button', title: 'Jump to latest', text: '↓ Latest', onclick: () => jumpLatest() })),
        stage));
    document.body.append(app);

    function setNarrowView(view) {
      state.narrowView = view;
      app.classList.toggle('view-list', view === 'list');
      app.classList.toggle('view-chat', view === 'chat');
      document.documentElement.classList.toggle('tcp-narrow-list', app.classList.contains('narrow') && view === 'list');
      layout();
    }
    function layout() {
      app.classList.toggle('narrow', window.innerWidth < NARROW_WIDTH);
      document.documentElement.classList.toggle('tcp-narrow-list', app.classList.contains('narrow') && state.narrowView === 'list');
      const rect = stage.getBoundingClientRect();
      document.documentElement.style.setProperty('--tcp-top', `${Math.round(rect.top)}px`);
      document.documentElement.style.setProperty('--tcp-left', `${Math.round(rect.left)}px`);
    }
    window.addEventListener('resize', layout, { passive: true });

    // Chat list
    function orderedTabs() {
      const pinned = settings.pins.map((key) => state.tabs.find((tab) => tab.key === key)).filter(Boolean);
      return { pinned, others: state.tabs.filter((tab) => !settings.pins.includes(tab.key)) };
    }
    function renderList(force = false) {
      const signature = JSON.stringify([state.tabs.map((tab) => [tab.key, tab.label, tab.unread]), state.selected, settings.pins, settings.chatColours]);
      if (!force && signature === state.signature) return;
      state.signature = signature;
      const { pinned, others } = orderedTabs();
      const row = (tab, isPinned) => {
        const colour = settings.chatColours[tab.key] || '';
        const node = el('button', { class: 'tcp-chat', type: 'button', role: 'listitem', 'aria-current': String(tab.key === state.selected),
          title: tab.label, draggable: isPinned ? 'true' : null, style: colour ? `border-left-color:${colour}` : null,
          onclick: () => selectChat(tab.key) },
        el('span', { class: 'tcp-name' }, tab.label, el('div', { class: 'tcp-type', text: TYPE_LABELS[tab.type] })),
        tab.unread ? el('span', { class: 'tcp-badge', text: tab.unread > 99 ? '99+' : String(tab.unread) }) : null,
        el('span', { class: 'tcp-mini', role: 'button', tabindex: 0, title: 'Chat colour', text: '●', style: colour ? `color:${colour}` : null,
          onclick: (event) => { event.stopPropagation(); cycleColour(tab.key); } }),
        el('span', { class: `tcp-mini${isPinned ? ' on' : ''}`, role: 'button', tabindex: 0, title: isPinned ? 'Unpin' : 'Pin to top', text: isPinned ? '★' : '☆',
          onclick: (event) => { event.stopPropagation(); togglePin(tab.key); } }));
        if (isPinned) {
          node.addEventListener('dragstart', (event) => { event.dataTransfer.setData('text/plain', tab.key); node.classList.add('dragging'); });
          node.addEventListener('dragend', () => node.classList.remove('dragging'));
          node.addEventListener('dragover', (event) => event.preventDefault());
          node.addEventListener('drop', (event) => {
            event.preventDefault();
            const from = event.dataTransfer.getData('text/plain');
            if (!from || from === tab.key) return;
            const pins = settings.pins.filter((key) => key !== from);
            pins.splice(pins.indexOf(tab.key), 0, from);
            settings.pins = pins;
            saveSettings();
            renderList(true);
          });
        }
        return node;
      };
      list.replaceChildren(
        ...(pinned.length ? [el('div', { class: 'tcp-divider', text: 'Pinned · drag to reorder' }), ...pinned.map((tab) => row(tab, true))] : []),
        ...(pinned.length && others.length ? [el('div', { class: 'tcp-divider', text: 'Chats' })] : []),
        ...others.map((tab) => row(tab, false)));
      const active = state.tabs.find((tab) => tab.key === state.selected);
      title.textContent = active ? active.label : 'Choose a chat';
    }
    function togglePin(key) {
      settings.pins = settings.pins.includes(key) ? settings.pins.filter((item) => item !== key) : [...settings.pins, key];
      saveSettings();
      renderList(true);
    }
    function cycleColour(key) {
      const next = CHAT_COLOURS[(CHAT_COLOURS.indexOf(settings.chatColours[key] || '') + 1) % CHAT_COLOURS.length];
      if (next) settings.chatColours[key] = next; else delete settings.chatColours[key];
      saveSettings();
      renderList(true);
    }

    // Opening a chat clicks Torn's own chat button (navigation within chat, not a game action).
    function selectChat(key) {
      const tab = state.tabs.find((candidate) => candidate.key === key);
      if (!tab) return;
      state.selected = key;
      state.quietUntil = Math.max(state.quietUntil, Date.now() + 1500);
      setNarrowView('chat');
      closePop();
      const assigned = state.assignments.get(key);
      if (!assigned || !assigned.expanded) {
        tab.button.click();
        scheduleScan(40);
        setTimeout(() => scheduleScan(0), 250);
      }
      renderList(true);
      applyActive();
      search.value = '';
    }
    function activeItem() { return state.assignments.get(state.selected)?.item || null; }
    function applyActive() {
      $$('.tcp-item.tcp-active', state.root || document).forEach((item) => item.classList.remove('tcp-active'));
      const item = activeItem();
      app.classList.toggle('has-active', Boolean(item));
      item?.classList.add('tcp-active');
      layout();
    }

    // Scan Torn's chat: tabs, unread counts, and alerts when counts go up.
    function scan() {
      state.scanTimer = 0;
      const root = document.getElementById('chatRoot');
      if (root !== state.root) {
        state.root = root;
        if (root) observeRoot(root);
      }
      if (!root) return;
      state.foundChat = true;
      const tabs = getTabs(root);
      const chats = getChatItems(root);
      const assignments = assignItems(tabs, chats);
      chats.forEach((chat) => chat.item.classList.add('tcp-item'));
      assignments.forEach((chat, key) => state.itemKeys.set(chat.item, key));
      state.tabs = tabs;
      state.assignments = assignments;
      if (state.selected && !tabs.some((tab) => tab.key === state.selected)) state.selected = null;
      if (!state.selected) {
        const open = tabs.find((tab) => assignments.get(tab.key)?.expanded);
        if (open) state.selected = open.key;
      }
      for (const tab of tabs) {
        const before = state.previousUnread.get(tab.key) ?? tab.unread;
        state.previousUnread.set(tab.key, tab.unread);
        if (tab.unread > before) alertFor(tab, tab.unread - before, '');
      }
      renderList();
      applyActive();
      updateBadges();
    }
    function scheduleScan(delay = 120) {
      clearTimeout(state.scanTimer);
      state.scanTimer = setTimeout(scan, delay);
    }
    let rootObserver = null;
    function observeRoot(root) {
      rootObserver?.disconnect();
      rootObserver = new MutationObserver(() => scheduleScan());
      rootObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-label', 'data-count'] });
    }

    // New messages in rendered chats: mentions trigger alerts in "mentions only" chats, and
    // in any chat when the popout isn't focused.
    watchChatMessages((node, mentioned) => {
      if (!mentioned) return;
      const item = node.closest('.tcp-item');
      const key = item ? state.itemKeys.get(item) : null;
      if (!key) return;
      state.recentMention.set(key, Date.now());
      const tab = state.tabs.find((candidate) => candidate.key === key);
      if (tab && (!document.hasFocus() || key !== state.selected)) alertFor(tab, 1, (node.textContent || '').trim().slice(0, 140), true);
      if (search.value) applySearch();
    });

    function alertFor(tab, count, preview, isMention = false) {
      if (Date.now() < state.quietUntil) return;
      const rule = settings.rules[tab.type] || { mode: 'all', sound: 'default' };
      if (rule.mode === 'mute') return;
      const mentionedRecently = Date.now() - (state.recentMention.get(tab.key) || 0) < 15000;
      if (rule.mode === 'mentions' && !isMention && !mentionedRecently) return;
      if (Date.now() - (state.lastAlert.get(tab.key) || 0) < 1500) return;
      state.lastAlert.set(tab.key, Date.now());
      state.latestLabel = tab.label;
      if (inQuietHours()) return;
      playSound(rule.sound === 'default' ? settings.sound : rule.sound);
      if (settings.notify && !document.hasFocus()) {
        const text = preview || `${count} new message${count === 1 ? '' : 's'}`;
        notify(`${isMention ? 'Mention in ' : ''}${tab.label}`, text, () => selectChat(tab.key));
      }
    }

    // Title blink, page icon count and (where supported) the app icon badge.
    let iconLinks = [];
    let lastIconCount = -1;
    function totalUnread() { return state.tabs.reduce((sum, tab) => sum + (settings.rules[tab.type]?.mode === 'mute' ? 0 : tab.unread), 0); }
    function updateBadges() {
      const total = totalUnread();
      if (total === lastIconCount) return;
      lastIconCount = total;
      drawIcon(total);
      try { if (navigator.setAppBadge) total ? navigator.setAppBadge(total).catch(() => {}) : navigator.clearAppBadge().catch(() => {}); } catch (_) { /* unsupported */ }
    }
    function drawIcon(count) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const colours = { ...THEMES[settings.theme], ...settings.colours };
      ctx.fillStyle = colours.accent;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(4, 8, 48, 36, 10) : ctx.rect(4, 8, 48, 36); ctx.fill();
      ctx.beginPath(); ctx.moveTo(14, 42); ctx.lineTo(10, 56); ctx.lineTo(26, 43); ctx.fill();
      ctx.fillStyle = '#fff';
      for (const x of [16, 28, 40]) { ctx.beginPath(); ctx.arc(x, 26, 4, 0, Math.PI * 2); ctx.fill(); }
      if (count > 0) {
        ctx.fillStyle = '#d84b4b';
        ctx.beginPath(); ctx.arc(46, 46, 17, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 22px system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(count > 99 ? '99' : String(count), 46, 47);
      }
      const href = canvas.toDataURL('image/png');
      if (!iconLinks.length || iconLinks.some((link) => !link.isConnected)) {
        $$('link[rel~="icon"], link[rel="shortcut icon"]').forEach((link) => link.remove());
        iconLinks = [el('link', { rel: 'icon', type: 'image/png', href })];
        document.head.append(...iconLinks);
      } else iconLinks.forEach((link) => { link.href = href; });
    }
    function tick() {
      const total = totalUnread();
      beat(true, total);
      const focused = document.hasFocus();
      state.blinkOn = !focused && total > 0 ? !state.blinkOn : false;
      const base = total ? `(${total}) TTT Chat` : 'TTT Chat';
      const next = state.blinkOn ? `💬 ${total} new${state.latestLabel ? ` · ${state.latestLabel}` : ''}` : base;
      if (document.title !== next) document.title = next;
      if (!state.foundChat && Date.now() - startedAt > 20000) {
        const empty = $('.tcp-empty-text', app);
        if (empty) empty.textContent = "Torn's chat wasn't found on this page. Choose another page in settings (⚙), or check that chat is enabled in Torn.";
      } else if (state.foundChat && !activeItem()) {
        const empty = $('.tcp-empty-text', app);
        if (empty) empty.textContent = 'Choose a chat from the list.';
      }
    }
    const startedAt = Date.now();
    setInterval(tick, 1000);
    window.addEventListener('pagehide', () => beat(false));
    window.addEventListener('focus', () => { state.blinkOn = false; tick(); });

    // Search, jumps and the message box tools.
    function viewport(item) {
      return $$('[class*="scrollWrapper___"], [class*="viewport___"]', item).find((node) => node.scrollHeight > node.clientHeight + 4)
        || $('[class*="scrollWrapper___"], [class*="viewport___"]', item);
    }
    function messageRows(item) {
      const scroller = viewport(item);
      if (!scroller) return [];
      // The message list is the descendant with the most child elements.
      let best = scroller, bestCount = scroller.childElementCount;
      for (const node of $$('*', scroller).slice(0, 400)) {
        if (node.childElementCount > bestCount) { best = node; bestCount = node.childElementCount; }
      }
      return Array.from(best.children);
    }
    function applySearch() {
      const item = activeItem();
      $$('.tcp-filtered', state.root || document).forEach((node) => node.classList.remove('tcp-filtered'));
      const query = search.value.trim().toLowerCase();
      if (!item || !query) return;
      for (const row of messageRows(item)) {
        if (!(row.textContent || '').toLowerCase().includes(query)) row.classList.add('tcp-filtered');
      }
    }
    function jumpLatest() {
      const scroller = viewport(activeItem());
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    }
    function jumpMention() {
      const item = activeItem();
      const scroller = viewport(item);
      if (!item || !scroller) return;
      const top = scroller.getBoundingClientRect().top;
      const mentions = $$('.tcp-mention', item).filter((node) => node.getBoundingClientRect().top < top - 4);
      const target = mentions[mentions.length - 1];
      if (target) target.scrollIntoView({ block: 'center' });
      else toast(settings.keywords.length ? 'No earlier mentions loaded.' : 'Add keywords in settings to track mentions.');
    }
    function textarea() { return $('textarea', activeItem() || document.createElement('div')); }

    let popKind = '';
    function closePop() { pop.hidden = true; popKind = ''; }
    function togglePop(kind) {
      if (popKind === kind) { closePop(); return; }
      popKind = kind;
      pop.hidden = false;
      pop.replaceChildren();
      if (kind === 'emoji') {
        pop.append(el('div', { class: 'tcp-emoji' }, EMOJIS.map((emoji) => el('button', { type: 'button', text: emoji, onclick: () => insertIntoTextarea(textarea(), emoji) }))));
      } else if (kind === 'replies') {
        pop.append(el('div', { class: 'tcp-replies' },
          settings.quickReplies.length
            ? settings.quickReplies.map((reply) => el('button', { class: 'tcp-btn', type: 'button', text: reply, onclick: () => { insertIntoTextarea(textarea(), reply); closePop(); } }))
            : el('p', { class: 'tcp-note', text: 'Add quick replies in settings.' }),
          el('p', { class: 'tcp-note', text: 'Puts the text in the message box. You still press Send.' })));
      } else {
        renderGifPop(gifSearchAvailable() ? 'search' : 'saved');
      }
    }
    function gifTile(preview, url, extraButton) {
      const img = el('img', { alt: 'GIF', loading: 'lazy', referrerpolicy: 'no-referrer' });
      loadImage(img, preview, () => img.remove());
      return el('figure', { title: 'Put in message box', onclick: () => { insertIntoTextarea(textarea(), url); closePop(); } }, img, extraButton);
    }
    function renderGifPop(tab) {
      pop.replaceChildren();
      const tabs = el('div', { class: 'tcp-tabs' },
        el('button', { class: 'tcp-btn', type: 'button', 'aria-pressed': String(tab === 'saved'), text: `Saved (${settings.savedGifs.length})`, onclick: () => renderGifPop('saved') }),
        gifSearchAvailable() ? el('button', { class: 'tcp-btn', type: 'button', 'aria-pressed': String(tab === 'search'), text: 'Search', onclick: () => renderGifPop('search') }) : null);
      pop.append(tabs);
      if (tab === 'saved') {
        const add = el('input', { class: 'tcp-input', placeholder: 'Paste a GIF link to save', style: 'width:100%' });
        add.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          const media = gifMediaUrl(add.value.trim()) || (isHttpsUrl(add.value.trim()) ? add.value.trim() : '');
          if (!media) { toast('That is not a GIF link.'); return; }
          saveGif(media);
          renderGifPop('saved');
        });
        pop.append(add, settings.savedGifs.length
          ? el('div', { class: 'tcp-gifs' }, settings.savedGifs.map((url) => gifTile(url, url, el('button', { type: 'button', title: 'Remove', text: '×', onclick: (event) => {
            event.stopPropagation();
            settings.savedGifs = settings.savedGifs.filter((item) => item !== url);
            saveSettings();
            renderGifPop('saved');
          } }))))
          : el('p', { class: 'tcp-note', text: 'No saved GIFs yet. Use ☆ Save under a GIF in chat, or paste a link above.' }));
        if (!gifSearchAvailable()) pop.append(el('p', { class: 'tcp-note', text: 'GIF search needs a GIPHY key (settings).' }));
        return;
      }
      const results = el('div', { class: 'tcp-gifs' });
      const message = el('p', { class: 'tcp-note', text: 'Trending' });
      const input = el('input', { class: 'tcp-input', type: 'search', placeholder: 'Search GIPHY', style: 'width:100%' });
      let timer = 0, request = 0;
      const run = () => {
        const id = ++request;
        message.textContent = 'Searching…';
        gifSearch(input.value).then((gifs) => {
          if (id !== request) return;
          message.textContent = gifs.length ? (input.value.trim() ? '' : 'Trending') : 'No GIFs found.';
          results.replaceChildren(...gifs.map((gif) => gifTile(gif.preview, gif.url, el('button', { type: 'button', title: 'Save', text: '☆', onclick: (event) => { event.stopPropagation(); saveGif(gif.url); } }))));
        }).catch((error) => { if (id === request) message.textContent = `${error.message} Your saved GIFs still work.`; });
      };
      input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 450); });
      pop.append(input, message, results, el('div', { class: 'tcp-giphy', text: 'Powered by GIPHY' }));
      input.focus();
      run();
    }
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (document.getElementById('tcp-settings')) { document.getElementById('tcp-settings').remove(); document.documentElement.classList.remove('tcp-overlay'); }
      else closePop();
    });

    layout();
    scan();
    setInterval(() => { if (!state.root || !state.root.isConnected) scan(); }, 4000);
    beat(true, 0);
    return () => { renderList(true); updateBadges(); lastIconCount = -1; updateBadges(); };
  }

  // ---- Start ----
  let rerender = () => {};
  function applySettings() {
    buildKeywordPattern();
    injectStyles();
    rerender();
  }
  function init() {
    if (!document.body) { setTimeout(init, 50); return; }
    buildKeywordPattern();
    injectStyles();
    rerender = isPopout ? runPopout() : runTab();
    if (typeof GM_addValueChangeListener === 'function') {
      GM_addValueChangeListener(SETTINGS_KEY, (_name, _old, _new, remote) => { if (remote) { settings = loadSettings(); applySettings(); } });
    }
  }
  init();
})();
