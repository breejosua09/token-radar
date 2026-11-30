// PERISCOPE — token launch radar. Reads window.PERISCOPE_DATA (written beside
// dashboard/ by main.ts) and renders the ranked board, a filterable table and
// a per-protocol detail view. No network: every byte it shows is in data.js.
//
// Routing is hash-based so each view has an address:
//   #/                              the board, default filters
//   #/board?category=Dexs&status=pretoken&watchlist=1&sort=tvl&q=...
//                                   the board, filters applied on load
//   #/protocol/<slug>              one protocol's detail view
(function () {
  'use strict';

  var DATA = window.PERISCOPE_DATA;
  var view = document.getElementById('view');
  if (!DATA || !view) return;
  var rows = DATA.rows || [];

  // --- formatting -----------------------------------------------------------

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtUsdFull(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function pctClass(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'flat';
    return n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) {
      var y = Math.floor(days / 365);
      var m = Math.round((days - y * 365) / 30);
      return m > 0 ? y + 'y ' + m + 'm' : y + 'y';
    }
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtMult(row) {
    if (!row.tvl_usd) return 'n/a';
    return 'x' + (row.implied_value_usd / row.tvl_usd).toFixed(2);
  }

  // --- small DOM helpers ----------------------------------------------------

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string' || typeof child === 'number') node.appendChild(document.createTextNode(String(child)));
      else node.appendChild(child);
    }
    return node;
  }
  function esc(s) { return String(s === null || s === undefined ? '' : s); }

  // --- header meta, stats, source ------------------------------------------

  var meta = document.getElementById('meta');
  if (meta) {
    meta.appendChild(document.createTextNode('Snapshot '));
    meta.appendChild(el('b', {}, esc(DATA.as_of)));
    meta.appendChild(document.createTextNode('  ·  ' + DATA.snapshot_total_protocols + ' protocols  ·  ' + DATA.snapshot_no_token_count + ' record no token  ·  watchlist floor ' + fmtUsd(DATA.floor_usd) + '  ·  ' + DATA.board_size + ' rows ranked'));
  }
  var source = document.getElementById('source');
  if (source) source.textContent = 'Data: ' + DATA.source + '  ·  ' + DATA.snapshot_total_protocols + ' protocols, ' + DATA.watchlist_size + ' on the watchlist.';

  var stats = document.getElementById('stats');
  if (stats) {
    var pre = rows.filter(function (r) { return r.token_status === 'records_no_token'; }).length;
    var traded = rows.length - pre;
    var top10 = rows.slice(0, 10).reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var multiples = rows.map(function (r) { return r.tvl_usd ? r.implied_value_usd / r.tvl_usd : 0; }).sort(function (a, b) { return a - b; });
    var medMult = multiples.length ? multiples[Math.floor(multiples.length / 2)] : 0;
    stats.appendChild(statCard('Watchlist covered', DATA.watchlist_covered + ' / ' + DATA.watchlist_size, 'every watchlist protocol is on the board', true));
    stats.appendChild(statCard('Protocols ranked', String(DATA.board_size), pre + ' record no token · ' + traded + ' traded benchmarks', false));
    stats.appendChild(statCard('Top 10 implied value', fmtUsd(top10), 'combined, rank 1–10', false));
    stats.appendChild(statCard('Median multiple', 'x' + medMult.toFixed(2), 'implied value per $1 of TVL, board median', false));
  }
  function statCard(k, v, s, hot) {
    var card = el('div', { class: 'stat' + (hot ? ' hot' : '') });
    card.appendChild(el('div', { class: 'k' }, k));
    card.appendChild(el('div', { class: 'v' }, v));
    card.appendChild(el('div', { class: 's' }, s));
    return card;
  }

  // --- state ----------------------------------------------------------------

  var state = { q: '', category: 'all', status: 'all', watchlist: false, sort: 'implied' };
  var sortDir = { implied: -1, tvl: -1, change: -1, age: -1, name: 1 };

  var qInput = document.getElementById('q');
  var catSelect = document.getElementById('category');
  var statusSelect = document.getElementById('status');
  var wlBox = document.getElementById('watchlist');
  var sortSelect = document.getElementById('sort');
  var countEl = document.getElementById('count');

  var cats = {};
  rows.forEach(function (r) { if (r.category) cats[r.category] = true; });
  catSelect.appendChild(el('option', { value: 'all' }, 'All categories'));
  Object.keys(cats).sort().forEach(function (c) {
    catSelect.appendChild(el('option', { value: c }, c));
  });

  function readHash() {
    var h = location.hash || '#/';
    var m = h.match(/^#\/protocol\/([A-Za-z0-9._-]+)/);
    if (m) return { page: 'detail', slug: m[1] };
    var qm = h.match(/^#\/board\?(.*)$/);
    if (qm) {
      var params = new URLSearchParams(qm[1]);
      if (params.get('q')) state.q = params.get('q');
      if (params.get('category')) state.category = params.get('category');
      if (params.get('status')) state.status = params.get('status');
      if (params.get('watchlist') === '1') state.watchlist = true;
      if (params.get('sort')) state.sort = params.get('sort');
      syncControls();
    }
    return { page: 'board' };
  }

  function syncControls() {
    qInput.value = state.q;
    catSelect.value = state.category;
    statusSelect.value = state.status;
    wlBox.checked = state.watchlist;
    sortSelect.value = state.sort;
  }

  // --- filtering and sorting ------------------------------------------------

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.status === 'pretoken' && r.token_status !== 'records_no_token') return false;
      if (state.status === 'traded' && r.token_status !== 'token_traded') return false;
      if (state.watchlist && !r.on_watchlist) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    var dir = sortDir[state.sort] || -1;
    list.sort(function (a, b) {
      if (state.sort === 'tvl') return dir * (b.tvl_usd - a.tvl_usd);
      if (state.sort === 'change') return dir * ((b.change_7d === null ? -Infinity : b.change_7d) - (a.change_7d === null ? -Infinity : a.change_7d));
      if (state.sort === 'age') return dir * ((b.age_days === null ? -Infinity : b.age_days) - (a.age_days === null ? -Infinity : a.age_days));
      if (state.sort === 'name') return a.name.localeCompare(b.name);
      return a.rank - b.rank;
    });
    return list;
  }

  // --- board view -----------------------------------------------------------

  function renderBoard() {
    view.innerHTML = '';
    var list = filtered();
    countEl.innerHTML = '';
    countEl.appendChild(document.createTextNode('Showing '));
    countEl.appendChild(el('b', {}, String(list.length)));
    countEl.appendChild(document.createTextNode(' of ' + rows.length + ' ranked protocols' + (list.length !== rows.length ? ' — click a row for its detail and farm plan' : ' — click a row for its detail and farm plan')));

    if (list.length === 0) {
      view.appendChild(el('p', { class: 'empty' }, 'No protocol matches these filters. Loosen the search or clear the category.'));
      return;
    }
    var table = el('table', { class: 'board' });
    var head = el('tr');
    [['#', 'rank', false], ['Protocol', 'name', true], ['Category', '', false], ['Chains', '', false], ['TVL', 'tvl', true], ['7-day', 'change', true], ['Age', 'age', true], ['Implied value', 'implied', true], ['× TVL', '', false], ['Farm', '', false]].forEach(function (c) {
      var th = el('th', { class: (c[0] === 'TVL' || c[0] === '7-day' || c[0] === 'Age' || c[0] === 'Implied value' || c[0] === '× TVL' || c[0] === 'Farm' ? 'num ' : '') + (c[2] ? 'sortable' : '') }, c[0]);
      if (c[2]) th.addEventListener('click', function () { setSort(c[1]); });
      head.appendChild(th);
    });
    table.appendChild(el('thead', {}, head));
    var body = el('tbody');
    list.forEach(function (r) {
      var tr = el('tr', { class: r.rank <= 3 ? 'top3' : '' });
      tr.addEventListener('click', function () { location.hash = '#/protocol/' + r.slug; });
      tr.appendChild(el('td', {}, el('span', { class: 'rank' }, String(r.rank))));
      var nameCell = el('td');
      var nameWrap = el('span', { class: 'pname' }, r.name);
      nameWrap.appendChild(el('span', { class: 'slug' }, r.slug));
      nameCell.appendChild(nameWrap);
      if (r.on_watchlist) nameCell.appendChild(el('span', { class: 'badge wl' }, '★ WATCHLIST'));
      if (r.token_status === 'token_traded') nameCell.appendChild(el('span', { class: 'badge traded' }, 'TRADED'));
      tr.appendChild(nameCell);
      tr.appendChild(el('td', {}, r.category || '—'));
      tr.appendChild(el('td', { class: 'chains' }, r.chains.slice(0, 2).join(', ') + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '')));
      tr.appendChild(el('td', { class: 'num' }, fmtUsd(r.tvl_usd)));
      tr.appendChild(el('td', { class: 'num ' + pctClass(r.change_7d) }, fmtPct(r.change_7d)));
      tr.appendChild(el('td', { class: 'num' }, fmtAge(r.age_days)));
      tr.appendChild(el('td', { class: 'num implied' }, fmtUsd(r.implied_value_usd)));
      tr.appendChild(el('td', { class: 'num mult' }, fmtMult(r)));
      tr.appendChild(el('td', { class: 'num' }, String(r.farm_steps.length) + ' steps'));
      body.appendChild(tr);
    });
    table.appendChild(body);
    view.appendChild(table);
  }

  function setSort(key) {
    if (state.sort === key && key !== 'implied') {
      sortDir[key] = -sortDir[key];
    } else {
      state.sort = key;
      if (key !== 'name') sortDir[key] = -1;
    }
    sortSelect.value = state.sort;
    renderBoard();
  }

  // --- detail view ----------------------------------------------------------

  function renderDetail(slug) {
    view.innerHTML = '';
    countEl.textContent = '';
    var r = null;
    rows.forEach(function (x) { if (x.slug === slug) r = x; });
    var wrap = el('div', { class: 'detail' });
    wrap.appendChild(el('button', { class: 'back', onclick: function () { location.hash = '#/'; } }, '← Back to the board'));
    if (!r) {
      wrap.appendChild(el('h2', {}, 'Protocol not on the board'));
      wrap.appendChild(el('p', { class: 'sub' }, slug + ' is not one of the ' + rows.length + ' ranked protocols.'));
      view.appendChild(wrap);
      return;
    }
    var h = el('h2', {}, r.name);
    if (r.on_watchlist) h.appendChild(el('span', { class: 'badge wl' }, '★ WATCHLIST'));
    if (r.token_status === 'token_traded') h.appendChild(el('span', { class: 'badge traded' }, 'TRADED'));
    wrap.appendChild(h);
    wrap.appendChild(el('p', { class: 'sub' }, 'rank #' + r.rank + ' of ' + rows.length + '  ·  ' + r.slug + '  ·  ' + (r.token_status === 'records_no_token' ? 'records no token' : 'token already traded') + (r.symbol ? ' (' + r.symbol + ')' : '')));
    var grid = el('div', { class: 'detailgrid' });

    var facts = el('div', { class: 'card' });
    facts.appendChild(el('h3', {}, 'The protocol, as the snapshot records it'));
    var kv = el('dl', { class: 'kv' });
    var factRows = [
      ['TVL', fmtUsdFull(r.tvl_usd)],
      ['7-day TVL change', fmtPct(r.change_7d)],
      ['Category', r.category || 'not named'],
      ['Chains', r.chains.join(', ')],
      ['Listed since', (r.listed_at || 'not recorded') + ' (' + fmtAge(r.age_days) + ' old)'],
      ['Token market cap', r.mcap_usd === null ? 'none recorded' : fmtUsdFull(r.mcap_usd)],
      ['Token', r.symbol ? r.symbol + (r.gecko_id ? ' · ' + r.gecko_id : '') : 'none recorded'],
    ];
    factRows.forEach(function (f) {
      kv.appendChild(el('dt', {}, f[0]));
      kv.appendChild(el('dd', { class: f[0] === 'Category' || f[0] === 'Chains' ? 'plain' : '' }, f[1]));
    });
    facts.appendChild(kv);
    grid.appendChild(facts);

    var value = el('div', { class: 'card' });
    value.appendChild(el('h3', {}, 'Implied value — what a launch would be worth'));
    value.appendChild(el('div', { class: 'bigvalue' }, fmtUsdFull(r.implied_value_usd)));
    value.appendChild(el('div', { class: 'bigsub' }, fmtMult(r) + ' of its ' + fmtUsd(r.tvl_usd) + ' TVL · rank #' + r.rank));
    var bd = el('ul', { class: 'breakdown' });
    var b = r.model_breakdown || {};
    bd.appendChild(el('li', {}, el('span', {}, 'Base multiple — category median mcap/TVL, shrunk, clamped 0.10–0.55'), el('b', {}, b.base_multiple !== undefined ? 'x' + b.base_multiple.toFixed(4) : 'n/a')));
    bd.appendChild(el('li', {}, el('span', {}, 'Momentum multiplier — seven-day TVL change'), el('b', {}, b.momentum_mult !== undefined ? 'x' + b.momentum_mult.toFixed(4) : 'n/a')));
    bd.appendChild(el('li', {}, el('span', {}, 'Tenure multiplier — days listed, capped at 3 years'), el('b', {}, b.tenure_mult !== undefined ? 'x' + b.tenure_mult.toFixed(4) : 'n/a')));
    value.appendChild(bd);
    value.appendChild(el('p', { class: 'fineprint' }, 'Multipliers are shown rounded to four decimals; the value above is the model\u2019s own output.'));
    grid.appendChild(value);
    wrap.appendChild(grid);

    var farm = el('div', { class: 'card farm' });
    farm.appendChild(el('h3', {}, 'Farm plan — what to do about it'));
    farm.appendChild(el('p', { class: 'intro' }, r.farm_steps.length + ' steps. Each states what it costs and how long it takes; amounts assume a $500 position unless a step says otherwise.'));
    var ol = el('ol');
    r.farm_steps.forEach(function (s) { ol.appendChild(el('li', {}, s)); });
    farm.appendChild(ol);
    wrap.appendChild(farm);

    var note = el('div', { class: 'note' });
    if (r.token_status === 'records_no_token') {
      note.appendChild(el('b', {}, 'Records no token. '));
      note.appendChild(document.createTextNode('That is what this snapshot says — not proof the protocol has none, and not a promise it will issue one. Farm it for the position and the activity, not for a guaranteed drop.'));
    } else {
      note.appendChild(el('b', {}, 'Token already traded. '));
      note.appendChild(document.createTextNode('This row is a benchmark: it shows what the model pays for a protocol whose token exists, so the pre-token ranks can be read against real prices. The farm plan still applies to its ecosystem.'));
    }
    wrap.appendChild(note);
    view.appendChild(wrap);
  }

  // --- wiring ---------------------------------------------------------------

  qInput.addEventListener('input', function () { state.q = qInput.value; renderBoard(); });
  catSelect.addEventListener('change', function () { state.category = catSelect.value; renderBoard(); });
  statusSelect.addEventListener('change', function () { state.status = statusSelect.value; renderBoard(); });
  wlBox.addEventListener('change', function () { state.watchlist = wlBox.checked; renderBoard(); });
  sortSelect.addEventListener('change', function () { state.sort = sortSelect.value; renderBoard(); });
  window.addEventListener('hashchange', route);

  function route() {
    var r = readHash();
    document.body.classList.toggle('detail-mode', r.page === 'detail');
    if (r.page === 'detail') renderDetail(r.slug);
    else renderBoard();
  }
  readHash();
  route();
})();
