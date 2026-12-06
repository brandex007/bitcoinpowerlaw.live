/* Bitcoin & BTC Treasury Analyzer — front end (D3 v7 for drawing; every number comes from calc.js) */
import { DAY, GENESIS, PL_FIT_START, days, clamp, at, atStrict, lastIndexAtOrBefore, parseDay, trailingAccumulation, trailingGrowthPct, sma200w, ampTarget, buildTarget, rsi, claimsRisk, cebe, powerLawFit, deriveTreasury, project, fmt, netFiatClaims } from './calc.js';
import { renderBitcoinPage, renderBitcoinHero, initBitcoinControls } from './bitcoin.js';
const d3 = window.d3;
const $ = s => document.querySelector(s);
const M = { l: 76, r: 140 };
// phones: narrower shared margins so the plot area keeps most of the width (desktop keeps 76 / 140)
const fitMargins = () => { const narrow = ($('main')?.clientWidth || innerWidth) < 700; M.l = narrow ? 50 : 76; M.r = narrow ? 92 : 140; return narrow; };            // shared horizontal margins → every row lines up on the same x
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const fDate = d3.utcFormat('%b %-d, %Y');
const fMonth = d3.utcFormat('%b %Y');
const ORDER = ['MSTR', 'ASST', '3350', 'SWC', 'ALCPB'];
// shareable URLs: bitcoinpowerlaw.live/mstr, /asst, /swc … (a few common aliases accepted)
const URL_ALIAS = { strategy: 'MSTR', microstrategy: 'MSTR', strive: 'ASST', tswcf: 'SWC', smarterweb: 'SWC', metaplanet: '3350', mtplf: '3350', capitalb: 'ALCPB', cptlf: 'ALCPB' };
const safeDecodePath = () => { try { return decodeURIComponent(location.pathname.replace(/^\/+|\/+$/g, '')).toLowerCase(); } catch { return ''; } };
const tickerFromPath = () => { const seg = safeDecodePath(); if (!seg) return null; const t = URL_ALIAS[seg] || seg.toUpperCase(); return ORDER.includes(t) ? t : null; };
const pageFromPath = () => { const seg = safeDecodePath(); if (!seg || seg === 'bitcoin') return 'bitcoin'; return tickerFromPath() || seg === 'treasury' ? 'treasury' : 'bitcoin'; };
const pathFor = t => '/' + t.toLowerCase();

const state = {
  page: pageFromPath(),
  companies: null, btc: [], ticker: tickerFromPath() || (ORDER.includes(URL_ALIAS[String(localGet('ticker')).toLowerCase()] || localGet('ticker')) ? URL_ALIAS[String(localGet('ticker')).toLowerCase()] || localGet('ticker') : 'MSTR'), tr: null, stock: null, D: null,
  model: localGet('model') || 'sp2026', xmode: localGet('xmode') || 'log', range: 'treasury', win: null, animate: true,
  plRange: localGet('plRange') || 'all', cycFilter: null, cycScale: localGet('cycScale') || 'log',
  whaleInt: localGet('whaleInt2') || 'week', whaleUnit: localGet('whaleUnit2') || 'mcap', whaleWin: localGet('whaleWin2') || 'all',
  whales: null, whalesLoading: false, whalesError: null,
  btcWeekly: null, btcWeeklyLoading: false, taWin: localGet('taWin') || '4y', taScale: localGet('taScale') || 'log',
};
const rowsReg = [];
function localGet(k) { try { return localStorage.getItem('bta.' + k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem('bta.' + k, v); } catch { /* ignore */ } }
const bis = { right: (arr, t) => lastIndexAtOrBefore(arr, t) + 1 };

// ---------------- data ----------------
async function getJSON(u) {
  const r = await fetch(u);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText || `HTTP ${r.status}`);
  return j;
}

function btcCtx() {
  return {
    state, d3, $, css, esc, info, safeUrl, frame, yAxis, logTicks, glow, vgrad, animatePath,
    endLabels, legend, readout, overlay, heatZ, trimWin, showTip, hideTip, emptyNote,
    today, fDate, fMonth, drawRsiBand, smaTxt, rsiTxt, M, fitMargins, localGet, localSet,
    makeX, timeTicks, tickFmt, drawGauge, getJSON, rowsReg,
  };
}

