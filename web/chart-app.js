// Page glue: loads data from the service API and hands it to the chart (chart-core.js through window.tv* globals).
(() => {
  const $ = s => document.querySelector(s);
  const API = '/api/v1';
  const TF_MINUTES = { M1: 1, M5: 5, M15: 15, M30: 30, H1: 60, H4: 240, D1: 1440, W1: 10080 };
  const fmt = n => n == null ? '—' : Number(n).toFixed(2);

  let symbol = null, symbols = [], payload = null, loggedIn = false, polling = false, anonymous = false;
  let epoch = 0;                       // bumps when the symbol changes so late responses are dropped
  let clock = { ms: NaN, receivedAt: 0, stale: true };
  let lastZonesAt = 0, lastValidatedAt = 0, lastAlgoAt = 0, lastAlgoTf = "", lastPositionsAt = 0, chartBusy = false, quoteBusy = false;

  // ------------------------------------------------------------------ http
  class AuthError extends Error {}
  async function api(path, options = {}) {
    const res = await fetch(API + path, { cache: 'no-store', credentials: 'same-origin', ...options });
    if (res.status === 401) throw new AuthError('authentication required');
    if (res.status === 304) return null;
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(body.error || res.statusText);
    return body;
  }
  const q = () => `symbol=${encodeURIComponent(symbol)}`;

  // ------------------------------------------------------------------ login
  function showLogin(message = '') {
    loggedIn = false;
    $('#login').hidden = false;
    $('#login-error').textContent = message;
    $('#login-password').focus();
  }
  $('#login-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    try {
      await api('/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('#login-password').value }) });
      $('#login-password').value = '';
      $('#login').hidden = true;
      start();
    } catch (err) { $('#login-error').textContent = err.message; }
  });
  $('#logout').addEventListener('click', async () => {
    try { await api('/logout', { method: 'POST' }); } catch (_) { /* cookie is cleared server side */ }
    location.reload();
  });

  // ------------------------------------------------------------------ theme
  function applyTheme(name, save) {
    document.documentElement.dataset.theme = name;
    if (save) try { localStorage.setItem('theme', name); } catch (_) { /* private mode */ }
    const dark = name === 'dark', button = $('#theme-toggle');
    button.textContent = dark ? '☀' : '☾';
    button.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    button.setAttribute('aria-pressed', String(dark));
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0f141b' : '#f4f6fa');
  }
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', false);
  $('#theme-toggle').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true));

  // ------------------------------------------------------------------ candle clock
  function setClock(tickTime, stale) {
    const ms = Date.parse(tickTime || '');
    clock = { ms, receivedAt: ms === clock.ms && Number.isFinite(ms) ? clock.receivedAt : Date.now(), stale: Boolean(stale) || !Number.isFinite(ms) };
  }
  function barEndMs(bar, tf) {
    const start = Date.parse(bar?.time || '');
    if (!Number.isFinite(start)) return NaN;
    if (tf === 'MN1') { const d = new Date(start); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); }
    const minutes = TF_MINUTES[tf];
    return Number.isFinite(minutes) ? start + minutes * 60000 : NaN;
  }
  function updateCountdown() {
    const el = $('#chart-countdown'); if (!el || !payload) return;
    const tf = document.querySelector('[data-tv-tf].active')?.dataset.tvTf || 'M1';
    const bars = payload.charts?.[tf] || [], bar = bars[bars.length - 1];
    if (!bar?.forming) { el.textContent = `${tf} · waiting for live candle`; return; }
    if (clock.stale || !Number.isFinite(clock.ms)) { el.textContent = `${tf} · quote stale`; return; }
    const left = Math.max(0, Math.ceil((barEndMs(bar, tf) - (clock.ms + Date.now() - clock.receivedAt)) / 1000));
    const d = Math.floor(left / 86400), h = Math.floor(left % 86400 / 3600), m = Math.floor(left % 3600 / 60), s = left % 60;
    const p = n => String(n).padStart(2, '0');
    el.textContent = `${d ? d + 'd ' : ''}${p(h)}:${p(m)}:${p(s)}`;
  }
  setInterval(updateCountdown, 250);

  // ------------------------------------------------------------------ data
  function setBadge(text, stale) {
    const badge = $('#feed-badge');
    badge.textContent = text;
    badge.className = 'badge ' + (stale ? 'stale' : 'live');
  }
  function renderFeed(feed) {
    $('#bid').textContent = fmt(feed?.bid); $('#ask').textContent = fmt(feed?.ask);
    setClock(feed?.tick_time, feed?.stale);
    if (feed?.bid != null) document.title = `${fmt(feed.bid)}${feed.stale ? ' (stale)' : ''} · ${symbol}`;
    setBadge(feed?.stale ? 'Quote stale' : 'Live', feed?.stale);
    const stamp = $('#chart-live-time');
    if (stamp) stamp.textContent = `${fmt(feed?.bid)} · ${feed?.tick_time ? new Date(feed.tick_time).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST' : '—'}`;
  }

  function mergeTail(tail) {
    // Returns false when the tail does not touch what is cached (the page slept); the caller then reloads in full.
    for (const [tf, rows] of Object.entries(tail.charts || {})) {
      const have = payload.charts[tf];
      if (!have || !have.length) { payload.charts[tf] = rows; continue; }
      const lastT = Date.parse(have[have.length - 1].time);
      if (Date.parse(rows[0].time) > lastT + 1000 && rows.length >= 3 && !have.some(b => b.time === rows[0].time)) return false;
      for (const row of rows) {
        const t = Date.parse(row.time), n = have.length;
        if (t === Date.parse(have[n - 1].time)) have[n - 1] = row;
        else if (t > Date.parse(have[n - 1].time)) have.push(row);
        else { const i = have.findIndex(b => b.time === row.time); if (i >= 0) have[i] = row; }
      }
      have.forEach((b, i) => { if (b.forming && i < have.length - 1) delete b.forming; });
    }
    payload.feed = tail.feed;
    return true;
  }

  function render(resetWindow) {
    if (!payload) return;
    window.tvData = payload;
    if (window.tvChartRender) window.tvChartRender(payload);
    else window.tvData = payload;
    renderFeed(payload.feed);
  }

  async function loadChart(full) {
    if (chartBusy) return;
    chartBusy = true; const mine = epoch;
    try {
      const tail = full || !payload ? null : await api(`/chart?${q()}&tail=3`);
      if (mine !== epoch) return;
      if (tail && mergeTail(tail)) { render(false); return; }
      const data = await api(`/chart?${q()}`);
      if (mine !== epoch || !data) return;
      payload = data;
      render(true);
    } catch (err) {
      if (err instanceof AuthError) return showLogin();
      setBadge(err.message, true);
    } finally { chartBusy = false; }
  }

  async function loadQuote() {
    if (quoteBusy || !payload) return;
    quoteBusy = true; const mine = epoch;
    try {
      const feed = await api(`/quote?${q()}`);
      if (mine !== epoch) return;
      payload.feed = feed;
      renderFeed(feed);
      window.tvChartUpdateQuote?.(feed.bid);
    } catch (err) { if (err instanceof AuthError) showLogin(); } finally { quoteBusy = false; }
  }

  async function loadZones(force) {
    const now = Date.now(), mine = epoch;
    try {
      if (force || now - lastZonesAt > 15000) {
        lastZonesAt = now;
        const [finder, edits] = await Promise.all([api(`/zones?${q()}`).catch(() => null), api(`/zones/edits?${q()}`).catch(() => null)]);
        if (mine !== epoch) return;
        if (finder) window.tvFinderPayload = finder;
        if (edits) window.tvZoneEdits = edits;
      }
      // zones made by the code (tools/swing_zones.py) for the timeframe on screen; the server recomputes them
      // when a new candle of that timeframe closes
      const activeTf = () => document.querySelector('[data-tv-tf].active')?.dataset.tvTf || 'M15';
      const tf = activeTf();
      if (tf !== lastAlgoTf) window.tvAlgoZones = null;   // never show another timeframe's zones
      if (force || tf !== lastAlgoTf || now - lastAlgoAt > 60000) {
        lastAlgoAt = now; lastAlgoTf = tf;
        const algo = await api(`/zones/algo?${q()}&tf=${encodeURIComponent(tf)}`).catch(() => null);
        // a slow reply for a timeframe that is no longer on screen is dropped; a failed one is retried next poll
        if (mine === epoch && algo && activeTf() === tf) window.tvAlgoZones = algo;
        else if (!algo && lastAlgoTf === tf) lastAlgoAt = 0;
      }
      if (force || now - lastValidatedAt > 60000) {
        lastValidatedAt = now;
        const validated = await api(`/zones/validated?${q()}`).catch(() => null);
        if (mine === epoch && validated) window.tvZonePayload = validated;
      }
      window.tvChartUpdateOverlays?.();
    } catch (_) { /* zones are optional */ }
  }

  async function loadPositions(force) {
    const now = Date.now(), mine = epoch;
    if (!force && now - lastPositionsAt < 5000) return;
    lastPositionsAt = now;
    try {
      const out = await api(`/positions?${q()}`);
      if (mine !== epoch) return;
      window.tvChartTrades = out.positions || [];
      window.tvChartUpdateTrades?.();
    } catch (_) { /* positions are optional */ }
  }

  window.tvSaveZoneEdit = async op => {
    try {
      const out = await api(`/zones/edits?${q()}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(op) });
      window.tvZoneEdits = out; window.tvChartUpdateOverlays?.();
      loadZones(true);
      return out;
    } catch (err) {
      if (err instanceof AuthError) showLogin('Session expired');
      else alert(`Zone not saved: ${err.message}`);
      return false;
    }
  };

  // ------------------------------------------------------------------ symbols
  function chooseSymbol(name) {
    if (!name || name === symbol) return;
    epoch++; symbol = name; payload = null;
    window.tvInstrument = name; window.tvChartTrades = []; window.tvFinderPayload = null; window.tvZonePayload = null;
    window.tvZoneEdits = { zones: [], removed: [] };
    lastZonesAt = lastValidatedAt = lastPositionsAt = 0;
    try { localStorage.setItem('chartSymbol', name); } catch (_) { /* private mode */ }
    const url = new URL(location.href); url.searchParams.set('symbol', name); history.replaceState(null, '', url);
    $('#instrument-select').value = name;
    $('#tv-symbol-name').textContent = name; $('#tv-series-title').textContent = name;
    window.tvChartRebindInstrument?.();
    loadChart(true); loadZones(true); loadPositions(true);
  }
  $('#instrument-select').addEventListener('change', ev => chooseSymbol(ev.target.value));

  async function start() {
    if (polling) return;
    try {
      const list = (await api('/symbols')).symbols || [];
      symbols = list; window.tvSymbols = list;
      $('#instrument-select').innerHTML = list.map(s => `<option value="${s}">${s}</option>`).join('');
      const wanted = new URL(location.href).searchParams.get('symbol') || localStorage.getItem('chartSymbol');
      loggedIn = true; $('#logout').hidden = anonymous;
      if (!list.length) { setBadge('No data yet', true); return setTimeout(start, 5000); }
      polling = true;
      chooseSymbol(list.includes(wanted) ? wanted : list[0]);
      setInterval(() => { if (loggedIn) loadChart(false); }, 3000);
      setInterval(() => { if (loggedIn) loadQuote(); }, 1000);
      setInterval(() => { if (loggedIn) { loadZones(false); loadPositions(false); } }, 5000);
      // a timeframe switch fetches that timeframe's algo zones at once
      document.querySelectorAll('[data-tv-tf]').forEach(b => b.addEventListener('click', () => setTimeout(() => loadZones(false), 50)));
    } catch (err) {
      if (err instanceof AuthError) showLogin(); else { setBadge(err.message, true); setTimeout(start, 5000); }
    }
  }

  (async () => {
    try {
      const session = await api('/session');
      if (!session.authenticated) return showLogin();
      anonymous = Boolean(session.anonymous);
      start();
    } catch (err) { setBadge(err.message, true); }
  })();
})();
