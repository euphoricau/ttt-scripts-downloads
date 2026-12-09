// ==UserScript==
// @name ttt-Travelytics (Beta)
// @namespace https://torn.euphoric.live/
// @version 0.1.2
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
  header.append(element('strong', 'ttt-Travelytics (Beta)'), refresh);
  const grid = element('ul');
  const status = element('span');
  status.setAttribute('role', 'status');
  const footer = element('footer');
  const attribution = element('a', 'TornSync');
  attribution.href = source;
  attribution.target = '_blank';
  attribution.rel = 'noopener noreferrer';
  footer.append(attribution, ' · Rounded lower bounds · ', status);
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
    #ttt-travel-analytics {
      margin: 0 0 10px; padding: 10px; background: #fafafa; color: #111;
      border: 1px solid #d3d3d3; border-radius: 8px; font-size: 12px;
    }
    #ttt-travel-analytics header {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    #ttt-travel-analytics button {
      color: #222; background: #fff; border: 1px solid #bbb; border-radius: 4px;
      padding: 4px 9px; font: inherit; cursor: pointer;
    }
    #ttt-travel-analytics ul {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr));
      gap: 5px; margin: 8px 0; padding: 0; list-style: none;
    }
    #ttt-travel-analytics li {
      display: grid; gap: 2px; padding: 6px; background: #fff; border-radius: 4px;
      border: 1px solid #ddd; font-variant-numeric: tabular-nums;
    }
    #ttt-travel-analytics li b { color: #000; }
    #ttt-travel-analytics .inbound { color: #126332; }
    #ttt-travel-analytics .returning { color: #a02525; }
    #ttt-travel-analytics footer { color: #444; }
    #ttt-travel-analytics a { color: #215783; }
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