function getTopbarOffset() {
  const tb = document.querySelector('.topbar');
  return tb && getComputedStyle(tb).position === 'sticky' ? tb.getBoundingClientRect().height : 0;
}
function scrollToSection(secId, { flash = false, smooth = false } = {}) {
  const sec = secId ? document.getElementById(secId) : null;
  if (!sec || sec.closest('[hidden]')) return false;
  const top = Math.max(0, sec.getBoundingClientRect().top + window.scrollY - getTopbarOffset() - 14);
  window.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
  updateActiveSecLink();
  if (flash) {
    sec.classList.remove('sec-flash');
    void sec.offsetWidth;
    sec.classList.add('sec-flash');
  }
  return true;
}
const TARGET_SECTIONS = {
  bitcoin: new Set(['row-pl', 'row-ta', 'row-cycle', 'row-whales']),
  treasury: new Set(['projector', 'row-cebe', 'row-stock', 'row-obl']),
};
function requestedSection() {
  const q = new URLSearchParams(location.search).get('section');
  const h = location.hash.replace(/^#/, '');
  return q || h || null;
}

async function navigateTo(page, { ticker, push = true, section = null } = {}) {
  const pageChanged = state.page !== page;
  state.page = page;
  $('#page-bitcoin').hidden = page !== 'bitcoin';
  $('#page-treasury').hidden = page !== 'treasury';
  document.querySelectorAll('#pageNav .nav-tab').forEach(a => {
    const active = a.dataset.page === page;
    a.classList.toggle('on', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-page-only]').forEach(el => { el.hidden = el.dataset.pageOnly !== page; });
  const navT = $('#pageNav a[data-page="treasury"]');
  const targetTicker = ticker || state.ticker;
  if (navT) navT.href = pathFor(targetTicker);
  if ($('#datePill')) $('#datePill').hidden = true;
  hideTip();

  const secTarget = section && TARGET_SECTIONS[page]?.has(section) ? section : null;
  const urlSuffix = pageChanged && !secTarget ? '' : (location.search + (secTarget ? '#' + secTarget : location.hash));

  if (page === 'bitcoin') {
    if (location.pathname !== '/' && location.pathname !== '/bitcoin') {
      history[push ? 'pushState' : 'replaceState']({ page: 'bitcoin' }, '', '/' + urlSuffix);
    } else if (pageChanged && push && location.hash) {
      history.replaceState({ page: 'bitcoin' }, '', '/' + urlSuffix);
    }
    state.animate = true;
    renderBitcoinPage(btcCtx());
    state.animate = false;
    if (secTarget) requestAnimationFrame(() => scrollToSection(secTarget, { flash: Boolean(new URLSearchParams(location.search).get('share')) }));
    else { if (pageChanged) window.scrollTo(0, 0); requestAnimationFrame(updateActiveSecLink); }
    return;
  }

  if (!state.tr || (ticker && ticker !== state.ticker)) {
    await loadTreasury(targetTicker, { push });
  } else {
    if (location.pathname !== pathFor(state.ticker)) {
      history[push ? 'pushState' : 'replaceState']({ page: 'treasury', ticker: state.ticker }, '', pathFor(state.ticker) + urlSuffix);
    } else if (pageChanged && push && location.hash) {
      history.replaceState({ page: 'treasury', ticker: state.ticker }, '', pathFor(state.ticker) + urlSuffix);
    }
    renderAll();
  }
  if (secTarget) requestAnimationFrame(() => scrollToSection(secTarget, { flash: Boolean(new URLSearchParams(location.search).get('share')) }));
  else { if (pageChanged) window.scrollTo(0, 0); requestAnimationFrame(updateActiveSecLink); }
}

// ---------------- data health (footer): feed freshness, stale fallbacks, filings ↔ CEBE parity ----------------
const FEED_LABEL = { companies: 'CEBE feed', btc: 'BTC daily', btcWeekly: 'Weekly candles', whales: 'On-chain whales' };
const ageTxt = s => (s == null ? '—' : s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 2 * 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`);
function dataStatusPills(st) {
  const pill = (cls, txt, title) => `<span class="pill ${cls}" title="${esc(title)}"><i></i>${esc(txt)}</span>`;
  const feeds = Object.entries(st?.feeds || {}).filter(([, f]) => f?.cached).map(([k, f]) => {
    const label = FEED_LABEL[k] || k;
    if (f.stale) return pill('warn', `${label} · cached copy`, `The last refresh failed (${f.error || 'error'}), so the copy from ${ageTxt(f.ageSec)} is being served.`);
    if (f.overdue) return pill('warn', `${label} · ${ageTxt(f.ageSec)}`, `Older than twice its refresh interval (${ageTxt(f.ttlSec).replace(' ago', '')}).`);
    return pill('ok', `${label} · ${ageTxt(f.ageSec)}`, `${f.source || label}${f.ttlSec ? ` · refreshed every ${ageTxt(f.ttlSec).replace(' ago', '')}` : ''}`);
  });
  const filings = (st?.tickers || Object.keys(st?.sync || {})).filter(t => st?.sync?.[t]).map(t => { const x = st.sync[t];
    const rec = st.reconciliation?.[t];
    const where = `${x.source}: ${x.filings ?? 0} documents, latest ${x.lastRow || '—'}`;
    if (x.errors > 0) return pill('warn', `${t} · ${x.errors} unreadable`, `${where}. Unreadable documents are retried every 30 minutes.`);
    if (rec && !rec.ok && rec.maxDriftPct >= 2) return pill('warn', `${t} · Δ ${rec.maxDriftPct.toFixed(1)}% vs CEBE`, `${where}. ${rec.diffs.filter(d => d.flagged).map(d => `${d.field} ${d.driftPct >= 0 ? '+' : ''}${d.driftPct}%`).join(' · ')} (filing ${rec.filingDate || '—'} vs CEBE ${rec.cebeDate || '—'})`);
    if (x.running && !x.filings) return pill('info', `${t} · loading`, where);
    return pill('ok', `${t} · ${x.lastRow || '—'}`, `${where}${rec?.ok ? ' · matches the CEBE snapshot within 1%' : rec ? ` · within ${rec.maxDriftPct.toFixed(1)}% of the CEBE snapshot` : ''}`);
  });
  return { feeds, filings };
}
async function loadDataStatus() {
  const el = $('#dataStatus'); if (!el) return;
  try {
    const { feeds, filings } = dataStatusPills(await getJSON('/api/status'));
    el.innerHTML = `<span class="foot-status-h">Data status</span>${feeds.join('')}<span class="foot-status-sep" aria-hidden="true"></span>${filings.join('')}`;
  } catch { el.innerHTML = ''; }
}

async function boot() {
  wireControls();
  loadDataStatus(); setTimeout(loadDataStatus, 20e3); setInterval(loadDataStatus, 5 * 60e3); // again once the page's own feeds have loaded
  const [companies, btc] = await Promise.all([getJSON('/api/companies'), getJSON('/api/btc')]);
  state.companies = companies;
  state.btc = (btc.rows || []).map(([t, p]) => ({ t, p }));
  state.btcSource = btc.source;
  // append live price as today's point
  if (companies.btc_price_live) {
    const lt = Date.parse(companies.btc_price_live_as_of || companies.as_of);
    if (Number.isFinite(lt) && (!state.btc.length || lt > state.btc.at(-1).t)) state.btc.push({ t: lt, p: companies.btc_price_live, live: true });
  }
  const sel = $('#ticker');
  const list = ORDER.map(t => companies.companies.find(c => c.ticker === t)).filter(Boolean);
  sel.innerHTML = list.map(c => `<option value="${esc(c.ticker)}">${esc(c.name)} · ${esc(c.ticker)}</option>`).join('');
  if (!list.find(c => c.ticker === state.ticker)) state.ticker = list[0]?.ticker || 'MSTR';
  sel.value = state.ticker;
  const reqSec = requestedSection();
  const routeTicker = tickerFromPath();
  if (!routeTicker && reqSec && TARGET_SECTIONS.treasury.has(reqSec) && state.page === 'bitcoin') {
    state.page = 'treasury';
  }
  refitModel();
  initBitcoinControls(btcCtx());
  if (!state.ticking) { state.ticking = true; startLiveTicker(); }
  await navigateTo(state.page, { ticker: routeTicker || state.ticker, push: false, section: reqSec });
}

async function loadTreasury(ticker, { push = false, keepRange = false } = {}) {
  const seq = (loadTreasury.seq = (loadTreasury.seq || 0) + 1);
  state.ticker = ticker; localSet('ticker', ticker);
  $('#rows')?.querySelector('.load-err')?.remove();
  const navT = $('#pageNav a[data-page="treasury"]');
  if (navT) navT.href = pathFor(ticker);
  // keep the address bar on the selected treasury when on the treasury page
  if (state.page === 'treasury' && location.pathname !== pathFor(ticker)) {
    history[push ? 'pushState' : 'replaceState']({ page: 'treasury', ticker }, '', pathFor(ticker) + location.search + location.hash);
  }
  $('#ticker').value = ticker;
  skeletons();
  try {
    const [tr, stock] = await Promise.all([getJSON(`/api/treasury/${ticker}`), getJSON(`/api/stock/${ticker}`).catch(() => null)]);
    if (loadTreasury.seq !== seq) return;
    state.tr = tr; state.stock = stock;
    clearTimeout(state.poll);
    if (tr.edgar?.running) state.poll = setTimeout(async function tick() {
      if (loadTreasury.seq !== seq || state.ticker !== ticker) return;
      const st = await getJSON(`/api/edgar/${ticker}`).catch(() => null);
      if (loadTreasury.seq !== seq || state.ticker !== ticker) return;
      if (st && !st.running) { await loadTreasury(ticker, { push: false, keepRange: true }); return; }
      if (st) { state.tr.edgar = { ...state.tr.edgar, ...st }; if (state.page === 'treasury') { state.tickRender = true; renderHero(); state.tickRender = false; } }
      state.poll = setTimeout(tick, 2500);
    }, 2500);
    state.D = deriveTreasury({ btc: state.btc, tr: state.tr, stock: state.stock });
    state.animate = true;
    if (!keepRange) setRange(state.range, false);
    if (state.page === 'treasury') renderAll();
  } catch (e) {
    if (loadTreasury.seq !== seq) return;
    console.error('loadTreasury', e);
    $('#rows').querySelector('.load-err')?.remove();
    $('#rows').insertAdjacentHTML('afterbegin', `<div class="glass load-err" style="padding:18px 22px;color:var(--critical)">Failed to load ${esc(ticker)}: ${esc(e.message)}.</div>`);
  }
}

function refitModel() { state.pl = powerLawFit(state.btc, state.model); state.sma = sma200w(state.btc.filter(d => !d.live)); state.rsi = rsi(state.btc); }

// ---------------- window / x-scale ----------------
const today = () => state.btc.at(-1)?.t ?? Date.now();
function setRange(r, rerender = true) {
  state.range = r;
  document.querySelectorAll('#range button').forEach(b => b.classList.toggle('on', b.dataset.r === r));
  const T = today(), D = state.D;
  const tEra = Math.max(PL_FIT_START, (D?.first ?? T - 1095 * DAY) - 2 * DAY); // the treasury's own start (first purchase), not earlier history
  state.win = r === '2y' ? [T - 730 * DAY, T + 30 * DAY] : r === '1y' ? [T - 365 * DAY, T + 20 * DAY]
    : r === 'all' ? [PL_FIT_START, T + 120 * DAY] : r === 'proj' ? [tEra, Date.UTC(2032, 11, 31)] : [tEra, T + 60 * DAY];
  if (rerender) { renderRows(); syncBrush(); }
}

function makeX(inner, win = state.win, linearX = false) {
  const [t0, t1] = win;
  let f;
  if (!linearX && state.xmode === 'log') {
    const s = d3.scaleLog().domain([days(t0), days(t1)]).range([0, inner]);
    f = t => s(Math.max(1, days(t))); f.invert = px => GENESIS + s.invert(px) * DAY;
  } else {
    const s = d3.scaleUtc().domain([t0, t1]).range([0, inner]);
    f = t => s(t); f.invert = px => +s.invert(px);
  }
  f.inner = inner; f.t0 = t0; f.t1 = t1;
  return f;
}
function timeTicks(x) {
  const [t0, t1] = [x.t0, x.t1];
  const y0 = new Date(t0).getUTCFullYear(), y1 = new Date(t1).getUTCFullYear();
  const levels = [[1, 12], [2, 6], [4, 3], [12, 1]]; // per year: count, month step
  let best = null;
  for (const [, step] of levels) {
    const ticks = [];
    for (let y = y0; y <= y1 + 1; y++) for (let m = 0; m < 12; m += step) { const t = Date.UTC(y, m, 1); if (t >= t0 && t <= t1) ticks.push(t); }
    const gaps = ticks.slice(1).map((t, i) => x(t) - x(ticks[i]));
    if (ticks.length >= 2 && d3.min(gaps) >= 64) best = ticks; else if (best) break;
  }
  if (!best) { // thin yearly ticks greedily from the right (log time compresses the right edge)
    const ys = []; for (let y = y1 + 1; y >= y0; y--) { const t = Date.UTC(y, 0, 1); if (t >= t0 && t <= t1) ys.push(t); }
    best = []; let last = Infinity;
    for (const t of ys) { if (last - x(t) >= 46) { best.unshift(t); last = x(t); } }
  }
  return best;
}
const tickFmt = t => { const d = new Date(t); return d.getUTCMonth() === 0 ? String(d.getUTCFullYear()) : d3.utcFormat("%b ’%y")(d); };

// ---------------- frame ----------------
function frame(id, bands, win = null, { linearX = false } = {}) { // win: this row's own time window (default: the shared navigator window)
  const el = $('#ch-' + id);
  el.innerHTML = '';
  for (let i = rowsReg.length - 1; i >= 0; i--) if (rowsReg[i].id === id) rowsReg.splice(i, 1);
  const w = Math.max(280, el.clientWidth);
  const inner = w - M.l - M.r;
  const top = 12, axisH = 26;
  let y = 0; const B = {};
  for (const b of bands) { B[b.key] = { y0: y, h: b.h }; y += b.h + (b.gap ?? 0); }
  const H = top + y + axisH;
  const svg = d3.select(el).append('svg').attr('width', w).attr('height', H).attr('role', 'img');
  const defs = svg.append('defs');
  const g = svg.append('g').attr('transform', `translate(${M.l},${top})`);
  const x = makeX(inner, win || state.win, linearX);
  const clipId = `clip-${id}`;
  defs.append('clipPath').attr('id', clipId).append('rect').attr('x', 0).attr('y', -4).attr('width', inner).attr('height', y + 8);
  // vertical grid + x axis
  const ticks = timeTicks(x);
  const gg = g.append('g').attr('class', 'grid');
  gg.selectAll('line').data(ticks).join('line').attr('x1', x).attr('x2', x).attr('y1', 0).attr('y2', y);
  const ax = g.append('g').attr('class', 'axis').attr('transform', `translate(0,${y})`);
  ax.selectAll('text').data(ticks).join('text').attr('x', x).attr('y', 17).attr('text-anchor', 'middle').text(tickFmt);
  // today line
  const T = today();
  if (T > x.t0 && T < x.t1) {
    g.append('line').attr('class', 'today-line').attr('x1', x(T)).attr('x2', x(T)).attr('y1', -6).attr('y2', y);
    if (x.t1 - T > 60 * DAY && x(x.t1) - x(T) > 56) g.append('text').attr('class', 'today-text').attr('x', x(T) + 5).attr('y', 4).text('TODAY');
  }
  const plot = g.append('g').attr('clip-path', `url(#${clipId})`);
  return { el, svg, defs, g, plot, x, w, inner, B, H: y, id, own: !!win };
}
function yAxis(F, y, band, opts = {}) {
  const ticks = opts.ticks || y.ticks(opts.n || 4);
  const gy = F.g.append('g').attr('class', 'grid').attr('transform', `translate(0,${band.y0})`);
  gy.selectAll('line').data(ticks).join('line').attr('x1', 0).attr('x2', F.inner).attr('y1', y).attr('y2', y)
    .attr('stroke-dasharray', d => (opts.zero != null && d === opts.zero ? null : '1 3')).attr('stroke-opacity', d => (opts.zero != null && d === opts.zero ? 2.4 : 1));
  const ax = F.g.append('g').attr('class', 'axis').attr('transform', `translate(0,${band.y0})`);
  ax.selectAll('text').data(ticks).join('text').attr('x', -12).attr('y', d => y(d) + 4).attr('text-anchor', 'end').text(opts.fmt || fmt.axUsd);
  if (opts.label) F.g.append('text').attr('class', 'sub-label').attr('x', -M.l + (M.l < 60 ? 8 : 22)).attr('y', band.y0 + band.h / 2).attr('transform', `rotate(-90 ${-M.l + (M.l < 60 ? 8 : 22)} ${band.y0 + band.h / 2})`).attr('text-anchor', 'middle').text(opts.label);
}
function logTicks([lo, hi], dense = false) {
  const out = [];
  for (let k = Math.floor(Math.log10(lo)); k <= Math.ceil(Math.log10(hi)); k++) for (const m of (dense && hi / lo < 30 ? [1, 1.5, 2, 3, 5, 7] : [1, 2, 5])) { const v = m * 10 ** k; if (v >= lo && v <= hi) out.push(v); }
  return out.length > 9 ? out.filter(v => Math.abs(Math.log10(v) % 1) < 1e-9) : out;
}
function glow(F, id, std = 3) {
  if (document.documentElement.dataset.theme === 'light') std = 0.4;
  const f = F.defs.append('filter').attr('id', id).attr('x', '-20%').attr('y', '-50%').attr('width', '140%').attr('height', '200%');
  f.append('feGaussianBlur').attr('stdDeviation', std).attr('result', 'b');
  const m = f.append('feMerge'); m.append('feMergeNode').attr('in', 'b'); m.append('feMergeNode').attr('in', 'SourceGraphic');
}
function vgrad(F, id, color, o0, o1) {
  const lg = F.defs.append('linearGradient').attr('id', id).attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 1);
  lg.append('stop').attr('offset', 0).attr('stop-color', color).attr('stop-opacity', o0);
  lg.append('stop').attr('offset', 1).attr('stop-color', color).attr('stop-opacity', o1);
}
function animatePath(sel) {
  if (!state.animate) return sel;
  sel.each(function () { const L = this.getTotalLength?.() || 0; if (L) { this.style.setProperty('--len', L); this.classList.add('draw'); } });
  return sel;
}
function endLabels(F, items, { minY = 6, maxY = F.H - 4 } = {}) {
  items = items.filter(d => isFinite(d.y)).map(d => ({ ...d, y0: d.y0 ?? d.y })).sort((a, b) => a.y - b.y);
  if (!items.length) return;
  for (let i = 1; i < items.length; i++) if (items[i].y - items[i - 1].y < 14) items[i].y = items[i - 1].y + 14;
  if (items.at(-1).y > maxY) {
    items[items.length - 1].y = maxY;
    for (let i = items.length - 2; i >= 0; i--) {
      if (items[i + 1].y - items[i].y < 14) items[i].y = items[i + 1].y - 14;
    }
  }
  if (items[0].y < minY) {
    items[0].y = minY;
    for (let i = 1; i < items.length; i++) {
      if (items[i].y - items[i - 1].y < 14) items[i].y = Math.min(maxY, items[i - 1].y + 14);
    }
  }
  const g = F.g.append('g');
  items.forEach(d => {
    g.append('circle').attr('cx', F.inner + 6).attr('cy', d.y0).attr('r', 2.5).attr('fill', d.color);
    g.append('text').attr('class', 'end-label').attr('x', F.inner + 13).attr('y', d.y + 4).attr('fill', d.color).text(d.text);
  });
}
function legend(id, items) {
  const el = $('#lg-' + id); if (!el) return;
  el.hidden = !items.length; // no key to show (e.g. every overlay switched off): drop the row instead of leaving a gap
  el.innerHTML = items.map(i => {
    const sw = i.type === 'dot' ? `<svg width="12" height="12"><circle cx="6" cy="6" r="5" fill="${i.color}" stroke="${css('--bg')}" stroke-width="1.5"/></svg>`
      : i.type === 'area' ? `<svg width="16" height="10"><rect width="16" height="10" rx="2" fill="${i.color}" fill-opacity="${i.op ?? 0.45}"/></svg>`
      : i.type === 'grad' ? `<svg width="44" height="8"><defs><linearGradient id="lg${i.id}"><stop offset="0" stop-color="${css('--cool')}"/><stop offset=".5" stop-color="${i.mid || css('--neutral')}"/><stop offset="1" stop-color="${css('--warm')}"/></linearGradient></defs><rect width="44" height="8" rx="4" fill="url(#lg${i.id})"/></svg>`
      : `<svg width="22" height="8"><line x1="0" x2="22" y1="4" y2="4" stroke="${i.color}" stroke-width="${i.w || 2}" ${i.dash ? `stroke-dasharray="${i.dash}"` : ''}/></svg>`;
    return `<span class="lg">${sw}${i.label}</span>`;
  }).join('');
}
function readout(id, date, rows) {
  $('#ro-' + id).innerHTML = `<div class="rd">${date ? fDate(new Date(date)) : ''}</div>` + rows.map(([k, v]) => `<span class="rk">${k}</span><span class="rv">${v}</span>`).join('');
}
const divZ = () => d3.scaleLinear().domain([-1.6, 0, 1.6]).range([css('--cool'), css('--neutral'), css('--warm')]).clamp(true);
const heatZ = () => d3.scaleLinear().domain([-1.6, 0, 1.6]).range([css('--cool'), css('--btc'), css('--warm')]).clamp(true);
const inWin = (arr, x, pad = 0) => arr.filter(d => d.t >= x.t0 - pad && d.t <= x.t1 + pad);
function trimWin(arr, x) { // keep one point either side so lines run to the edge
  const i0 = Math.max(0, bis.right(arr, x.t0) - 2), i1 = Math.min(arr.length, bis.right(arr, x.t1) + 1);
  return arr.slice(i0, i1);
}

// ---------------- tooltip & crosshair ----------------
const tip = $('#tip');
function showTip(html, ev) {
  tip.innerHTML = html; tip.hidden = false;
  const r = tip.getBoundingClientRect();
  let X = ev.clientX + 16, Y = ev.clientY + 16;
  if (X + r.width > innerWidth - 8) X = ev.clientX - r.width - 16;
  if (Y + r.height > innerHeight - 8) Y = ev.clientY - r.height - 16;
  tip.style.left = Math.max(8, X) + 'px'; tip.style.top = Math.max(8, Y) + 'px';
}
const hideTip = () => { tip.hidden = true; };
function overlay(F, focusFn) {
  const xh = F.g.append('line').attr('class', 'xhair').attr('y1', 0).attr('y2', F.H).style('display', 'none');
  const fg = F.g.append('g').attr('class', 'focus');
  const reg = {
    id: F.id, x: F.x, svg: F.svg, own: F.own,
    focus(t) {
      fg.selectAll('*').remove();
      if (t == null) { xh.style('display', 'none'); focusFn(null, fg); return; }
      xh.style('display', null).attr('x1', F.x(t)).attr('x2', F.x(t));
      focusFn(t, fg);
    },
  };
  const existingIdx = rowsReg.findIndex(r => r.id === F.id);
  if (existingIdx >= 0) rowsReg[existingIdx] = reg; else rowsReg.push(reg);
  F.g.insert('rect', ':first-child').attr('width', F.inner).attr('height', F.H).attr('fill', 'transparent');
  F.g.style('cursor', 'crosshair')
    .on('pointermove', ev => { const [px] = d3.pointer(ev, F.g.node()); broadcast(F.x.invert(clamp(px, 0, F.inner)), ev, reg); })
    .on('pointerleave', () => broadcast(null));
  focusFn(null, fg);
  return reg;
}
function broadcast(t, ev, from = null) {
  // rows whose window does not reach t (hovering 2013 on the full-history power law) show today's values instead
  rowsReg.forEach(r => r.focus(t != null && (t < r.x.t0 || t > r.x.t1) ? null : t));
  const pill = $('#datePill');
  if (t == null || !rowsReg.length) { pill.hidden = true; return; }
  // the date pill sits on the hovered row's time axis (the power-law row has its own, full-history one)
  const r0 = from || rowsReg.find(r => !r.own) || rowsReg[0];
  const box = r0.svg.node().getBoundingClientRect();
  pill.hidden = false; pill.textContent = fDate(new Date(t));
  pill.style.left = `${clamp(box.left + M.l + r0.x(t), 56, Math.max(56, innerWidth - 56))}px`;
  pill.style.top = `${Math.max(78, $('.topbar').getBoundingClientRect().bottom + 8)}px`;
}

// ---------------- rows ----------------
function renderRows() {
  fitMargins();
  rowsReg.length = 0;
  hideTip();
  [rowStock, rowCebe, rowObligations].forEach(fn => {
    try { fn(); } catch (e) { console.error(fn.name, e); }
  });
  if ($('#ovReset')) $('#ovReset').disabled = state.range === 'treasury';
  $('#ovWindow').textContent = `${fMonth(new Date(state.win[0]))} → ${fMonth(new Date(state.win[1]))} · ${state.xmode === 'log' ? 'log time' : 'calendar time'}`;
  state.animate = false;
}

// weekly RSI(14) band: 70 / 30 guides, overbought / oversold shaded; returns its y-scale
function drawRsiBand(F, rows, rb) {
  const { x, inner } = F;
  const yr = d3.scaleLinear().domain([0, 100]).range([rb.h, 0]);
  yAxis(F, yr, rb, { ticks: [30, 50, 70], fmt: v => String(v), label: 'RSI' });
  const rg = F.plot.append('g').attr('transform', `translate(0,${rb.y0})`);
  rg.append('rect').attr('x', 0).attr('width', inner).attr('y', yr(100)).attr('height', yr(70) - yr(100)).attr('fill', css('--warm')).attr('fill-opacity', 0.06);
  rg.append('rect').attr('x', 0).attr('width', inner).attr('y', yr(30)).attr('height', yr(0) - yr(30)).attr('fill', css('--sma')).attr('fill-opacity', 0.08);
  const rw = trimWin(rows, x);
  if (rw.length > 1) {
    const rl = d3.line().curve(d3.curveMonotoneX).x(d => x(d.t)).y(d => yr(d.v));
    const rid = `rsi-grad-${F.id || 'x'}`;
    const rgr = F.defs.append('linearGradient').attr('id', rid).attr('gradientUnits', 'userSpaceOnUse').attr('x1', 0).attr('x2', 0).attr('y1', yr(100)).attr('y2', yr(0));
    [[0, css('--warm')], [0.3, css('--warm')], [0.3, css('--text-2')], [0.7, css('--text-2')], [0.7, css('--sma')], [1, css('--sma')]].forEach(([o, c]) => rgr.append('stop').attr('offset', o).attr('stop-color', c));
    rg.append('path').attr('d', rl(rw)).attr('fill', 'none').attr('stroke', `url(#${rid})`).attr('stroke-width', 1.5);
  }
  return yr;
}
// small (i) tooltip next to an input label: hover, focus or tap to read
const YEAR = 365.25 * DAY, dayKeyUTC = t => Math.floor(t / DAY) * DAY, isoDay = t => new Date(t).toISOString().slice(0, 10);
const esc = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const safeUrl = u => { const s = String(u || '').trim(); return /^https?:\/\//i.test(s) ? s : null; };
const info = t => `<span class="info" tabindex="0" role="note" aria-label="${esc(t)}" data-tip="${esc(t)}">i</span>`;
// caution badge (!): same hover / focus tip as (i), but stays visible on phones, where tapping it shows the text
const caution = t => `<span class="spec" tabindex="0" role="note" aria-label="${esc(t)}" data-tip="${esc(t)}">!</span>`;
const BUILD_CAUTION = 'Very speculative. This build-up path is our assumption, not company guidance: amplification moving in a straight line from today’s level to 30% over one year, then held at 30% whatever BTC does (credit is never repaid, so a company already above 30% just waits for a rising BTC price to bring it down). None of these companies has stated this path, and whether it happens depends on demand for their preferred shares, credit terms and market conditions. Change it under Edit playbook.';
const rsiTxt = (rows, t) => { const r = atStrict(rows, t); return r ? `${r.v.toFixed(0)}${r.v >= 70 ? ' · overbought' : r.v <= 30 ? ' · oversold' : ''}` : '—'; };
const smaTxt = (t, b) => {
  const m = atStrict(state.sma, t);
  if (!m) return 'n/a · needs 200 weeks of prices';
  return `${fmt.axUsd(m.v)}${b ? ` · ${fmt.spct((b.p / m.v - 1) * 100, 1)}` : ''}`;
};
function emptyNote(F, band, text) {
  F.g.append('text').attr('class', 'empty-note').attr('x', F.inner / 2).attr('y', band.y0 + band.h / 2).attr('text-anchor', 'middle').text(text);
}

function rowStock() {
  const F = frame('stock', [{ key: 'main', h: 280 }]);
  const { x } = F, D = state.D, mb = F.B.main;
  const st = trimWin(D.stockRows, x);
  const dd = trimWin(D.daily, x).filter(d => d.navps > 0);
  if (!st.length) { emptyNote(F, mb, 'No share-price history available for this ticker'); }
  const yMax = Math.max(d3.max(st, d => d.p) || 1, d3.max(dd, d => d.navps) || 0) * 1.08;
  const y = d3.scaleLinear().domain([0, yMax]).nice(5).range([mb.h, 0]);
  yAxis(F, y, mb, { n: 5, zero: 0 });
  glow(F, 'stk-glow', 2.5);
  animatePath(F.plot.append('path').attr('d', d3.line().x(d => x(d.t)).y(d => y(d.p))(st)).attr('fill', 'none').attr('stroke', css('--text')).attr('stroke-width', 1.6).attr('filter', 'url(#stk-glow)'));
  F.plot.append('path').attr('d', d3.line().x(d => x(d.t)).y(d => y(d.navps))(dd)).attr('fill', 'none').attr('stroke', css('--btc')).attr('stroke-width', 1.6);
  for (const s of state.stock?.splits || []) if (s.t > x.t0 && s.t < x.t1) {
    F.plot.append('line').attr('x1', x(s.t)).attr('x2', x(s.t)).attr('y1', mb.h - 22).attr('y2', mb.h).attr('stroke', css('--muted'));
    F.plot.append('text').attr('class', 'sub-label').attr('x', x(s.t) + 4).attr('y', mb.h - 14).text(`${s.label} split`);
  }
  legend('stock', [
    { color: css('--text'), label: `${state.ticker} share price (USD${state.stock?.nativeCurrency && state.stock.nativeCurrency !== 'USD' ? `, from ${state.stock.nativeCurrency}` : ''})`, w: 1.6 },
    { color: css('--btc'), label: 'CEBE NAV per share', w: 1.6 },
  ]);
  overlay(F, (t, fg) => {
    const tt = t ?? today();
    const s = atStrict(D.stockRows, tt), d = atStrict(D.daily, Math.min(tt, today()));
    const nav = d && d.navps > 0 ? d : null;
    if (t != null) {
      if (s) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(s.t)).attr('cy', y(s.p)).attr('r', 4).attr('fill', css('--text'));
      if (nav) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(nav.t)).attr('cy', y(nav.navps)).attr('r', 4).attr('fill', css('--btc'));
    }
    const mn = s && nav ? s.p / nav.navps : null;
    readout('stock', tt, [
      ['Share price', s ? fmt.price(s.p) : '—'], ['CEBE NAV / share', nav ? fmt.price(nav.navps) : d && d.scp >= 100 ? '$0 · claims ≥ BTC' : '—'],
      ['Premium', mn ? fmt.pct((mn - 1) * 100) : '—'], ['CEBE mNAV', mn ? fmt.x(mn) : '—'],
    ]);
  });
}

function rowCebe() {
  const F = frame('cebe', [{ key: 'main', h: 300 }]);
  const { x } = F, D = state.D, mb = F.B.main;
  const dd = trimWin(D.daily, x);
  if (!dd.length) emptyNote(F, mb, 'No CEBE history in this window');
  const y = d3.scaleLinear().domain([0, (d3.max(dd, d => d.bps) || 1) * 1.1]).nice(5).range([mb.h, 0]);
  yAxis(F, y, mb, { n: 5, zero: 0, fmt: v => (v ? d3.format('.3~s')(v) : '0') });
  // hatch pattern for senior claims
  const pat = F.defs.append('pattern').attr('id', 'hatch').attr('patternUnits', 'userSpaceOnUse').attr('width', 6).attr('height', 6).attr('patternTransform', 'rotate(45)');
  pat.append('rect').attr('width', 6).attr('height', 6).attr('fill', css('--warm')).attr('fill-opacity', 0.1);
  pat.append('line').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 6).attr('stroke', css('--warm')).attr('stroke-opacity', 0.45).attr('stroke-width', 1.4);
  vgrad(F, 'cebe-g', css('--btc'), 0.38, 0.02);
  const def = d => d.cebe != null && d.bps != null;
  F.plot.append('path').attr('d', d3.area().defined(def).x(d => x(d.t)).y0(d => y(d.cebe)).y1(d => y(d.bps))(dd)).attr('fill', 'url(#hatch)');
  F.plot.append('path').attr('d', d3.area().defined(def).x(d => x(d.t)).y0(mb.h).y1(d => y(d.cebe))(dd)).attr('fill', 'url(#cebe-g)');
  F.plot.append("path").attr("d", d3.line().defined(def).curve(d3.curveStepAfter).x(d => x(d.t)).y(d => y(d.bps))(dd)).attr('fill', 'none').attr('stroke', css('--text-2')).attr('stroke-width', 1.2);
  glow(F, 'cebe-glow', 3);
  animatePath(F.plot.append('path').attr('d', d3.line().defined(def).x(d => x(d.t)).y(d => y(d.cebe))(dd)).attr('fill', 'none').attr('stroke', css('--btc')).attr('stroke-width', 2).attr('filter', 'url(#cebe-glow)'));
  // filing snapshots
  const qSet = new Set(D.qEnds.map(s => s.t));
  const snaps = inWin(D.snaps, x).filter(s => qSet.has(s.t) || (s.offCebe != null && s.q === 'CEBE')).map(s => {
    const dd0 = atStrict(D.daily, s.t);
    const official = s.offCebe != null && s.q === 'CEBE';
    return { ...s, v: official ? s.offCebe : dd0?.cebe, official };
  }).filter(s => s.v != null);
  F.plot.append('g').selectAll('circle').data(snaps).join('circle').attr('cx', s => x(s.t)).attr('cy', s => y(s.v)).attr('r', s => (s.official ? 5 : 4))
    .attr('fill', s => (s.official ? css('--btc') : css('--bg'))).attr('stroke', css('--btc')).attr('stroke-width', 1.8)
    .on('pointerenter pointermove', (ev, s) => showTip(`<div class="tt-h">${fDate(new Date(s.t))} · filing snapshot</div>
      <div class="tt-r"><span>CEBE sats / share</span><b>${fmt.sats(s.v)}</b></div>
      <div class="tt-r"><span>Gross BPS</span><b>${fmt.sats((s.h / s.sh) * 1e8)}</b></div>
      <div class="tt-r"><span>BTC</span><b>${fmt.btc(s.h)}</b></div><div class="tt-r"><span>Shares</span><b>${d3.format('.4~s')(s.sh)}</b></div>
      <div class="tt-r"><span>Net senior claims</span><b>${fmt.usd(s.net)}</b></div>
      <div style="margin-top:4px;color:var(--muted)">${s.official ? `CEBE snapshot basis${s.offPrice ? ` @ ${fmt.price(s.offPrice)}` : ''}` : 'computed with the CEBE formula at that day’s BTC price'}${s.q && s.q !== 'CEBE' ? ' · ' + esc(s.q.toLowerCase()) : ''}</div>`, ev))
    .on('pointerleave', hideTip);
  const last = D.daily.at(-1);
  if (last && last.t <= x.t1 && last.bps != null && last.cebe != null) endLabels(F, [
    { y: y(last.bps), text: `BPS ${d3.format('.3~s')(last.bps)}`, color: css('--text-2') },
    { y: y(last.cebe), text: `CEBE ${d3.format('.3~s')(last.cebe)}`, color: css('--btc') },
  ]);
  legend('cebe', [
    { color: css('--text-2'), label: 'Gross BTC per share (sats)', w: 1.4 },
    { color: css('--btc'), label: 'CEBE sats / share · CEBE formula marked daily', w: 2 },
    { type: 'area', color: css('--warm'), label: 'Senior claims (bitcoin spoken for)' },
    { type: 'dot', color: css('--btc'), label: 'Quarter-end snapshot' },
  ]);
  overlay(F, (t, fg) => {
    const tt = Math.min(t ?? today(), today());
    const d = atStrict(D.daily, tt);
    if (t != null && d) {
      if (d.bps != null) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(d.t)).attr('cy', y(d.bps)).attr('r', 3.5).attr('fill', css('--text-2'));
      if (d.cebe != null) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(d.t)).attr('cy', y(d.cebe)).attr('r', 4.5).attr('fill', css('--btc'));
    }
    readout('cebe', tt, [
      ['Gross BPS', d && d.bps != null ? `${fmt.sats(d.bps)} sats` : '—'], ['CEBE / share', d && d.cebe != null ? `${fmt.sats(d.cebe)} sats` : '—'],
      ['Senior claims', d && d.scp != null ? fmt.pct(d.scp) : '—'], ['Equity owns', d && d.scp != null ? fmt.pct(100 - d.scp) : '—'],
      ['Amplification', d && d.amp != null ? fmt.x(d.amp) : '—'],
    ]);
  });
}

