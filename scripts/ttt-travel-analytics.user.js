// ==UserScript==
// @name ttt-Travelytics (Beta)
// @namespace https://torn.euphoric.live/
// @version 0.1.3
// @description Beta travel counts for all Torn destinations on the Travel Agency map.
// @match https://www.torn.com/travelagency.php*
// @run-at document-idle
// @noframes
// @grant GM_addStyle
// @grant GM_getValue
// @grant GM_setValue
// @grant GM_xmlhttpRequest
// @connect tornsync.com
// @updateURL     https://euphoricau.github.io/ttt-scripts-downloads/scripts/ttt-travel-analytics.meta.js
// @downloadURL   https://euphoricau.github.io/ttt-scripts-downloads/scripts/ttt-travel-analytics.user.js
// ==/UserScript==

(() => {
  'use strict';

  const source = 'https://tornsync.com/travel';
  const cacheKey = 'travel-board-v1';
  const cacheMs = 5 * 60 * 1000;
  const destinations = new Set([
    'Argentina', 'Canada', 'Cayman Islands', 'China', 'Hawaii', 'Japan',
    'Mexico', 'South Africa', 'Switzerland', 'UAE', 'United Kingdom',
  ]);
  const mapSelector = '.travel-wrapper .world-map, #mapContainer, .world-map';

  function parseBoard(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const titles = {
      name: 'Destination',
      inbound: 'Flying from Torn to this destination',
      returning: 'Flying home from this destination',
      abroad: 'On the ground at this destination',
      age: 'Age of the oldest data in this row',
    };
    for (const table of template.content.querySelectorAll('table')) {
      const headers = [...table.querySelectorAll('thead th')].map(th => th.title);
      const columns = Object.fromEntries(
        Object.entries(titles).map(([key, title]) => [key, headers.indexOf(title)]),
      );
      if (Object.values(columns).includes(-1)) continue;

      const rows = [...table.querySelectorAll('tbody tr')].map(tr => {
        const name = tr.cells[columns.name]?.firstChild?.textContent.trim();
        function count(column) {
          const cell = tr.cells[columns[column]];
          if (cell?.querySelector('[title^="Withheld"]') || /withheld/i.test(cell?.textContent ?? '')) {
            return 'Withheld';
          }
          const value = cell?.textContent.trim();
          if (value === '<5') return value;
          if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value ?? '')) return '—';
          return Number(value.replaceAll(',', '')).toLocaleString('en-US');
        }
        return {
          name,
          abroad: count('abroad'),
          inbound: count('inbound'),
          returning: count('returning'),
          age: tr.cells[columns.age]?.textContent.trim(),
        };
      }).filter(row => destinations.has(row.name));
      if (new Set(rows.map(row => row.name)).size === destinations.size && rows.length === destinations.size) {
        return {
          fetchedAt: Date.now(),
          boardTime: template.content.textContent.match(/board as of (\d\d:\d\d TCT)/i)?.[1],
          rows: rows.sort((a, b) => a.name.localeCompare(b.name)),
        };
      }
    }
    throw new Error('Travel board layout changed or destinations are missing');
  }

  function requestBoard() {
    return new Promise((resolve, reject) => {
      let request;
      const timeout = setTimeout(() => {
        reject(new Error('Travel board request timed out'));
        request?.abort();
      }, 15000);
      function fail() {
        clearTimeout(timeout);
        reject(new Error('Travel board request failed'));
      }
      try {
        request = GM_xmlhttpRequest({
          method: 'GET',
          url: source,
          anonymous: true,
          onload(response) {
            clearTimeout(timeout);
            if (response.status !== 200) return fail();
            resolve(response.responseText);
          },
          onerror: fail,
          onabort: fail,
        });
      } catch {
        fail();
      }
    });
  }

  function element(tag, content, className) {
    const node = document.createElement(tag);
    if (content) node.textContent = content;
    if (className) node.className = className;
    return node;
  }

  const panel = element('section');
  panel.id = 'ttt-travel-analytics';
  panel.setAttribute('aria-label', 'ttt-Travelytics (Beta)');
  const header = element('header');
  const refresh = element('button', 'Refresh');
  refresh.type = 'button';
  // TTT symbol (README-branding.md) with the script name in capitals beneath it.
  const lockup = element('span', '', 'ttt-lockup');
  lockup.setAttribute('role', 'img');
  lockup.setAttribute('aria-label', 'TTT Travelytics');
  lockup.innerHTML = '<svg viewBox="0 0 1080 550" aria-hidden="true" focusable="false"><path fill="#DBC2F7" d="M0 0H446V142H296V549H149V142H0ZM635 0H1080V142H931V549H784V142H635Z"/><path fill="#941CF1" fill-rule="evenodd" d="M448 0H633V398H782V549H299V398H448ZM467 19V417H318V530H763V417H614V19Z"/></svg>';
  const lockupWord = element('span', 'TRAVELYTICS');
  lockupWord.setAttribute('aria-hidden', 'true');
  lockup.append(lockupWord);
  const titleWrap = element('span', '', 'title');
  titleWrap.append(lockup, element('strong', 'ttt-Travelytics (Beta)'));
  header.append(titleWrap, refresh);

  // Theme: Clause (the original look) unless the player picked another one.
  const themeKey = 'ttt.travelytics.theme.v1';
  const themes = { clause: 'Clause (default)', ttt: 'TTT', light: 'Light' };
  const themeLabel = element('label', '', 'theme');
  const themeSelect = element('select');
  for (const [value, label] of Object.entries(themes)) themeSelect.append(new Option(label, value));
  const savedTheme = GM_getValue(themeKey, 'clause');
  themeSelect.value = Object.hasOwn(themes, savedTheme) ? savedTheme : 'clause';
  panel.dataset.theme = themeSelect.value;
  themeSelect.addEventListener('change', () => {
    panel.dataset.theme = themeSelect.value;
    GM_setValue(themeKey, themeSelect.value);
  });
  themeLabel.append('Theme ', themeSelect);
  const grid = element('ul');
  const status = element('span');
  status.setAttribute('role', 'status');
  const footer = element('footer');
  const attribution = element('a', 'TornSync');
  attribution.href = source;
  attribution.target = '_blank';
  attribution.rel = 'noopener noreferrer';
  footer.append(attribution, ' · Rounded lower bounds · ', status, themeLabel);
  panel.append(header, grid, footer);

  function render(board) {
    grid.replaceChildren(...board.rows.map(row => {
      const tile = element('li');
      if (row.age && /^(?:≤\s*)?\d+\s*[mhd]$/i.test(row.age)) {
        tile.title = 'Data age when fetched ' + row.age;
      }
      tile.append(
        element('strong', row.name),
        element('b', row.abroad + ' in country'),
        element('span', row.inbound + ' → Country', 'inbound'),
        element('span', row.returning + ' → Torn', 'returning'),
      );
      return tile;
    }));
    status.textContent = board.boardTime ? 'Board as of ' + board.boardTime : 'Snapshot loaded';
  }

  async function loadBoard() {
    if (refresh.disabled) return;
    const cached = GM_getValue(cacheKey, null);
    if (cached) render(cached);
    if (cached && Date.now() - cached.fetchedAt < cacheMs) {
      status.textContent += ' · Cached up to 5 min';
      return;
    }
    refresh.disabled = true;
    status.textContent += cached ? ' · Refreshing…' : 'Loading…';
    try {
      const board = parseBoard(await requestBoard());
      GM_setValue(cacheKey, board);
      render(board);
    } catch {
      if (cached) {
        render(cached);
        status.textContent += ' · Saved data, refresh failed';
      } else {
        status.textContent = 'Counts unavailable';
      }
    } finally {
      refresh.disabled = false;
    }
  }

  GM_addStyle(`
    /* Clause: the original colours, and the default. Theme colours apply only inside this card. */
    #ttt-travel-analytics {
      --bg: #fafafa; --text: #111; --line: #d3d3d3; --btn-text: #222; --btn-bg: #fff; --btn-line: #bbb;
      --tile-bg: #fff; --tile-line: #ddd; --strong: #000; --in: #126332; --out: #a02525; --foot: #444;
      --link: #215783; --focus: #215783;
      margin: 0 0 10px; padding: 10px; background: var(--bg); color: var(--text);
      border: 1px solid var(--line); border-radius: 8px; font-size: 12px;
    }
    #ttt-travel-analytics[data-theme="ttt"] {
      --bg: #101118; --text: #f3ecfd; --line: #2f3047; --btn-text: #f3ecfd; --btn-bg: #25263a; --btn-line: #4a4b6e;
      --tile-bg: #191a26; --tile-line: #2f3047; --strong: #fff; --in: #6fdc9c; --out: #ff8a9a; --foot: #bdb1d1;
      --link: #dbc2f7; --focus: #dbc2f7;
    }
    #ttt-travel-analytics[data-theme="light"] {
      --bg: #fff; --text: #16131f; --line: #d9d0e8; --btn-text: #16131f; --btn-bg: #f5f2fa; --btn-line: #a89cc0;
      --tile-bg: #f5f2fa; --tile-line: #d9d0e8; --strong: #16131f; --in: #126332; --out: #a02525; --foot: #514963;
      --link: #5a0fa0; --focus: #7b14c9;
    }
    #ttt-travel-analytics header {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    #ttt-travel-analytics .title { display: flex; align-items: center; gap: 8px; }
    #ttt-travel-analytics .ttt-lockup {
      display: inline-grid; justify-items: center; gap: 4px; padding: 5px 7px 4px; border-radius: 6px;
      background: #101118; color: #dbc2f7;
    }
    #ttt-travel-analytics .ttt-lockup svg { width: 40px; height: auto; display: block; }
    #ttt-travel-analytics .ttt-lockup span { font: 800 7px/1 system-ui, sans-serif; letter-spacing: .2em; margin-right: -.2em; }
    #ttt-travel-analytics button, #ttt-travel-analytics select {
      color: var(--btn-text); background: var(--btn-bg); border: 1px solid var(--btn-line); border-radius: 4px;
      padding: 4px 9px; font: inherit; cursor: pointer;
    }
    #ttt-travel-analytics select { padding: 2px 4px; }
    #ttt-travel-analytics .theme { float: right; display: inline-flex; align-items: center; gap: 4px; margin-left: 8px; }
    #ttt-travel-analytics :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
    #ttt-travel-analytics ul {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr));
      gap: 5px; margin: 8px 0; padding: 0; list-style: none;
    }
    #ttt-travel-analytics li {
      display: grid; gap: 2px; padding: 6px; background: var(--tile-bg); border-radius: 4px;
      border: 1px solid var(--tile-line); font-variant-numeric: tabular-nums;
    }
    #ttt-travel-analytics li b { color: var(--strong); }
    #ttt-travel-analytics .inbound { color: var(--in); }
    #ttt-travel-analytics .returning { color: var(--out); }
    #ttt-travel-analytics footer { color: var(--foot); display: flow-root; }
    #ttt-travel-analytics a { color: var(--link); }
  `);

  refresh.addEventListener('click', loadBoard);
  let loaded = false;
  const observer = new MutationObserver(mount);
  function mount() {
    const map = document.querySelector(mapSelector);
    if (!map || panel.isConnected) return;
    map.before(panel);
    if (!loaded) {
      loaded = true;
      loadBoard();
    }
  }
  observer.observe(document.body, { childList: true, subtree: true });
  mount();
})();
