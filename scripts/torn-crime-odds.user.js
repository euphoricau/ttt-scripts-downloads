// ==UserScript==
// @name         TTT - Crime Odds & OC Weights
// @namespace    local.torn.crime-odds
// @version      1.1.0
// @description  Shows estimated success chances before solo crimes and community role weights on organised crime cards.
// @author       John
// @license      MIT
// @match        https://www.torn.com/loader.php*
// @match        https://torn.com/loader.php*
// @match        https://www.torn.com/factions.php*
// @match        https://torn.com/factions.php*
// @match        https://www.torn.com/faction.php*
// @match        https://torn.com/faction.php*
// @match        https://www.torn.com/organizedcrimes.php*
// @match        https://torn.com/organizedcrimes.php*
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-crime-odds.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/torn-crime-odds.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  if (window.top !== window.self || window.__tornCrimeOdds) return;
  const solo = location.pathname === '/loader.php';
  if (solo && new URLSearchParams(location.search).get('sid')?.toLowerCase() !== 'crimes') return;
  window.__tornCrimeOdds = true;

  const RECENT_KEY = 'ttt_crime_recent_v1';
  const LEGACY_KEY = 'tcso_stats_v1';
  const RECENT_LIMIT = 40;
  const MIN_SAMPLE = 5;
  const CLICK_WINDOW_MS = 1500;
  const ROW = '[class*="crimeOptionWrapper___"], [class*="crimeOption___"]';
  const TITLE = '[class*="crimeOptionSection___"], [class*="title___"], [data-crime-option-title]';
  const ACTION = 'button[class*="commit" i], button[aria-label*="commit" i], button[aria-label^="attempt" i]';
  const OC_CARD = '[data-oc-id]';
  const OC_SOURCE = 'https://www.torn.com/forums.php?p=threads&t=16449041';
  // Allenone's GetRoleNames and GetRoleWeights, retrieved 2026-12-08. Weights are percentages.
  const OC_DATA = {
    "aceinthehole": ["Ace in the Hole",[["Imitator",21.1],["Muscle 1",18.3],["Muscle 2",24.7],["Hacker",28.3],["Driver",7.6]]],
    "bestofthelot": ["Best of the Lot",[["Picklock",20.7],["Car Thief",19.5],["Muscle",43.7],["Imitator",16.1]]],
    "biddingwar": ["Bidding War",[["Robber 1",7.1],["Driver",12.5],["Robber 2",22.9],["Robber 3",31.7],["Bomber 1",7.8],["Bomber 2",18]]],
    "blastfromthepast": ["Blast from the Past",[["Picklock 1",10.8],["Hacker",12.1],["Engineer",24],["Bomber",15.6],["Muscle",34.6],["Picklock 2",2.9]]],
    "breakthebank": ["Break the Bank",[["Robber",12.7],["Muscle 1",13.5],["Muscle 2",10.1],["Thief 1",2.9],["Muscle 3",31.7],["Thief 2",29.1]]],
    "cashmeifyoucan": ["Cash Me if You Can",[["Thief 1",54.2],["Thief 2",28],["Lookout",17.8]]],
    "clearedfortakeoff": ["Cleared for Takeoff",[["Imitator",24.9],["Techie",11.3],["Pickpocket",12],["Lookout",8.4],["Assassin",18.2],["Interrogator",25.2]]],
    "clinicalprecision": ["Clinical Precision",[["Imitator",43.3],["Cat Burglar",18.9],["Assassin",16.1],["Cleaner",21.7]]],
    "counteroffer": ["Counter Offer",[["Robber",35.9],["Looter",7],["Hacker",12.1],["Picklock",16.5],["Engineer",28.4]]],
    "cranereaction": ["Crane Reaction",[["Sniper",40.7],["Lookout",16.6],["Engineer",8.3],["Bomber",15.9],["Muscle 1",10.7],["Muscle 2",7.8]]],
    "dishitout": ["Dish It Out",[["Assassin",37.3],["Muscle",25.2],["Saboteur 1",14.6],["Saboteur 2",8.9],["Engineer",13.9]]],
    "disorderlyconduct": ["Disorderly Conduct",[["Vandal",24.8],["Arsonist",27.7],["Muscle",17.5],["Looter",30]]],
    "firstaidandabet": ["First Aid and Abet",[["Picklock",26],["Decoy",30.7],["Pickpocket",43.2]]],
    "gaslighttheway": ["Gaslight the Way",[["Imitator 1",9.4],["Imitator 2",27.5],["Imitator 3",41.3],["Looter 1",9.4],["Looter 2",0],["Looter 3",12.4]]],
    "gonefission": ["Gone Fission",[["Hijacker",24.9],["Engineer",15.6],["Pickpocket",16.5],["Imitator",24.9],["Bomber",18]]],
    "guardianngels": ["Guardian Ángels",[["Enforcer",27.4],["Hustler",42.1],["Engineer",30.5]]],
    "honeytrap": ["Honey Trap",[["Enforcer",27],["Muscle 1",30.9],["Muscle 2",42.2]]],
    "hostiletakeover": ["Hostile Takeover",[["Hacker",11.2],["Engineer",15.2],["Cat Burglar",16],["Kidnapper",13],["Negotiator",24],["Muscle",20.7]]],
    "leavenotrace": ["Leave No Trace",[["Techie",29],["Negotiator",34.1],["Imitator",36.9]]],
    "lockstock": ["Lock Stock",[["Assassin",40.3],["Smuggler",17.4],["Hacker",18.4],["Muscle 1",11.9],["Muscle 2",11.9]]],
    "manifestcruelty": ["Manifest Cruelty",[["Hacker",16.3],["Interrogator",23.5],["Reviver",46.3],["Cat Burglar",13.9]]],
    "marketforces": ["Market Forces",[["Enforcer",29.4],["Negotiator",27.2],["Lookout",16.4],["Arsonist",4.5],["Muscle",22.5]]],
    "mobmentality": ["Mob Mentality",[["Looter 1",34],["Looter 2",26.5],["Looter 3",18.4],["Looter 4",21.2]]],
    "noreserve": ["No Reserve",[["Car Thief",30.5],["Techie",38.4],["Engineer",31.1]]],
    "petproject": ["Pet Project",[["Kidnapper",30.9],["Muscle",32.6],["Picklock",36.4]]],
    "pluckingthelotuspetal": ["Plucking the Lotus Petal",[["Robber 1",14],["Hustler",14.4],["Robber 2",23.7],["Muscle",47.9]]],
    "shiphappens": ["Ship Happens",[["Engineer",13.3],["Interrogator",31.3],["Hustler",19.7],["Spy",25.4],["Assassin",10.3]]],
    "smokeandwingmirrors": ["Smoke and Wing Mirrors",[["Car Thief",50.9],["Imitator",27.1],["Hustler 1",9],["Hustler 2",13]]],
    "sneakygitgrab": ["Sneaky Git Grab",[["Imitator",17.5],["Pickpocket",50.8],["Hacker",14.5],["Techie",17.1]]],
    "snowblind": ["Snow Blind",[["Hustler",48.4],["Imitator",34.6],["Muscle 1",8.5],["Muscle 2",8.5]]],
    "stackingthedeck": ["Stacking the Deck",[["Cat Burglar",23.4],["Driver",3],["Hacker",25.4],["Imitator",48.2]]],
    "stagefright": ["Stage Fright",[["Enforcer",15.7],["Muscle 1",20],["Muscle 2",2.7],["Muscle 3",9.2],["Lookout",6.2],["Sniper",46.3]]],
    "thoushaltnotsteal": ["Thou Shalt Not Steal",[["Thief",12.4],["Pickpocket",37.9],["Picklock",49.7]]],
    "windowofopportunity": ["Window of Opportunity",[["Engineer",14.6],["Looter 1",19.5],["Looter 2",25.8],["Muscle 1",23.1],["Muscle 2",17]]]
  };

  const pending = [];
  let recent = readSamples(RECENT_KEY);
  let legacy = readSamples(LEGACY_KEY);
  let renderTimer = 0;
  let activePdaTab = null;

  function readSamples(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (_) {
      return {};
    }
  }

  function isActive() {
    return !document.hidden && (activePdaTab ?? document.hasFocus());
  }

  function updatePdaState(state) {
    if (typeof state?.isActiveTab !== 'boolean') return;
    activePdaTab = state.isActiveTab && state.isWebViewVisible && state.isOnScreen;
    scheduleRender();
  }

  function normalize(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function rowKey(row) {
    const heading = row.querySelector(TITLE);
    if (!heading) return null;
    const label = heading.textContent.replace(/\s+/g, ' ').trim();
    const crime = location.hash.match(/^#\/?([^/?#]+)/)?.[1];
    return label && crime ? crime.toLowerCase() + '|' + label.toLowerCase() : null;
  }

  function isAttemptButton(button) {
    return button.matches(ACTION)
      || /^(?:attempt|commit)\b/i.test((button.getAttribute('aria-label') || button.textContent).trim());
  }

  function optionFor(button) {
    const nearest = button.closest(ROW);
    for (let row = nearest; row; row = row.parentElement?.closest(ROW)) {
      if (row.querySelector(TITLE)) return row;
    }
    return nearest;
  }

  function visibleChance(row) {
    const after = /^(?:estimated\s+)?(?:success\s+(?:chance|probability|rate)|chance\s+of\s+success)\s*:?\s*(\d{1,3}(?:\.\d+)?)\s*%$/i;
    const before = /^(\d{1,3}(?:\.\d+)?)\s*%\s+chance\s+of\s+success$/i;
    for (const element of [row, ...row.querySelectorAll('[title], [aria-label], [aria-describedby]')]) {
      if (element.closest('[data-ttt-crime-ui]') || element.getClientRects().length === 0) continue;
      const description = element.getAttribute('aria-describedby')?.split(/\s+/)
        .map((id) => document.getElementById(id)).find((node) => node?.getClientRects().length);
      for (const value of [element.getAttribute('title'), element.getAttribute('aria-label'), description?.textContent]) {
        const text = String(value || '').replace(/\s+/g, ' ').trim();
        const match = text.match(after) || text.match(before);
        if (match && Number(match[1]) <= 100) return Number(match[1]);
      }
    }
    return null;
  }

  function recentOutcomes(value) {
    return Array.isArray(value) ? value.filter((outcome) => outcome === 0 || outcome === 1).slice(-RECENT_LIMIT) : [];
  }

  function estimateFor(key) {
    const outcomes = recentOutcomes(recent[key]);
    if (outcomes.length >= MIN_SAMPLE) {
      const successes = outcomes.reduce((sum, outcome) => sum + outcome, 0);
      return {
        chance: (successes + 0.5) * 100 / (outcomes.length + 1),
        sample: outcomes.length,
        source: 'recent results for this option',
      };
    }
    const saved = legacy[key];
    if (!saved || ![saved.s, saved.f, saved.c].every((value) => Number.isSafeInteger(value) && value >= 0)) return null;
    const sample = saved.s + saved.f + saved.c;
    if (!Number.isSafeInteger(sample) || sample < MIN_SAMPLE) return null;
    const weight = Math.min(sample, RECENT_LIMIT - outcomes.length);
    const successes = weight * saved.s / sample + outcomes.reduce((sum, outcome) => sum + outcome, 0);
    return {
      chance: (successes + 0.5) * 100 / (weight + outcomes.length + 1),
      sample: sample + outcomes.length,
      source: 'previously saved and recent results for this option',
    };
  }

  function onAttemptClick(event) {
    if (!event.isTrusted || !isActive()) return;
    const button = event.target.closest?.('button');
    if (!button || button.disabled || !isAttemptButton(button)) return;
    const row = optionFor(button);
    const key = row && rowKey(row);
    if (!key || visibleChance(row) !== null) return;
    pending.push({ key, at: Date.now() });
    if (pending.length > 10) pending.shift();
  }

  function takeAttempt(input) {
    let url;
    try {
      url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
    } catch (_) {
      return null;
    }
    if (url.origin !== location.origin || url.searchParams.get('sid')?.toLowerCase() !== 'crimesdata'
        || url.searchParams.get('step')?.toLowerCase() !== 'attempt' || !isActive()) return null;
    const now = Date.now();
    while (pending.length && now - pending[0].at > CLICK_WINDOW_MS) pending.shift();
    return pending.shift() || null;
  }

  function classify(value) {
    switch (normalize(value)) {
      case 'success':
      case 'successful':
      case 'succeeded':
        return 1;
      case 'failure':
      case 'failed':
      case 'fail':
      case 'crit':
      case 'critfail':
      case 'criticalfail':
      case 'criticalfailure':
      case 'unsuccessful':
        return 0;
      default:
        return null;
    }
  }

  function findOutcome(data) {
    const outcome = data?.DB?.outcome ?? data?.outcome;
    const candidates = outcome && typeof outcome === 'object' ? [outcome.result, outcome.type, outcome.status] : [outcome];
    for (const value of candidates) {
      const result = classify(value);
      if (result !== null) return result;
    }
    return null;
  }

  function record(text, attempt) {
    if (!isActive()) return;
    let outcome;
    try { outcome = findOutcome(JSON.parse(text)); } catch (_) { return; }
    if (outcome === null) return;
    recent = { ...recent, ...readSamples(RECENT_KEY) };
    recent[attempt.key] = [...recentOutcomes(recent[attempt.key]), outcome].slice(-RECENT_LIMIT);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch (_) { /* Use the in-memory sample. */ }
    scheduleRender();
  }

  function sampleManualAttempts() {
    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
      window.fetch = function (input) {
        const result = originalFetch.apply(this, arguments);
        const attempt = takeAttempt(input);
        if (attempt) result.then((response) => response.ok ? response.clone().text() : '')
          .then((text) => { if (text) record(text, attempt); }).catch(() => {});
        return result;
      };
    }

    const requests = new WeakMap();
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      const result = originalOpen.apply(this, arguments);
      requests.set(this, url);
      return result;
    };
    XMLHttpRequest.prototype.send = function () {
      const attempt = takeAttempt(requests.get(this));
      if (attempt) {
        this.addEventListener('load', () => {
          if (this.status >= 200 && this.status < 300) {
            try { record(this.responseText, attempt); } catch (_) { /* Non-text response. */ }
          }
        }, { once: true });
      }
      return originalSend.apply(this, arguments);
    };
  }

  function badge(parent, kind, text, title) {
    let label = parent.querySelector(':scope > [data-ttt-crime-ui="' + kind + '"]');
    if (!label) {
      label = document.createElement('span');
      label.dataset.tttCrimeUi = kind;
      label.className = 'ttt-crime-label';
      parent.append(label);
    }
    if (label.textContent !== text) label.textContent = text;
    if (label.title !== title) label.title = title;
  }

  function renderSolo() {
    const rows = new Set();
    for (const button of document.querySelectorAll('[class*="crimeOptionWrapper___"] button, [class*="crimeOption___"] button')) {
      if (!button.getClientRects().length || !isAttemptButton(button)) continue;
      const row = optionFor(button);
      if (row) rows.add(row);
    }
    for (const label of document.querySelectorAll('[data-ttt-crime-ui="odds"]')) {
      if (!rows.has(label.parentElement)) label.remove();
    }
    for (const row of rows) {
      const native = visibleChance(row);
      const key = rowKey(row);
      const estimate = key ? estimateFor(key) : null;
      if (native !== null) {
        badge(row, 'odds', native + '% success', 'Success chance shown by Torn for this option.');
      } else if (estimate) {
        const percent = Math.max(1, Math.min(99, Math.round(estimate.chance)));
        badge(row, 'odds', '≈' + percent + '% success',
          'Estimate using ' + estimate.sample + ' ' + estimate.source + '. Hidden crime experience and changing conditions affect the actual chance.');
      } else {
        badge(row, 'odds', 'Odds unavailable', 'Torn has not shown a numeric chance. At least five results for this option are needed for a local estimate.');
      }
    }
  }

  const formatWeight = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

  function showRoleList(card, scenario) {
    const title = card.querySelector('[class*="panelTitle___"], [data-oc-title]');
    if (!title) return;
    const existing = card.querySelector('[data-ttt-crime-ui="oc-list"]');
    if (existing?.dataset.scenario === scenario[0]) return;
    existing?.remove();
    const details = document.createElement('details');
    details.dataset.tttCrimeUi = 'oc-list';
    details.dataset.scenario = scenario[0];
    const summary = document.createElement('summary');
    summary.textContent = 'TTT role weights';
    const list = document.createElement('ul');
    for (const [name, weight] of scenario[1]) {
      const item = document.createElement('li');
      item.textContent = name + ': ' + formatWeight.format(weight) + '%';
      list.append(item);
    }
    const source = document.createElement('a');
    source.href = OC_SOURCE;
    source.textContent = 'Community estimates by Allenone';
    details.append(summary, list, source);
    title.insertAdjacentElement('afterend', details);
  }

  function renderOrganised() {
    for (const card of document.querySelectorAll(OC_CARD)) {
      if (!card.getClientRects().length) continue;
      const title = card.querySelector('[class*="panelTitle___"], [data-oc-title]');
      const key = normalize(title?.textContent || card.getAttribute('data-oc-name'));
      const scenario = Object.hasOwn(OC_DATA, key) ? OC_DATA[key] : null;
      if (!scenario) {
        card.querySelectorAll('[data-ttt-crime-ui]').forEach((node) => node.remove());
        continue;
      }

      const weights = new Map(scenario[1].map(([role, weight]) => [normalize(role), weight]));
      const slots = card.querySelectorAll('[class^="contentLayer___"] > [class^="wrapper___"] > [class^="wrapper___"], [data-oc-role]');
      for (const slot of slots) {
        const header = slot.querySelector('[class^="title___"], [data-oc-role-title]');
        const weight = weights.get(normalize(slot.getAttribute('data-oc-role') || header?.textContent));
        if (weight === undefined) {
          slot.querySelector(':scope > [data-ttt-crime-ui="weight"]')?.remove();
          continue;
        }
        badge(slot, 'weight', 'Weight ' + formatWeight.format(weight) + '%',
          'This role’s relative weight in the Allenone community model.');
      }
      showRoleList(card, scenario);
    }
  }

  function scheduleRender() {
    if (renderTimer || !isActive()) return;
    renderTimer = window.setTimeout(() => {
      renderTimer = 0;
      if (!isActive()) return;
      if (solo) renderSolo();
      else renderOrganised();
    }, 150);
  }

  function startDom() {
    const style = document.createElement('style');
    style.textContent = [
      '.ttt-crime-label { display: inline-block; margin: 3px 5px; padding: 1px 5px; border-radius: 4px; background: #1c354a; color: #d6eaff; font: 700 11px/17px system-ui, sans-serif; white-space: nowrap; }',
      '[data-ttt-crime-ui="oc-list"] { margin: 6px 0; color: inherit; font: 12px/1.5 system-ui, sans-serif; }',
      '[data-ttt-crime-ui="oc-list"] summary { cursor: pointer; font-weight: 700; }',
      '[data-ttt-crime-ui="oc-list"] ul { margin: 4px 0; padding-inline-start: 18px; }',
      '[data-ttt-crime-ui="oc-list"] a { text-decoration: underline; }',
    ].join('\n');
    document.head.append(style);
    new MutationObserver((changes) => {
      if (changes.some(({ target }) => {
        const element = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
        return element && !element.closest('[data-ttt-crime-ui]');
      })) scheduleRender();
    }).observe(document.body, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: solo ? ['title', 'aria-label', 'aria-describedby', 'class'] : ['data-oc-id', 'data-oc-role'],
    });
    window.addEventListener('hashchange', scheduleRender);
    window.addEventListener('focus', scheduleRender);
    window.addEventListener('tornpda:tabState', (event) => updatePdaState(event.detail));
    const bridge = window.flutter_inappwebview;
    if (typeof bridge?.callHandler === 'function') {
      bridge.callHandler('PDA_getTabState').then(updatePdaState).catch(() => {});
    }
    document.addEventListener('visibilitychange', scheduleRender);
    if (solo) window.addEventListener('storage', (event) => {
      if (event.key === RECENT_KEY) recent = readSamples(RECENT_KEY);
      else if (event.key === LEGACY_KEY) legacy = readSamples(LEGACY_KEY);
      else return;
      scheduleRender();
    });
    scheduleRender();
  }

  if (solo) {
    document.addEventListener('click', onAttemptClick, true);
    sampleManualAttempts();
  }
  if (document.body) startDom();
  else document.addEventListener('DOMContentLoaded', startDom, { once: true });
})();