// per-instrument obligations: stacked layer per note / loan / preferred series ("All"), or one instrument picked from the dropdown
function oblLayers() {
  const D = state.D, I = state.tr.instrumentsTimeline || [];
  const step = pts => t => { const i = bis.right(pts, t) - 1; return i >= 0 ? pts[i].v : 0; };
  if (I.length) return I.map(i => {
    const pts = i.points.map(p => ({ t: parseDay(p.date), v: p.v }));
    const ev = i.events.map(e => ({ t: parseDay(e.date), amt: e.amt, label: e.label, kind: e.kind, url: e.url }));
    return { key: i.key, name: i.name, cls: i.cls, rate: i.rate, pts, ev, v: step(pts), cur: pts.at(-1)?.v ?? 0, peak: d3.max(pts, p => p.v) || 0, first: pts.find(p => p.v > 0)?.t };
  });
  // fallback (licensed / curated history without per-instrument detail): one layer per class
  return [['debt', 'Debt', 'debt'], ['pref', 'Preferred', 'preferred']].map(([f, name, cls]) => {
    const pts = D.snaps.map(s => ({ t: s.t, v: s[f] }));
    const ev = D.events.filter(e => (e.cls === 'preferred') === (cls === 'preferred')).map(e => ({ t: e.t, amt: e.amt, label: e.name, kind: e.amt >= 0 ? 'issue' : 'retire', url: e.url }));
    return { key: f, name, cls, rate: null, pts, ev, v: step(pts), cur: pts.at(-1)?.v ?? 0, peak: d3.max(pts, p => p.v) || 0, first: pts[0]?.t, aggregate: true };
  });
}
function oblColors(L) {
  const debt = L.filter(l => l.cls === 'debt'), pref = L.filter(l => l.cls !== 'debt');
  const shade = (list, c0, c1) => list.forEach((l, i) => { l.color = d3.interpolateRgb(c0, c1)(list.length > 1 ? i / (list.length - 1) : 0.5); });
  const b = css('--blue'), v = css('--violet');
  shade(debt, d3.color(b).darker(0.7).formatHex(), d3.color(b).brighter(0.9).formatHex());
  shade(pref, d3.color(v).darker(0.5).formatHex(), '#e07ad0');
}
const oblEvName = e => (e.kind === 'atm' ? e.label : e.kind === 'retire' ? 'Retired' : e.kind === 'repurchase' ? 'Repurchased' : e.label);
function fillOblSelect(L) {
  const sel = $('#oblInst'); if (!sel) return;
  if (state.oblInst !== 'all' && !L.some(l => l.key === state.oblInst)) state.oblInst = 'all';
  const opt = l => `<option value="${esc(l.key)}"${state.oblInst === l.key ? ' selected' : ''}>${esc(l.name)}${l.rate != null ? ` · ${typeof l.rate === 'number' ? +l.rate.toFixed(3) + '%' : esc(l.rate)}` : ''} — ${l.cur > 0 ? fmt.axUsd(l.cur) : 'retired'}</option>`;
  const debt = L.filter(l => l.cls === 'debt'), pref = L.filter(l => l.cls !== 'debt');
  sel.innerHTML = `<option value="all"${state.oblInst === 'all' ? ' selected' : ''}>All instruments (${L.length})</option>`
    + (debt.length ? `<optgroup label="Debt">${debt.map(opt).join('')}</optgroup>` : '')
    + (pref.length ? `<optgroup label="Preferred">${pref.map(opt).join('')}</optgroup>` : '');
  sel.onchange = () => { state.oblInst = sel.value; rowObligations(); };
}
function rowObligations() {
  const F = frame('obl', [{ key: 'main', h: 260, gap: 22 }, { key: 'sub', h: 70 }]);
  const { x } = F, D = state.D, mb = F.B.main, sb = F.B.sub, T = today();
  state.oblInst ??= 'all';
  const L = oblLayers(); oblColors(L); fillOblSelect(L);
  const one = state.oblInst !== 'all' ? L.find(l => l.key === state.oblInst) : null;
  const cCash = css('--aqua');
  // sample dates: every change point in or near the window, plus the window edges
  const tEnd = Math.min(T, x.t1);
  const ts = [...new Set([x.t0, tEnd, ...L.flatMap(l => l.pts.map(p => p.t)), ...D.snaps.map(s => s.t)].filter(t => t >= x.t0 && t <= tEnd))].sort((a, b) => a - b);
  const cashAt = t => { const s = atStrict(D.snaps, t); return s ? s.cash + s.strc : 0; };
  // bitcoin-denominated claims (e.g. Smarter Convert) count at that day's BTC price
  const netAt = t => { const s = atStrict(D.snaps, t); if (!s) return null; const X = +s.r?.btc_claim_static || 0; return s.net + (X ? X * (at(state.btc, t)?.p || 0) : 0); };
  const show = one ? [one] : L.filter(l => ts.some(t => l.v(t) > 0));
  const stack = ts.map(t => { let acc = 0; const o = { t }; for (const l of show) { o[l.key + '0'] = acc; acc += l.v(t); o[l.key + '1'] = acc; } o.total = acc; o.cash = one ? 0 : cashAt(t); o.net = netAt(t); return o; });
  const hi = Math.max(d3.max(stack, d => d.total) || 0, one ? 0 : d3.max(stack, d => d.net) || 0, 1) * 1.12, loV = one ? 0 : -(d3.max(stack, d => d.cash) || 0) * 1.12;
  const y = d3.scaleLinear().domain([Math.min(0, loV), hi]).nice(5).range([mb.h, 0]);
  yAxis(F, y, mb, { n: 5, zero: 0 });
  const g = F.plot.append('g');
  const area = (k0, k1) => d3.area().curve(d3.curveStepAfter).x(d => x(d.t)).y0(d => y(d[k0])).y1(d => y(d[k1]));
  const tipLayer = (l, t) => {
    const v = l.v(t);
    return `<div class="tt-h"><span class="sw" style="background:${esc(l.color)}"></span>${esc(l.name)}</div>
      <div class="tt-r"><span>Outstanding ${fDate(new Date(t))}</span><b>${fmt.usd(v)}</b></div>
      ${l.rate != null ? `<div class="tt-r"><span>Rate</span><b>${typeof l.rate === 'number' ? +l.rate.toFixed(3) + '%' : esc(l.rate)}</b></div>` : ''}
      <div class="tt-r"><span>Today</span><b>${l.cur > 0 ? fmt.usd(l.cur) : 'retired'}</b></div>
      ${!one && !l.aggregate ? '<div style="margin-top:4px;color:var(--muted)">click to show only this instrument</div>' : ''}`;
  };
  for (const l of show) {
    g.append('path').datum(l).attr('d', area(l.key + '0', l.key + '1')(stack)).attr('fill', l.color).attr('fill-opacity', one ? 0.35 : 0.72)
      .attr('stroke', css('--bg')).attr('stroke-width', one ? 0 : 1).style('cursor', l.aggregate ? null : 'pointer')
      .on('pointerenter pointermove', function (ev) { d3.select(this).attr('fill-opacity', one ? 0.45 : 0.95); const [px] = d3.pointer(ev, F.g.node()); showTip(tipLayer(l, x.invert(clamp(px, 0, F.inner))), ev); })
      .on('pointerleave', function () { d3.select(this).attr('fill-opacity', one ? 0.35 : 0.72); hideTip(); })
      .on('click', () => { if (one || l.aggregate) return; state.oblInst = l.key; hideTip(); rowObligations(); });
  }
  if (one) {
    animatePath(g.append('path').attr('d', d3.line().curve(d3.curveStepAfter).x(d => x(d.t)).y(d => y(d[one.key + '1']))(stack)).attr('fill', 'none').attr('stroke', one.color).attr('stroke-width', 2.2));
  } else {
    g.append('path').attr('d', d3.area().curve(d3.curveStepAfter).x(d => x(d.t)).y0(y(0)).y1(d => y(-d.cash))(stack)).attr('fill', cCash).attr('fill-opacity', 0.4);
    animatePath(g.append('path').attr('d', d3.line().defined(d => d.net != null).curve(d3.curveStepAfter).x(d => x(d.t)).y(d => y(d.net))(stack)).attr('fill', 'none').attr('stroke', css('--text')).attr('stroke-width', 1.8).style('pointer-events', 'none'));
  }
  // end labels: biggest outstanding layers + net + cash
  const lastS = stack.at(-1);
  if (lastS && x.t1 >= T - DAY) {
    const items = show.filter(l => l.v(lastS.t) > 0).sort((a, b) => b.v(lastS.t) - a.v(lastS.t)).slice(0, one ? 1 : 6)
      .map(l => ({ y: y((lastS[l.key + '0'] + lastS[l.key + '1']) / 2), text: `${l.name.replace(/ (Convertible|Senior Secured) Notes/, m => m.includes('Secured') ? ' secured' : ' conv.').replace(/ · .*/, '')} ${fmt.axUsd(l.v(lastS.t))}`, color: l.color }));
    if (!one && lastS.net != null) items.push({ y: y(lastS.net), text: `Net ${fmt.axUsd(lastS.net)}`, color: css('--text') });
    if (!one && lastS.cash) items.push({ y: y(-lastS.cash / 2), text: `Cash ${fmt.axUsd(lastS.cash)}`, color: cCash });
    endLabels(F, items);
  }
  if (!stack.length || !show.length) emptyNote(F, mb, one ? `${one.name} was not outstanding in this window` : 'No obligations in this window');
  // sub: event lane — ▲ issued / sold above the line, ▼ retired / repurchased below; size = amount
  const evs = (one ? [one] : show).flatMap(l => l.ev.filter(e => e.t >= x.t0 && e.t <= x.t1 && Math.abs(e.amt) > 0).map(e => ({ ...e, l })));
  const mA = d3.max(evs, e => Math.abs(e.amt)) || 1;
  const rr = d3.scaleSqrt().domain([0, mA]).range([3, one ? 10 : 8]);
  const sg = F.plot.append('g').attr('transform', `translate(0,${sb.y0})`);
  const mid = sb.h / 2;
  sg.append('line').attr('x1', 0).attr('x2', F.inner).attr('y1', mid).attr('y2', mid).attr('stroke', css('--grid')).attr('stroke-width', 1.2);
  F.g.append('text').attr('class', 'sub-label').attr('x', -10).attr('y', sb.y0 + mid - 12).attr('text-anchor', 'end').text('▲ added');
  F.g.append('text').attr('class', 'sub-label').attr('x', -10).attr('y', sb.y0 + mid + 20).attr('text-anchor', 'end').text('▼ retired');
  const tri = (up, r) => up ? `M0,${-r * 1.15}L${r},${r * 0.75}L${-r},${r * 0.75}Z` : `M0,${r * 1.15}L${r},${-r * 0.75}L${-r},${-r * 0.75}Z`;
  sg.selectAll('path.ev').data(evs.sort((a, b) => Math.abs(b.amt) - Math.abs(a.amt))).join('path').attr('class', 'ev')
    .attr('transform', e => `translate(${x(e.t)},${e.amt >= 0 ? mid - 6 - rr(e.amt) : mid + 6 + rr(-e.amt)})`)
    .attr('d', e => tri(e.amt >= 0, rr(Math.abs(e.amt)))).attr('fill', e => e.l.color).attr('fill-opacity', 0.9).attr('stroke', css('--bg')).attr('stroke-width', 1)
    .style('cursor', e => (safeUrl(e.url) ? 'pointer' : null))
    .on('pointerenter pointermove', (ev, e) => showTip(`<div class="tt-h"><span class="sw" style="background:${esc(e.l.color)}"></span>${esc(e.l.name)}</div>
      <div class="tt-r"><span>${fDate(new Date(e.t))}</span><b>${e.amt >= 0 ? '+' : '−'}${fmt.usd(Math.abs(e.amt))}</b></div>
      <div style="margin-top:2px">${esc(oblEvName(e))}</div>
      <div style="margin-top:4px;color:var(--muted)">Outstanding after: ${fmt.usd(e.l.v(e.t))}${safeUrl(e.url) ? ' · click to open the filing' : ''}</div>`, ev))
    .on('pointerleave', hideTip)
    .on('click', (ev, e) => { const u = safeUrl(e.url); if (u) window.open(u, '_blank', 'noopener'); });
  if (one) { // label each event in single-instrument view, skipping collisions
    const placed = [];
    evs.filter(e => e.kind !== 'atm').sort((a, b) => Math.abs(b.amt) - Math.abs(a.amt)).forEach(e => {
      const px = x(e.t), txt = `${e.amt >= 0 ? '+' : '−'}${fmt.axUsd(Math.abs(e.amt))}`;
      if (placed.some(p => Math.abs(p - px) < 46)) return; placed.push(px);
      sg.append('text').attr('class', 'end-label').attr('fill', css('--text-2')).attr('x', px + rr(Math.abs(e.amt)) + 4).attr('y', e.amt >= 0 ? mid - 8 : mid + 18).text(txt);
    });
  }
  if (!evs.length) emptyNote(F, sb, 'No issuance or retirement events in this window');
  // header + legend
  $('#oblTitle').textContent = one ? one.name : L[0]?.aggregate ? 'Debt and preferred stacked over time' : 'Every note, loan and preferred series, stacked';
  $('#oblDesc').textContent = one
    ? `Outstanding ${one.cls === 'debt' ? 'principal' : 'liquidation preference'} over time. Click a marker to open the filing.`
    : `One layer per note, loan or preferred series; cash nets below zero. ▲ added · ▼ retired. Click a layer to isolate it.`;
  legend('obl', one
    ? [{ type: 'area', color: one.color, op: 0.6, label: `${one.name} outstanding` }, { type: 'dot', color: one.color, label: '▲ added · ▼ retired (size = amount)' }]
    : [{ type: 'area', color: d3.color(css('--blue')).formatHex(), op: 0.72, label: 'Debt — one shade per note / loan' },
       { type: 'area', color: css('--violet'), op: 0.72, label: 'Preferred — one shade per series' },
       { type: 'area', color: cCash, op: 0.4, label: 'Cash + STRC held (netted)' },
       { color: css('--text'), label: 'Net senior claims', w: 1.8 }]);
  overlay(F, (t, fg) => {
    const tt = Math.min(t ?? T, T);
    if (one) {
      const v = one.v(tt);
      if (t != null) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(tt)).attr('cy', y(v)).attr('r', 4).attr('fill', one.color);
      const evd = one.ev.filter(e => e.t <= tt).at(-1);
      readout('obl', tt, [['Outstanding', fmt.usd(v)], ['Rate', one.rate != null ? (typeof one.rate === 'number' ? +one.rate.toFixed(3) + '%' : esc(one.rate)) : '—'],
        ['Peak', fmt.usd(one.peak)], ['First seen', one.first ? fDate(new Date(one.first)) : '—'], ['Last event', evd ? `${evd.amt >= 0 ? '+' : '−'}${fmt.axUsd(Math.abs(evd.amt))} · ${fDate(new Date(evd.t))}` : '—'],
        ['Status', one.cur > 0 ? 'outstanding' : 'retired']]);
      return;
    }
    const s = atStrict(D.snaps, tt);
    if (t != null && s) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(tt)).attr('cy', y(netAt(tt))).attr('r', 4).attr('fill', css('--text'));
    const live = show.filter(l => l.v(tt) > 0);
    readout('obl', tt, [
      ['Debt', s ? fmt.usd(s.debt) : '—'], ['Preferred', s ? fmt.usd(s.pref) : '—'], ['Cash + STRC', s ? fmt.usd(s.cash + s.strc) : '—'],
      ['Net senior claims', s ? `${fmt.usd(netAt(tt))}${+s.r?.btc_claim_static ? ` (incl. ${fmt.btc(+s.r.btc_claim_static)} owed in bitcoin)` : ''}` : '—'], ['Instruments outstanding', L[0]?.aggregate ? '—' : String(live.length)],
    ]);
  });
}

// ---------------- hero, overview, projector, fleet ----------------
function drawGauge(sel, z) {
  const el = $(sel); if (!el) return;
  const W = Math.max(240, el.clientWidth || 340), H = 56;
  const gs = d3.select(el).html('').append('svg').attr('width', W).attr('height', H);
  const xs = d3.scaleLinear().domain([-3, 3]).range([8, W - 8]).clamp(true);
  const gid = `gg-${sel.replace(/[^a-z0-9]/gi, '')}`;
  const lg = gs.append('defs').append('linearGradient').attr('id', gid);
  [[0, '--cool'], [0.5, '--btc'], [1, '--warm']].forEach(([o, c]) => lg.append('stop').attr('offset', o).attr('stop-color', css(c)));
  gs.append('rect').attr('x', 8).attr('y', 24).attr('width', W - 16).attr('height', 6).attr('rx', 3).attr('fill', `url(#${gid})`).attr('opacity', 0.85);
  [-2, -1, 0, 1, 2].forEach(v => {
    gs.append('line').attr('x1', xs(v)).attr('x2', xs(v)).attr('y1', 20).attr('y2', 34).attr('stroke', css('--bg')).attr('stroke-width', 2);
    gs.append('text').attr('x', xs(v)).attr('y', 50).attr('text-anchor', 'middle').attr('fill', css('--muted')).attr('font', '10.5px JetBrains Mono').attr('font-size', 10.5).attr('font-family', 'JetBrains Mono').text(v === 0 ? 'fair' : `${v > 0 ? '+' : '−'}${Math.abs(v)}σ`);
  });
  const mk = gs.append('g').attr('transform', `translate(${xs(z)},27)`);
  mk.append('circle').attr('r', 9).attr('fill', css('--text')).attr('fill-opacity', 0.15);
  mk.append('circle').attr('r', 5.5).attr('fill', css('--text')).attr('stroke', css('--btc')).attr('stroke-width', 2.5);
  gs.append('text').attr('x', clamp(xs(z), 30, W - 30)).attr('y', 11).attr('text-anchor', 'middle').attr('fill', css('--text')).attr('font-size', 11).attr('font-family', 'JetBrains Mono').text(fmt.sig(z));
}

