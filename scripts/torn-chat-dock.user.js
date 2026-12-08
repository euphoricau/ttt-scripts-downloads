// ==UserScript==
// @name         Torn Full-Height Chat Dock
// @namespace    local.torn.chat-dock
// @version      1.0.2
// @description  Docks Torn Chat 3.1 beside the main content with configurable top or bottom tabs.
// @author       John
// @license      MIT
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-chat-dock.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-chat-dock.user.js
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// ==/UserScript==

(function () {
  'use strict';

  if (window.top !== window.self || window.__tornFullHeightChatDock) return;
  window.__tornFullHeightChatDock = true;

  const IDS = {
    dock: 'tcd-dock',
    tabList: 'tcd-tab-list',
    settings: 'tcd-settings',
    status: 'tcd-status',
    style: 'tcd-styles',
  };

  const STORAGE_KEY = 'tcd_preferences_v1';
  const MIN_DESKTOP_WIDTH = 900;
  const MIN_DOCK_WIDTH = 320;
  const EDGE_GAP = 8;

  const DEFAULT_PREFS = Object.freeze({ tabPosition: 'top' });
  const UTILITY_PANEL_IDS = new Set(['people_panel', 'notes_panel', 'settings_panel']);
  const KNOWN_LABELS = {
    global: 'Global',
    trade: 'Trade',
    faction: 'Faction',
    company: 'Company',
    hospital: 'Hospital',
    travel: 'Travel',
  };

  const state = {
    prefs: loadPreferences(),
    dock: null,
    tabList: null,
    settings: null,
    status: null,
    chatRoot: null,
    chatObserver: null,
    documentObserver: null,
    contentResizeObserver: null,
    contentElement: null,
    tabs: [],
    assignments: new Map(),
    selectedKey: null,
    renderSignature: '',
    scanTimer: 0,
    geometryFrame: 0,
    statusTimer: 0,
    desktopLayout: false,
    previousExpanded: new WeakMap(),
    internalOpenKey: null,
  };

  function loadPreferences() {
    try {
      const saved = GM_getValue(STORAGE_KEY, {});
      const parsed = typeof saved === 'string' ? JSON.parse(saved) : saved;
      return {
        tabPosition: parsed && parsed.tabPosition === 'bottom' ? 'bottom' : 'top',
      };
    } catch (_) {
      return { ...DEFAULT_PREFS };
    }
  }

  function savePreferences() {
    try {
      GM_setValue(STORAGE_KEY, { tabPosition: state.prefs.tabPosition });
    } catch (error) {
      console.warn('[Torn Chat Dock] Could not save preferences.', error);
    }
  }

  function injectStyles() {
    if (document.getElementById(IDS.style)) return;

    const style = document.createElement('style');
    style.id = IDS.style;
    style.textContent = `
      :root {
        --tcd-left: calc(100vw - 380px);
        --tcd-stage-top: 56px;
        --tcd-stage-bottom: 8px;
        --tcd-bg: var(--chat-box-bg, #17191c);
        --tcd-panel: var(--chat-box-header-bg, #25282d);
        --tcd-panel-2: rgba(255, 255, 255, .065);
        --tcd-border: rgba(127, 127, 127, .32);
        --tcd-text: var(--default-color, #e9ebee);
        --tcd-muted: var(--chat-box-label-info, #a8adb5);
        --tcd-accent: #2ca36c;
      }

      #${IDS.dock} {
        position: fixed;
        inset: 0 0 0 var(--tcd-left);
        z-index: 2147481000;
        display: flex;
        flex-direction: column;
        min-width: ${MIN_DOCK_WIDTH}px;
        color: var(--tcd-text);
        background: var(--tcd-bg);
        border-left: 1px solid var(--tcd-border);
        box-shadow: -8px 0 24px rgba(0, 0, 0, .2);
        font: 13px/1.35 Arial, sans-serif;
        isolation: isolate;
      }

      #${IDS.dock}[data-tab-position="bottom"] { flex-direction: column-reverse; }

      .tcd-tab-bar {
        position: relative;
        z-index: 3;
        display: flex;
        flex: 0 0 48px;
        align-items: stretch;
        gap: 4px;
        min-width: 0;
        padding: 5px 6px;
        background: var(--tcd-panel);
        border-bottom: 1px solid var(--tcd-border);
        box-sizing: border-box;
      }

      #${IDS.dock}[data-tab-position="bottom"] .tcd-tab-bar {
        border-top: 1px solid var(--tcd-border);
        border-bottom: 0;
      }

      #${IDS.tabList} {
        display: flex;
        flex: 1 1 auto;
        align-items: stretch;
        gap: 4px;
        min-width: 0;
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: thin;
      }

      .tcd-tab,
      .tcd-icon-button,
      .tcd-choice {
        border: 1px solid transparent;
        color: inherit;
        background: transparent;
        font: inherit;
        cursor: pointer;
      }

      .tcd-tab {
        position: relative;
        display: inline-flex;
        flex: 0 1 auto;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-width: 68px;
        max-width: 145px;
        padding: 0 11px;
        overflow: hidden;
        border-radius: 7px;
        color: var(--tcd-muted);
        white-space: nowrap;
        text-overflow: ellipsis;
      }

      .tcd-tab:hover { color: var(--tcd-text); background: var(--tcd-panel-2); }
      .tcd-tab[aria-selected="true"] {
        color: #fff;
        background: linear-gradient(180deg, #2fae75, #248b5e);
        border-color: rgba(255, 255, 255, .16);
        box-shadow: 0 1px 4px rgba(0, 0, 0, .24);
      }

      .tcd-tab-label {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .tcd-badge {
        display: inline-grid;
        place-items: center;
        min-width: 16px;
        height: 16px;
        padding: 0 4px;
        border-radius: 999px;
        color: #fff;
        background: #d84b4b;
        font-size: 10px;
        font-weight: 700;
        box-sizing: border-box;
      }

      .tcd-icon-button {
        display: inline-grid;
        flex: 0 0 36px;
        place-items: center;
        width: 36px;
        border-radius: 7px;
        color: var(--tcd-muted);
        font-size: 18px;
      }

      .tcd-icon-button:hover,
      .tcd-icon-button[aria-expanded="true"] {
        color: var(--tcd-text);
        background: var(--tcd-panel-2);
        border-color: var(--tcd-border);
      }

      .tcd-stage {
        position: relative;
        flex: 1 1 auto;
        min-height: 0;
        background:
          radial-gradient(circle at 70% 20%, rgba(46, 163, 108, .07), transparent 36%),
          var(--tcd-bg);
      }

      .tcd-empty {
        position: absolute;
        inset: 0;
        display: grid;
        place-content: center;
        gap: 8px;
        padding: 28px;
        color: var(--tcd-muted);
        text-align: center;
        pointer-events: none;
      }

      .tcd-empty strong { color: var(--tcd-text); font-size: 15px; }
      #${IDS.dock}.tcd-has-active .tcd-empty { display: none; }

      #${IDS.settings} {
        position: absolute;
        z-index: 5;
        top: 56px;
        right: 8px;
        width: min(300px, calc(100% - 16px));
        padding: 14px;
        border: 1px solid var(--tcd-border);
        border-radius: 10px;
        color: var(--tcd-text);
        background: var(--tcd-panel);
        box-shadow: 0 12px 32px rgba(0, 0, 0, .42);
        box-sizing: border-box;
      }

      #${IDS.dock}[data-tab-position="bottom"] #${IDS.settings} {
        top: auto;
        bottom: 56px;
      }

      #${IDS.settings}[hidden] { display: none; }
      #${IDS.settings} h2 { margin: 0 0 4px; font-size: 15px; }
      #${IDS.settings} p { margin: 0 0 12px; color: var(--tcd-muted); }

      .tcd-choice-group {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }

      .tcd-choice {
        padding: 9px 12px;
        border-color: var(--tcd-border);
        border-radius: 7px;
        background: rgba(0, 0, 0, .12);
      }

      .tcd-choice:hover { background: var(--tcd-panel-2); }
      .tcd-choice[aria-pressed="true"] {
        color: #fff;
        background: var(--tcd-accent);
        border-color: transparent;
      }

      #${IDS.status} {
        position: absolute;
        z-index: 6;
        right: 10px;
        bottom: 60px;
        max-width: calc(100% - 20px);
        padding: 8px 11px;
        border-radius: 7px;
        color: #fff;
        background: rgba(20, 22, 25, .94);
        box-shadow: 0 5px 18px rgba(0, 0, 0, .35);
        opacity: 0;
        transform: translateY(5px);
        transition: opacity .16s ease, transform .16s ease;
        pointer-events: none;
      }

      #${IDS.dock}[data-tab-position="bottom"] #${IDS.status} { top: 60px; bottom: auto; }
      #${IDS.status}.tcd-show { opacity: 1; transform: translateY(0); }

      html.tcd-desktop #chatRoot {
        position: relative !important;
        z-index: 2147481001 !important;
        pointer-events: none !important;
      }

      html.tcd-desktop #chatRoot [id*="chat_panel_button:"] {
        visibility: hidden !important;
        pointer-events: none !important;
      }

      html.tcd-desktop #chatRoot .tcd-chat-item {
        position: fixed !important;
        inset: var(--tcd-stage-top) ${EDGE_GAP}px var(--tcd-stage-bottom) calc(var(--tcd-left) + ${EDGE_GAP}px) !important;
        width: auto !important;
        height: auto !important;
        max-width: none !important;
        max-height: none !important;
        margin: 0 !important;
        transform: none !important;
        transition: none !important;
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }

      html.tcd-desktop #chatRoot .tcd-chat-item.tcd-active {
        opacity: 1 !important;
        visibility: visible !important;
        pointer-events: auto !important;
      }

      html.tcd-settings-open #chatRoot .tcd-chat-item.tcd-active {
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }

      html.tcd-desktop #chatRoot .tcd-chat-item > *,
      html.tcd-desktop #chatRoot .tcd-chat-item [class*="root___Ex8tg"],
      html.tcd-desktop #chatRoot .tcd-chat-item [class*="root___IOJWq"] {
        width: 100% !important;
        height: 100% !important;
        max-width: none !important;
        max-height: none !important;
        box-sizing: border-box !important;
      }

      html.tcd-desktop #chatRoot .tcd-chat-item [class*="root___Ex8tg"],
      html.tcd-desktop #chatRoot .tcd-chat-item [class*="root___IOJWq"] {
        display: flex !important;
        flex-direction: column !important;
      }

      html.tcd-desktop #chatRoot .tcd-chat-item [class*="content___"] {
        flex: 1 1 auto !important;
        min-height: 0 !important;
        max-height: none !important;
      }

      html.tcd-desktop #chatRoot .tcd-chat-item [class*="scrollWrapper___"],
      html.tcd-desktop #chatRoot .tcd-chat-item [class*="viewport___"] {
        max-height: none !important;
      }

      @media (max-width: ${MIN_DESKTOP_WIDTH - 1}px) {
        #${IDS.dock} { display: none !important; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function buildDock() {
    if (state.dock && document.body.contains(state.dock)) return;

    const dock = document.createElement('aside');
    dock.id = IDS.dock;
    dock.setAttribute('aria-label', 'Torn chat dock');
    dock.innerHTML = `
      <div class="tcd-tab-bar">
        <div id="${IDS.tabList}" role="tablist" aria-label="Chats"></div>
        <button class="tcd-icon-button" type="button" data-tcd-settings aria-label="Chat dock settings" aria-expanded="false" title="Chat dock settings">&#9881;</button>
      </div>
      <div class="tcd-stage" aria-live="polite">
        <div class="tcd-empty"><strong>Your chats live here</strong><span>Choose a tab to open a conversation.</span></div>
      </div>
      <section id="${IDS.settings}" aria-label="Chat dock settings" hidden>
        <h2>Chat dock settings</h2>
        <p>Place the conversation tabs at the top or bottom of the dock.</p>
        <div class="tcd-choice-group" role="group" aria-label="Tab position">
          <button class="tcd-choice" type="button" data-position="top">Tabs at top</button>
          <button class="tcd-choice" type="button" data-position="bottom">Tabs at bottom</button>
        </div>
      </section>
      <div id="${IDS.status}" role="status" aria-live="polite"></div>
    `;

    document.body.appendChild(dock);
    state.dock = dock;
    state.tabList = dock.querySelector(`#${IDS.tabList}`);
    state.settings = dock.querySelector(`#${IDS.settings}`);
    state.status = dock.querySelector(`#${IDS.status}`);

    dock.querySelector('[data-tcd-settings]').addEventListener('click', toggleSettings);
    dock.querySelectorAll('[data-position]').forEach((button) => {
      button.addEventListener('click', () => setTabPosition(button.dataset.position));
    });

    applyPreferences();
  }

  function applyPreferences() {
    if (!state.dock) return;
    const position = state.prefs.tabPosition === 'bottom' ? 'bottom' : 'top';
    state.dock.dataset.tabPosition = position;
    state.dock.querySelectorAll('[data-position]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.position === position));
    });
    updateGeometry();
  }

  function setTabPosition(position) {
    if (position !== 'top' && position !== 'bottom') return;
    state.prefs.tabPosition = position;
    savePreferences();
    applyPreferences();
    showStatus(`Tabs moved to the ${position}.`);
  }

  function toggleSettings() {
    if (!state.settings) return;
    const willOpen = state.settings.hidden;
    state.settings.hidden = !willOpen;
    state.dock.querySelector('[data-tcd-settings]').setAttribute('aria-expanded', String(willOpen));
    document.documentElement.classList.toggle('tcd-settings-open', willOpen);
  }

  function closeSettings() {
    if (!state.settings || state.settings.hidden) return;
    state.settings.hidden = true;
    state.dock.querySelector('[data-tcd-settings]').setAttribute('aria-expanded', 'false');
    document.documentElement.classList.remove('tcd-settings-open');
  }

  function showStatus(message) {
    if (!state.status) return;
    clearTimeout(state.statusTimer);
    state.status.textContent = message;
    state.status.classList.add('tcd-show');
    state.statusTimer = window.setTimeout(() => state.status?.classList.remove('tcd-show'), 1800);
  }

  function findContentElement() {
    const candidates = [
      document.querySelector('#mainContainer > .content-wrapper'),
      document.querySelector('#mainContainer .content-wrapper'),
      document.querySelector('.content-wrapper[role="main"]'),
      document.querySelector('.content-wrapper'),
      document.getElementById('mainContainer'),
    ].filter(Boolean);

    return candidates.find((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width >= 480 && rect.height > 0;
    }) || null;
  }

  function updateGeometry() {
    cancelAnimationFrame(state.geometryFrame);
    state.geometryFrame = requestAnimationFrame(() => {
      if (!state.dock) return;

      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const desktopLayout = viewportWidth >= MIN_DESKTOP_WIDTH;
      const layoutChanged = desktopLayout !== state.desktopLayout;
      state.desktopLayout = desktopLayout;
      document.documentElement.classList.toggle('tcd-desktop', desktopLayout);

      if (!desktopLayout) {
        clearItemClasses();
        return;
      }

      if (layoutChanged) scheduleScan(0);

      const content = findContentElement();
      if (content !== state.contentElement) observeContentSize(content);

      let left = viewportWidth - 380;
      if (content) {
        const rect = content.getBoundingClientRect();
        if (Number.isFinite(rect.right) && rect.right > 0 && rect.right < viewportWidth) {
          left = Math.round(rect.right);
        }
      }

      left = Math.max(0, Math.min(left, viewportWidth - MIN_DOCK_WIDTH));
      document.documentElement.style.setProperty('--tcd-left', `${left}px`);

      const tabsAtTop = state.prefs.tabPosition === 'top';
      document.documentElement.style.setProperty('--tcd-stage-top', tabsAtTop ? '56px' : `${EDGE_GAP}px`);
      document.documentElement.style.setProperty('--tcd-stage-bottom', tabsAtTop ? `${EDGE_GAP}px` : '56px');
      applyActiveItem();
    });
  }

  function observeContentSize(content) {
    state.contentResizeObserver?.disconnect();
    state.contentElement = content;
    if (!content || typeof ResizeObserver === 'undefined') return;
    state.contentResizeObserver = new ResizeObserver(updateGeometry);
    state.contentResizeObserver.observe(content);
  }

  function normalise(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[_-]+/g, ' ')
      .replace(/\b(public|private|chat|panel|button)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function cleanLabel(value) {
    return String(value || '')
      .replace(/\s+/g, ' ')
      .replace(/^open\s+/i, '')
      .replace(/\s+chat$/i, '')
      .replace(/\s+\d+$/, '')
      .trim();
  }

  function getTabs() {
    if (!state.chatRoot) return [];
    const seen = new Set();
    const result = [];

    state.chatRoot.querySelectorAll('[id*="chat_panel_button:"]').forEach((button) => {
      const rawId = button.id || '';
      const colon = rawId.indexOf(':');
      const key = colon >= 0 ? rawId.slice(colon + 1).trim() : rawId.trim();
      if (!key || seen.has(key)) return;
      seen.add(key);

      const titleNode = button.querySelector('[class*="title___"], [title]');
      const rawLabel = button.getAttribute('aria-label')
        || button.getAttribute('title')
        || titleNode?.getAttribute('title')
        || titleNode?.textContent
        || button.textContent;
      const knownKey = normalise(key).split(' ')[0];
      const label = cleanLabel(rawLabel) || KNOWN_LABELS[knownKey] || `Chat ${key}`;
      const unreadNode = button.querySelector('[class*="counter___"], [class*="badge___"], [data-count]');
      const unreadMatch = String(unreadNode?.dataset.count || unreadNode?.textContent || '').match(/\d+/);
      const unread = unreadMatch ? Number(unreadMatch[0]) : 0;

      result.push({ key, label, unread, sourceButton: button });
    });

    return result;
  }

  function isUtilityBox(box) {
    if (!box) return true;
    const id = String(box.id || '').toLowerCase();
    if (UTILITY_PANEL_IDS.has(id)) return true;
    return Array.from(UTILITY_PANEL_IDS).some((utilityId) => box.querySelector(`#${utilityId}`));
  }

  function getChatItems() {
    if (!state.chatRoot) return [];
    const boxes = new Set();
    const selectors = [
      '[class*="root___Ex8tg"][id]',
      '[class*="root___IOJWq"][id]',
      '[id^="public_"]',
      '[id^="private-"]',
      '[id^="faction-"]',
      '[id^="company-"]',
    ].join(',');

    state.chatRoot.querySelectorAll(selectors).forEach((box) => {
      if (!isUtilityBox(box)) boxes.add(box);
    });

    const items = [];
    const seenItems = new Set();
    boxes.forEach((box) => {
      const item = box.closest('[class*="item___"]') || box.parentElement;
      if (!item || item === state.chatRoot || seenItems.has(item)) return;
      seenItems.add(item);

      const titleNode = item.querySelector('[class*="title___"], button[class*="header___"] [title]');
      const rawTitle = titleNode?.getAttribute('title') || titleNode?.textContent || '';
      const title = cleanLabel(rawTitle);
      const expanded = isExpandedChat(box);
      items.push({ item, box, id: String(box.id || ''), title, expanded });
    });

    return items;
  }

  function isExpandedChat(box) {
    if (!box || !box.isConnected) return false;
    if (box.className && /visible/i.test(String(box.className))) return true;
    return Boolean(box.querySelector('textarea, [class*="scrollWrapper___"], [class*="viewport___"]'));
  }

  function matchScore(tab, chat) {
    const key = normalise(tab.key);
    const label = normalise(tab.label);
    const id = normalise(chat.id);
    const title = normalise(chat.title);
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

    tabs.forEach((tab) => {
      let best = null;
      let bestScore = 0;
      chats.forEach((chat) => {
        if (claimed.has(chat.item)) return;
        const score = matchScore(tab, chat);
        if (score > bestScore) {
          best = chat;
          bestScore = score;
        }
      });
      if (best) {
        assignments.set(tab.key, best);
        claimed.add(best.item);
      }
    });

    return assignments;
  }

  function scanChats() {
    state.scanTimer = 0;
    const root = document.getElementById('chatRoot');
    if (!root) {
      attachChatRoot(null);
      return;
    }
    if (root !== state.chatRoot) attachChatRoot(root);

    const tabs = getTabs();
    const chats = getChatItems();
    const assignments = assignItems(tabs, chats);

    if (state.desktopLayout) {
      chats.forEach((chat) => chat.item.classList.add('tcd-chat-item'));
    }

    let externallyOpenedKey = null;
    assignments.forEach((chat, key) => {
      const wasExpanded = state.previousExpanded.get(chat.box);
      if (chat.expanded && wasExpanded === false && state.internalOpenKey !== key) externallyOpenedKey = key;
      state.previousExpanded.set(chat.box, chat.expanded);
    });

    if (externallyOpenedKey) state.selectedKey = externallyOpenedKey;
    if (state.selectedKey && !tabs.some((tab) => tab.key === state.selectedKey)) state.selectedKey = null;
    if (!state.selectedKey) {
      const expanded = tabs.find((tab) => assignments.get(tab.key)?.expanded);
      if (expanded) state.selectedKey = expanded.key;
    }

    state.tabs = tabs;
    state.assignments = assignments;
    renderTabs();
    applyActiveItem();
    state.internalOpenKey = null;
  }

  function renderTabs() {
    if (!state.tabList) return;
    const signature = state.tabs
      .map((tab) => `${tab.key}|${tab.label}|${tab.unread}|${tab.key === state.selectedKey ? 1 : 0}`)
      .join('::');
    if (signature === state.renderSignature) return;
    state.renderSignature = signature;

    const fragment = document.createDocumentFragment();
    state.tabs.forEach((tab) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tcd-tab';
      button.dataset.chatKey = tab.key;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tab.key === state.selectedKey));
      button.title = tab.label;

      const label = document.createElement('span');
      label.className = 'tcd-tab-label';
      label.textContent = tab.label;
      button.appendChild(label);

      if (tab.unread > 0) {
        const badge = document.createElement('span');
        badge.className = 'tcd-badge';
        badge.textContent = tab.unread > 99 ? '99+' : String(tab.unread);
        badge.setAttribute('aria-label', `${tab.unread} unread`);
        button.appendChild(badge);
      }

      button.addEventListener('click', () => selectTab(tab.key));
      fragment.appendChild(button);
    });

    state.tabList.replaceChildren(fragment);
  }

  function selectTab(key) {
    const tab = state.tabs.find((candidate) => candidate.key === key);
    if (!tab) return;

    closeSettings();
    state.selectedKey = key;
    state.internalOpenKey = key;
    state.renderSignature = '';
    renderTabs();
    applyActiveItem();

    const assigned = state.assignments.get(key);
    if (!assigned || !assigned.expanded) {
      tab.sourceButton.click();
      scheduleScan(30);
      window.setTimeout(() => scheduleScan(0), 180);
    }
  }

  function applyActiveItem() {
    const allItems = state.chatRoot?.querySelectorAll('.tcd-chat-item') || [];
    allItems.forEach((item) => item.classList.remove('tcd-active'));
    const active = state.assignments.get(state.selectedKey);
    state.dock?.classList.toggle('tcd-has-active', Boolean(active));
    if (!state.desktopLayout || !active) return;
    active?.item.classList.add('tcd-active');
  }

  function clearItemClasses() {
    state.chatRoot?.querySelectorAll('.tcd-chat-item').forEach((item) => {
      item.classList.remove('tcd-chat-item', 'tcd-active');
    });
  }

  function scheduleScan(delay = 80) {
    clearTimeout(state.scanTimer);
    state.scanTimer = window.setTimeout(scanChats, delay);
  }

  function attachChatRoot(root) {
    if (root === state.chatRoot && state.chatObserver) return;
    state.chatObserver?.disconnect();
    clearItemClasses();
    state.chatRoot = root;
    if (!root) return;

    state.chatObserver = new MutationObserver(() => scheduleScan());
    state.chatObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'aria-label', 'aria-expanded', 'data-count'],
    });
  }

  function handleDocumentClick(event) {
    if (!state.settings || state.settings.hidden) return;
    if (state.settings.contains(event.target) || event.target.closest?.('[data-tcd-settings]')) return;
    closeSettings();
  }

  function init() {
    if (!document.body) {
      window.setTimeout(init, 50);
      return;
    }

    injectStyles();
    buildDock();
    attachChatRoot(document.getElementById('chatRoot'));
    updateGeometry();
    scheduleScan(0);

    state.documentObserver = new MutationObserver(() => {
      if (!state.dock?.isConnected) buildDock();
      if (document.getElementById('chatRoot') !== state.chatRoot) scheduleScan(0);
      if (findContentElement() !== state.contentElement) updateGeometry();
    });
    state.documentObserver.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('resize', updateGeometry, { passive: true });
    window.addEventListener('hashchange', () => {
      scheduleScan();
      window.setTimeout(updateGeometry, 100);
    });
    document.addEventListener('click', handleDocumentClick, true);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeSettings();
    });
  }

  init();
})();
