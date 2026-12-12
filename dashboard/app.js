// Token Radar dashboard: renders window.RADAR (written by main.ts into ../data.js).
// No network, no framework. Board with sort + filters, a detail view per protocol,
// the peer-calibration table the model was built from, and the live-token set kept apart.
// Hash routes: #p/<slug> opens a protocol, #f/<category> filters the board.
(function () {
  'use strict';
  var R = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function money(v) {
    if (v == null) return '—';
    if (Math.abs(v) >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (Math.abs(v) >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (Math.abs(v) >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(v);
  }
  function pct(v) {
    if (v == null) return '<span class="flat">n/a</span>';
    var cls = v > 0.05 ? 'up' : v < -0.05 ? 'down' : 'flat';
    return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  }
  function age(v) {
    if (v == null) return 'n/a';
    if (v >= 365) return (v / 365).toFixed(1) + 'y';
    return v + 'd';
  }

  var s = R.stats;
  var setAside = s.set_aside_category + s.set_aside_version + s.set_aside_wrapped + s.set_aside_exchange;
  $('meta').innerHTML =
    '<div class="stat hot"><b>' + s.board + '</b><span>on the board</span></div>' +
    '<div class="stat"><b>' + s.watchlist + '</b><span>watchlist</span></div>' +
    '<div class="stat"><b>' + s.early + '</b><span>early finds</span></div>' +
    '<div class="stat"><b>' + s.live + '</b><span>live, set apart</span></div>' +
    '<div class="stat"><b>' + esc(R.as_of) + '</b><span>snapshot date</span></div>';

  $('model').innerHTML =
    '<h2>How the ranking is built</h2>' +
    '<div class="formula">implied value = TVL × peer multiple × momentum × maturity × breadth</div>' +
    '<p>The <b>peer multiple</b> is calibrated from this snapshot itself: ' + R.calibration.peers +
    ' live-token protocols (market cap recorded, TVL ≥ $20M) give an mcap/TVL ratio per category; each category multiple is its median ratio shrunk toward the global median of <b>' +
    R.calibration.global_median.toFixed(3) + '×</b> and clamped to 0.02–0.85×. ' +
    '<b>Momentum</b> reads the 7-day TVL change (0.84–1.24×), <b>maturity</b> rewards time tracked with no token recorded (0.72–1.00×), ' +
    'and <b>breadth</b> rewards TVL spread over several chains (1.00–1.12×). No name is hardcoded: change the snapshot and the board re-ranks itself.</p>' +
    '<p>Universe: all ' + s.watchlist + ' watchlist protocols (TVL ≥ ' + money(R.floor_usd) + ', records no token) plus ' + s.early +
    ' early protocols below the floor that pass the same cleanliness screen. Set aside before ranking: ' + s.live +
    ' protocols whose token already trades, ' + setAside + ' wrapped / staked / bridged / versioned products below the floor, and ' +
    s.above_floor_not_watchlist + ' above-floor protocols the watchlist rule leaves out. ' +
    'Confidence grades data completeness (age ≥ 1y, ≥ 3 chains, reported 7-day change, TVL at the floor): A = 3–4 signals, B = 2, C = 0–1. ' +
    'Click any row for its factor breakdown and farm plan.</p>';

  // ---- filters -------------------------------------------------------------
  var categories = [];
  var chains = [];
  R.rows.forEach(function (r) {
    if (categories.indexOf(r.category) < 0) categories.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  categories.sort();
  chains.sort();
  $('cat').innerHTML = '<option value="">All categories</option>' +
    categories.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
  $('chain').innerHTML = '<option value="">All chains</option>' +
    chains.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');

  var state = { q: '', cat: '', chain: '', minTvl: 0, watchOnly: false, sortKey: 'rank', sortDir: 1 };

  var COLUMNS = [
    { key: 'rank', label: '#', cls: 'l' },
    { key: 'name', label: 'Protocol', cls: 'l' },
    { key: 'category', label: 'Category', cls: 'l' },
    { key: 'chains', label: 'Chains', cls: 'l' },
    { key: 'tvl_usd', label: 'TVL' },
    { key: 'change_7d', label: '7d' },
    { key: 'age_days', label: 'Age' },
    { key: 'peer_multiple', label: 'Peer ×' },
    { key: 'radar_score', label: 'Radar' },
    { key: 'implied_value_usd', label: 'Implied value' },
    { key: 'confidence', label: 'Conf.' }
  ];

  function renderHead() {
    $('headrow').innerHTML = COLUMNS.map(function (col) {
      var arrow = state.sortKey === col.key ? ' <span class="arrow">' + (state.sortDir === 1 ? '▲' : '▼') + '</span>' : '';
      return '<th class="' + (col.cls || '') + '" data-key="' + col.key + '" title="Sort by ' + col.label + '">' + col.label + arrow + '</th>';
    }).join('');
    Array.prototype.forEach.call($('headrow').children, function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-key');
        if (state.sortKey === key) state.sortDir = -state.sortDir;
        else { state.sortKey = key; state.sortDir = key === 'name' || key === 'category' || key === 'rank' ? 1 : -1; }
        renderBoard();
      });
    });
  }

  function filtered() {
    var q = state.q.trim().toLowerCase();
    return R.rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (r.tvl_usd < state.minTvl) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function sortValue(r, key) {
    if (key === 'chains') return r.chains.length;
    var v = r[key];
    return v == null ? -Infinity : v;
  }

  function renderBoard() {
    renderHead();
    var rows = filtered();
    rows.sort(function (a, b) {
      var va = sortValue(a, state.sortKey);
      var vb = sortValue(b, state.sortKey);
      if (va < vb) return -state.sortDir;
      if (va > vb) return state.sortDir;
      return a.rank - b.rank;
    });
    $('count').textContent = rows.length + ' of ' + R.rows.length + ' shown';
    $('empty').hidden = rows.length > 0;
    $('rows').innerHTML = rows.map(function (r) {
      var badge = r.watchlist
        ? '<span class="badge watch">WATCHLIST</span>'
        : '<span class="badge early">EARLY</span>';
      var chainText = r.chains.length === 0 ? '—'
        : esc(r.chains[0]) + (r.chains.length > 1 ? ' +' + (r.chains.length - 1) : '');
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.rank <= 3 ? ' class="top3"' : '') + '>' +
        '<td class="rank">' + r.rank + '</td>' +
        '<td class="l"><span class="name">' + esc(r.name) + '</span>' + badge +
          '<span class="slug">' + esc(r.slug) + '</span></td>' +
        '<td class="l">' + esc(r.category) + '</td>' +
        '<td class="l chains" title="' + esc(r.chains.join(', ')) + '">' + chainText + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + age(r.age_days) + '</td>' +
        '<td class="num">' + r.peer_multiple.toFixed(3) + '×</td>' +
        '<td class="num"><span class="scorebar"><i style="width:' + r.radar_score + '%"></i></span>' + r.radar_score + '</td>' +
        '<td class="implied">' + money(r.implied_value_usd) + '</td>' +
        '<td class="conf ' + r.confidence + '">' + r.confidence + '</td></tr>';
    }).join('');
    Array.prototype.forEach.call($('rows').children, function (tr) {
      tr.addEventListener('click', function () {
        location.hash = '#p/' + tr.getAttribute('data-slug');
      });
    });
  }

  $('q').addEventListener('input', function () { state.q = this.value; renderBoard(); });
  $('cat').addEventListener('change', function () { state.cat = this.value; renderBoard(); });
  $('chain').addEventListener('change', function () { state.chain = this.value; renderBoard(); });
  $('mintvl').addEventListener('change', function () { state.minTvl = Number(this.value); renderBoard(); });
  $('watchonly').addEventListener('change', function () { state.watchOnly = this.checked; renderBoard(); });

  // ---- calibration + live sections ----------------------------------------
  $('calibration').innerHTML =
    '<h2>Peer calibration, from the snapshot itself</h2>' +
    '<p class="note">Each multiple below is the median mcap/TVL of live-token peers in that category, shrunk toward the global median (' +
    R.calibration.global_median.toFixed(3) + '× over ' + R.calibration.peers + ' peers) and clamped to 0.02–0.85×. ' +
    'Categories with no live peer use the global median. This table is the whole valuation opinion: no protocol is boosted by name.</p>' +
    '<table class="mini"><thead><tr><th class="l">Category</th><th>Live peers</th><th>Median mcap/TVL</th><th>Multiple used</th><th>Board rows</th></tr></thead><tbody>' +
    R.calibration.rows.map(function (c) {
      return '<tr><td class="l">' + esc(c.category) + '</td><td class="num">' + c.peers + '</td>' +
        '<td class="num">' + (c.median_ratio == null ? '— (global)' : c.median_ratio.toFixed(3) + '×') + '</td>' +
        '<td class="num"><b>' + c.multiple.toFixed(3) + '×</b></td><td class="num">' + c.board_rows + '</td></tr>';
    }).join('') + '</tbody></table>';

  $('live').innerHTML =
    '<h2>Already trading — kept off the board</h2>' +
    '<p class="note">The largest live-token protocols in the snapshot (CEX excluded). They are the calibration peers above, not ranking candidates: their token already exists, so farming them for a launch makes no sense.</p>' +
    '<table class="mini"><thead><tr><th class="l">Protocol</th><th class="l">Category</th><th>TVL</th><th>Market cap</th><th>mcap/TVL</th></tr></thead><tbody>' +
    R.live.map(function (p) {
      return '<tr><td class="l"><span class="name">' + esc(p.name) + '</span>' +
        (p.symbol ? '<span class="slug">' + esc(p.symbol) + '</span>' : '') + '</td>' +
        '<td class="l">' + esc(p.category) + '</td><td class="num">' + money(p.tvl_usd) + '</td>' +
        '<td class="num">' + money(p.mcap_usd) + '</td><td class="num">' + p.ratio.toFixed(3) + '×</td></tr>';
    }).join('') + '</tbody></table>';

  // ---- detail view ----------------------------------------------------------
  function factor(label, value, barPct, explain) {
    return '<div class="factor"><span>' + label + '</span><b>' + value + '</b>' +
      '<div class="bar"><i style="width:' + Math.max(2, Math.min(100, barPct)) + '%"></i></div>' +
      '<p>' + explain + '</p></div>';
  }

  function renderDetail(r) {
    var cal = null;
    R.calibration.rows.forEach(function (c) { if (c.category === r.category) cal = c; });
    var steps = r.farm_steps.map(function (step) {
      var at = step.indexOf('Cost:');
      if (at < 0) return '<li>' + esc(step) + '</li>';
      return '<li>' + esc(step.slice(0, at)) + '<span class="cost">' + esc(step.slice(at)) + '</span></li>';
    }).join('');
    $('detail-view').innerHTML =
      '<button class="back" id="back">← Back to the board</button>' +
      '<section class="panel">' +
        '<div class="detail-head"><div>' +
          '<h2>' + esc(r.name) + (r.watchlist ? '<span class="badge watch">WATCHLIST</span>' : '<span class="badge early">EARLY</span>') + '</h2>' +
          '<p class="note">Rank #' + r.rank + ' of ' + R.rows.length + ' · ' + esc(r.category) + ' · ' +
            esc(r.chains.slice(0, 4).join(', ') || 'no chain listed') +
            (r.chains.length > 4 ? ' +' + (r.chains.length - 4) + ' more chains' : '') +
            ' · records no token in the ' + esc(R.as_of) + ' snapshot</p>' +
        '</div><div class="big-implied"><b>' + money(r.implied_value_usd) + '</b><span>implied value · radar ' + r.radar_score + '/100 · confidence ' + r.confidence + '</span></div></div>' +
        '<div class="factors">' +
          factor('TVL (snapshot)', money(r.tvl_usd), 100 * Math.min(1, Math.log10(Math.max(10, r.tvl_usd)) / 10),
            'The base everything scales from, as recorded on ' + esc(R.as_of) + '.') +
          factor('Peer multiple', r.peer_multiple.toFixed(3) + '×', 100 * r.peer_multiple / 0.85,
            cal && cal.peers > 0
              ? 'Median mcap/TVL of ' + cal.peers + ' live ' + esc(r.category) + ' peers (' + cal.median_ratio.toFixed(3) + '×), shrunk toward the global median.'
              : 'No live ' + esc(r.category) + ' peer in the snapshot, so the global median multiple applies.') +
          factor('Momentum', r.momentum_mult.toFixed(3) + '×', 100 * (r.momentum_mult - 0.84) / 0.4,
            r.change_7d == null ? 'No 7-day change reported; treated as flat.' : 'TVL moved ' + (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '% in 7 days.') +
          factor('Maturity', r.maturity_mult.toFixed(3) + '×', 100 * r.maturity_mult,
            r.age_days == null ? 'No listing date reported; a neutral 0.86× applies.' : 'Tracked for ' + r.age_days + ' days with no token recorded.') +
          factor('Breadth', r.breadth_mult.toFixed(3) + '×', 100 * (r.breadth_mult - 1) / 0.12,
            'TVL spread over ' + r.chains.length + (r.chains.length === 1 ? ' chain.' : ' chains.')) +
        '</div>' +
        '<p class="note">' + money(r.tvl_usd) + ' × ' + r.peer_multiple.toFixed(3) + ' × ' + r.momentum_mult.toFixed(3) +
          ' × ' + r.maturity_mult.toFixed(3) + ' × ' + r.breadth_mult.toFixed(3) + ' = <b>' + money(r.implied_value_usd) +
          '</b>. That is the model\'s claim if the record stayed as it is, not a launch prediction.</p>' +
      '</section>' +
      '<section class="panel"><h2>Farm plan — $' + r.capital_usd + ' working capital, ' + r.hold_days + '-day hold</h2>' +
        '<p class="note">Sized to the protocol\'s TVL tier and age. Costs are gas and fees on top of the working capital, which stays yours to withdraw.</p>' +
        '<ol class="steps">' + steps + '</ol></section>' +
      '<section class="panel"><h2>Snapshot record</h2><div class="raw">' +
        '<div><span>Slug</span><b>' + esc(r.slug) + '</b></div>' +
        '<div><span>Category</span><b>' + esc(r.category) + '</b></div>' +
        '<div><span>Chains</span><b>' + esc(r.chains.join(', ') || '—') + '</b></div>' +
        '<div><span>TVL</span><b>' + money(r.tvl_usd) + '</b></div>' +
        '<div><span>7-day change</span><b>' + (r.change_7d == null ? 'not reported' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(2) + '%') + '</b></div>' +
        '<div><span>Listed</span><b>' + esc(r.listed_at || 'not reported') + '</b></div>' +
        '<div><span>Token recorded</span><b>none (mcap, gecko id, symbol all null)</b></div>' +
        '<div><span>Confidence</span><b>' + r.confidence + '</b></div>' +
      '</div></section>';
    $('back').addEventListener('click', function () { location.hash = ''; });
  }

  // ---- routing --------------------------------------------------------------
  function route() {
    var hash = location.hash || '';
    if (hash.indexOf('#p/') === 0) {
      var slug = decodeURIComponent(hash.slice(3));
      var found = null;
      R.rows.forEach(function (r) { if (r.slug === slug) found = r; });
      if (found) {
        $('board-view').hidden = true;
        $('model').hidden = true;
        $('detail-view').hidden = false;
        renderDetail(found);
        window.scrollTo(0, 0);
        return;
      }
    }
    $('detail-view').hidden = true;
    $('model').hidden = false;
    $('board-view').hidden = false;
    if (hash.indexOf('#f/') === 0) {
      var cat = decodeURIComponent(hash.slice(3));
      if (categories.indexOf(cat) >= 0) {
        state.cat = cat;
        $('cat').value = cat;
      }
    }
    renderBoard();
  }
  window.addEventListener('hashchange', route);
  route();
})();