function renderHero() {
  const pl = state.pl, last = state.btc.at(-1), cfeed = state.companies;
  if (!last || !pl || !cfeed) return;
  const z = pl.z(last.t, last.p), fair = pl.fair(last.t), s2 = 10 ** (2 * pl.sigma);
  $('#btcPrice').textContent = fmt.price(last.p);
  const smaL = state.sma.at(-1), smaD = smaL ? (last.p / smaL.v - 1) * 100 : null;
  $('#btcMeta').innerHTML = `Power-law fair <b>${fmt.price(fair)}</b> · <b>${fmt.x(last.p / fair)}</b> of fair<br/>${smaL ? `200-week SMA <b>${fmt.price(smaL.v)}</b> · <b class="${smaD >= 0 ? 'up' : 'down'}">${fmt.spct(smaD, 1)}</b> ${smaD >= 0 ? 'above' : 'below'}<br/>` : ''}${state.rsi.length ? `Weekly RSI <b>${state.rsi.at(-1).v.toFixed(0)}</b>${state.rsi.at(-1).v >= 70 ? ' · overbought' : state.rsi.at(-1).v <= 30 ? ' · oversold' : ''}<br/>` : ''}Corridor −2σ <b>${fmt.price(fair / s2)}</b> · +2σ <b>${fmt.price(fair * s2)}</b><br/><span style="color:var(--muted);font-size:11.5px">${last.live ? `live ${esc(last.src || cfeed.btc_price_live_source || '')} · ${new Date(last.t).toUTCString().slice(17, 25)} UTC` : fDate(new Date(last.t))}</span>`;
  drawGauge('#gauge', z);

  // treasury card
  const tr = state.tr, c = tr.company, D = state.D;
  $('#tcName').innerHTML = `${esc(c.name)}<small>${esc(c.ticker)}</small>`;
  $('#tcEyebrow').textContent = `Treasury · CEBE snapshot as of ${c.as_of}`;
  const src = tr.sources;
  const pill = (cls, txt, title = '') => `<span class="pill ${cls}" title="${esc(title)}"><i></i>${esc(txt)}</span>`;
  const ed = tr.edgar;
  // no source pills in normal operation; a warning appears only if the SEC EDGAR sync fails
  // pills only when something needs saying: a failed sync, or the very first pull of a company's history still running
  // (until it finishes only today's snapshot exists, so the charts would otherwise look empty for no visible reason)
  const noHistory = !['edgar', 'rns', 'docs', 'licensed', 'curated'].includes(tr.sources?.history);
  const rec = tr.reconciliation;
  const recPill = !ed?.running && !ed?.error && rec
    ? (rec.ok
      ? pill('ok', 'Filings ↔ CEBE ✓', `Latest ${ed?.source || 'filing'} (${rec.filingDate || '—'}) matches CEBE snapshot (${rec.cebeDate || '—'}) within 1%.`)
      : rec.maxDriftPct >= 2
        ? pill('warn', `Parity Δ ${rec.maxDriftPct.toFixed(1)}%`, `${rec.diffs.filter(d => d.flagged).map(d => `${d.field}: ${d.driftPct >= 0 ? '+' : ''}${d.driftPct}%`).join(' · ')} (${rec.filingDate || 'filing'} vs ${rec.cebeDate || 'CEBE'})`)
        : '')
    : '';
  $('#dataPills').innerHTML = (ed?.error ? pill('warn', `${ed.source || 'SEC EDGAR'} · error`, ed.error)
    : ed?.running && noHistory ? pill('info', `Loading history from ${ed.source || 'SEC EDGAR'}${ed.total ? ` · ${ed.done} of ${ed.total}` : ''}`, 'First pull of this company’s filings — the charts fill in when it finishes (a minute for SEC filings, a few minutes for a few hundred PDF disclosures); after that it is cached')
    // documents that could not be downloaded or read are retried every 30 minutes; say so rather than drop them silently
    : !ed?.running && ed?.errors > 0 ? pill('warn', `${ed.source || 'SEC EDGAR'} · ${ed.errors} unreadable`, `Retried every 30 min. ${(ed.failed || []).map(f => `${f.date} ${f.title}: ${f.error}`).join(' · ')}`.slice(0, 600)) : '') + recPill;
  // recompute CEBE ourselves (calc.js) on both bases and show CEBE Tracker's figure beside it
  const lastRow = state.btc.at(-1), liveP = (lastRow?.live ? lastRow.p : cfeed.btc_price_live) || lastRow?.p || c.btc_price;
  // live basis: today's BTC price, and claims in other currencies re-marked at today's exchange rate (as CEBE Tracker does)
  const cLive = { ...c, ...(c.live_fx || {}) };
  const mine = liveP > 0 ? cebe(cLive, liveP, c.stock_price) : null;
  const RC = { Critical: '--critical', Elevated: '--serious', Healthy: '--blue', Minimal: '--good' };
  const risk = mine ? claimsRisk({ K: mine.K, X: mine.X, holdings: mine.Q, price: liveP, sma: state.sma.at(-1)?.v }) : null;
  const rg = risk?.regime ? [risk.regime, RC[risk.regime]] : null;
  const a = D.avg.at(-1);
  const HTIP = {
    'BTC holdings': 'Bitcoin held by the company, from its latest filing as carried by CEBE Tracker.',
    'Avg cost basis': 'Average price paid per bitcoin (total cost ÷ BTC held), and how far today’s BTC price is above or below it.',
    'Gross BTC / share': 'Bitcoin per share before any debt or preferred: BTC holdings ÷ basic shares, in sats. CEBE / share is what is left of it for common after senior claims.',
    'CEBE / share': 'Common Equity Bitcoin Exposure: bitcoin per share left for common holders after debt and preferred, in sats. Computed live and checked against CEBE Tracker.',
    'Senior claims': 'Amplification: net senior claims (debt + preferred + BTC-indexed claims − cash − STRC held) ÷ the value of bitcoin held at today’s price. The badge judges it against the 200-week SMA: claims % if BTC fell halfway back to its SMA (at most −50%). Minimal <15 · Healthy <40 · Elevated <65.',
    'CEBE mNAV': 'Market cap ÷ the dollar value of common’s net bitcoin (CEBE NAV). Above 1× the market pays a premium to the bitcoin shareholders actually own.',
    'Equity owns': 'Share of the bitcoin that belongs to common shareholders after senior claims (100% − senior claims). The × figure is the amplification multiple.',
    'Share price': 'Last close of the common stock.',
  };
  const k = (l, v, s, title = '') => `<div class="kpi${state.tickRender ? '' : ' fade-in'}"><div class="kpi-l">${l}${info(HTIP[l] ? HTIP[l] + (title ? ' Formula: ' + title + '.' : '') : title)}</div><div class="kpi-v">${v}</div><div class="kpi-s">${s}</div></div>`;
  if (!(state.tickRender && $('#kpis .info:hover, #kpis .info:focus'))) $('#kpis').innerHTML = [
    k('Share price', c.stock_price ? fmt.price(c.stock_price) : '—', c.stock_price_as_of ? `${esc(c.stock_price_venue || '')} · ${esc(String(c.stock_price_as_of).slice(0, 10))}` : esc(c.stock_price_withheld_reason || '')),
    k('BTC holdings', fmt.btc(c.btc_holdings), `as of ${esc(c.as_of)}`),
    k('Avg cost basis', a ? fmt.price(a.avg) : '—', a ? `${fmt.spct((last.p / a.avg - 1) * 100)} vs live BTC` : '—', D.avg === D.avgFromPurchases ? 'Σ cost of recorded purchases ÷ BTC' : 'Issuer-reported aggregate cost ÷ BTC'),
    k('Gross BTC / share', `${fmt.sats(mine?.bps)}<small style="font-size:12px;color:var(--muted)"> sats</small>`, 'before senior claims', 'BTC holdings ÷ basic shares × 1e8'),
    k('CEBE / share', `${fmt.sats(mine?.cebeSats)}<small style="font-size:12px;color:var(--muted)"> sats</small>`, `CEBE Tracker ${fmt.sats(c.cebe_sats_live)}`, '(BTC − max(0, net fiat claims ÷ BTC price + BTC-indexed claims)) ÷ basic shares × 1e8'),
    k('Senior claims', `${fmt.pct(mine?.scp)} ${rg && rg[0] !== 'Critical' ? `<span class="regime" style="color:var(${rg[1]})" title="Risk is judged against the 200-week SMA: ${fmt.pct(risk.stress)} if BTC fell to ${fmt.axUsd(risk.atPrice)} (halfway back to its 200W SMA, at most a 50% drop). Bands: Minimal <15% · Healthy <40% · Elevated <65%">${rg[0]}</span>` : ''}`, 'live · share of BTC value'),
    k('CEBE mNAV', fmt.x(mine?.mnav), `CEBE Tracker ${fmt.x(c.cebe_mnav_live)}${c.cebe_stock_price_venue ? ` (${esc(c.cebe_stock_price_venue)} price ${fmt.price(c.cebe_stock_price)})` : ''}`, 'market cap ÷ (common BTC × BTC price)'),
    k('Equity owns', fmt.pct(mine?.equityPct), mine?.amplification ? `amplification ${fmt.x(mine.amplification)}` : ''),
  ].join('');
  // footer basis
  $('#citeCebeBasis').textContent = `Feed as of ${cfeed.as_of} · rules ${cfeed.rules_version} · terms ${cfeed.terms_date} · ${c.ticker} snapshot basis @ ${fmt.price(c.btc_price)} (${c.as_of}); live basis @ ${fmt.price(cfeed.btc_price_live)} (${cfeed.btc_price_live_source}, ${String(cfeed.btc_price_live_as_of).slice(0, 16)}Z). ${cfeed.license}.`;
  $('#citePl').textContent = pl.paper
    ? `Shown: the paper’s published fit, Eq. (4): log₁₀ P = −16.509 + 5.690 · log₁₀ t (t = days since 3 Jan 2009), σ = 0.302 dex, R² = 0.961, n = 5,696 daily closes (17 Jul 2010 – 18 Feb 2026). Corridor ±1σ / ±2σ; −3σ is the paper’s falsification floor (F1).`
    : `Shown: ${pl.label}; σ = ${pl.sigma.toFixed(3)} (log₁₀). Fit computed locally on daily prices.`;
  $('#citeFallback').textContent = tr.curatedNote && (src.history === 'curated' || src.deals === 'curated') ? tr.curatedNote : `Stock: ${state.stock?.symbol || '—'} via Yahoo Finance${state.stock?.nativeCurrency && state.stock.nativeCurrency !== 'USD' ? ` (${state.stock.nativeCurrency}→USD)` : ''}.`;
}

let brush, brushX, brushing = false;
function renderOverview() {
  fitMargins();
  const el = $('#overview'); el.innerHTML = '';
  if (!state.btc.length || !state.pl) return;
  const W = Math.max(280, el.clientWidth || 0), H = 92, m = { l: M.l - 18, r: M.r - 40, t: 6, b: 18 };
  const svg = d3.select(el).append('svg').attr('width', W).attr('height', H);
  const t0 = PL_FIT_START, t1 = Date.UTC(2033, 0, 1);
  const xs = d3.scaleLog().domain([days(t0), days(t1)]).range([m.l, W - m.r]);
  brushX = { f: t => xs(days(t)), inv: px => GENESIS + xs.invert(px) * DAY };
  const pl = state.pl, s2 = 10 ** (2 * pl.sigma);
  const y = d3.scaleLog().domain([0.03, pl.fair(t1) * s2 * 1.4]).range([H - m.b, m.t]);
  const S = d3.range(121).map(i => brushX.inv(m.l + (i / 120) * (W - m.l - m.r)));
  const defs = svg.append('defs');
  const lg = defs.append('linearGradient').attr('id', 'ovg').attr('x1', 0).attr('x2', 1);
  lg.append('stop').attr('offset', 0).attr('stop-color', css('--btc')).attr('stop-opacity', 0.25);
  lg.append('stop').attr('offset', 1).attr('stop-color', css('--btc')).attr('stop-opacity', 0.08);
  svg.append('path').attr('d', d3.area().x(t => brushX.f(t)).y0(t => y(pl.fair(t) / s2)).y1(t => y(pl.fair(t) * s2))(S)).attr('fill', 'url(#ovg)');
  svg.append('path').attr('d', d3.line().x(t => brushX.f(t)).y(t => y(pl.fair(t)))(S)).attr('fill', 'none').attr('stroke', css('--fair')).attr('stroke-opacity', 0.5);
  const hz = heatZ();
  const pts = state.btc.filter((d, i) => i % 3 === 0 || i === state.btc.length - 1);
  svg.append('g').selectAll('path').data(d3.pairs(pts)).join('path').attr('d', ([a, b]) => `M${brushX.f(a.t)},${y(a.p)}L${brushX.f(b.t)},${y(b.p)}`).attr('stroke', ([a]) => hz(pl.z(a.t, a.p))).attr('stroke-width', 1.3).attr('fill', 'none');
  const yrs = [2011, 2012, 2013, 2014, 2016, 2018, 2020, 2022, 2024, 2026, 2028, 2030, 2032];
  { let lastX = -1e9; for (let i = 0; i < yrs.length; i++) { const px = brushX.f(Date.UTC(yrs[i], 0, 1)); if (px - lastX < 30) { yrs.splice(i--, 1); continue; } lastX = px; } }
  svg.append('g').selectAll('text').data(yrs).join('text').attr('x', yv => brushX.f(Date.UTC(yv, 0, 1))).attr('y', H - 4).attr('text-anchor', 'middle').attr('fill', css('--muted')).attr('font-size', 10).attr('font-family', 'JetBrains Mono').text(v => v);
  brush = d3.brushX().extent([[m.l, m.t], [W - m.r, H - m.b]]).on('brush end', ev => {
    if (brushing) return;
    if (!ev.selection) { if (ev.type === 'end' && ev.sourceEvent) syncBrush(); return; }
    const [a, b] = ev.selection.map(brushX.inv);
    if (b - a < 14 * DAY) { if (ev.type === 'end' && ev.sourceEvent) syncBrush(); return; }
    state.win = [a, b]; state.range = 'custom';
    document.querySelectorAll('#range button').forEach(bt => bt.classList.remove('on'));
    if (ev.type === 'end' || !ev.sourceEvent || performance.now() - (renderOverview.lt || 0) > 70) { renderOverview.lt = performance.now(); renderRows(); }
  });
  const bg = svg.append('g').attr('class', 'brush').call(brush);
  syncBrush.bg = bg;
  syncBrush();
}
function syncBrush() {
  if (!syncBrush.bg || !brushX) return;
  brushing = true;
  syncBrush.bg.call(brush.move, state.win.map(t => brushX.f(clamp(t, PL_FIT_START, Date.UTC(2033, 0, 1)))));
  brushing = false;
}

// ---------------- company playbooks (defaults for the projector, with sources) ----------------
// Amplification = net senior claims ÷ BTC NAV (CEBE's Senior Claims %). Strategy quotes it as the multiple 1/(1 − x).
const PLAYBOOKS = {
  MSTR: {
    atSma: null, // no numeric target stated → today's balance sheet re-marked to the 200W SMA
    mnavCap: 2,
    goalBpsPerYr: 2 ** (1 / 7) - 1,
    notes: [
      'No numeric amplification target is stated. Reported amplification 1.28× (≈22%) on the Q3-2026 call; default at the 200W SMA = today’s balance sheet re-marked to it.',
      'Funding: “the primary way to acquire Bitcoin is by issuing digital credit”; common is issued above 1× mNAV → credit first, common only above 1×.',
      'Goal: double Bitcoin per share over 7 years (≈ +10.4% / yr).',
      'Above the SMA, amplification falls in proportion to how heated BTC is: target = L₀ × SMA ÷ price (half at 2× the SMA, a third at 3×). Debt is sized as if each bitcoin were worth its 200-week SMA.',
      'CEBE mNAV rises with BTC (a fixed % for each % BTC rises from today’s price) and reaches its 2.0× default ceiling when BTC gets to about $200K — below Strategy’s own historical median daily mNAV (2.28× 2021, 2.57× 2023, 2.60× 2024; 1.15× on the Q3-2026 call).',
    ],
    sources: [['Q3-2026 call (Oct 29, 2026)', 'https://finance.yahoo.com/markets/stocks/articles/strategy-mstr-q3-2026-earnings-164940885.html'], ['Transcript', 'https://www.tradingkey.com/news/transcripts/262261693-']],
  },
  ASST: {
    atSma: 60, mnavCap: 3, goalBpsPerYr: null,
    notes: [
      'Stated target: amplification ratio above 60% (Matt Cole, Sep 2026); 51.4% reported in Oct 2026, all from SATA preferred.',
      'Funding: SATA perpetual preferred first; no common-issuance threshold stated (assumed: common only above 1× mNAV).',
      'Above the SMA, amplification falls in proportion to how heated BTC is: target = L₀ × SMA ÷ price (half at 2× the SMA, a third at 3×). Debt is sized as if each bitcoin were worth its 200-week SMA.',
      'CEBE mNAV rises with BTC (a fixed % for each % BTC rises from today’s price) and reaches its 3.0× default ceiling when BTC gets to about $200K.',
    ],
    sources: [['60% target (Sep 29, 2026)', 'https://www.tokenpost.com/news/business/25342'], ['Amplification framework (Oct 2026)', 'https://www.kucoin.com/news/flash/strive-ceo-claims-asst-can-outperform-strategy-in-next-bitcoin-bull-market']],
  },
  3350: {
    atSma: null, build: { goal: 30, years: 1 }, mnavCap: 3, goalBpsPerYr: null,
    notes: [
      'Very speculative assumption, not company guidance: the preferred / credit programme is still getting going, so amplification is assumed to rise steadily from today’s level to 30% over the next year, then hold at 30%. It is not cut back as BTC rises: credit is issued to stay on that path. Edit it above.',
      'Stated limits: credit-facility borrowings kept below ~10% of BTC NAV, and preferred (MARS / MERCURY) capped at 25% of BTC NAV → about 35% amplification at most; the 30% plateau stays inside them.',
      'Funding: common via stock acquisition rights (EVO FUND) and offerings, Class B preferred (MERCURY), a bitcoin-collateralised credit facility (US$800M) and bonds (EVO bridge bonds, BitBonds, a ¥52B Euro-Yen convertible) → credit to the target, common only above 1× mNAV.',
      'CEBE mNAV rises with BTC (a fixed % for each % BTC rises from today’s price) and reaches its 3.0× default ceiling when BTC gets to about $200K.',
    ],
    sources: [['Capital allocation policy (Oct 5, 2026)', 'https://metaplanet.jp/en/disclosures'], ['FY2025 earnings presentation (pref cap 25% of BTC NAV)', 'https://metaplanet.jp/en/disclosures']],
  },
  ALCPB: {
    atSma: null, build: { goal: 30, years: 1 }, mnavCap: 3, goalBpsPerYr: null,
    notes: [
      'Very speculative assumption, not company guidance: the preferred / credit programme is still getting going, so amplification is assumed to rise steadily from today’s level to 30% over the next year, then hold at 30%. It is not cut back as BTC rises: credit is issued to stay on that path. Edit it above.',
      'No numeric amplification target is stated. Capital B’s leverage today is bitcoin-denominated convertible bonds (OCAs, 0% coupon, 30% conversion premium) — 821 ₿ owed in the Sep 2026 table; CEBE Tracker counts 95% of it, and it counts toward amplification here.',
      'Funding: OCAs subscribed in bitcoin, an “ATM-type” share programme with TOBAM and warrant (BSA) exercises → credit to the target, common only above 1× mNAV.',
      'Objective: increase the number of bitcoin per fully diluted share over time.',
      'CEBE mNAV rises with BTC (a fixed % for each % BTC rises from today’s price) and reaches its 3.0× default ceiling when BTC gets to about $200K.',
    ],
    sources: [['Press release, Sep 28, 2026', 'https://cptlb.com/wp-content/uploads/2026/09/AcMj7ouNh2/20260928-Capital-B-CP-28-septembre-2026-FR-FINAL.pdf'], ['Investor news', 'https://cptlb.com/investors/news-financial-information/']],
  },
  SWC: {
    atSma: null, build: { goal: 30, years: 1 }, mnavCap: 4, goalBpsPerYr: null,
    notes: [
      'Very speculative assumption, not company guidance: the preferred / credit programme is still getting going, so amplification is assumed to rise steadily from today’s level to 30% over the next year, then hold at 30%. It is not cut back as BTC rises: credit is issued to stay on that path. Edit it above.',
      'No numeric amplification target is stated; the company reports a leverage ratio with each purchase (≈13–17% in 2026) and calls its approach to leverage disciplined. MORE preferred began trading in Oct 2026.',
      'Funding: ordinary shares through subscription / ATM agreements, MORE preferred (12% weekly dividend, from Oct 2026) and a $30M Coinbase credit facility that is “not intended to be used as a source of long-term debt” → credit to the target, common only above 1× mNAV.',
      'Objective: “increase Bitcoin per Ordinary Share over time”, with growing total holdings secondary.',
      'CEBE mNAV rises with BTC (a fixed % for each % BTC rises from today’s price) and reaches its 4.0× default ceiling when BTC gets to about $200K.',
    ],
    sources: [['Coinbase facility (Feb 24, 2026)', 'https://www.investegate.co.uk/announcement/rns/the-smarter-web-company-plc--swc/strategic-credit-facility-established-w-coinbase/9443508'], ['MORE preferred launch (Sep 29, 2026)', 'https://www.investegate.co.uk/announcement/rns/the-smarter-web-company-plc--swc/launch-of-retail-offer-of-more-preferred-shares/9796688'], ['Leverage ratio (Aug 3, 2026)', 'https://www.investegate.co.uk/announcement/rns/the-smarter-web-company-plc--swc/bitcoin-purchase-corporate-update-and-tvr/9699702']],
  },
};
// ---------------- senior-claim ledger: coupons, maturities, puts, calls, conversions ----------------
// Terms per instrument (keys as in the instrument timelines). Sources: strategy.com/debt (convertible notes, as of
// 13 Nov 2026); Strategy 8-K, Oct 2026 (STRC 12.00% for Nov 2026); STRK converts into 0.1 MSTR share per $100 stated
// amount ($1,000 a share); Strive 8-Ks of 21 Oct 2026 (SATS fixed 15.00%) and 11 Nov 2026 (SATA 13.25% from 1 Dec 2026);
// Metaplanet notices of 14 Oct 2026 (¥52bn zero-coupon CB due 29 Oct 2031, conversion ¥339, holder put 29 Oct 2029,
// issuer call from 29 Oct 2029 at ≥ 160% of the conversion price) and 20 Nov / 30 Dec 2025 (MERCURY Class B,
// ¥1,000 a share, ¥49 a year, each convertible into one common share; credit facility at a USD reference rate + an
// undisclosed spread → 6% assumed); Smarter Web RNS (MORE 12%, Coinbase facility 6.25%). Capital B's OCAs are owed in
// bitcoin (counted as bitcoin claims, no cash coupon).
const TERMS = {
  MSTR: { newRate: 12, newHow: 'priced like STRC, 12.00%', items: {
    '2028 CONVERTIBLE NOTES': { maturity: '2028-09-15', put: '2027-09-15', call: '2027-12-20', conv: 183.19 },
    '2029 CONVERTIBLE NOTES': { maturity: '2029-12-01', put: '2028-06-01', call: '2026-12-04', conv: 672.40 },
    '2030A CONVERTIBLE NOTES': { maturity: '2030-03-15', put: '2028-09-15', call: '2027-03-22', conv: 149.77 },
    '2030B CONVERTIBLE NOTES': { maturity: '2030-03-01', put: '2028-03-01', call: '2027-03-05', conv: 433.43 },
    '2031 CONVERTIBLE NOTES': { maturity: '2031-03-15', put: '2028-09-15', call: '2028-03-22', conv: 232.72 },
    '2032 CONVERTIBLE NOTES': { maturity: '2032-06-15', put: '2029-06-15', call: '2029-06-20', conv: 204.33 },
    STRC: { rate: 12 }, STRK: { conv: 1000 } } },
  ASST: { newRate: 13.25, newHow: 'priced like SATA, 13.25%', items: { SATA: { rate: 13.25 }, SATS: { rate: 15 } } },
  3350: { newRate: 6, newHow: 'priced like the credit facility, 6% assumed', fx: 'JPY', items: {
    'CB-2031': { rate: 0, maturity: '2031-10-29', put: '2029-10-29', call: '2029-10-29', convLocal: 339, convShares: Math.round(52e9 / 339), trigger: 1.6 },
    'PREF-B': { rate: 4.9, convLocal: 1000, convShares: 23610000 }, 'CREDIT-FACILITY': { rate: 6 }, BITBONDS: { rate: 6 } } },
  SWC: { newRate: 12, newHow: 'priced like MORE, 12%', items: { MORE: { rate: 12 }, 'COINBASE-LOAN': { rate: 6.25 } } },
  ALCPB: { newRate: 8, newHow: '8% assumed', otherRate: 8, exclude: /^OCA / },
};
const VARIABLE_RATE = 10; // % a year, for a variable-rate instrument with no current rate on file
function claimsLedger(c, asOf) {
  const T = TERMS[c.ticker] || {}, items = T.items || {};
  const fx = T.fx ? state.stock?.usdPerNative ?? null : null; // USD per yen today (conversion prices stated in yen)
  const yrsTo = d => (d ? (Date.parse(d + 'T00:00:00Z') - asOf) / YEAR : null);
  const list = [];
  for (const i of state.tr.instrumentsTimeline || []) {
    const usd = i.points.at(-1)?.v || 0;
    if (!(usd > 0) || !(i.cls === 'debt' || i.cls === 'preferred') || T.exclude?.test(i.key)) continue;
    const t = items[i.key] || {}, r0 = i.rate;
    const rate = t.rate ?? (Number.isFinite(+r0) && r0 !== null && r0 !== '' ? +r0 : r0 === 'variable' ? VARIABLE_RATE : T.otherRate ?? null);
    // a fixed number of shares on conversion (MERCURY: one common share each) beats re-pricing the yen conversion price
    const conv = t.conv ?? (t.convShares ? usd / t.convShares : t.convLocal && fx ? t.convLocal * fx : null);
    const noFx = t.convLocal && !t.convShares && !conv; // no exchange rate: keep it outstanding rather than guess conversion vs repayment
    const pt = yrsTo(t.put);
    list.push({ key: i.key, name: i.name || i.key, cls: i.cls, usd, rate: rate ?? 0, rateKnown: rate != null, conv, trigger: t.trigger ?? 1.3,
      matT: noFx ? null : yrsTo(t.maturity), putT: noFx || pt == null || pt < 0 ? null : pt, callT: t.call ? Math.max(0, yrsTo(t.call)) : null, terms: t });
  }
  const w = list.reduce((s, i) => s + i.usd, 0);
  const blended = w > 0 ? list.reduce((s, i) => s + i.usd * i.rate, 0) / w : T.otherRate ?? 8;
  return { list, otherRate: T.otherRate ?? Math.round(blended * 100) / 100, blended, newRate: T.newRate ?? Math.round(blended * 4) / 4, newHow: T.newHow || 'the average of today’s instruments', fx };
}
const termTxt = i => {
  const t = i.terms, bits = [`${+i.rate.toFixed(3)}%`];
  if (i.conv) bits.push(`converts at ${t.convLocal ? `¥${t.convLocal}` : fmt.price(i.conv)}`);
  if (t.put) bits.push(`holder put ${t.put}`);
  if (t.maturity) bits.push(`due ${t.maturity}`); else bits.push(i.cls === 'preferred' ? 'perpetual' : 'rolling, no maturity on file');
  return `${i.name} ${fmt.axUsd(i.usd)} (${bits.join(', ')})`;
};
function playbookFor(c, base, sma0, price) {
  const pb = PLAYBOOKS[c.ticker] || { atSma: null, mnavCap: 2, notes: ['No playbook on file: today’s balance sheet re-marked to the 200W SMA.'], sources: [] };
  const today = base.holdings > 0 ? Math.max(0, base.netClaimsUsd) / (base.holdings * sma0) * 100 : 0;
  // build-up playbooks start from today's amplification at today's price (fiat claims ÷ price + bitcoin-denominated claims)
  const now = base.holdings > 0 ? Math.max(0, base.netClaimsUsd / price + (base.btcIndexedClaims || 0)) / base.holdings * 100 : 0;
  // event dates are measured from today, the projector's time zero (the latest BTC price), not from the snapshot date
  const ledger = claimsLedger(c, state.btc.at(-1)?.t ?? Date.now());
  const notes = [...pb.notes,
    `Senior claims, each with its own coupon or dividend: ${ledger.list.length ? ledger.list.map(termTxt).join('; ') : 'none itemised'}. Coupons and dividends are paid every year by selling common above 1× mNAV, otherwise from cash; they grow as new credit is issued (${ledger.newHow}).`,
    'Convertibles: converted into shares once the projected share price is 130% of the conversion price after the issuer’s call date (160% for Metaplanet’s CB; any time for convertible preferred), put back by holders on the put date if the share price is below the conversion price, and at maturity converted if in the money, otherwise repaid. Repayments are refinanced with new credit up to the amplification target, then paid by selling common above 1× mNAV, otherwise by selling bitcoin.',
    'New credit is limited to 50% of the bitcoin’s value a year, so a scenario with no time to run issues none.'];
  return { ...pb, notes, atSma: Math.round(pb.atSma ?? today), build: pb.build ? { ...pb.build, from: Math.round(now * 10) / 10 } : null, ledger };
}

