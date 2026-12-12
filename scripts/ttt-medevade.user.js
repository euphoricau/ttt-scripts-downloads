// ==UserScript==
// @name         TTT - MedEvade
// @namespace    https://torn.euphoric.live/
// @version      0.1.6
// @description  Guides hospital recovery and travel using Torn's visible controls.
// @author       EuphoricAU
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/ttt-medevade.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/ttt-medevade.user.js
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  if (window.top !== window.self || document.getElementById('ttt-medevade')) return;

  const pages = {
    inventory: '/item.php',
    armoury: '/factions.php?step=your#/tab=armoury',
    hospital: '/hospitalview.php',
    travel: '/travelagency.php',
  };
  const recoverySources = { inventory: 'Items', armoury: 'Faction Armoury' };
  // Every item that heals you and cuts hospital time. Blood bags are listed by type, as Torn names them.
  // Irradiated and empty blood bags are left out: they don't heal.
  const bloodTypes = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const bloodBags = bloodTypes.map((type) => 'Blood Bag : ' + type);
  const medicines = ['Choose in Torn', 'Small First Aid Kit', 'First Aid Kit', 'Morphine', ...bloodBags];
  const destinations = {
    Mexico: ['Ciudad Juarez'], 'Cayman Islands': ['Caymans', 'George Town'], Canada: ['Toronto'],
    Hawaii: ['Honolulu'], 'United Kingdom': ['UK', 'London'], Argentina: ['Buenos Aires'],
    Switzerland: ['Zurich'], Japan: ['Tokyo'], China: ['Beijing'],
    'United Arab Emirates': ['UAE', 'Dubai'], 'South Africa': ['Johannesburg'],
  };
  const fares = {
    'Use Torn selection': [], Standard: ['Standard Class', 'Standard Flight'], Airstrip: ['Private Airstrip'],
    'Private jet': ['Private', 'WLT'], 'Business Class': ['Business'],
  };
  const defaults = {
    source: 'inventory', medicine: 'Morphine', destination: 'Mexico', fare: 'Use Torn selection',
    weapons: false, armour: false,
  };
  const settingsKey = 'ttt.medevade.settings.v1';
  const attemptKey = 'ttt.medevade.attempt.v1';
  const attemptLifetime = 15 * 60_000;
  const store = new Map();
  const controlSelector = 'button, [role="button"], [role="tab"], [role="option"], input[type="button"], input[type="submit"], a[class*="btn"]';

  const host = element('div');
  host.id = 'ttt-medevade';
  host.hidden = true;
  const shadow = host.attachShadow({ mode: 'open' });
  const styles = element('style');
  styles.textContent = `
    :host { all: initial; position: fixed; z-index: 2147483000; top: 68%;
      right: max(8px, env(safe-area-inset-right)); font: 14px/1.4 system-ui, sans-serif; color: var(--text);
      /* Clause: the original MedEvade colours, and the default. */
      --text: #f4f7fb; --dock-line: #78414b; --dock-bg: #24161d; --dock-open-bg: #3a202a; --dock-open-line: #f47880;
      --line: #35404f; --panel: #111720; --heading: #f4f7fb; --muted: #adb8c6; --status: #b9deff; --link: #b9deff;
      --label: #d9e1eb; --field-line: #394655; --field-bg: #0b0f16; --accent: #f47880; --action-bg: #1b2632;
      --action-text: #e6ecf5; --action-hover: #283746; --primary: #ff939a; --primary-hover: #ffadb3; --on-primary: #211016;
      --focus: #80c8ff; --shadow: #000b; }
    :host([data-theme="ttt"]) {
      --text: #f3ecfd; --dock-line: #4a4b6e; --dock-bg: #101118; --dock-open-bg: #25263a; --dock-open-line: #941cf1;
      --line: #2f3047; --panel: #101118; --heading: #f3ecfd; --muted: #bdb1d1; --status: #dbc2f7; --link: #dbc2f7;
      --label: #e4d9f5; --field-line: #4a4b6e; --field-bg: #191a26; --accent: #941cf1; --action-bg: #25263a;
      --action-text: #f3ecfd; --action-hover: #30324a; --primary: #941cf1; --primary-hover: #a63ff5; --on-primary: #fff;
      --focus: #dbc2f7; --shadow: #000c; }
    :host([data-theme="light"]) {
      --text: #16131f; --dock-line: #5a0fa0; --dock-bg: #5a0fa0; --dock-open-bg: #7b14c9; --dock-open-line: #16131f;
      --line: #d9d0e8; --panel: #ffffff; --heading: #16131f; --muted: #514963; --status: #5a0fa0; --link: #5a0fa0;
      --label: #2a2438; --field-line: #a89cc0; --field-bg: #f5f2fa; --accent: #7b14c9; --action-bg: #f5f2fa;
      --action-text: #16131f; --action-hover: #ebe5f5; --primary: #7b14c9; --primary-hover: #6610aa; --on-primary: #fff;
      --focus: #7b14c9; --shadow: #16131f55; }
    :host([hidden]), [hidden] { display: none !important; }
    *, *::before, *::after { box-sizing: border-box; }
    button, a, select, input { font: inherit; }
    button, a { cursor: pointer; }
    :focus-visible { outline: 2px solid var(--focus); outline-offset: 3px; }
    .dock { width: 46px; height: 46px; display: grid; place-items: center; padding: 0;
      border: 1px solid var(--dock-line); border-radius: 12px; background: var(--dock-bg); box-shadow: 0 8px 24px #0008; }
    .dock[aria-expanded="true"] { background: var(--dock-open-bg); border-color: var(--dock-open-line); }
    .mark { position: relative; width: 25px; height: 25px; background: #ffe4e5;
      clip-path: polygon(34% 0,66% 0,66% 34%,100% 34%,100% 66%,66% 66%,66% 100%,34% 100%,34% 66%,0 66%,0 34%,34% 34%); }
    .mark::after { content: ''; position: absolute; inset: 4px; background: #982d40; transform: rotate(32deg);
      clip-path: polygon(49% 0,58% 13%,58% 39%,100% 62%,100% 74%,58% 62%,58% 81%,76% 91%,76% 100%,50% 93%,24% 100%,24% 91%,42% 81%,42% 62%,0 74%,0 62%,42% 39%,42% 13%); }
    .panel { position: absolute; width: min(340px, calc(100vw - 20px)); right: 0; bottom: 54px;
      max-height: min(calc(68vh - 64px), 525px); max-height: min(calc(68dvh - 64px), 525px);
      overflow: auto; overscroll-behavior: contain;
      border: 1px solid var(--line); border-radius: 14px; background: var(--panel); padding: 13px; box-shadow: 0 14px 45px var(--shadow); }
    .header { display: flex; align-items: start; justify-content: space-between; gap: 8px; margin-bottom: 9px; }
    .heading { display: grid; justify-items: start; gap: 8px; }
    .lockup { display: inline-grid; justify-items: center; gap: 5px; padding: 7px 9px 6px; border-radius: 8px; background: #101118; color: #dbc2f7; }
    .lockup svg { width: 54px; height: auto; display: block; }
    .lockup span { font: 800 9px/1 system-ui, sans-serif; letter-spacing: .22em; margin-right: -.22em; white-space: nowrap; }
    h2 { margin: 0; color: var(--heading); line-height: 1.2; font-size: 20px; }
    p { margin: 0 0 8px; }
    .meta { color: var(--muted); font-size: 12px; }
    .status { min-height: 19px; margin: 6px 0 0; color: var(--status); font-size: 12px; }
    .status:empty { display: none; }
    .donation { margin: 10px 0 0; padding-top: 7px; border-top: 1px solid var(--line); }
    .donation a { color: var(--link); }
    .theme { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; color: var(--muted); font-size: 12px; font-weight: 650; }
    .theme select { width: auto; min-height: 32px; }
    .fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 7px; margin: 8px 0; }
    label { display: grid; gap: 3px; color: var(--label); font-weight: 650; font-size: 12px; }
    select { width: 100%; min-height: 38px; padding: 5px 7px; border: 1px solid var(--field-line);
      border-radius: 8px; background: var(--field-bg); color: var(--text); }
    .checks { display: flex; flex-wrap: wrap; gap: 2px 12px; margin: 7px 0; }
    .check { display: inline-flex; align-items: center; min-height: 28px; gap: 5px; }
    .check input { accent-color: var(--accent); }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .action { display: inline-flex; align-items: center; justify-content: center; min-height: 38px; padding: 6px 9px;
      border: 1px solid var(--field-line); border-radius: 8px; background: var(--action-bg); color: var(--action-text);
      text-decoration: none; font-weight: 700; font-size: 12px; text-align: center; }
    .action:hover { background: var(--action-hover); }
    .primary { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
    .primary:hover { background: var(--primary-hover); }
    .close { min-width: 32px; min-height: 32px; padding: 0; font-size: 19px; }
  `;
  const nativeStyle = element('style');
  nativeStyle.textContent = `
    [data-ttt-medevade-hint] { outline: 2px solid #72c6ff !important; outline-offset: 2px !important; }
    [data-ttt-medevade-hint="travel"] { min-height: 44px !important; padding-inline: 18px !important;
      font-weight: 800 !important; outline: 3px solid #53dba0 !important; }
  `;
  const dock = element('button', '', 'dock');
  dock.type = 'button';
  dock.title = 'TTT - MedEvade';
  dock.setAttribute('aria-label', 'TTT - MedEvade');
  dock.setAttribute('aria-expanded', 'false');
  dock.setAttribute('aria-controls', 'medevade-panel');
  const mark = element('span', '', 'mark');
  mark.setAttribute('aria-hidden', 'true');
  dock.append(mark);

  const panel = element('section', '', 'panel');
  panel.id = 'medevade-panel';
  panel.hidden = true;
  const header = element('div', '', 'header');
  const heading = element('div', '', 'heading');
  const title = element('h2', 'MedEvade');
  title.id = 'medevade-title';
  panel.setAttribute('aria-labelledby', title.id);
  // TTT symbol (README-branding.md) with the script name in capitals beneath it.
  const lockup = element('span', '', 'lockup');
  lockup.setAttribute('role', 'img');
  lockup.setAttribute('aria-label', 'TTT MedEvade');
  lockup.innerHTML = '<svg viewBox="0 0 1080 550" aria-hidden="true" focusable="false"><path fill="#DBC2F7" d="M0 0H446V142H296V549H149V142H0ZM635 0H1080V142H931V549H784V142H635Z"/><path fill="#941CF1" fill-rule="evenodd" d="M448 0H633V398H782V549H299V398H448ZM467 19V417H318V530H763V417H614V19Z"/></svg>';
  const lockupWord = element('span', 'TTT MEDEVADE');
  lockupWord.setAttribute('aria-hidden', 'true');
  lockup.append(lockupWord);
  heading.append(lockup, title);
  const close = button('×', () => setOpen(false, true), 'close');
  close.setAttribute('aria-label', 'Close MedEvade');
  header.append(heading, close);
  const panelBody = element('div');
  const feedback = element('p', '', 'status');
  feedback.setAttribute('role', 'status');
  const donation = element('p', '', 'meta donation');
  const donationProfile = element('a', 'EuphoricAU [4527535]');
  donationProfile.href = 'https://www.torn.com/profiles.php?XID=4527535';
  donationProfile.target = '_blank';
  donationProfile.rel = 'noopener noreferrer';
  donation.append('Support MedEvade with a Xanax gift to ', donationProfile, '.');
  // Theme: Clause (the original look) unless the player picked another one.
  const themeKey = 'ttt.medevade.theme.v1';
  const themes = { clause: 'Clause (default)', ttt: 'TTT', light: 'Light' };
  const themeRow = element('label', '', 'theme');
  const themeSelect = element('select');
  for (const [value, label] of Object.entries(themes)) themeSelect.append(new Option(label, value));
  const savedTheme = read(themeKey);
  themeSelect.value = Object.hasOwn(themes, savedTheme) ? savedTheme : 'clause';
  host.dataset.theme = themeSelect.value;
  themeSelect.addEventListener('change', () => {
    host.dataset.theme = themeSelect.value;
    write(themeKey, themeSelect.value);
  });
  themeRow.append('Theme', themeSelect);
  panel.append(header, panelBody, feedback, themeRow, donation);
  shadow.append(styles, dock, panel);
  document.head.append(nativeStyle);
  document.body.append(host);

  let activePdaTab = null;
  let pendingScan = 0;
  let panelKey = '';
  let autoOpened = '';
  let editing = false;
  let hintedPage = '';
  let manualHint = null;
  let marked = new Map();
  const observer = new MutationObserver(scheduleScan);

  function element(tag, text = '', className = '') {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, action, variant = '') {
    const node = element('button', label, `action ${variant}`.trim());
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function link(label, href, newTab = false, primary = false) {
    const node = element('a', label, primary ? 'action primary' : 'action');
    node.href = href;
    if (newTab) {
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
    }
    return node;
  }

  function read(key) {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? store.get(key) ?? null : JSON.parse(saved);
    }
    catch { return store.get(key) ?? null; }
  }

  function write(key, value) {
    store.set(key, value);
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Keep the current tab usable. */ }
  }

  function settingsFrom(value) {
    return {
      source: Object.hasOwn(recoverySources, value?.source) ? value.source : defaults.source,
      medicine: medicines.includes(value?.medicine) ? value.medicine : defaults.medicine,
      destination: Object.hasOwn(destinations, value?.destination) ? value.destination : defaults.destination,
      fare: Object.hasOwn(fares, value?.fare) ? value.fare : defaults.fare,
      weapons: value?.weapons === true,
      armour: value?.armour === true,
    };
  }

  function currentAttempt() {
    const saved = read(attemptKey);
    if (!Number.isFinite(saved?.startedAt) || Date.now() - saved.startedAt >= attemptLifetime) return null;
    return { startedAt: saved.startedAt, settings: settingsFrom(saved.settings) };
  }

  function currentPage() {
    if (location.pathname === pages.travel) return 'travel';
    if (location.pathname === pages.inventory) return 'inventory';
    if (location.pathname === '/factions.php' && /(?:^#\/?|[&?])tab=armoury(?:&|$)/i.test(location.hash)) return 'armoury';
    if (location.pathname === pages.hospital) return 'hospital';
    return 'other';
  }

  function activeView() {
    return !document.hidden && (activePdaTab ?? document.hasFocus());
  }

  function visible(node) {
    return Boolean(node?.getClientRects().length && getComputedStyle(node).visibility === 'visible');
  }

  function inHospital() {
    if (document.body.dataset.layout === 'hospital') return true;
    const banner = document.querySelector('#topHeaderBanner[data-hospital]');
    if (visible(banner) && Number(banner.dataset.hospital) > Date.now() / 1000) return true;
    const sidebars = document.querySelectorAll('#sidebarroot, #sidebar, #sidebarroot-mobile');
    return Array.from(sidebars).some((sidebar) => Array.from(sidebar.querySelectorAll(
      '#icon15, [data-icon="hospital"], [data-testid="hospital-icon"]'
    )).some(visible));
  }

  function normalize(text) {
    // Spell out blood-type signs first, so "Blood Bag : A+" and "Blood Bag : A-" stay different.
    return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/\b(ab|a|b|o)\s*\+/g, '$1 positive').replace(/\b(ab|a|b|o)\s*[-\u2212](?![a-z0-9])/g, '$1 negative')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function content() {
    return document.querySelector('main') ?? document.querySelector('#mainContainer') ?? document.body;
  }

  function labeledNode(root, selector, labels, accept = visible) {
    const allowed = new Set(labels.map(normalize));
    return Array.from(root.querySelectorAll(selector)).find((node) => accept(node) && [
      node.textContent, node.value, node.getAttribute('title'), node.getAttribute('aria-label'),
      node.getAttribute('alt'), node.getAttribute('data-item-name'), node.getAttribute('data-country'),
    ].some((label) => allowed.has(normalize(label))));
  }

  function findControl(labels, root = content()) {
    return labeledNode(root, controlSelector, labels);
  }

  function findMedicine(name) {
    const root = content();
    const direct = findControl([name, `Use ${name}`], root);
    if (direct) return direct;
    const label = labeledNode(root, '[data-item-name], img[alt], [title], [class*="name"], strong, h3, h4', [name]);
    const row = label?.closest('li, tr, [data-item-id], [class*="itemRow"], [class*="item-row"]');
    return row ? findControl(['Use'], row) ?? row : label;
  }

  function findDestination(destination) {
    const labels = [destination, ...destinations[destination]];
    return labeledNode(content(), `${controlSelector}, img[alt], [data-country], [title], [aria-label], [class*="destination"]`, labels);
  }

  function highlight(next) {
    for (const node of marked.keys()) {
      if (!next.has(node)) node.removeAttribute('data-ttt-medevade-hint');
    }
    for (const [node, kind] of next) {
      if (node.getAttribute('data-ttt-medevade-hint') !== kind) node.setAttribute('data-ttt-medevade-hint', kind);
    }
    marked = next;
  }

  function showNative(target, missing) {
    if (!target) {
      feedback.textContent = missing;
      return;
    }
    setOpen(false);
    manualHint = target;
    const next = new Map(marked);
    if (!next.has(target)) next.set(target, 'guide');
    highlight(next);
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    if (target.matches(controlSelector)) target.focus({ preventScroll: true });
  }

  function enabledTravelControl() {
    return labeledNode(content(), controlSelector, ['Travel', 'Depart', 'Confirm travel'],
      (node) => visible(node) && !node.matches(':disabled, [aria-disabled="true"], .disabled'));
  }

  function selectField(label, values, value) {
    const field = element('label', label);
    const input = element('select');
    for (const [key, name] of Object.entries(values)) {
      const option = element('option', name);
      option.value = key;
      input.append(option);
    }
    input.value = value;
    field.append(input);
    return { field, input };
  }

  function choices(values) {
    return Object.fromEntries(values.map((name) => [name, name]));
  }

  function checkField(label, checked) {
    const field = element('label', '', 'check');
    const input = element('input');
    input.type = 'checkbox';
    input.checked = checked;
    field.append(input, label);
    return { field, input };
  }

  function settingsView(saved, page) {
    const fields = element('div', '', 'fields');
    const source = selectField('Healing source', recoverySources, saved.source);
    const medicine = selectField('Healing item', choices(medicines), saved.medicine);
    const destination = selectField('Destination', choices(Object.keys(destinations)), saved.destination);
    const fare = selectField('Travel method', choices(Object.keys(fares)), saved.fare);
    fields.append(source.field, medicine.field, destination.field, fare.field);
    const bloodNote = element('p', 'Pick your own blood type. A bag of the wrong type hurts instead of healing.', 'meta');
    const updateBloodNote = () => { bloodNote.hidden = !bloodBags.includes(medicine.input.value); };
    updateBloodNote();
    medicine.input.addEventListener('change', updateBloodNote);
    const checks = element('div', '', 'checks');
    const weapons = checkField('Bring weapons', saved.weapons);
    const armour = checkField('Bring armour', saved.armour);
    checks.append(weapons.field, armour.field);

    const actions = element('div', '', 'actions');
    const attempt = currentAttempt();
    function save(startedAt) {
      const settings = settingsFrom({
        source: source.input.value, medicine: medicine.input.value, destination: destination.input.value,
        fare: fare.input.value, weapons: weapons.input.checked, armour: armour.input.checked,
      });
      write(settingsKey, settings);
      write(attemptKey, { startedAt, settings });
      editing = false;
      return settings;
    }
    if (attempt) {
      actions.append(button('Save settings', () => {
        save(attempt.startedAt);
        refresh();
      }, 'primary'), button('Cancel', () => { editing = false; refresh(); }));
    } else {
      const start = link('', pages[saved.source], false, true);
      function updateStart() {
        const currentSource = source.input.value;
        start.href = pages[currentSource];
        start.textContent = page === currentSource ? 'Start MedEvade' : `Start · open ${recoverySources[currentSource]}`;
      }
      updateStart();
      source.input.addEventListener('change', updateStart);
      start.addEventListener('click', (event) => {
        const settings = save(Date.now());
        if (page === settings.source) {
          event.preventDefault();
          refresh();
        }
      });
      actions.append(start);
    }
    panelBody.append(element('p', attempt ? 'MedEvade settings' : 'Attempt a MedEvade?', 'meta'), fields, bloodNote, checks, actions);
  }

  function finish() {
    write(attemptKey, null);
    editing = false;
    manualHint = null;
    highlight(new Map());
    refresh();
  }

  function runActions() {
    const actions = element('div', '', 'actions');
    actions.append(button('Change settings', () => { editing = true; refresh(); }), button('End MedEvade', finish));
    return actions;
  }

  function recoveryView(settings, page, hospital) {
    const actions = element('div', '', 'actions');
    if (page !== settings.source) actions.append(link(`Open ${recoverySources[settings.source]}`, pages[settings.source], false, true));
    if (page === settings.source && settings.medicine !== 'Choose in Torn') {
      actions.append(button(`Find ${settings.medicine}`, () => showNative(findMedicine(settings.medicine),
        "Open the medical item category or use Torn's item search."), 'primary'));
    }
    if (hospital) {
      if (page !== 'hospital') actions.append(link('Open Hospital', pages.hospital));
      if (page === 'hospital') actions.append(button('Find Early Discharge', () => showNative(findControl(['Early Discharge']),
        'Torn has not offered Early Discharge here.')));
      actions.append(link('Open Travel Agency in new tab', pages.travel, true));
    } else {
      actions.append(link('Go to Travel Agency', pages.travel, false, true), link('Open Travel Agency in new tab', pages.travel, true));
    }
    panelBody.append(element('p', `${settings.destination} · ${settings.fare}`), element('p', hospital
      ? `Use Torn's recovery controls. Selected item: ${settings.medicine}.`
      : "Once Torn confirms you're out of hospital, open Travel Agency or switch to your Travel tab.", 'meta'), actions, runActions());
  }

  function travelView(attempt, hospital) {
    const { settings } = attempt;
    const actions = element('div', '', 'actions');
    if (hospital) {
      actions.append(link(`Open ${recoverySources[settings.source]}`, pages[settings.source], true), link('Refresh Travel Agency', pages.travel));
      panelBody.append(element('p', 'Still in hospital', 'meta'),
        element('p', 'Heal in your recovery tab. Switch back here and tap Refresh if needed.', 'meta'), actions, runActions());
      return;
    }

    const checks = element('div', '', 'checks');
    const weapons = checkField('Bring weapons', settings.weapons);
    const armour = checkField('Bring armour', settings.armour);
    checks.append(weapons.field, armour.field);
    for (const [name, field] of [['weapons', weapons], ['armour', armour]]) {
      field.input.addEventListener('change', () => {
        settings[name] = field.input.checked;
        write(settingsKey, settings);
        write(attemptKey, { ...attempt, settings });
        decorateTravel(settings);
      });
    }
    actions.append(button(`Find ${settings.destination}`, () => showNative(findDestination(settings.destination),
      "Select the destination in Torn's Travel Agency.")));
    if (settings.fare !== 'Use Torn selection') {
      actions.append(button(`Find ${settings.fare}`, () => showNative(findControl([settings.fare, ...fares[settings.fare]]),
        "Open Torn's travel method selector and choose the saved fare.")));
    }
    actions.append(button('Show Travel button', () => showNative(enabledTravelControl(),
      'Select a destination and resolve any travel restrictions first.'), 'primary'));
    panelBody.append(element('p', `${settings.destination} · ${settings.fare}`), checks);
    panelBody.append(element('p', "Use Torn's packing controls, check your route and fare, then tap Torn's Travel button.", 'meta'), actions, runActions());
  }

  function decorateTravel(settings) {
    const next = new Map();
    const hints = [
      [findDestination(settings.destination), 'guide'],
      [settings.weapons && findControl(['Bring Weapons']), 'guide'],
      [settings.armour && findControl(['Bring Armor', 'Bring Armour']), 'guide'],
      [enabledTravelControl(), 'travel'],
    ];
    for (const [node, kind] of hints) if (node) next.set(node, kind);
    if (manualHint?.isConnected && !next.has(manualHint)) next.set(manualHint, 'guide');
    highlight(next);
  }

  function setOpen(open, focus = false) {
    panel.hidden = !open;
    dock.setAttribute('aria-expanded', String(open));
    if (open) {
      panelKey = '';
      refresh();
      if (focus) close.focus();
    } else if (focus && !host.hidden) {
      dock.focus();
    }
  }

  function refresh() {
    if (!activeView()) return;
    const page = currentPage();
    const hospital = inHospital();
    if (hintedPage !== page) {
      hintedPage = page;
      manualHint = null;
      highlight(new Map());
    }
    let attempt = currentAttempt();
    if (attempt && document.body.dataset.traveling === 'true') {
      write(attemptKey, null);
      attempt = null;
      editing = false;
    }
    const visibleDock = Boolean(hospital || attempt);
    if (host.hidden === visibleDock) host.hidden = !visibleDock;
    if (!visibleDock) {
      setOpen(false);
      manualHint = null;
      highlight(new Map());
      return;
    }

    const view = !attempt || editing ? 'settings' : page === 'travel' ? 'travel' : 'recovery';
    const openKey = `${attempt?.startedAt}:${page}`;
    if (attempt && openKey !== autoOpened && (page === 'travel' || page === attempt.settings.source)) {
      autoOpened = openKey;
      if (panel.hidden) {
        panel.hidden = false;
        dock.setAttribute('aria-expanded', 'true');
      }
    }
    const key = `${view}:${page}:${hospital}:${attempt?.startedAt}`;
    if (!panel.hidden && key !== panelKey) {
      panelKey = key;
      panelBody.replaceChildren();
      feedback.textContent = '';
      if (view === 'settings') settingsView(attempt?.settings ?? settingsFrom(read(settingsKey)), page);
      else if (view === 'travel') travelView(attempt, hospital);
      else recoveryView(attempt.settings, page, hospital);
    }
    if (attempt && page === 'travel' && !hospital) decorateTravel(attempt.settings);
    else if (page === 'travel' || !manualHint?.isConnected) highlight(new Map());
  }

  function scheduleScan() {
    if (pendingScan || !activeView()) return;
    pendingScan = window.setTimeout(() => { pendingScan = 0; refresh(); }, 100);
  }

  function watchActivePage() {
    observer.disconnect();
    if (!activeView()) {
      host.hidden = true;
      return;
    }
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['data-layout', 'data-hospital', 'data-traveling', 'hidden', 'disabled', 'aria-disabled', 'aria-label', 'title', 'class', 'style'],
    });
    scheduleScan();
  }

  function setPdaState(state) {
    if (typeof state?.isActiveTab !== 'boolean') return;
    activePdaTab = state.isActiveTab && state.isWebViewVisible && state.isOnScreen;
    watchActivePage();
  }

  function readPdaState() {
    const bridge = window.flutter_inappwebview;
    if (typeof bridge?.callHandler === 'function') bridge.callHandler('PDA_getTabState').then(setPdaState).catch(() => {});
  }

  dock.addEventListener('click', () => setOpen(panel.hidden, panel.hidden));
  shadow.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) setOpen(false, true);
  });
  window.addEventListener('focus', watchActivePage);
  window.addEventListener('blur', watchActivePage);
  window.addEventListener('pageshow', watchActivePage);
  document.addEventListener('visibilitychange', watchActivePage);
  window.addEventListener('hashchange', scheduleScan);
  window.addEventListener('popstate', scheduleScan);
  window.addEventListener('storage', (event) => {
    if (event.key === attemptKey || event.key === settingsKey) scheduleScan();
  });
  window.addEventListener('tornpda:tabState', (event) => setPdaState(event.detail));
  window.addEventListener('flutterInAppWebViewPlatformReady', readPdaState);
  readPdaState();
  watchActivePage();
})();