function parseProjQuery(liveMnav) {
  const qs = new URLSearchParams(location.search);
  const out = {};
  const btcQ = Number(qs.get('btc'));
  if (Number.isFinite(btcQ) && btcQ >= 1000 && btcQ <= 1e8) out.btcPrice = btcQ;
  const mm = qs.get('mnavMode');
  if (['expand', 'live', 'nav', 'custom'].includes(mm) && (liveMnav || (mm !== 'expand' && mm !== 'live'))) out.mnavMode = mm;
  const mv = Number(qs.get('mnav'));
  if (Number.isFinite(mv) && mv >= 0.05 && mv <= 100) out.mnavCustom = mv;
  const mc = Number(qs.get('mnavCap'));
  if (Number.isFinite(mc) && mc >= 0.1 && mc <= 100) out.mnavCap = mc;
  const mca = Number(qs.get('mnavCapAt'));
  if (Number.isFinite(mca) && mca >= 1000 && mca <= 1e8) out.mnavCapAt = mca;
  const cm = qs.get('claimsMode');
  if (['policy', 'proportional', 'pct'].includes(cm)) out.claimsMode = cm;
  return out;
}
function projScenarioParams(A) {
  if (!A) return {};
  const p = { btc: Math.round(A.btcPrice), mnavMode: A.mnavMode, claimsMode: A.claimsMode };
  if (A.mnavMode === 'expand') { p.mnavCap = +Number(A.mnavCap).toFixed(2); p.mnavCapAt = Math.round(A.mnavCapAt); }
  else if (A.mnavMode === 'custom') { p.mnav = +Number(A.mnavCustom).toFixed(2); }
  return p;
}

// ---------------- projector (with explicit assumptions) ----------------
function renderProjector() {
  const c = state.tr.company, pl = state.pl, last = state.btc.at(-1);
  const el = $('#projOut'), chartEl = $('#projChart');
  if (!c.btc_holdings || !c.basic_shares) { el.innerHTML = '<div class="row-desc">No balance sheet available.</div>'; chartEl.innerHTML = ''; return; }
  const cL = { ...c, ...(c.live_fx || {}) }; // claims re-marked at today's exchange rates
  const liveMnav = cebe(cL, last.p, c.stock_price)?.mnav ?? null;
  const base = { holdings: c.btc_holdings, netClaimsUsd: netFiatClaims(cL), grossClaimsUsd: (+cL.debt_usd || 0) + (+cL.preferred_usd || 0), btcIndexedClaims: c.btc_claim_static || 0, shares: c.basic_shares };
  // assumptions state (reset when the company changes)
  // default accumulation = trailing 12-month average of actual purchases (not zero); funding rates shown alongside
  const D = state.D, asOf = Math.min(today(), Date.parse(c.as_of + 'T00:00:00Z') || today());
  const trail = trailingAccumulation(D.buys, asOf), trailDil = trailingGrowthPct(D.snaps, 'sh', asOf);
  const trailBtc = Math.round(trail.btcPerYear);
  const sma0 = state.sma.at(-1)?.v ?? last.p, PB = playbookFor(c, base, sma0, last.p);
  if (!state.proj || state.proj.ticker !== c.ticker) {
    const qOverrides = !state.projHydrated ? parseProjQuery(liveMnav) : {};
    state.projHydrated = true;
    state.proj = { ticker: c.ticker, btcPrice: last.p, years: 0, mnavMode: liveMnav ? 'expand' : 'nav', mnavCustom: 1, mnavCap: PB.mnavCap, mnavCapAt: PB.mnavCapAt ?? 200000, annualDilutionPct: 0, annualBtcAdded: trailBtc, claimsMode: 'policy', claimsGrowthPct: 0,
      atSma: PB.atSma, build: PB.build ? { ...PB.build } : null, issueBelowNav: false, newRate: PB.ledger.newRate, creditCapPct: 50, ...base, ...qOverrides };
  }
  const A = state.proj;
  const lo = 10_000, hi = 3_000_000;
  const toP = v => lo * (hi / lo) ** (v / 1000), toV = p => (Math.log(p / lo) / Math.log(hi / lo)) * 1000;
  // timing comes from the price: the day the power-law fair value reaches it (today if it already has)
  const whenFor = P => { const d = 10 ** ((Math.log10(P) - pl.a) / pl.b); return Math.max(last.t, Math.min(GENESIS + d * DAY, last.t + 30 * YEAR)); };
  const yearsFor = P => (whenFor(P) - last.t) / YEAR;
  A.years = yearsFor(A.btcPrice);
  const presets = [
    { id: 'bear', label: 'Bear', btc: Math.max(10000, Math.round(Math.min(last.p, sma0) * 0.7)), mnavMode: 'nav', claimsMode: 'policy',
      tip: 'BTC 30% below today’s price (or below the 200W SMA if that is lower), shares at CEBE NAV (1.0× mNAV), playbook funding' },
    { id: 'base', label: 'Base', btc: Math.round(pl.fair(last.t + 2 * YEAR)), mnavMode: liveMnav ? 'expand' : 'nav', mnavCap: PB.mnavCap, mnavCapAt: PB.mnavCapAt ?? 200000, claimsMode: 'policy',
      tip: 'BTC at its power-law fair value two years out, mNAV expanding to the company’s default ceiling, playbook funding' },
    { id: 'bull', label: 'Bull', btc: Math.round(pl.fair(last.t + 4 * YEAR)), mnavMode: liveMnav ? 'expand' : 'custom', mnavCap: Math.max(2.5, +(PB.mnavCap * 1.25).toFixed(2)), mnavCustom: 2.5, mnavCapAt: PB.mnavCapAt ?? 200000, claimsMode: 'policy',
      tip: 'BTC at its power-law fair value four years out, mNAV ceiling 25% above the default (at least 2.5×), playbook funding' },
  ];
  const prEl = $('#projPresets');
  if (prEl) {
    prEl.innerHTML = presets.map(p => `<button type="button" class="chip proj-preset" data-preset="${p.id}" title="${esc(p.tip)}">${p.label} · ${fmt.axUsd(p.btc)}</button>`).join('')
      + `<button type="button" class="chip proj-copy-scen" id="projCopyScenario" title="Copy shareable link with current scenario assumptions">🔗 Copy link</button>`;
  }
  const chipYears = [1, 2, 4, 7].map(n => last.t + n * YEAR);
  $('#projChips').innerHTML = [['Today’s price', last.p], ['200W SMA', sma0], ...chipYears.map(t => [`Fair ${fMonth(new Date(t))}`, pl.fair(t)])]
    .map(([l, p]) => `<button class="chip" data-p="${p}">${l} · ${fmt.axUsd(p)}</button>`).join('');
  const mnavOf = () => (A.mnavMode === 'live' || A.mnavMode === 'expand' ? liveMnav : A.mnavMode === 'nav' ? 1 : +A.mnavCustom);
  const mpath = () => (A.mnavMode === 'expand' && liveMnav ? { start: liveMnav, cap: A.mnavCap, p0: last.p, pCap: A.mnavCapAt } : null);
  // 200W SMA at the horizon: today's SMA grown along the power law (the SMA trails price; this is a scenario input)
  const smaAt = yrs => sma0 * pl.fair(last.t + yrs * 365.25 * DAY) / pl.fair(last.t);
  const pol = () => (A.build ? { build: A.build } : { atSma: A.atSma });
  const pargs = (x = {}) => { const P = x.btcPrice ?? A.btcPrice, yrs = yearsFor(P);
    return { ...A, instruments: PB.ledger.list, costPct: PB.ledger.otherRate, creditCapPerYr: A.creditCapPct / 100, mnav: mnavOf(), mnavPath: mpath(), startPrice: last.p, sma0, btcPerYear: A.annualBtcAdded, policy: pol(), issueBelowNav: A.issueBelowNav, ...x, btcPrice: P, years: yrs, smaH: smaAt(yrs) }; };
  const isPol = () => A.claimsMode === 'policy';
  $('#projAssumptions').innerHTML = `
    <label class="span2">BTC price (USD)${info('The BTC price to test. The projection assumes BTC gets there when the power-law fair value does (the date shown above), and that until then the company keeps buying BTC and issuing credit and shares under its playbook. Prices at or below today’s fair value are treated as today.')}<input type="number" id="pa-price" min="1000" step="1000" value="${Math.round(A.btcPrice)}"></label>
    <label>mNAV
      ${info("mNAV = share price ÷ CEBE NAV per share. It turns NAV into an implied share price. 'Expands as BTC rises' starts at today's mNAV and rises a fixed % for each % BTC rises from today's price, so it reaches the ceiling exactly at the BTC price you set (default $200K) and stays there above it.")}<select id="pa-mnav-mode">${liveMnav ? `<option value="expand"${A.mnavMode === 'expand' ? ' selected' : ''}>Expands as BTC rises</option><option value="live"${A.mnavMode === 'live' ? ' selected' : ''}>Held at today’s ${fmt.x(liveMnav)}</option>` : ''}<option value="nav"${A.mnavMode === 'nav' ? ' selected' : ''}>1.00× (at NAV)</option><option value="custom"${A.mnavMode === 'custom' ? ' selected' : ''}>Custom</option></select></label>
    <label id="pa-mnavT-l" ${A.mnavMode === 'expand' ? '' : 'hidden'}>mNAV ceiling${info('With “Expands as BTC rises”, CEBE mNAV starts at today’s and rises a fixed % for each % BTC rises from today’s price, reaching this ceiling at the BTC price set next to it. It never falls below today’s mNAV.')}<input type="number" id="pa-mnavT" min="0.1" step="0.05" value="${A.mnavCap}"></label>
    <label id="pa-mnavP-l" ${A.mnavMode === 'expand' ? '' : 'hidden'}>Ceiling at BTC ($)${info('The BTC price at which mNAV reaches its ceiling (default $200K). Between today’s price and this one, mNAV grows as a constant power of BTC’s move: mNAV = today’s × (BTC ÷ today’s BTC)^k, with k chosen to land on the ceiling here.')}<input type="number" id="pa-mnavP" min="1000" step="5000" value="${A.mnavCapAt}"></label>
    <label id="pa-mnav-l" ${A.mnavMode === 'expand' ? 'hidden' : ''}>Custom mNAV${info('A fixed mNAV used for the implied share price and for any shares issued along the way.')}<input type="number" id="pa-mnav" min="0.05" step="0.05" value="${A.mnavCustom}" ${A.mnavMode === 'custom' ? '' : 'disabled'}></label>
`;
  // the playbook lives in its own container so phones can show it before the price picker (CSS order)
  const pbOpen = $('#projPlaybook .pb-edit')?.open;
  $('#projPlaybook').innerHTML = `
    <div class="playbook span2" id="pa-pb">
      <div class="pb-head"><span class="pb-t">Amplification playbook${A.build ? caution(BUILD_CAUTION) : ''}</span>${A.build ? '<span class="pb-tag spec-tag">very speculative</span>' : `<span class="pb-tag">vs 200-week SMA ${fmt.axUsd(sma0)}</span>`}</div>
      <div class="pb-sum" id="pb-sum"></div>
      <div id="ampCurve" class="amp-curve"></div>
      <details class="pb-edit"><summary>Edit playbook</summary>
      <div class="pb-grid ${A.build ? '' : 'one'}">${A.build ? `
        <label>Goal %${info('Amplification (debt + preferred − cash, plus bitcoin-denominated claims, ÷ value of the BTC held) the company builds up to. It rises in a straight line from today’s level and then holds there; credit is issued to stay on that path, whatever BTC does.')}<input type="number" id="pa-goal" min="0" max="95" step="1" value="${A.build.goal}"></label>
        <label>Ramp (years)${info('How long the build-up from today’s amplification to the goal takes. After that, amplification is held at the goal.')}<input type="number" id="pa-ramp" min="0" max="20" step="0.25" value="${A.build.years}"></label>
        <label>Today %${info('Today’s amplification at today’s BTC price, the starting point of the build-up.')}<input type="number" id="pa-from" min="0" max="95" step="0.1" value="${A.build.from}"></label>` : `
        <label>At the SMA <span class="unit">%</span>${info('L₀: amplification (debt + preferred − cash, ÷ value of the BTC held) when BTC is at or below its 200-week SMA. Above the SMA the target is L₀ × SMA ÷ price, i.e. debt sized as if each bitcoin were worth its SMA. The company issues credit (never retires it) to get back up to the target.')}<input type="number" id="pa-amp0" min="0" max="95" step="1" value="${A.atSma}"></label>`}

      </div>
      <label class="pb-check"><input type="checkbox" id="pa-below" ${A.issueBelowNav ? 'checked' : ''}> Issue common below 1× mNAV ${info('Allow selling new shares even when they trade below CEBE NAV (mNAV < 1×). That dilutes existing holders, so it is off by default.')}</label>
      <div class="pb-why"><b>Why these defaults · ${esc(c.ticker)}</b><ul>${PB.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul><div class="pb-src">${PB.sources.map(([l, u]) => { const su = safeUrl(u); return su ? `<a href="${esc(su)}" target="_blank" rel="noopener">${esc(l)}</a>` : esc(l); }).join(' · ')}</div></div>
      </details>
    </div>
`;
  if (pbOpen) $('#projPlaybook .pb-edit').open = true;
  $('#projAdvanced').innerHTML = `
    <label class="span2">Planned BTC buying / yr <span class="hint">default = ${trail.days >= 364 ? `${fmt.btc(trail.btc)} bought in the last 12 months (${trail.n} purchases)` : `${fmt.btc(trail.btc)} over ${Math.round(trail.days)} days (${trail.n} purchases), annualised to ${d3.format(',')(trailBtc)} ₿/yr`}${/ASST/.test(c.ticker) ? ' · excl. Semler merger BTC' : ''}</span>${info("Bitcoin the company plans to buy each year. Credit raised by the playbook buys some of it; the rest is funded by selling shares. Default = the last 12 months' actual buying.")}<input type="number" id="pa-add" step="100" value="${Math.round(A.annualBtcAdded)}"></label>
    <label>BTC holdings (start)${info('Bitcoin held at the start of the projection (latest CEBE snapshot).')}<input type="number" id="pa-h" step="1" value="${Math.round(A.holdings)}"></label>
    <label>Basic shares (start)${info('Basic shares outstanding at the start (latest CEBE snapshot).')}<input type="number" id="pa-s" step="1" value="${Math.round(A.shares)}"></label>
    <label class="span2">Net fiat senior claims (USD, start)${info("Debt + preferred minus cash at the start, in USD (CEBE's net fiat senior claims).")}<input type="number" id="pa-k" step="1000000" value="${Math.round(A.netClaimsUsd)}"></label>
    <label class="span2">Funding model${info('How the company funds buying. Playbook: issues credit up to the target amplification, then sells shares for the rest. Simple models let you set claims and dilution by hand.')}<select id="pa-kmode"><option value="policy"${A.claimsMode === 'policy' ? ' selected' : ''}>Playbook: credit to target amplification, common for the rest</option><option value="proportional"${A.claimsMode === 'proportional' ? ' selected' : ''}>Simple: claims grow with holdings (same $/₿)</option><option value="pct"${A.claimsMode === 'pct' ? ' selected' : ''}>Simple: claims grow a fixed % / yr</option></select></label>
    <label>Share dilution % / yr${info('Yearly growth in share count (simple models only; the playbook computes dilution itself).')}<input type="number" id="pa-dil" step="0.25" value="${A.annualDilutionPct}" ${A.claimsMode === 'policy' ? 'disabled title="computed by the playbook"' : ''}></label>
    <label>Claims growth % / yr${info("Yearly growth in net claims (only for 'fixed % / yr').")}<input type="number" id="pa-kg" step="0.5" value="${A.claimsGrowthPct}" ${A.claimsMode === 'pct' ? '' : 'disabled'}></label>
    <label>New credit cost % / yr${info(`Coupon or dividend on credit the playbook issues (and on refinancing). Default ${PB.ledger.newRate}%: ${PB.ledger.newHow}. Today’s instruments keep their own rates (see Why these defaults); together they average ${PB.ledger.blended.toFixed(1)}%.`)}<input type="number" id="pa-cost" min="0" max="40" step="0.25" value="${A.newRate}"></label>
    <label>Max credit % / yr${info('How fast the playbook can raise new credit, as a % of the value of the bitcoin held per year. Raising takes time, so a scenario with no time to run issues nothing. Default 50%: Strive’s preferred reached about half the value of its bitcoin within a year of its first issue.')}<input type="number" id="pa-cap" min="0" max="500" step="5" value="${A.creditCapPct}"></label>
    <label>&nbsp;<button class="chip" id="pa-reset" type="button">Reset to ${c.as_of}</button></label>
    ${trailDil != null ? `<p class="assump-note span2" id="pa-trail-note" ${A.claimsMode === 'policy' ? 'hidden' : ''}>Simple models do not fund the buying; set dilution yourself. Trailing 12-month share growth: <b>${fmt.spct(trailDil, 1)}/yr</b>. <button class="chip" id="pa-trail" type="button">Use it for dilution</button></p>` : ''}`;
  const ins = id => $('#' + id);
  const read = (src = '') => {
    A.btcPrice = Math.max(1000, +ins('pa-price').value || A.btcPrice);
    A.mnavMode = ins('pa-mnav-mode').value; A.mnavCustom = Math.max(0.01, +ins('pa-mnav').value || 1); ins('pa-mnav').disabled = A.mnavMode !== 'custom';
    A.mnavCap = Math.max(0.1, +ins('pa-mnavT').value || A.mnavCap); ins('pa-mnavT-l').hidden = A.mnavMode !== 'expand';
    A.mnavCapAt = Math.max(1000, +ins('pa-mnavP').value || A.mnavCapAt); ins('pa-mnavP-l').hidden = A.mnavMode !== 'expand'; ins('pa-mnav-l').hidden = A.mnavMode === 'expand';
    A.holdings = Math.max(0, +ins('pa-h').value || 0); A.netClaimsUsd = +ins('pa-k').value || 0; A.shares = Math.max(1, +ins('pa-s').value || 1);
    A.annualDilutionPct = Math.max(-99, +ins('pa-dil').value || 0); A.annualBtcAdded = +ins('pa-add').value || 0; A.claimsGrowthPct = Math.max(-99, +ins('pa-kg').value || 0); A.claimsMode = ins('pa-kmode').value; ins('pa-kg').disabled = A.claimsMode !== 'pct';
    ins('pa-dil').disabled = A.claimsMode === 'policy'; if (ins('pa-trail-note')) ins('pa-trail-note').hidden = A.claimsMode === 'policy';
    if (A.build) A.build = { goal: clamp(+ins('pa-goal').value || 0, 0, 95), years: clamp(+ins('pa-ramp').value || 0, 0, 20), from: clamp(+ins('pa-from').value || 0, 0, 95) };
    else A.atSma = clamp(+ins('pa-amp0').value || 0, 0, 95);
    A.newRate = clamp(+ins('pa-cost').value || 0, 0, 40); A.creditCapPct = clamp(+ins('pa-cap').value || 0, 0, 500);
    A.issueBelowNav = ins('pa-below').checked; ins('pa-pb').classList.toggle('off', A.claimsMode !== 'policy');
  };
  const sl = $('#projSlider');
  const W = chartEl.clientWidth || 600, H = 270, m = { l: 58, r: 16, t: 16, b: 26 };
  const draw = () => {
    const r = project(pargs());
    const now = project({ ...A, btcPrice: last.p, years: 0, mnav: liveMnav, annualDilutionPct: 0, annualBtcAdded: 0, claimsGrowthPct: 0, claimsMode: 'pct', ...base });
    $('#projPriceV').textContent = fmt.price(A.btcPrice);
    A.years = yearsFor(A.btcPrice);
    const smaHeat = d3.scaleLinear().domain([1, 2, 3]).range([css('--cool'), css('--btc'), css('--warm')]).clamp(true);
    $('#projPriceS').innerHTML = (A.years > 0.01 ? `fair value reaches this<br/>≈ ${fMonth(new Date(whenFor(A.btcPrice)))} · in ${A.years.toFixed(1)} yrs` : `at or below today’s fair value<br/>treated as today`)
      + `<br/><span style="color:${smaHeat(A.btcPrice / sma0)}">${Math.abs(A.btcPrice / sma0 - 1) < 0.005 ? 'at the 200W SMA' : `${fmt.spct((A.btcPrice / sma0 - 1) * 100, 0)} vs 200W SMA`}</span>`;
    if (!r || !now) { el.innerHTML = '<div class="row-desc">Cannot project: holdings or shares must be positive.</div>'; $('#projStrip').innerHTML = ''; $('#projFormula').innerHTML = ''; chartEl.innerHTML = ''; return; }
    // share price strip: today's actual price vs the implied price at the chosen mNAV
    const today$ = c.stock_price || null, mv = r.mnavUsed ?? mnavOf();
    const chg = today$ && r.impliedPrice != null ? r.impliedPrice / today$ - 1 : null;
    const chgCol = chg == null || Math.abs(chg) < 0.0005 ? '--text-2' : chg >= 0 ? '--good' : '--critical';
    $('#projStrip').innerHTML = `
      <div class="ps-cell"><div class="kpi-l">${esc(c.ticker)} share price today${info('The last market close (venue and date below), with today’s CEBE mNAV.')}</div><div class="ps-v">${today$ ? fmt.price(today$) : '—'}</div>
        <div class="kpi-s">${today$ ? `${esc(c.stock_price_venue || 'close')} · ${esc((c.stock_price_as_of || c.as_of || '').slice(0, 10))} · mNAV ${fmt.x(liveMnav)}` : esc(c.stock_price_withheld_reason || 'no price available')}</div></div>
      <div class="ps-arrow" aria-hidden="true">→</div>
      <div class="ps-cell"><div class="kpi-l">Implied share price${info('What the share would trade at in the scenario: CEBE NAV per share × the mNAV assumed. It is a scenario, not a forecast; the market sets mNAV.')}</div><div class="ps-v ps-imp">${r.impliedPrice != null ? fmt.price(r.impliedPrice) : '—'}</div>
        <div class="kpi-s">NAV/share ${fmt.price(r.navps)} × ${fmt.x(mv)} mNAV</div></div>
      <div class="ps-chg" style="color:var(${chgCol})">${chg == null ? '' : Math.abs(chg) < 0.0005 ? '0.0%' : `${chg >= 0 ? '+' : ''}${(chg * 100).toFixed(chg > 9.995 ? 0 : 1)}%`}<small>${chg == null ? '' : 'vs today'}</small></div>`;
    // tiles
    const TIP = {
      'Amplification': 'Net senior claims (debt + preferred − cash − STRC held) ÷ BTC value + BTC-indexed claims, at the scenario price. The small × figure is (1 − indexed%) ÷ (1 − amplification): how much a 1% BTC move lifts CEBE per share. The badge judges it against the 200-week SMA.',
      'CEBE / share': 'Common Equity Bitcoin Exposure: bitcoin left for common shareholders after senior claims, per share, in sats. (BTC − max(0, net fiat claims ÷ BTC price + BTC-indexed claims)) ÷ shares × 10⁸. Gross BTC/share ignores claims.',
      'CEBE NAV / share': 'CEBE per share in dollars: CEBE sats × BTC price ÷ 10⁸. The net bitcoin each share owns after debt and preferred.',
      'Funding to get there': 'Bitcoin added between now and the scenario, split by how it was paid for: new credit issued under the playbook (at most the yearly limit under Advanced), and common shares sold (only while mNAV > 1×). Shares % = dilution, including shares sold to pay coupons and dividends and to repay or convert maturing notes. Conversions and repayments are listed under "Show the math" below these tiles.',
      'mNAV applied': 'The share price ÷ CEBE NAV multiple used for the implied share price.',
    };
    const kk = (l, v, s = '') => `<div class="kpi"><div class="kpi-l">${l}${TIP[l] ? info(TIP[l]) : ''}</div><div class="kpi-v" style="font-size:19px">${v}</div><div class="kpi-s wrap">${s}</div></div>`;
    const rgc = { Critical: '--critical', Elevated: '--serious', Healthy: '--blue', Minimal: '--good' }[r.regime];
    const yrs = A.years, PP = r.path, tgt = ampTarget(A.btcPrice, smaAt(yrs), pol(), yrs) * 100;
    const bpsNow = A.holdings / A.shares, bpsEnd = r.holdings / r.shares;
    const cagr = (a, b) => (yrs > 0.05 && a > 0 && b > 0 ? ((b / a) ** (1 / yrs) - 1) * 100 : null);
    const gB = cagr(bpsNow, bpsEnd), gC = cagr(now.cebeSats, r.cebeSats);
    el.innerHTML = [
      kk('Amplification', `${fmt.pct(r.scp)} <small class="kpi-x">${r.amplification != null ? fmt.x(r.amplification) : '—'}</small>`, `${r.regime && r.regime !== 'Critical' ? `<span class="regime" style="color:var(${rgc})" title="Judged against the 200-week SMA: claims % if BTC fell halfway (geometrically) back to its 200W SMA (${fmt.axUsd(smaAt(yrs))} at the horizon), at most a 50% drop. Bands: Minimal <15% · Healthy <40% · Elevated <65%">${r.regime}</span> · ` : ''}${fmt.pct(r.stress)} stressed<br/>today ${fmt.pct(now.scp)}${isPol() ? ` · playbook ${fmt.pct(tgt)}` : ''}`),
      kk('CEBE / share', fmt.sats(r.cebeSats), `sats · today ${fmt.sats(now.cebeSats)}${gC != null ? ` · ${fmt.spct(gC, 1)}/yr` : ''}${gB != null && PB.goalBpsPerYr ? `<br/>gross BTC/share ${fmt.spct(gB, 1)}/yr vs goal ${fmt.spct(PB.goalBpsPerYr * 100, 1)}` : ''}`),
      kk('CEBE NAV / share', fmt.price(r.navps), `today ${fmt.price(now.navps)}${r.amplification ? ` · amplification ${fmt.x(r.amplification)}` : ' · common wiped out'}`),
      isPol() && PP
        ? kk('Funding to get there', `${fmt.btc(PP.boughtCredit + PP.boughtEquity)}`, `credit ${fmt.usd(PP.creditUsd)} → ${fmt.btc(PP.boughtCredit)}${PP.creditCapped && yrs > 0 ? ' · <span title="The playbook wanted more credit than the yearly limit allows">capped</span>' : ''}<br/>common ${fmt.usd(PP.equityUsd)} → ${fmt.btc(PP.boughtEquity)} · shares ${fmt.spct((r.shares / A.shares - 1) * 100, 1)}${PP.costUsd > 0 ? `<br/>coupons ${fmt.usd(PP.costUsd)}${PP.costFromCash > 0 ? ` (${fmt.usd(PP.costFromCash)} from cash)` : ''}` : ''}${PP.convertedUsd > 0 ? `<br/>converted ${fmt.usd(PP.convertedUsd)} → ${fmt.short(PP.convertedShares)} shares` : ''}${PP.repaidUsd > 0 ? `<br/>repaid ${fmt.usd(PP.repaidUsd)}${PP.refinancedUsd > 0 ? ` (${fmt.usd(PP.refinancedUsd)} refinanced)` : ''}${PP.repaidFromBtc > 0 ? ` · ${fmt.usd(PP.repaidFromBtc)} by selling ₿` : ''}` : ''}`)
        : kk('mNAV applied', fmt.x(mv), A.mnavMode === 'expand' ? `today ${fmt.x(liveMnav)} · rises with BTC to ${fmt.x(A.mnavCap)} at BTC ${fmt.axUsd(A.mnavCapAt)}` : A.mnavMode === 'live' ? 'held at today’s market multiple' : A.mnavMode === 'nav' ? 'priced at CEBE NAV' : `custom · today ${fmt.x(liveMnav)}`),
    ].join('');
    const polTxt = isPol() && PP ? `Path: BTC ${fmt.price(last.p)} → <b>${fmt.price(A.btcPrice)}</b>${yrs ? ` over <b>${+yrs.toFixed(2)}y</b>` : ''}, 200W SMA ${fmt.axUsd(sma0)} → ${fmt.axUsd(smaAt(yrs))}. Credit is issued whenever amplification drops below the playbook (${A.build ? `${A.build.from}% today → ${A.build.goal}% over ${A.build.years}y, then held` : `${A.atSma}% at the SMA, × SMA ÷ price above it`}) and buys BTC, at most ${A.creditCapPct}% of BTC NAV a year${yrs ? '' : ' (no time passes at this price, so none is issued)'}; coupons and dividends on ${fmt.usd(A.grossClaimsUsd)} of debt and preferred at each instrument’s own rate (${PB.ledger.blended.toFixed(1)}% on average today) and on new credit at ${A.newRate}% are paid by selling common above 1× mNAV, otherwise from cash${PP.events.length ? `; ${PP.events.map(e => `${fMonth(new Date(last.t + e.t * YEAR))}: ${esc(e.name)} ${e.action === 'convert' ? `converted (${fmt.usd(e.usd)} → ${fmt.short(e.shares)} shares at a ${fmt.price(e.price)} share price)` : `${e.action === 'put' ? 'put back by holders' : 'matured'} at a ${fmt.price(e.price)} share price, ${fmt.usd(e.usd)} ${e.via === 'refinanced' ? 'refinanced' : `repaid via ${esc(e.via)}`}`}`).join('; ')}` : ''}; planned buying beyond that is funded with common at ${A.mnavMode === 'expand' ? `the path mNAV (${fmt.x(liveMnav)} → ${fmt.x(mv)})` : `${fmt.x(mv)} mNAV`}${mv > 1 || A.issueBelowNav ? '' : ' — paused while mNAV ≤ 1×'}. End: <b>${fmt.btc(r.holdings)}</b>, net claims <b>${fmt.usd(r.K)}</b>, <b>${fmt.short(r.shares)}</b> shares. ` : '';
    $('#projFormula').innerHTML = polTxt + `${!isPol() && A.years && A.annualBtcAdded ? `Holdings ${fmt.btc(A.holdings)} + ${d3.format(',')(Math.round(A.annualBtcAdded))} ₿/yr × ${+A.years.toFixed(2)}y = <b>${fmt.btc(r.holdings)}</b>${A.claimsMode === 'proportional' && A.holdings > 0 ? `; net claims grow with them: ${fmt.usd(A.netClaimsUsd)} × ${(r.holdings / A.holdings).toFixed(3)} = <b>${fmt.usd(r.K)}</b>` : ''}. ` : ''}At <b>${fmt.price(A.btcPrice)}</b>${A.years ? ` in <b>${+A.years.toFixed(2)}y</b>` : ''}: claims = max(0, ${fmt.usd(r.K)} ÷ ${fmt.price(A.btcPrice)}${r.X ? ` + ${fmt.btc(r.X)}` : ''}) = <b>${fmt.btc(r.claimsRaw)}</b> of ${fmt.btc(r.holdings)} → CEBE = (${fmt.btc(r.holdings)} − ${fmt.btc(r.claims)}) ÷ ${fmt.short(r.shares)} sh × 10⁸ = <b>${fmt.sats(r.cebeSats)} sats</b> → NAV/share ${fmt.sats(r.cebeSats)} × ${fmt.price(A.btcPrice)} ÷ 10⁸ = <b>${fmt.price(r.navps)}</b> → share price ${fmt.price(r.navps)} × ${fmt.x(mv)} = <b>${fmt.price(r.impliedPrice)}</b>.`;
    // curve
    chartEl.innerHTML = '';
    const view = state.projView || 'price';
    $('#projChartT').innerHTML = `${view === 'price' ? 'Implied share price' : 'CEBE sats per share'} at each BTC price <small>each price reached when the power law gets there · ${view === 'price' ? 'dotted = today’s share price · ' : ''}click to pick</small>`;
    document.querySelectorAll('#projView button').forEach(b => b.classList.toggle('on', b.dataset.v === view));
    const xs = d3.scaleLog().domain([lo, hi]).range([m.l, W - m.r]);
    const ps = d3.range(220).map(i => lo * (hi / lo) ** (i / 219)).map(P => ({ P, ...project(pargs({ btcPrice: P })) })).filter(d => d.cebeSats != null);
    const vals = view === 'price' ? ps.flatMap(d => [d.impliedPrice, d.navps]).concat(today$ ? [today$] : []).filter(v => v > 0) : [];
    const P = clamp(A.btcPrice, lo, hi);
    if (ps.length && (view !== 'price' || vals.length)) {
      const svg = d3.select(chartEl).append('svg').attr('width', W).attr('height', H);
      const mono = sel => sel.attr('fill', css('--muted')).attr('font-size', 10.5).attr('font-family', 'JetBrains Mono');
      const label = (x, y, t, col, anchor = 'start') => svg.append('text').attr('x', x).attr('y', y).attr('text-anchor', anchor).attr('fill', col).attr('font-size', 10.5).attr('font-family', 'JetBrains Mono').attr('paint-order', 'stroke').attr('stroke', css('--bg')).attr('stroke-width', 3).text(t);
      let ys, yOf, cur;
      if (view === 'price') {
        const top = d3.max(vals) * 1.15, bot = Math.max(d3.min(vals), top / 3000) * 0.85;
        ys = d3.scaleLog().domain([bot, top]).range([H - m.b, m.t]).clamp(true);
        yOf = v => ys(Math.max(bot, v || bot));
        cur = d => d.impliedPrice;
        const ticks = ys.ticks(5).filter((v, i, a) => a.length < 7 || /^[125]/.test(String(v)));
        svg.append('g').selectAll('line').data(ticks).join('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', ys).attr('y2', ys).attr('stroke', css('--grid'));
        svg.append('g').selectAll('text').data(ticks).join('text').attr('x', m.l - 8).attr('y', d => ys(d) + 4).attr('text-anchor', 'end').call(mono).text(fmt.axUsd);
        // at-NAV reference (1.0×) when a different mNAV is applied
        if (A.mnavMode !== 'nav') {
          svg.append('path').attr('d', d3.line().x(d => xs(d.P)).y(d => yOf(d.navps))(ps)).attr('fill', 'none').attr('stroke', css('--violet')).attr('stroke-width', 1.4).attr('stroke-dasharray', '5 4');
          const e = ps[196], lx = Math.min(xs(e.P), W - m.r - 118);
          label(lx, yOf(project(pargs({ btcPrice: xs.invert(lx) }))?.navps ?? e.navps) + 18, 'at CEBE NAV (1.0×)', css('--violet'), 'start');
        }
      } else {
        ys = d3.scaleLinear().domain([0, (d3.max(ps, d => d.bps) || 1) * 1.06]).range([H - m.b, m.t]);
        yOf = v => ys(v); cur = d => d.cebeSats;
        svg.append('g').selectAll('line').data(ys.ticks(4)).join('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', ys).attr('y2', ys).attr('stroke', css('--grid'));
        svg.append('g').selectAll('text').data(ys.ticks(4)).join('text').attr('x', m.l - 8).attr('y', d => ys(d) + 4).attr('text-anchor', 'end').call(mono).text(v => d3.format('.3~s')(v));
        svg.append('path').attr('d', d3.line().x(d => xs(d.P)).y(d => ys(d.bps))(ps)).attr('fill', 'none').attr('stroke', css('--text-2')).attr('stroke-dasharray', '4 4');
        label(W - m.r, ys(ps.at(-1).bps) - 6, 'gross BTC per share (ceiling)', css('--text-2'), 'end');
      }
      svg.append('g').selectAll('text').data([1e4, 3e4, 1e5, 3e5, 1e6, 3e6]).join('text').attr('x', xs).attr('y', H - 6).attr('text-anchor', 'middle').call(mono).text(fmt.axUsd);
      const ag = svg.append('defs').append('linearGradient').attr('id', 'pjg').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 1);
      ag.append('stop').attr('offset', 0).attr('stop-color', css('--btc')).attr('stop-opacity', 0.35); ag.append('stop').attr('offset', 1).attr('stop-color', css('--btc')).attr('stop-opacity', 0);
      svg.append('path').attr('d', d3.area().x(d => xs(d.P)).y0(H - m.b).y1(d => yOf(cur(d)))(ps)).attr('fill', 'url(#pjg)');
      svg.append('path').attr('d', d3.line().x(d => xs(d.P)).y(d => yOf(cur(d)))(ps)).attr('fill', 'none').attr('stroke', css('--btc')).attr('stroke-width', 2.2);
      // one reference only: today's share price as a dotted line, so the curve for the chosen date reads as "up or down from here"
      if (view === 'price' && today$) {
        const ty = yOf(today$);
        svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', ty).attr('y2', ty).attr('stroke', css('--text')).attr('stroke-opacity', 0.45).attr('stroke-dasharray', '2 4');
        label(m.l + 6, ty - 6, `${c.ticker} today ${fmt.price(today$)}`, css('--text-2'));
      }
      svg.append('line').attr('x1', xs(P)).attr('x2', xs(P)).attr('y1', m.t).attr('y2', H - m.b).attr('stroke', css('--btc')).attr('stroke-opacity', 0.5);
      const sy = yOf(view === 'price' ? r.impliedPrice : r.cebeSats);
      svg.append('circle').attr('cx', xs(P)).attr('cy', sy).attr('r', 6).attr('fill', css('--btc')).attr('stroke', css('--bg')).attr('stroke-width', 2);
      label(xs(P) + (xs(P) > W - 170 ? -10 : 10), sy - 10, view === 'price' ? `${fmt.price(r.impliedPrice)} at BTC ${fmt.axUsd(A.btcPrice)}` : `${fmt.sats(r.cebeSats)} sats at BTC ${fmt.axUsd(A.btcPrice)}`, css('--btc-2'), xs(P) > W - 170 ? 'end' : 'start');
      // hover readout
      const hov = svg.append('g').style('pointer-events', 'none').attr('opacity', 0);
      hov.append('line').attr('y1', m.t).attr('y2', H - m.b).attr('stroke', css('--text-2')).attr('stroke-opacity', 0.4);
      const hd = hov.append('circle').attr('r', 3.5).attr('fill', css('--btc-2'));
      const ht = hov.append('text').attr('font-size', 10.5).attr('font-family', 'JetBrains Mono').attr('fill', css('--text')).attr('paint-order', 'stroke').attr('stroke', css('--bg')).attr('stroke-width', 3);
      svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', W - m.l - m.r).attr('height', H - m.t - m.b).attr('fill', 'transparent')
        .on('mousemove', ev => {
          const [rawX] = d3.pointer(ev), mx = clamp(rawX, m.l, W - m.r), bp = xs.invert(mx), q = project(pargs({ btcPrice: bp }));
          if (!q) return;
          const v = view === 'price' ? q.impliedPrice : q.cebeSats, y = yOf(v);
          hov.attr('opacity', 1).select('line').attr('x1', mx).attr('x2', mx); hd.attr('cx', mx).attr('cy', y);
          const txt = view === 'price'
            ? `BTC ${fmt.axUsd(bp)} → ${v != null ? fmt.price(v) : '—'}${today$ && v != null ? ` (${v / today$ >= 1 ? '+' : ''}${((v / today$ - 1) * 100).toFixed(0)}%)` : ''}`
            : `BTC ${fmt.axUsd(bp)} → ${fmt.sats(v)} sats`;
          ht.attr('x', mx + (mx > W - 200 ? -8 : 8)).attr('y', Math.max(m.t + 12, y - 10)).attr('text-anchor', mx > W - 200 ? 'end' : 'start').text(txt);
        })
        .on('mouseleave', () => hov.attr('opacity', 0))
        .on('click', ev => { const [rawX] = d3.pointer(ev); A.btcPrice = xs.invert(clamp(rawX, m.l, W - m.r)); ins('pa-price').value = Math.round(A.btcPrice); draw(); });
    } else {
      chartEl.innerHTML = '<div class="empty-note" style="padding:28px 22px">Common equity wiped out across this scenario range.</div>';
    }
    ins('pb-sum').innerHTML = isPol() && A.build ? `<span class="spec-txt">Very speculative build-up:</span> <b>${A.build.from}%</b> today → <b>${A.build.goal}%</b> over <b>${A.build.years}</b> year${A.build.years === 1 ? '' : 's'}, then held there (not cut back as BTC rises) · target at this scenario <b>${fmt.pct(tgt)}</b>, actual today <b>${fmt.pct(now.scp)}</b>`
      : isPol() ? `<b>${A.atSma}%</b> at the SMA, falling in proportion above it (<b>${+(A.atSma / 2).toFixed(1)}%</b> at 2×, <b>${+(A.atSma / 3).toFixed(1)}%</b> at 3×) · target today <b>${fmt.pct(ampTarget(last.p, sma0, pol()) * 100)}</b>, actual <b>${fmt.pct(now.scp)}</b> at ${fmt.spct((last.p / sma0 - 1) * 100, 0)} vs SMA` : '<span style="color:var(--muted)">Off — a simple funding model is selected under Advanced.</span>';
    drawAmpCurve(r, now);
    sl.value = toV(P);
    // slider colour = distance from today's 200-week SMA: blue at/below it, orange at 2×, red from 3×
    const pc = v => (clamp(toV(sma0 * v), 0, 1000) / 10).toFixed(1) + '%';
    sl.style.background = `linear-gradient(90deg, var(--cool) 0%, var(--cool) ${pc(1)}, var(--btc) ${pc(2)}, var(--warm) ${pc(3)}, var(--warm) 100%)`;
    sl.style.setProperty('--thumb', smaHeat(A.btcPrice / sma0));
    $('#projSmaMark').style.left = `calc(10px + (100% - 20px) * ${(clamp(toV(sma0), 0, 1000) / 1000).toFixed(4)})`; $('#projSmaMark').title = `200-week SMA ${fmt.price(sma0)}`;
    document.querySelectorAll('#projChips .chip').forEach(ch => ch.classList.toggle('on', Math.abs(+ch.dataset.p - A.btcPrice) / A.btcPrice < 0.002));
    document.querySelectorAll('#projPresets .proj-preset').forEach(btn => {
      const p = presets.find(x => x.id === btn.dataset.preset);
      const match = p && Math.abs(p.btc - A.btcPrice) / A.btcPrice < 0.01 && p.mnavMode === A.mnavMode && p.claimsMode === A.claimsMode;
      btn.classList.toggle('on', Boolean(match));
    });
  };
  // playbook mini-chart: target amplification vs BTC price (today's SMA solid, horizon SMA dashed) + where we are
  function drawAmpCurve(r, now) {
    const el2 = ins('ampCurve'); if (!el2) return;
    if (A.build) return drawBuildCurve(el2, r, now);
    const w = el2.clientWidth || 300, h = 104, mg = { l: 30, r: 8, t: 8, b: 18 };
    el2.innerHTML = '';
    const sv = d3.select(el2).append('svg').attr('width', w).attr('height', h);
    const x2 = d3.scaleLog().domain([lo, hi]).range([mg.l, w - mg.r]);
    const top = Math.max(A.atSma, now.scp, r.scp, 10) * 1.15;
    const y2 = d3.scaleLinear().domain([0, top]).range([h - mg.b, mg.t]);
    const t = d => sv.append('text').attr('font-size', 9.5).attr('font-family', 'JetBrains Mono').attr('fill', css('--muted')).text(d);
    y2.ticks(3).forEach(v => { sv.append('line').attr('x1', mg.l).attr('x2', w - mg.r).attr('y1', y2(v)).attr('y2', y2(v)).attr('stroke', css('--grid')); t(`${v}%`).attr('x', mg.l - 4).attr('y', y2(v) + 3).attr('text-anchor', 'end'); });
    [1e4, 1e5, 1e6].forEach(v => t(fmt.axUsd(v)).attr('x', x2(v)).attr('y', h - 4).attr('text-anchor', 'middle'));
    const pts = d3.range(120).map(i => lo * (hi / lo) ** (i / 119));
    const ln = sm => d3.line().x(P => x2(P)).y(P => y2(ampTarget(P, sm, pol()) * 100));
    const gid = 'ampg';
    const g = sv.append('defs').append('linearGradient').attr('id', gid).attr('x1', 0).attr('x2', 0).attr('y1', 0).attr('y2', 1);
    g.append('stop').attr('offset', 0).attr('stop-color', css('--accent')).attr('stop-opacity', 0.35); g.append('stop').attr('offset', 1).attr('stop-color', css('--accent')).attr('stop-opacity', 0);
    sv.append('path').attr('d', d3.area().x(P => x2(P)).y0(h - mg.b).y1(P => y2(ampTarget(P, sma0, pol()) * 100))(pts)).attr('fill', `url(#${gid})`);
    sv.append('path').attr('d', ln(sma0)(pts)).attr('fill', 'none').attr('stroke', css('--accent')).attr('stroke-width', 2);
    if (A.years > 0) sv.append('path').attr('d', ln(smaAt(A.years))(pts)).attr('fill', 'none').attr('stroke', css('--accent-2')).attr('stroke-width', 1.3).attr('stroke-dasharray', '4 3');
    sv.append('line').attr('x1', x2(sma0)).attr('x2', x2(sma0)).attr('y1', mg.t).attr('y2', h - mg.b).attr('stroke', css('--sma')).attr('stroke-opacity', 0.7).attr('stroke-dasharray', '2 3');
    t('SMA').attr('x', x2(sma0) + 3).attr('y', mg.t + 8).attr('fill', css('--sma'));
    sv.append('circle').attr('cx', x2(last.p)).attr('cy', y2(now.scp)).attr('r', 3.5).attr('fill', css('--bg')).attr('stroke', css('--text')).attr('stroke-width', 1.6);
    sv.append('circle').attr('cx', x2(clamp(A.btcPrice, lo, hi))).attr('cy', y2(r.scp)).attr('r', 4.5).attr('fill', css('--btc')).attr('stroke', css('--bg')).attr('stroke-width', 1.5);
    el2.title = `Playbook: ${A.atSma}% at the 200W SMA, × SMA ÷ price above it. White dot = today (${fmt.pct(now.scp)}); orange = scenario (${fmt.pct(r.scp)}).${A.years > 0 ? ' Dashed = target with the SMA at the horizon.' : ''}`;
  }
  // build-up playbook mini-chart: target amplification vs years from today, with today and the scenario marked
  function drawBuildCurve(el2, r, now) {
    const w = el2.clientWidth || 300, h = 104, mg = { l: 30, r: 8, t: 8, b: 18 }, B = A.build;
    el2.innerHTML = '';
    const sv = d3.select(el2).append('svg').attr('width', w).attr('height', h);
    const T = Math.max(3, B.years * 2, Math.ceil(A.years || 0));
    const x2 = d3.scaleLinear().domain([0, T]).range([mg.l, w - mg.r]);
    const top = Math.max(B.goal, B.from, now.scp, r.scp, 10) * 1.15;
    const y2 = d3.scaleLinear().domain([0, top]).range([h - mg.b, mg.t]);
    const t = d => sv.append('text').attr('font-size', 9.5).attr('font-family', 'JetBrains Mono').attr('fill', css('--muted')).text(d);
    y2.ticks(3).forEach(v => { sv.append('line').attr('x1', mg.l).attr('x2', w - mg.r).attr('y1', y2(v)).attr('y2', y2(v)).attr('stroke', css('--grid')); t(`${v}%`).attr('x', mg.l - 4).attr('y', y2(v) + 3).attr('text-anchor', 'end'); });
    x2.ticks(Math.min(T, 6)).filter(Number.isInteger).forEach(v => t(v ? `+${v}y` : 'today').attr('x', x2(v)).attr('y', h - 4).attr('text-anchor', v ? 'middle' : 'start'));
    const pts = d3.range(121).map(i => (T * i) / 120);
    const yv = yr => y2(buildTarget(B, yr) * 100);
    const g = sv.append('defs').append('linearGradient').attr('id', 'ampg').attr('x1', 0).attr('x2', 0).attr('y1', 0).attr('y2', 1);
    g.append('stop').attr('offset', 0).attr('stop-color', css('--accent')).attr('stop-opacity', 0.35); g.append('stop').attr('offset', 1).attr('stop-color', css('--accent')).attr('stop-opacity', 0);
    sv.append('path').attr('d', d3.area().x(x2).y0(h - mg.b).y1(yv)(pts)).attr('fill', 'url(#ampg)');
    sv.append('path').attr('d', d3.line().x(x2).y(yv)(pts)).attr('fill', 'none').attr('stroke', css('--accent')).attr('stroke-width', 2);
    sv.append('circle').attr('cx', x2(0)).attr('cy', y2(now.scp)).attr('r', 3.5).attr('fill', css('--bg')).attr('stroke', css('--text')).attr('stroke-width', 1.6);
    sv.append('circle').attr('cx', x2(clamp(A.years || 0, 0, T))).attr('cy', y2(r.scp)).attr('r', 4.5).attr('fill', css('--btc')).attr('stroke', css('--bg')).attr('stroke-width', 1.5);
    el2.title = `Playbook: amplification ${B.from}% today rising to ${B.goal}% over ${B.years}y, then held. White dot = today (${fmt.pct(now.scp)}); orange = scenario (${fmt.pct(r.scp)}, ${+(A.years || 0).toFixed(2)}y out).`;
  }
  sl.oninput = () => { A.btcPrice = toP(+sl.value); ins('pa-price').value = Math.round(A.btcPrice); draw(); };
  $('#projView').onclick = e => { const b = e.target.closest('button'); if (!b) return; state.projView = b.dataset.v; draw(); };
  if (prEl) prEl.onclick = async e => {
    const pb = e.target.closest('.proj-preset');
    if (pb) {
      const p = presets.find(x => x.id === pb.dataset.preset);
      if (!p) return;
      A.btcPrice = p.btc;
      A.mnavMode = p.mnavMode;
      A.claimsMode = p.claimsMode;
      if (p.mnavCap != null) A.mnavCap = p.mnavCap;
      if (p.mnavCapAt != null) A.mnavCapAt = p.mnavCapAt;
      if (p.mnavCustom != null) A.mnavCustom = p.mnavCustom;
      renderProjector();
      return;
    }
    const cb = e.target.closest('#projCopyScenario');
    if (cb) {
      const qs = new URLSearchParams({ section: 'projector', ...projScenarioParams(A) }).toString();
      const url = `${location.origin}${pathFor(c.ticker)}?${qs}#projector`;
      history.replaceState(history.state, '', `${pathFor(c.ticker)}?${qs}#projector`);
      try { await navigator.clipboard.writeText(url); cb.textContent = '✓ Copied'; }
      catch { cb.textContent = '✓ URL updated'; }
      setTimeout(() => { if (cb.isConnected) cb.textContent = '🔗 Copy link'; }, 1800);
    }
  };
  $('#projChips').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    A.btcPrice = +b.dataset.p;
    ins('pa-price').value = Math.round(A.btcPrice); draw();
  };
  $('#projSide').oninput = e => { if (e.target.id === 'projSlider') return; read(e.target.id); draw(); };
  ins('pa-reset').onclick = () => { state.proj = null; renderProjector(); };
  if (ins('pa-trail')) ins('pa-trail').onclick = () => { A.annualDilutionPct = +trailDil.toFixed(2); ins('pa-dil').value = A.annualDilutionPct; draw(); };
  draw();
}

// ---------------- live BTC price (hero): Coinbase Exchange websocket ticker, REST poll as fallback ----------------
function startLiveTicker() {
  let pending = null, raf = 0, ws = null, backoff = 1000, pollT = 0, reconnectT = 0, lastPx = null;
  const apply = () => {
    raf = 0; if (!pending || !state.pl || !state.btc.length) return;
    const { p, t, src } = pending; pending = null;
    const last = state.btc.at(-1);
    if (last.live) Object.assign(last, { p, t: Math.max(last.t, t), src }); else state.btc.push({ t, p, live: true, src });
    state.tickRender = true;
    if (state.page === 'bitcoin') renderBitcoinHero(btcCtx());
    else if (state.tr && state.D) renderHero();
    state.tickRender = false;
    const el = state.page === 'bitcoin' ? $('#bBtcPrice') : $('#btcPrice');
    if (el && lastPx != null && p !== lastPx) { el.classList.remove('tick-up', 'tick-down'); void el.offsetWidth; el.classList.add(p > lastPx ? 'tick-up' : 'tick-down'); }
    lastPx = p;
  };
  const push = (p, src) => { if (!(p > 0)) return; pending = { p, t: Date.now(), src }; if (!raf) raf = setTimeout(apply, 250); };
  const poll = async () => {
    try { const r = await fetch('https://api.coinbase.com/v2/prices/BTC-USD/spot', { cache: 'no-store' }); const j = await r.json(); push(+j.data.amount, 'coinbase'); } catch { /* offline */ }
  };
  const connect = () => {
    clearTimeout(reconnectT); reconnectT = 0;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    try { ws = new WebSocket('wss://ws-feed.exchange.coinbase.com'); } catch { pollT ||= setInterval(poll, 5000); return; }
    ws.onopen = () => { backoff = 1000; clearInterval(pollT); pollT = 0; ws.send(JSON.stringify({ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['ticker'] })); };
    ws.onmessage = e => { try { const m = JSON.parse(e.data); if (m.type === 'ticker' && m.price) push(+m.price, 'coinbase ws'); } catch { /* ignore */ } };
    ws.onclose = () => { ws = null; pollT ||= setInterval(poll, 5000); clearTimeout(reconnectT); reconnectT = setTimeout(connect, backoff = Math.min(backoff * 2, 60000)); };
    ws.onerror = () => { try { ws?.close(); } catch { /* ignore */ } };
  };
  poll(); connect();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && (!ws || ws.readyState > 1)) connect(); });
}

function renderAll() {
  if (!state.tr || !state.D) return;
  renderHero();
  renderOverview();
  renderRows();
  renderProjector();
}

function skeletons() {
  ['stock', 'cebe', 'obl'].forEach(id => { const el = $('#ch-' + id); if (el && !el.querySelector('svg')) el.innerHTML = '<div class="skeleton"></div>'; });
}

function updateActiveSecLink() {
  const nav = document.querySelector(`.sec-nav[data-page-only="${state.page}"]`);
  if (!nav) return;
  const links = [...nav.querySelectorAll('.sec-link')];
  if (!links.length) return;
  const topbarH = getTopbarOffset();
  const probe = topbarH + 48;
  let activeId = links[0].dataset.target;
  for (const a of links) {
    const sec = document.getElementById(a.dataset.target);
    if (sec && sec.getBoundingClientRect().top <= probe) activeId = a.dataset.target;
  }
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 24) {
    activeId = links[links.length - 1].dataset.target;
  }
  links.forEach(a => {
    const on = a.dataset.target === activeId;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
  });
}

// ---------------- per-section share preview & link ----------------
const CSS_VAR_NAMES = ['--bg', '--bg-2', '--panel', '--panel-2', '--border', '--border-2', '--text', '--text-2', '--muted', '--muted-2', '--grid', '--axis', '--btc', '--btc-2', '--fair', '--band', '--blue', '--aqua', '--violet', '--red', '--sma', '--sma50', '--sma200', '--cool', '--warm', '--neutral', '--good', '--warning', '--serious', '--critical', '--accent', '--accent-2'];
function resolveCssVars(str, vars) {
  return String(str).replace(/var\((--[a-z0-9-]+)\)/gi, (m, k) => vars[k] || m);
}
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = src;
  });
}
async function svgToImage(svgEl, vars) {
  const r = svgEl.getBoundingClientRect();
  const w = Math.max(200, Math.round(+svgEl.getAttribute('width') || r.width || 800));
  const h = Math.max(100, Math.round(+svgEl.getAttribute('height') || r.height || 360));
  const clone = svgEl.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = `
    text { font-family: Inter, system-ui, sans-serif; }
    .axis text { fill: ${vars['--muted']}; font: 11px "JetBrains Mono", monospace; }
    .axis line, .axis path, .grid line { stroke: ${vars['--grid']}; }
    .axis .domain, .grid .domain { display: none; }
    .sub-label { fill: ${vars['--muted']}; font: 600 10px Inter, sans-serif; letter-spacing: .12em; text-transform: uppercase; }
    .end-label { font: 500 11px "JetBrains Mono", monospace; }
    .today-line { stroke: ${vars['--btc']}; stroke-opacity: 0.45; stroke-dasharray: 2 4; }
    .today-text { fill: ${vars['--btc']}; font: 600 10px Inter, sans-serif; }
    .xhair, .focus { display: none; }
  `;
  clone.insertBefore(style, clone.firstChild);
  const rawXml = new XMLSerializer().serializeToString(clone);
  const resolvedXml = resolveCssVars(rawXml, vars);
  const blob = new Blob([resolvedXml], { type: 'image/svg+xml;charset=utf-8' });
  const u = URL.createObjectURL(blob);
  try { return await loadImage(u); }
  finally { URL.revokeObjectURL(u); }
}
function extractSectionSummary(sec) {
  const kickerEl = sec.querySelector('.row-kicker');
  const kicker = (kickerEl ? [...kickerEl.childNodes].filter(n => n.nodeType === 3 || (n.nodeType === 1 && !n.classList.contains('share-btn'))).map(n => n.textContent).join(' ') : '').replace(/\s+/g, ' ').trim();
  const title = sec.querySelector('h2')?.textContent?.trim() || 'Section';
  const desc = sec.querySelector('.row-desc')?.textContent?.trim() || '';
  const metrics = [];
  if (sec.id === 'projector') {
    const pv = $('#projPriceV')?.textContent?.trim(), ps = $('#projPriceS')?.textContent?.trim();
    if (pv) metrics.push({ l: 'Scenario BTC', v: pv, s: ps || '' });
    sec.querySelectorAll('#projStrip .ps-cell').forEach(cell => {
      const l = cell.querySelector('.kpi-l')?.childNodes[0]?.textContent?.trim() || '';
      const v = cell.querySelector('.ps-v')?.textContent?.trim() || '';
      const s = cell.querySelector('.kpi-s')?.textContent?.trim() || '';
      if (l && v) metrics.push({ l, v, s });
    });
  }
  sec.querySelectorAll('.kpis .kpi').forEach(k => {
    if (metrics.length >= 4) return;
    const l = k.querySelector('.kpi-l')?.childNodes[0]?.textContent?.trim() || '';
    const v = k.querySelector('.kpi-v')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    const s = k.querySelector('.kpi-s')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    if (l && v) metrics.push({ l, v, s });
  });
  const ro = sec.querySelector('.readout');
  if (ro) {
    const rks = [...ro.querySelectorAll('.rk')], rvs = [...ro.querySelectorAll('.rv')];
    for (let i = 0; i < Math.min(rks.length, rvs.length) && metrics.length < 4; i++) {
      metrics.push({ l: rks[i].textContent.trim(), v: rvs[i].textContent.trim(), s: ro.querySelector('.rd')?.textContent?.trim() || '' });
    }
  }
  return { kicker, title, desc, metrics: metrics.slice(0, 4) };
}
function drawRoundRect(ctx2, x, y, w, h, r) {
  ctx2.beginPath();
  ctx2.moveTo(x + r, y);
  ctx2.arcTo(x + w, y, x + w, y + h, r);
  ctx2.arcTo(x + w, y + h, x, y + h, r);
  ctx2.arcTo(x, y + h, x, y, r);
  ctx2.arcTo(x, y, x + w, y, r);
  ctx2.closePath();
}
function clipText(ctx2, txt, maxW) {
  let s = String(txt || '');
  if (ctx2.measureText(s).width <= maxW) return s;
  while (s.length > 1 && ctx2.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}
async function renderSectionSnapshot(secId) {
  const sec = document.getElementById(secId);
  if (!sec) throw new Error('Section not found');
  const vars = {};
  for (const k of CSS_VAR_NAMES) vars[k] = css(k);
  const { kicker, title, desc, metrics } = extractSectionSummary(sec);
  const W = 1200, H = 630;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx2 = cv.getContext('2d');
  const isLight = document.documentElement.dataset.theme === 'light';

  // Background gradient & frame
  const bgGrad = ctx2.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, vars['--bg'] || '#06070a');
  bgGrad.addColorStop(1, vars['--bg-2'] || '#0b0d12');
  ctx2.fillStyle = bgGrad;
  ctx2.fillRect(0, 0, W, H);

  const glowG = ctx2.createRadialGradient(220, 90, 20, 220, 90, 520);
  glowG.addColorStop(0, isLight ? 'rgba(224,127,0,0.12)' : 'rgba(247,147,26,0.13)');
  glowG.addColorStop(1, 'transparent');
  ctx2.fillStyle = glowG;
  ctx2.fillRect(0, 0, W, H);

  drawRoundRect(ctx2, 22, 20, W - 44, H - 40, 20);
  ctx2.fillStyle = isLight ? 'rgba(255,255,255,0.82)' : 'rgba(14,17,24,0.86)';
  ctx2.fill();
  ctx2.strokeStyle = vars['--border-2'] || 'rgba(255,255,255,0.14)';
  ctx2.lineWidth = 1.5;
  ctx2.stroke();

  // Brand top row
  ctx2.fillStyle = vars['--btc'] || '#f7931a';
  ctx2.beginPath(); ctx2.arc(54, 52, 6, 0, Math.PI * 2); ctx2.fill();
  ctx2.font = '600 13px Inter, system-ui, sans-serif';
  ctx2.fillStyle = vars['--text-2'] || '#b9b7ae';
  ctx2.fillText('BITCOIN & TREASURY ANALYZER', 68, 57);

  const contextTag = state.page === 'treasury' && state.tr?.company ? `${state.tr.company.name} (${state.ticker}) · ${fDate(new Date())}` : `Bitcoin Macro · ${fDate(new Date())}`;
  ctx2.font = '500 12.5px "JetBrains Mono", monospace';
  ctx2.textAlign = 'right';
  ctx2.fillStyle = vars['--muted'] || '#7d7b74';
  ctx2.fillText(contextTag, W - 48, 57);
  ctx2.textAlign = 'left';

  // Kicker & Title
  ctx2.font = '700 12px Inter, system-ui, sans-serif';
  ctx2.fillStyle = vars['--btc'] || '#f7931a';
  ctx2.fillText(kicker.toUpperCase(), 48, 88);
  ctx2.font = '700 28px "Space Grotesk", Inter, sans-serif';
  ctx2.fillStyle = vars['--text'] || '#f1efe9';
  ctx2.fillText(clipText(ctx2, title, W - 96), 48, 121);

  // Metric pills strip
  let chartTop = 142;
  if (metrics.length) {
    const gap = 12, count = metrics.length, cw = (W - 96 - gap * (count - 1)) / count;
    metrics.forEach((m, i) => {
      const mx = 48 + i * (cw + gap), my = 138, mh = 58;
      drawRoundRect(ctx2, mx, my, cw, mh, 12);
      ctx2.fillStyle = isLight ? 'rgba(0,0,0,0.035)' : 'rgba(255,255,255,0.045)';
      ctx2.fill();
      ctx2.strokeStyle = vars['--border'] || 'rgba(255,255,255,0.08)';
      ctx2.lineWidth = 1;
      ctx2.stroke();
      ctx2.font = '600 10.5px Inter, sans-serif';
      ctx2.fillStyle = vars['--muted'] || '#7d7b74';
      ctx2.fillText(clipText(ctx2, m.l.toUpperCase(), cw - 20), mx + 12, my + 19);
      ctx2.font = '700 18px "Space Grotesk", Inter, sans-serif';
      ctx2.fillStyle = vars['--text'] || '#f1efe9';
      ctx2.fillText(clipText(ctx2, m.v, cw - 20), mx + 12, my + 44);
    });
    chartTop = 208;
  }

  // Primary SVG chart inside section
  const svgEl = sec.querySelector('.chart svg, #projChart svg');
  const boxX = 44, boxY = chartTop, boxW = W - 88, boxH = 574 - chartTop;
  if (svgEl) {
    try {
      const img = await svgToImage(svgEl, vars);
      const scale = Math.min(boxW / img.width, boxH / img.height);
      const dw = img.width * scale, dh = img.height * scale;
      ctx2.drawImage(img, boxX + (boxW - dw) / 2, boxY + (boxH - dh) / 2, dw, dh);
    } catch {
      ctx2.font = '500 14px Inter, sans-serif';
      ctx2.fillStyle = vars['--muted'] || '#7d7b74';
      ctx2.fillText(clipText(ctx2, desc || title, boxW), boxX + 8, boxY + 40);
    }
  } else {
    ctx2.font = '500 14px Inter, sans-serif';
    ctx2.fillStyle = vars['--muted'] || '#7d7b74';
    ctx2.fillText(clipText(ctx2, desc || title, boxW), boxX + 8, boxY + 40);
  }

  // Footer
  ctx2.strokeStyle = vars['--border'] || 'rgba(255,255,255,0.08)';
  ctx2.beginPath(); ctx2.moveTo(48, 582); ctx2.lineTo(W - 48, 582); ctx2.stroke();
  ctx2.font = '500 11.5px "JetBrains Mono", monospace';
  ctx2.fillStyle = vars['--muted'] || '#7d7b74';
  const baseLoc = `${location.origin}${state.page === 'treasury' ? pathFor(state.ticker) : '/'}#${secId}`;
  ctx2.fillText(clipText(ctx2, baseLoc, W - 260), 48, 600);
  ctx2.textAlign = 'right';
  ctx2.fillStyle = vars['--btc-2'] || '#ffc46b';
  ctx2.fillText('Power Law × CEBE', W - 48, 600);
  ctx2.textAlign = 'left';

  const dataUrl = cv.toDataURL('image/png');
  const blob = await new Promise(res => cv.toBlob(res, 'image/png'));
  return { dataUrl, blob, title, desc, kicker };
}

let shareState = { blob: null, url: '', title: '', text: '' };
async function openShareModal(secId, btn) {
  const modal = $('#shareModal'); if (!modal) return;
  if (btn) btn.disabled = true;
  const statusEl = $('#shareStatus');
  if (statusEl) statusEl.textContent = 'Rendering preview…';
  try {
    const snap = await renderSectionSnapshot(secId);
    shareState.blob = snap.blob;
    const prefix = state.page === 'treasury' ? `${state.ticker} · ` : '';
    shareState.title = `${prefix}${snap.title} · Bitcoin & BTC Treasury Analyzer`;
    shareState.text = snap.desc || shareState.title;
    const imgEl = $('#sharePreviewImg'), dlEl = $('#shareDownloadImg'), urlIn = $('#shareUrlInput');
    if (imgEl) imgEl.src = snap.dataUrl;
    if (dlEl) {
      dlEl.href = snap.dataUrl;
      dlEl.download = `${state.page === 'treasury' ? state.ticker.toLowerCase() + '-' : ''}${secId}.png`;
    }
    $('#shareModalKicker').textContent = snap.kicker || 'Share section';
    $('#shareModalTitle').textContent = snap.title;
    const scenarioParams = secId === 'projector' && state.page === 'treasury' && state.proj ? projScenarioParams(state.proj) : {};
    const fbQs = new URLSearchParams({ section: secId, ...scenarioParams }).toString();
    const fallbackPath = `${state.page === 'treasury' ? pathFor(state.ticker) : '/'}?${fbQs}#${secId}`;
    shareState.url = location.origin + fallbackPath;
    if (urlIn) urlIn.value = shareState.url;
    const natBtn = $('#shareNative');
    if (natBtn) natBtn.hidden = !navigator.share;
    modal.hidden = false;

    const r = await fetch('/api/share', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        section: secId,
        page: state.page,
        ticker: state.page === 'treasury' ? state.ticker : null,
        title: shareState.title,
        description: snap.desc,
        params: scenarioParams,
        png: snap.dataUrl,
      }),
    });
    if (r.ok) {
      const j = await r.json();
      if (j?.path) {
        shareState.url = location.origin + j.path;
        if (urlIn) urlIn.value = shareState.url;
      }
      if (statusEl) statusEl.textContent = 'Preview & deep link ready';
    } else if (statusEl) {
      statusEl.textContent = 'Direct section link ready';
    }
  } catch (e) {
    console.error('share failed', e);
    if (statusEl) statusEl.textContent = 'Could not generate preview';
  } finally {
    if (btn) btn.disabled = false;
  }
}

function wireControls() {
  $('#brandHome')?.addEventListener('click', e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); navigateTo('bitcoin', { push: true });
  });
  $('#pageNav')?.addEventListener('click', e => {
    const a = e.target.closest('a[data-page]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigateTo(a.dataset.page, { push: true });
  });
  document.querySelectorAll('.sec-nav').forEach(nav => {
    nav.addEventListener('click', e => {
      const a = e.target.closest('a.sec-link');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (scrollToSection(a.dataset.target, { smooth: true })) {
        nav.querySelectorAll('.sec-link').forEach(el => {
          const on = el === a;
          el.classList.toggle('on', on);
          if (on) el.setAttribute('aria-current', 'location'); else el.removeAttribute('aria-current');
        });
        history.replaceState(history.state, '', '#' + a.dataset.target);
      }
    });
  });
  document.addEventListener('click', e => {
    const sb = e.target.closest?.('.share-btn[data-share]');
    if (sb) openShareModal(sb.dataset.share, sb);
  });
  const closeShare = () => { if ($('#shareModal')) $('#shareModal').hidden = true; };
  $('#shareClose')?.addEventListener('click', closeShare);
  $('#shareModal')?.addEventListener('click', e => { if (e.target.id === 'shareModal') closeShare(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#shareModal')?.hidden) closeShare(); });
  $('#shareCopyUrl')?.addEventListener('click', async () => {
    const statusEl = $('#shareStatus');
    try {
      await navigator.clipboard.writeText(shareState.url || $('#shareUrlInput').value);
      if (statusEl) statusEl.textContent = 'Link copied!';
    } catch {
      $('#shareUrlInput')?.select();
      if (statusEl) statusEl.textContent = 'Press Ctrl/⌘+C to copy';
    }
  });
  $('#shareCopyImg')?.addEventListener('click', async () => {
    const statusEl = $('#shareStatus');
    if (!shareState.blob || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
      if (statusEl) statusEl.textContent = 'Use Download PNG in this browser';
      return;
    }
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': shareState.blob })]);
      if (statusEl) statusEl.textContent = 'Image copied to clipboard!';
    } catch {
      if (statusEl) statusEl.textContent = 'Image copy blocked — use Download PNG';
    }
  });
  $('#shareNative')?.addEventListener('click', async () => {
    if (!navigator.share) return;
    try {
      const files = shareState.blob ? [new File([shareState.blob], 'section-preview.png', { type: 'image/png' })] : [];
      if (files.length && navigator.canShare?.({ files })) {
        await navigator.share({ title: shareState.title, text: shareState.text, url: shareState.url, files });
      } else {
        await navigator.share({ title: shareState.title, text: shareState.text, url: shareState.url });
      }
    } catch { /* user cancelled */ }
  });
  let scrollRaf = 0;
  addEventListener('scroll', () => {
    if (!scrollRaf) {
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        updateActiveSecLink();
      });
    }
  }, { passive: true });
  $('#ticker').onchange = e => { loadTreasury(e.target.value, { push: true }); };
  addEventListener('popstate', () => {
    const page = pageFromPath(), t = tickerFromPath();
    navigateTo(page, { ticker: t || state.ticker, push: false, section: requestedSection() });
  });
  $('#range').onclick = e => { const b = e.target.closest('button'); if (b) setRange(b.dataset.r); };
  $('#ovReset').onclick = () => setRange('treasury');
  $('#xmode').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    state.xmode = b.dataset.x; localSet('xmode', state.xmode);
    document.querySelectorAll('#xmode button').forEach(x => x.classList.toggle('on', x === b));
    if (state.page === 'bitcoin') renderBitcoinPage(btcCtx());
    else if (state.D) renderRows();
  };
  document.querySelectorAll('#xmode button').forEach(x => x.classList.toggle('on', x.dataset.x === state.xmode));
  $('#model').value = state.model;
  $('#model').onchange = e => {
    state.model = e.target.value; localSet('model', state.model); refitModel();
    if (state.page === 'bitcoin') renderBitcoinPage(btcCtx());
    else if (state.D) renderAll();
  };
  // keep (i) tooltips on screen: align them to whichever side has room
  const placeTip = e => { const el = e.target.closest?.('.info'); if (!el) return; const r = el.getBoundingClientRect(), cx = r.left + r.width / 2;
    el.classList.toggle('r', cx + 140 > innerWidth - 8); el.classList.toggle('l', cx - 140 < 8 && !(cx + 140 > innerWidth - 8)); };
  document.addEventListener('pointerover', placeTip); document.addEventListener('focusin', placeTip);
  // phones: no (i) icons — tapping the stat / label itself shows its explanation in a bubble under it
  const phone = matchMedia('(max-width: 640px)');
  let mtip = null, mtipFor = null;
  const closeMtip = () => { mtip?.remove(); mtip = null; mtipFor = null; };
  document.addEventListener('click', e => {
    if (!phone.matches) return;
    if (mtip && mtip.contains(e.target)) return closeMtip();
    const sp = e.target.closest?.('.spec');
    if (sp) return showMtip(sp, sp);
    const box = e.target.closest?.('.kpi, .ps-cell, .eyebrow, label, .ctl');
    const ic = box && [...box.querySelectorAll('.info')].find(i => i.closest('.kpi, .ps-cell, .eyebrow, label, .ctl') === box);
    const onControl = e.target.closest('input, select, textarea, button, a, summary, .seg');
    if (!ic || onControl) { closeMtip(); return; }
    e.preventDefault(); // don't focus the field (and pop the keyboard) when the label is tapped for its explanation
    showMtip(ic, box);
  }, true);
  function showMtip(ic, box) {
    if (mtipFor === ic.dataset.tip) return closeMtip(); // keyed by text: live ticks re-render the cards
    closeMtip();
    mtip = document.createElement('div'); mtip.className = 'mtip'; mtip.textContent = ic.dataset.tip; mtipFor = ic.dataset.tip;
    document.body.appendChild(mtip);
    const r = box.getBoundingClientRect(), h = mtip.offsetHeight;
    const below = r.bottom + 8 + h < innerHeight || r.top - 8 - h < 0;
    mtip.style.top = `${scrollY + (below ? r.bottom + 8 : r.top - 8 - h)}px`;
    mtip.classList.toggle('up', !below);
  }
  addEventListener('resize', closeMtip);
  document.addEventListener('click', e => { const st = document.querySelector('.settings[open]'); if (st && !st.contains(e.target)) st.open = false; });
  const savedTheme = localGet('theme'); if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  $('#theme').onclick = () => {
    const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t; localSet('theme', t);
    if (state.page === 'bitcoin' && state.pl) renderBitcoinPage(btcCtx());
    else if (state.D) renderAll();
  };
  let rt, lastW = 0;
  new ResizeObserver(([e]) => {
    const w = Math.round(e.contentRect.width); if (w === lastW) return; const first = !lastW; lastW = w; if (first) return;
    clearTimeout(rt);
    rt = setTimeout(() => {
      if (state.page === 'bitcoin' && state.pl) renderBitcoinPage(btcCtx());
      else if (state.D) renderAll();
    }, 150);
  }).observe($('main'));
}

boot().catch(e => {
  console.error(e);
  const target = state.page === 'bitcoin' ? $('#btcRows') : $('#rows');
  target?.insertAdjacentHTML('afterbegin', `<div class="glass" style="padding:18px 22px;color:var(--critical)">Failed to load data: ${esc(e.message)}. Is the server running (npm start)?</div>`);
});
