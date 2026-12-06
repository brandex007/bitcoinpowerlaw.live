/* bitcoin.js — Bitcoin page: hero, power law, 4-year cycle seasonality, whale volume & unified weekly TA. */
import {
  DAY, PL_FIT_START, clamp, at, atStrict, fmt,
  cyclePhaseOf, cycleSeasonality, aggregateWhales, computeWeeklyTa,
} from './calc.js';

const HALVINGS = [
  { t: Date.UTC(2012, 10, 28), label: '1st Halving' },
  { t: Date.UTC(2016, 6, 9), label: '2nd Halving' },
  { t: Date.UTC(2020, 4, 11), label: '3rd Halving' },
  { t: Date.UTC(2024, 3, 20), label: '4th Halving' },
  { t: Date.UTC(2028, 3, 1), label: '5th Halving (est.)' },
];

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const snapBar = (rows, tt) => {
  if (!rows?.length) return null;
  if (tt <= rows[0].t) return rows[0];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.tStart != null && tt >= r.tStart && tt <= r.t) return r;
  }
  const r0 = atStrict(rows, tt);
  if (!r0) return rows[0];
  const i = rows.indexOf(r0);
  const r1 = i >= 0 && i + 1 < rows.length ? rows[i + 1] : null;
  if (r1 && Math.abs(r1.t - tt) < Math.abs(tt - r0.t)) return r1;
  return r0;
};

const _heroCache = { cycKey: null, cyc: null, whRows: null, whInt: null, whAgg: null };

// ------------------------------------------------------------------ Hero
export function renderBitcoinHero(ctx) {
  const { state, $, esc, info, drawGauge, today, fDate } = ctx;
  const pl = state.pl, last = state.btc.at(-1), cfeed = state.companies;
  if (!last || !pl) return;
  const z = pl.z(last.t, last.p), fair = pl.fair(last.t), s2 = 10 ** (2 * pl.sigma);
  $('#bBtcPrice').textContent = fmt.price(last.p);
  const smaL = state.sma.at(-1), smaD = smaL ? (last.p / smaL.v - 1) * 100 : null;
  $('#bBtcMeta').innerHTML = `Power-law fair <b>${fmt.price(fair)}</b> · <b>${fmt.x(last.p / fair)}</b> of fair<br/>${smaL ? `200-week SMA <b>${fmt.price(smaL.v)}</b> · <b class="${smaD >= 0 ? 'up' : 'down'}">${fmt.spct(smaD, 1)}</b> ${smaD >= 0 ? 'above' : 'below'}<br/>` : ''}${state.rsi.length ? `Weekly RSI <b>${state.rsi.at(-1).v.toFixed(0)}</b>${state.rsi.at(-1).v >= 70 ? ' · overbought' : state.rsi.at(-1).v <= 30 ? ' · oversold' : ''}<br/>` : ''}Corridor −2σ <b>${fmt.price(fair / s2)}</b> · +2σ <b>${fmt.price(fair * s2)}</b><br/><span style="color:var(--muted);font-size:11.5px">${last.live ? `live ${esc(last.src || cfeed?.btc_price_live_source || '')} · ${new Date(last.t).toUTCString().slice(17, 25)} UTC` : fDate(new Date(last.t))}</span>`;
  drawGauge('#bGauge', z);

  if (state.tickRender && $('#bQuickKpis .info:hover, #bQuickKpis .info:focus')) return;

  const curYr = new Date(today()).getUTCFullYear();
  const curPhase = cyclePhaseOf(curYr);
  const cycKey = `${curYr}|${state.btc.filter(d => !d.live).length}|${state.btc.at(-1)?.live ? 0 : state.btc.at(-1)?.p}`;
  if (_heroCache.cycKey !== cycKey) {
    _heroCache.cycKey = cycKey;
    _heroCache.cyc = cycleSeasonality(state.btc, { targetYear: curYr, filter: String(curPhase.phase) });
  }
  const cyc = _heroCache.cyc;
  const openYtd = cyc.targetSeries.length ? cyc.targetSeries[0] : null;
  const baseJan1P = state.btc.find(d => !d.live && new Date(d.t).getUTCFullYear() === curYr && d.p > 0)?.p;
  const latestYtd = last.live && baseJan1P > 0 ? ((last.p / baseJan1P) - 1) * 100 : (cyc.targetSeries.at(-1)?.pct ?? null);
  void openYtd;

  const wInt = state.whaleInt || 'week';
  if (_heroCache.whRows !== state.whales?.rows || _heroCache.whInt !== wInt) {
    _heroCache.whRows = state.whales?.rows || null;
    _heroCache.whInt = wInt;
    _heroCache.whAgg = state.whales?.rows?.length ? aggregateWhales(state.whales.rows, wInt) : [];
  }
  const aggW = _heroCache.whAgg || [];
  const lastW = aggW.at(-1);
  const wUnit = state.whaleUnit || 'mcap';
  const wHeroVal = !lastW ? (state.whalesError ? 'unavailable' : 'loading…')
    : wUnit === 'mcap' && lastW.volPctMcap != null ? `${lastW.volPctMcap.toFixed(2)}% MCap`
    : wUnit === 'btc' ? fmt.btc(lastW.volBtc)
    : (lastW.volUsd != null ? fmt.usd(lastW.volUsd) : fmt.btc(lastW.volBtc));
  const wHeroSub = !lastW ? 'Coin Metrics / Blockchain'
    : wUnit === 'mcap'
      ? `${lastW.volUsd != null ? fmt.usd(lastW.volUsd) + ' · ' : ''}${lastW.pctRank != null ? `${Math.round(lastW.pctRank)}th pctile` : 'on-chain adjusted'}`
      : `${(lastW.zNorm ?? lastW.zUsd) != null ? `${fmt.sig(lastW.zNorm ?? lastW.zUsd)} vs avg` : 'on-chain adjusted'}`;
  const wTip = wUnit === 'mcap'
    ? 'Adjusted on-chain transfer volume normalized by circulating BTC market cap (% MCap), making 2017, 2022, and today directly comparable.'
    : wUnit === 'btc'
      ? 'Raw adjusted on-chain transfer volume measured in native BTC.'
      : 'Raw adjusted on-chain transfer volume measured in USD.';
  const HTIP = {
    'Power-law σ': 'Log10 standard-deviation distance from the Bitcoin power-law fair value curve. 0σ is fair value; historical cycle extremes sit near ±2σ.',
    '200W SMA distance': 'Percentage distance above or below Bitcoin’s 1,400-day (200-week) spot simple moving average — widely tracked as a long-term bear-market floor.',
    [`${curYr} Cycle`]: 'Bitcoin’s 4-year halving / election cycle phase: Midterm Year (2014, 2018, 2022, 2026), Year 1 (Recovery), Year 2 (Halving), and Year 3 (Post-Halving). YTD shows return since Jan 1.',
    [`${wInt === 'week' ? 'Weekly' : 'Daily'} Whale Vol`]: wTip,
  };
  const k = (l, v, s) => `<div class="kpi${state.tickRender ? '' : ' fade-in'}"><div class="kpi-l">${l}${HTIP[l] ? info(HTIP[l]) : ''}</div><div class="kpi-v">${v}</div><div class="kpi-s">${s}</div></div>`;
  $('#bQuickKpis').innerHTML = [
    k('Power-law σ', fmt.sig(z), `${fmt.x(last.p / fair)} of ${fmt.axUsd(fair)} fair`),
    k('200W SMA distance', smaD != null ? fmt.spct(smaD, 1) : '—', smaL ? `SMA ${fmt.price(smaL.v)}` : 'needs 200 weeks'),
    k(`${curYr} Cycle`, cyc.phaseInfo.shortLabel, `${cyc.phaseInfo.isMidterm ? '<span style="color:var(--warning)">Midterm</span> · ' : ''}YTD ${latestYtd != null ? fmt.spct(latestYtd, 1) : '—'}`),
    k(`${wInt === 'week' ? 'Weekly' : 'Daily'} Whale Vol`, wHeroVal, wHeroSub),
  ].join('');
}

// ------------------------------------------------------------------ 01 · Power Law (Bitcoin only)
export function renderPowerLawBtc(ctx) {
  const { state, d3, $, css, frame, yAxis, logTicks, glow, vgrad, animatePath, endLabels, legend, readout, overlay, heatZ, trimWin, emptyNote, today, drawRsiBand, smaTxt, rsiTxt } = ctx;
  const T = today(), r = state.plRange || 'all';
  document.querySelectorAll('#plRange button').forEach(b => b.classList.toggle('on', b.dataset.r === r));
  if ($('#plScaleTag')) $('#plScaleTag').textContent = state.xmode === 'log' ? 'log–log' : 'semi-log';
  const plWin = r === '2y' ? [T - 730 * DAY, T + 30 * DAY]
    : r === '4y' ? [T - 4 * 365 * DAY, T + 60 * DAY]
    : r === 'proj' ? [PL_FIT_START, Date.UTC(2032, 11, 31)]
    : [PL_FIT_START, T + 120 * DAY];

  const F = frame('pl', [{ key: 'main', h: 380, gap: 18 }, { key: 'rsi', h: 62 }], plWin);
  const { x, inner } = F, band = F.B.main, rb = F.B.rsi;
  F.defs.append('clipPath').attr('id', 'clip-pl-main').append('rect').attr('x', 0).attr('y', -4).attr('width', inner).attr('height', band.h + 8);
  const plot = F.plot.append('g').attr('clip-path', 'url(#clip-pl-main)');
  const pl = state.pl, series = state.btc, rsiRows = state.rsi;
  const tNow = series.at(-1)?.t ?? T;
  const btc = trimWin(series, x);
  const N = 260, samples = d3.range(N + 1).map(i => x.invert((i / N) * inner));
  const s2 = 10 ** (2 * pl.sigma), s1 = 10 ** pl.sigma, s3 = 10 ** (3 * pl.sigma);
  const tight = x.t1 - x.t0 < 6 * 365 * DAY;
  const smaIn = state.sma.filter(d => d.t >= x.t0 && d.t <= x.t1).map(d => d.v);
  const dataLo = Math.min(d3.min(btc, d => d.p) ?? Infinity, d3.min(smaIn) ?? Infinity, pl.fair(x.t0));
  const dataHi = Math.max(d3.max(btc, d => d.p) ?? 0, d3.max(smaIn) ?? 0, pl.fair(x.t1));
  const lo = tight ? dataLo * 0.8 : Math.min(dataLo, pl.fair(x.t0) / s3) * 0.75;
  const hi = tight ? dataHi * 1.25 : Math.max(dataHi, pl.fair(x.t1) * s2) * 1.25;
  if (!(lo > 0 && hi > lo)) { emptyNote(F, band, 'No prices in this window'); return; }
  const y = d3.scaleLog().domain([lo, hi]).range([band.h, 0]);
  yAxis(F, y, band, { ticks: logTicks([lo, hi], tight) });
  vgrad(F, 'pl-band', css('--band'), 0.10, 0.03);
  const area = k => d3.area().x(t => x(t)).y0(t => y(pl.fair(t) / k)).y1(t => y(pl.fair(t) * k)).curve(d3.curveMonotoneX);
  plot.append('path').attr('d', area(s2)(samples)).attr('fill', 'url(#pl-band)');
  plot.append('path').attr('d', area(s1)(samples)).attr('fill', css('--band')).attr('fill-opacity', 0.07);
  const line = k => d3.line().x(t => x(t)).y(t => y(pl.fair(t) * k)).curve(d3.curveMonotoneX);
  [s2, 1 / s2].forEach(k => plot.append('path').attr('d', line(k)(samples)).attr('fill', 'none').attr('stroke', css('--band')).attr('stroke-opacity', 0.35).attr('stroke-dasharray', '3 4'));
  plot.append('path').attr('d', line(1)(samples)).attr('fill', 'none').attr('stroke', css('--fair')).attr('stroke-opacity', 0.75).attr('stroke-width', 1.4);
  plot.append('path').attr('d', line(1 / s3)(samples)).attr('fill', 'none').attr('stroke', css('--red')).attr('stroke-opacity', 0.7).attr('stroke-width', 1.2).attr('stroke-dasharray', '1 3').attr('stroke-linecap', 'round');

  // halving markers (clipped to main plot)
  for (const h of HALVINGS) {
    if (h.t > x.t0 + 14 * DAY && h.t < x.t1 - 14 * DAY) {
      const hx = x(h.t);
      plot.append('line').attr('x1', hx).attr('x2', hx).attr('y1', 0).attr('y2', band.h).attr('stroke', css('--muted')).attr('stroke-opacity', 0.32).attr('stroke-dasharray', '3 4');
      plot.append('text').attr('class', 'sub-label').attr('x', hx + 4).attr('y', 11).attr('fill', css('--muted')).text(h.label);
    }
  }

  const hz = heatZ();
  const gid = 'pl-heat';
  const lg = F.defs.append('linearGradient').attr('id', gid).attr('gradientUnits', 'userSpaceOnUse').attr('x1', 0).attr('x2', inner).attr('y1', 0).attr('y2', 0);
  const stepPx = inner / 120;
  for (let px = 0; px <= inner; px += stepPx) {
    const t = x.invert(px), b = at(series, t);
    if (b && t <= tNow) lg.append('stop').attr('offset', px / inner).attr('stop-color', hz(pl.z(b.t, b.p)));
  }
  glow(F, 'pl-glow', 3.5);
  animatePath(plot.append('path').attr('d', d3.line().x(d => x(d.t)).y(d => y(d.p))(btc)).attr('fill', 'none').attr('stroke', `url(#${gid})`).attr('stroke-width', 1.9).attr('filter', 'url(#pl-glow)').attr('stroke-linejoin', 'round'));
  const yr = drawRsiBand(F, rsiRows, rb);
  const smaW = trimWin(state.sma, x);
  if (smaW.length > 1) plot.append('path').attr('d', d3.line().x(d => x(d.t)).y(d => y(clamp(d.v, lo, hi)))(smaW)).attr('fill', 'none').attr('stroke', css('--sma')).attr('stroke-width', 1.6).attr('stroke-opacity', 0.95);

  const last = series.at(-1);
  if (last && last.t >= x.t0 && last.t <= x.t1) {
    const c = F.g.append('g').attr('transform', `translate(${x(last.t)},${y(last.p)})`);
    c.append('circle').attr('r', 9).attr('fill', css('--btc')).attr('fill-opacity', 0.18);
    c.append('circle').attr('r', 3.6).attr('fill', css('--btc')).attr('stroke', css('--bg')).attr('stroke-width', 1.5);
  }
  const tE = x.t1, smaLast = state.sma.at(-1);
  endLabels(F, [
    ...(smaLast && smaLast.t >= x.t0 && smaLast.t <= x.t1 + DAY ? [{ y: y(smaLast.v), text: `200W ${fmt.axUsd(smaLast.v)}`, color: css('--sma') }] : []),
    { y: y(pl.fair(tE) * s2), text: `+2σ ${fmt.axUsd(pl.fair(tE) * s2)}`, color: css('--band') },
    { y: y(pl.fair(tE)), text: `Fair ${fmt.axUsd(pl.fair(tE))}`, color: css('--fair') },
    { y: y(pl.fair(tE) / s2), text: `−2σ ${fmt.axUsd(pl.fair(tE) / s2)}`, color: css('--band') },
    { y: y(pl.fair(tE) / s3), text: `−3σ ${fmt.axUsd(pl.fair(tE) / s3)}`, color: css('--red') },
    ...(tight ? [{ y: y(pl.fair(tE) * s1), text: `+1σ ${fmt.axUsd(pl.fair(tE) * s1)}`, color: css('--band') }, { y: y(pl.fair(tE) / s1), text: `−1σ ${fmt.axUsd(pl.fair(tE) / s1)}`, color: css('--band') }] : []),
  ].filter(d => d.y >= 0 && d.y <= band.h), { minY: 6, maxY: band.h - 4 });

  $('#plTitle').textContent = 'Bitcoin price against its power-law corridor';
  $('#plDesc').textContent = pl.paper
    ? `${pl.label}, t = days since the Genesis Block (3 Jan 2009) · σ = 0.302 dex (1σ = ×${s1.toFixed(2)}, 2σ = ×${s2.toFixed(2)}) · dotted red = −3σ floor, the paper’s falsification line · teal = 200-week SMA · lower band = weekly RSI`
    : `${pl.label} · 1σ = ×${(10 ** pl.sigma).toFixed(2)} · dotted red = −3σ · teal = 200-week SMA · lower band = weekly RSI`;
  $('#citePl').textContent = pl.paper
    ? `Shown: the paper’s published fit, Eq. (4): log₁₀ P = −16.509 + 5.690 · log₁₀ t (t = days since 3 Jan 2009), σ = 0.302 dex, R² = 0.961, n = 5,696 daily closes (17 Jul 2010 – 18 Feb 2026). Corridor ±1σ / ±2σ; −3σ is the paper’s falsification floor (F1).`
    : `Shown: ${pl.label}; σ = ${pl.sigma.toFixed(3)} (log₁₀). Fit computed locally on daily prices.`;

  legend('pl', [
    { type: 'grad', id: 'pl', label: 'BTC price · colour = σ from fair', mid: css('--btc') },
    { color: css('--fair'), label: 'Power-law fair value', w: 1.4 },
    { color: css('--sma'), label: '200-week SMA', w: 1.6 },
    { color: css('--text-2'), label: 'Weekly RSI(14) · 70 / 30', w: 1.5 },
    { type: 'area', color: css('--band'), op: 0.3, label: `±1σ / ±2σ corridor (σ = ${pl.sigma.toFixed(3)} dex)` },
    { color: css('--red'), label: pl.paper ? '−3σ floor · paper’s falsification line (F1)' : '−3σ', w: 1.4, dash: '1 3' },
  ]);

  overlay(F, (t, fg) => {
    const tt = t ?? T;
    const b = t != null && t > tNow ? null : at(series, tt);
    const fair = pl.fair(tt), z = b ? pl.z(b.t, b.p) : null;
    if (t != null) {
      if (b) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(b.t)).attr('cy', y(b.p)).attr('r', 4.5).attr('fill', z == null ? css('--neutral') : hz(z));
      fg.append('circle').attr('class', 'focus-dot').attr('cx', x(tt)).attr('cy', y(fair)).attr('r', 3.5).attr('fill', css('--fair'));
    }
    const rr0 = atStrict(rsiRows, tt);
    if (t != null && rr0) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(tt)).attr('cy', rb.y0 + yr(rr0.v)).attr('r', 3).attr('fill', css('--text'));
    readout('pl', tt, [
      ['BTC price', b ? fmt.price(b.p) : '—'], ['Power-law fit', fmt.price(fair)],
      ['Deviation', z == null ? '—' : `${fmt.sig(z)} · ${fmt.x(b.p / fair)}`], ['Corridor ±2σ', `${fmt.axUsd(fair / s2)} – ${fmt.axUsd(fair * s2)}`],
      ['−3σ floor', fmt.axUsd(fair / s3)], ['200W SMA', smaTxt(tt, b)], ['Weekly RSI', rsiTxt(rsiRows, tt)],
      ['Slope β', pl.paper ? '5.690 ± 0.005' : pl.b.toFixed(2)],
    ]);
  });
}

// ------------------------------------------------------------------ 02 · 4 Year Cycle Seasonality
export function renderSeasonality(ctx) {
  const { state, d3, $, esc, css, glow, vgrad, endLabels, legend, M, fitMargins, today } = ctx;
  fitMargins();
  const curYr = new Date(today()).getUTCFullYear();
  if (state.cycFilter == null) state.cycFilter = String(cyclePhaseOf(curYr).phase);
  const scale = state.cycScale || 'log';
  document.querySelectorAll('#cycScale button').forEach(b => b.classList.toggle('on', b.dataset.s === scale));
  const cyc = cycleSeasonality(state.btc, { targetYear: curYr, filter: state.cycFilter });

  const fSel = $('#cycFilter');
  if (fSel) fSel.value = state.cycFilter;
  const badge = $('#cycBadge');
  if (badge) {
    badge.textContent = `${curYr} · ${cyc.phaseInfo.shortLabel.toUpperCase()}`;
    badge.classList.toggle('midterm', cyc.phaseInfo.isMidterm);
  }

  const el = $('#ch-cycle');
  el.innerHTML = '';
  const w = Math.max(280, el.clientWidth), inner = w - M.l - M.r, top = 14, h = 300, axisH = 26;
  const svg = d3.select(el).append('svg').attr('width', w).attr('height', top + h + axisH).attr('role', 'img');
  const defs = svg.append('defs');
  const g = svg.append('g').attr('transform', `translate(${M.l},${top})`);
  const daysArr = cyc.days;
  const x = d3.scaleUtc().domain([daysArr[0].tRef, daysArr.at(-1).tRef]).range([0, inner]);

  const yVals = [];
  for (const d of daysArr) {
    if (d.p2Pct != null) yVals.push(d.p2Pct, d.m2Pct);
    if (d.targetPct != null) yVals.push(d.targetPct);
    if (d.byYear) for (const v of Object.values(d.byYear)) if (v != null && Number.isFinite(v)) yVals.push(v);
  }

  const mTicks = d3.range(12).map(m => Date.UTC(2025, m, 1));
  g.append('g').attr('class', 'grid').selectAll('line').data(mTicks).join('line').attr('x1', x).attr('x2', x).attr('y1', 0).attr('y2', h);
  g.append('g').attr('class', 'axis').attr('transform', `translate(0,${h})`).selectAll('text').data(mTicks).join('text').attr('x', x).attr('y', 17).attr('text-anchor', 'start').text(t => MONTHS_SHORT[new Date(t).getUTCMonth()]);

  let yPos;
  if (scale === 'log') {
    const toMult = p => Math.max(0.02, 1 + p / 100);
    const mLo = Math.min(0.75, d3.min(yVals, toMult) ?? 0.35) * 0.85;
    const mHi = Math.max(1.35, d3.max(yVals, toMult) ?? 3) * 1.18;
    const y = d3.scaleLog().domain([Math.max(0.02, mLo), mHi]).range([h, 0]);
    yPos = p => y(toMult(p));
    const [dLo, dHi] = y.domain();
    const cands = [0.05, 0.1, 0.2, 0.25, 0.35, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3, 5, 11, 26, 51, 101, 251, 501]
      .filter(m => m >= dLo && m <= dHi);
    const accepted = cands.includes(1) ? [1] : [];
    for (const m of cands) {
      if (m === 1) continue;
      const py = y(m);
      if (accepted.every(a => Math.abs(py - y(a)) >= 26)) accepted.push(m);
    }
    accepted.sort((a, b) => a - b);
    const fmtTick = m => {
      if (m === 1) return '0%';
      const pct = (m - 1) * 100;
      const mag = Math.abs(pct) >= 1000 ? d3.format(',.0f')(Math.abs(pct)) : String(Math.round(Math.abs(pct)));
      return `${pct > 0 ? '+' : '−'}${mag}%`;
    };
    const gy = g.append('g').attr('class', 'grid');
    gy.selectAll('line').data(accepted).join('line').attr('x1', 0).attr('x2', inner).attr('y1', y).attr('y2', y)
      .attr('stroke-dasharray', d => (d === 1 ? null : '1 3')).attr('stroke-opacity', d => (d === 1 ? 2.4 : 1));
    g.append('g').attr('class', 'axis').selectAll('text').data(accepted).join('text').attr('x', -12).attr('y', d => y(d) + 4).attr('text-anchor', 'end').text(fmtTick);
  } else {
    const yLo0 = Math.min(-10, d3.min(yVals) ?? -50), yHi0 = Math.max(20, d3.max(yVals) ?? 100);
    const pad = Math.max(8, (yHi0 - yLo0) * 0.08);
    const yLo = Math.max(-99, yLo0 - pad), yHi = yHi0 + pad;
    const y = d3.scaleLinear().domain([yLo, yHi]).range([h, 0]);
    yPos = p => y(p);
    const rawTicks = y.ticks(6).filter(v => v >= -100);
    const yTicks = rawTicks.includes(0) ? rawTicks : [...rawTicks, 0].sort((a, b) => a - b);
    const gy = g.append('g').attr('class', 'grid');
    gy.selectAll('line').data(yTicks).join('line').attr('x1', 0).attr('x2', inner).attr('y1', y).attr('y2', y)
      .attr('stroke-dasharray', d => (d === 0 ? null : '1 3')).attr('stroke-opacity', d => (d === 0 ? 2.4 : 1));
    g.append('g').attr('class', 'axis').selectAll('text').data(yTicks).join('text').attr('x', -12).attr('y', d => y(d) + 4).attr('text-anchor', 'end').text(d => `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toFixed(0)}%`);
  }

  const clipId = 'clip-cycle';
  defs.append('clipPath').attr('id', clipId).append('rect').attr('x', 0).attr('y', -4).attr('width', inner).attr('height', h + 8);
  const plot = g.append('g').attr('clip-path', `url(#${clipId})`);
  const F = { defs, g, plot, inner, H: h };
  vgrad(F, 'cyc-band', css('--blue'), 0.16, 0.04);

  const validBand = daysArr.filter(d => d.meanPct != null);
  if (validBand.length > 1) {
    plot.append('path').attr('d', d3.area().x(d => x(d.tRef)).y0(d => yPos(d.m2Pct)).y1(d => yPos(d.p2Pct))(validBand)).attr('fill', 'url(#cyc-band)');
    plot.append('path').attr('d', d3.area().x(d => x(d.tRef)).y0(d => yPos(d.m1Pct)).y1(d => yPos(d.p1Pct))(validBand)).attr('fill', css('--blue')).attr('fill-opacity', 0.12);
    plot.append('path').attr('d', d3.line().x(d => x(d.tRef)).y(d => yPos(d.p2Pct))(validBand)).attr('fill', 'none').attr('stroke', css('--blue')).attr('stroke-opacity', 0.35).attr('stroke-dasharray', '3 4');
    plot.append('path').attr('d', d3.line().x(d => x(d.tRef)).y(d => yPos(d.m2Pct))(validBand)).attr('fill', 'none').attr('stroke', css('--blue')).attr('stroke-opacity', 0.35).attr('stroke-dasharray', '3 4');
    // individual cohort years (subtle background lines)
    for (const cy of cyc.cohortYears) {
      if (cy === cyc.targetYear) continue;
      const pts = daysArr.filter(d => d.byYear[cy] != null);
      if (pts.length > 1) {
        plot.append('path').attr('d', d3.line().x(d => x(d.tRef)).y(d => yPos(d.byYear[cy]))(pts))
          .attr('fill', 'none').attr('stroke', css('--text-2')).attr('stroke-opacity', 0.24).attr('stroke-width', 1);
      }
    }
    plot.append('path').attr('d', d3.line().x(d => x(d.tRef)).y(d => yPos(d.meanPct))(validBand))
      .attr('fill', 'none').attr('stroke', css('--fair')).attr('stroke-width', 1.6).attr('stroke-dasharray', '5 3').attr('stroke-opacity', 0.85);
  }

  if (cyc.targetSeries.length > 1) {
    glow(F, 'cyc-glow', 3);
    plot.append('path').attr('d', d3.line().x(d => x(d.tRef)).y(d => yPos(d.pct))(cyc.targetSeries))
      .attr('fill', 'none').attr('stroke', css('--btc')).attr('stroke-width', 2.4).attr('filter', 'url(#cyc-glow)');
    const lastPt = cyc.targetSeries.at(-1);
    const dotG = g.append('g').attr('transform', `translate(${x(lastPt.tRef)},${yPos(lastPt.pct)})`);
    dotG.append('circle').attr('r', 8).attr('fill', css('--btc')).attr('fill-opacity', 0.2);
    dotG.append('circle').attr('r', 4).attr('fill', css('--btc')).attr('stroke', css('--bg')).attr('stroke-width', 1.5);
  }

  const lastB = validBand.at(-1), lastT = cyc.targetSeries.at(-1);
  endLabels(F, [
    ...(lastB ? [
      { y: yPos(lastB.p2Pct), text: `+2σ ${fmt.spct(lastB.p2Pct, 0)}`, color: css('--blue') },
      { y: yPos(lastB.p1Pct), text: `+1σ ${fmt.spct(lastB.p1Pct, 0)}`, color: css('--blue') },
      { y: yPos(lastB.meanPct), text: `Mean ${fmt.spct(lastB.meanPct, 0)}`, color: css('--fair') },
      { y: yPos(lastB.m1Pct), text: `−1σ ${fmt.spct(lastB.m1Pct, 0)}`, color: css('--blue') },
      { y: yPos(lastB.m2Pct), text: `−2σ ${fmt.spct(lastB.m2Pct, 0)}`, color: css('--blue') },
    ] : []),
    ...(lastT ? [{ y: yPos(lastT.pct), text: `${cyc.targetYear} ${fmt.spct(lastT.pct, 1)}`, color: css('--btc') }] : []),
  ], { minY: 6, maxY: h - 4 });

  legend('cycle', [
    { color: css('--btc'), label: `${cyc.targetYear} YTD (${cyc.phaseInfo.shortLabel})`, w: 2.4 },
    { color: css('--fair'), label: `Cohort geometric mean (${cyc.cohortYears.join(', ') || 'none'})`, w: 1.6, dash: '5 3' },
    { type: 'area', color: css('--blue'), op: 0.35, label: '±1σ / ±2σ log-return bands' },
    { color: css('--text-2'), label: 'Individual cohort years', w: 1 },
  ]);

  const xh = g.append('line').attr('class', 'xhair').attr('y1', 0).attr('y2', h).style('display', 'none');
  const fg = g.append('g').attr('class', 'focus');
  const focusDay = (idx, showDots = true) => {
    fg.selectAll('*').remove();
    const d = daysArr[clamp(idx ?? 0, 0, 364)];
    const dt = new Date(d.tRef);
    const dateStr = `${MONTHS_SHORT[dt.getUTCMonth()]} ${dt.getUTCDate()}`;
    if (showDots && idx != null) {
      xh.style('display', null).attr('x1', x(d.tRef)).attr('x2', x(d.tRef));
      if (d.meanPct != null) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(d.tRef)).attr('cy', yPos(d.meanPct)).attr('r', 3.5).attr('fill', css('--fair'));
      if (d.targetPct != null) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(d.tRef)).attr('cy', yPos(d.targetPct)).attr('r', 4.5).attr('fill', css('--btc'));
    } else {
      xh.style('display', 'none');
    }
    const roEl = $('#ro-cycle');
    if (roEl) {
      const rows = [
        [`${cyc.targetYear} YTD`, d.targetPct != null ? fmt.spct(d.targetPct, 1) : '—'],
        ['Cohort Mean', d.meanPct != null ? fmt.spct(d.meanPct, 1) : '—'],
        ['Cohort Median', d.medianPct != null ? fmt.spct(d.medianPct, 1) : '—'],
        ['±1σ Band', d.m1Pct != null ? `${fmt.spct(d.m1Pct, 0)} .. ${fmt.spct(d.p1Pct, 0)}` : '—'],
        ['±2σ Band', d.m2Pct != null ? `${fmt.spct(d.m2Pct, 0)} .. ${fmt.spct(d.p2Pct, 0)}` : '—'],
        ['Cohort N', `${d.n} yr${d.n === 1 ? '' : 's'}`],
      ];
      roEl.innerHTML = `<div class="rd">${dateStr} (Day ${d.day + 1})</div>` + rows.map(([k, v]) => `<span class="rk">${k}</span><span class="rv">${v}</span>`).join('');
    }
  };
  const defIdx = cyc.targetSeries.at(-1)?.day ?? 364;
  focusDay(defIdx, false);
  g.insert('rect', ':first-child').attr('width', inner).attr('height', h).attr('fill', 'transparent');
  g.style('cursor', 'crosshair')
    .on('pointermove', ev => {
      const [px] = d3.pointer(ev, g.node());
      const tHover = +x.invert(clamp(px, 0, inner));
      const dIdx = clamp(Math.round((tHover - daysArr[0].tRef) / DAY), 0, 364);
      focusDay(dIdx, true);
    })
    .on('pointerleave', () => focusDay(defIdx, false));

  const hmEl = $('#cycHeatmap');
  if (hmEl) {
    const cohortLabel = cyc.cohortYears.length ? `${cyc.cohortYears.length} yr${cyc.cohortYears.length === 1 ? '' : 's'} (${cyc.cohortYears.join(', ')})` : 'no completed years';
    const nowD = new Date(state.btc.at(-1)?.t ?? Date.now());
    const isMtd = m => cyc.targetYear === nowD.getUTCFullYear() && m.month === nowD.getUTCMonth(); // the running month
    hmEl.innerHTML = `<div class="cyc-hm-head"><span class="cyc-hm-title">Monthly seasonality heatmap</span><span class="cyc-hm-sub">Cohort median · % positive months · ${esc(cohortLabel)}</span></div>`
      + `<div class="cyc-hm-grid">${cyc.months.map(m => {
        const med = m.medianPct;
        const strength = med != null ? clamp(Math.abs(med) / 30, 0.06, 0.34).toFixed(3) : 0.04;
        const tint = med == null ? 'var(--panel-2)'
          : med >= 0
            ? `color-mix(in srgb, var(--good) ${Math.round(strength * 100)}%, var(--panel-2))`
            : `color-mix(in srgb, var(--red) ${Math.round(strength * 100)}%, var(--panel-2))`;
        const tipLines = [
          `${m.name} (${m.n} yr${m.n === 1 ? '' : 's'})`,
          `Median: ${med != null ? fmt.spct(med, 1) : '—'}`,
          `Mean: ${m.meanPct != null ? fmt.spct(m.meanPct, 1) : '—'}`,
          `Win rate: ${m.winRatePct != null ? `${Math.round(m.winRatePct)}%` : '—'}`,
          m.minPct != null ? `Range: ${fmt.spct(m.minPct, 0)} .. ${fmt.spct(m.maxPct, 0)}` : '',
          m.targetPct != null ? `${cyc.targetYear}${isMtd(m) ? ' month to date' : ''}: ${fmt.spct(m.targetPct, 1)}` : '',
        ].filter(Boolean).join(' · ');
        return `<div class="cyc-hm-cell" style="background:${tint}" title="${esc(tipLines)}">
          <span class="cyc-hm-mo">${m.name}</span>
          <span class="cyc-hm-med">${med != null ? fmt.spct(med, 1) : '—'}</span>
          <span class="cyc-hm-win">${m.winRatePct != null ? `${Math.round(m.winRatePct)}% win` : '—'}</span>
          ${m.targetPct != null ? `<span class="cyc-hm-cur">${cyc.targetYear}${isMtd(m) ? ' MTD' : ''} ${fmt.spct(m.targetPct, 1)}</span>` : ''}
        </div>`;
      }).join('')}</div>`;
  }
}

// ------------------------------------------------------------------ 03 · Whale Activity
export function renderWhales(ctx) {
  const { state, d3, $, esc, css, frame, yAxis, vgrad, endLabels, legend, readout, overlay, trimWin, fDate, getJSON } = ctx;
  const intv = state.whaleInt || 'week', unit = state.whaleUnit || 'mcap', win = state.whaleWin || 'all';
  document.querySelectorAll('#whaleInt button').forEach(b => b.classList.toggle('on', b.dataset.i === intv));
  document.querySelectorAll('#whaleUnit button').forEach(b => b.classList.toggle('on', b.dataset.u === unit));
  document.querySelectorAll('#whaleWin button').forEach(b => b.classList.toggle('on', b.dataset.w === win));
  if ($('#whaleUnitTag')) $('#whaleUnitTag').textContent = unit === 'mcap' ? 'normalized · % mcap' : unit === 'btc' ? 'raw · BTC' : 'raw · USD';

  if (!state.whales && !state.whalesLoading && !state.whalesError) {
    state.whalesLoading = true;
    $('#ch-whales').innerHTML = '<div class="skeleton"></div>';
    getJSON('/api/whales').then(w => {
      state.whales = w;
      state.whalesError = null;
      state.whalesLoading = false;
      if (state.page === 'bitcoin') { renderWhales(ctx); renderBitcoinHero(ctx); }
    }).catch(e => {
      state.whalesLoading = false;
      state.whalesError = String(e.message || e);
      if (state.page === 'bitcoin') {
        $('#ch-whales').innerHTML = `<div class="empty-note" style="padding:28px 22px;color:var(--muted)">On-chain whale data unavailable: ${esc(state.whalesError)}</div>`;
        renderBitcoinHero(ctx);
      }
    });
    return;
  }
  if (!state.whales) return;

  const allAgg = aggregateWhales(state.whales.rows, intv);
  if (!allAgg.length) { $('#ch-whales').innerHTML = '<div class="empty-note" style="padding:28px 22px">No whale volume data available</div>'; return; }
  const tEnd = allAgg.at(-1).t;
  const tStart = win === '90d' ? tEnd - 90 * DAY
    : win === '1y' ? tEnd - 365 * DAY
    : win === '4y' ? tEnd - 4 * 365 * DAY
    : win === '8y' ? tEnd - 8 * 365 * DAY
    : allAgg[0].t;
  const wWin = [Math.max(allAgg[0].t - 2 * DAY, tStart), tEnd + (intv === 'week' ? 8 * DAY : 2 * DAY)];
  const rows = trimWin(allAgg, { t0: wWin[0], t1: wWin[1] });
  const barRows = rows.filter(r => r.t >= wWin[0] && r.t <= wWin[1]);

  const valOf = unit === 'mcap' ? (r => r.volPctMcap) : unit === 'btc' ? (r => r.volBtc) : (r => (r.volUsd ?? r.volBtc));
  const maOf = unit === 'mcap' ? (r => r.maPctMcap) : unit === 'btc' ? (r => r.maBtc) : (r => (r.maUsd ?? r.maBtc));
  const fmtV = unit === 'mcap' ? (v => (v != null && Number.isFinite(v) ? `${v.toFixed(2)}% MCap` : '—')) : unit === 'btc' ? fmt.btc : fmt.usd;
  const fmtAx = unit === 'mcap' ? (v => `${v.toFixed(v < 1 ? 2 : 1)}%`) : unit === 'btc' ? (v => (v ? d3.format('.3~s')(v) + ' ₿' : '0')) : fmt.axUsd;

  const last = allAgg.at(-1);
  const recentN = intv === 'week' ? 4 : 7;
  const recentSum = allAgg.slice(-recentN).reduce((s, r) => s + (valOf(r) || 0), 0);
  const hasDelta = state.whales.hasCohorts && allAgg.some(r => r.whaleDeltaBtc != null);
  const zShow = last.zNorm ?? last.zUsd;
  const k = (l, v, s) => `<div class="kpi"><div class="kpi-l">${l}</div><div class="kpi-v">${v}</div><div class="kpi-s">${s}</div></div>`;
  $('#whaleKpis').innerHTML = [
    k(
      `Latest ${intv === 'week' ? 'week' : 'day'}`,
      fmtV(valOf(last)),
      (last.spike ? `<span style="color:var(--warm)">Whale spike ${fmt.sig(zShow)}</span>` : (zShow != null ? `${fmt.sig(zShow)} vs ${intv === 'week' ? '12W' : '30D'} avg` : 'on-chain adjusted'))
        + (unit === 'mcap' && last.volUsd != null ? ` · ${fmt.usd(last.volUsd)}` : '')
    ),
    unit === 'mcap'
      ? k('Relative intensity', `${last.relMcap != null ? fmt.x(last.relMcap) : '—'} avg`, `${last.pctRank != null ? `${Math.round(last.pctRank)}th pctile` : '—'} · med ${last.histMedPctMcap != null ? `${last.histMedPctMcap.toFixed(2)}%` : '—'}`)
      : k(intv === 'week' ? '4-week total' : '7-day total', fmtV(recentSum), `MA ${fmtV(maOf(last))}/${intv}`),
    k(
      'Mean transfer size',
      fmt.usd(last.meanUsd),
      `${last.meanPpmMcap != null ? `${last.meanPpmMcap.toFixed(2)} ppm MCap · ` : ''}${last.meanMedRatio ? `${last.meanMedRatio.toFixed(0)}× med` : (last.txCount ? `${d3.format(',')(Math.round(last.txCount))} tx` : '—')}`
    ),
    hasDelta
      ? k(
          '≥1K BTC Whale Supply',
          unit === 'mcap' && last.whaleSupplyPct != null ? `${last.whaleSupplyPct.toFixed(1)}% supply` : (last.whaleSupply != null ? fmt.btc(last.whaleSupply) : '—'),
          unit === 'mcap'
            ? `${last.whaleSupply != null ? fmt.btc(last.whaleSupply) + ' · ' : ''}Δ ${last.whaleDeltaPct != null ? `${last.whaleDeltaPct >= 0 ? '+' : ''}${last.whaleDeltaPct.toFixed(3)}%` : '—'}`
            : `${last.whaleCount != null ? d3.format(',')(Math.round(last.whaleCount)) + ' addrs · ' : ''}Δ ${last.whaleDeltaBtc != null ? (last.whaleDeltaBtc >= 0 ? '+' : '') + fmt.btc(last.whaleDeltaBtc) : '—'}`
        )
      : unit === 'mcap'
        ? k('Market Cap / Tx', last.mcapUsd != null ? fmt.usd(last.mcapUsd) : '—', `${last.txCount != null ? d3.format(',')(Math.round(last.txCount)) + ' tx · ' : ''}${state.whales.as_of}`)
        : k('Total transactions', last.txCount != null ? d3.format(',')(Math.round(last.txCount)) : '—', `as of ${state.whales.as_of}`),
  ].join('');
  const spanStart = new Date(allAgg[0].t).toISOString().slice(0, 10);
  $('#whaleDesc').textContent = `${state.whales.source} (${spanStart} → ${state.whales.as_of}). ${unit === 'mcap' ? 'Normalized to circulating BTC market cap (% MCap) so bear & bull eras compare directly.' : `Bars/area show ${intv === 'week' ? 'weekly' : 'daily'} transfer volume (spikes ≥ +1.5σ highlighted).`}`;

  const showSub = hasDelta || barRows.some(r => (unit === 'mcap' ? r.meanPpmMcap > 0 : r.meanUsd > 0));
  const F = frame('whales', [{ key: 'main', h: 250, gap: showSub ? 20 : 0 }, ...(showSub ? [{ key: 'sub', h: 92 }] : [])], wWin, { linearX: true });
  const { x, inner } = F, mb = F.B.main, sb = F.B.sub;
  const maxV = Math.max(d3.max(barRows, valOf) || 1, unit === 'mcap' && last.histMedPctMcap != null ? last.histMedPctMcap : 0);
  const y = d3.scaleLinear().domain([0, maxV * 1.12]).nice(5).range([mb.h, 0]);
  yAxis(F, y, mb, { n: 5, zero: 0, fmt: fmtAx });

  const dense = barRows.length > 900;
  const validRows = barRows.filter(r => valOf(r) != null);
  const lineRows = rows.filter(r => valOf(r) != null);
  const barW = clamp((inner / Math.max(12, barRows.length)) * 0.74, 1.2, 18);
  if (dense) {
    vgrad(F, 'wh-area', css('--btc'), 0.28, 0.03);
    F.plot.append('path').attr('d', d3.area().x(r => x(r.t)).y0(mb.h).y1(r => y(valOf(r)))(lineRows)).attr('fill', 'url(#wh-area)');
    F.plot.append('path').attr('d', d3.line().x(r => x(r.t)).y(r => y(valOf(r)))(lineRows)).attr('fill', 'none').attr('stroke', css('--btc')).attr('stroke-width', 1.2).attr('stroke-opacity', 0.78);
    F.plot.selectAll('circle.wspike').data(validRows.filter(r => r.spike)).join('circle')
      .attr('class', 'wspike').attr('cx', r => x(r.t)).attr('cy', r => y(valOf(r))).attr('r', 2.5).attr('fill', css('--warm'));
  } else {
    F.plot.append('g').selectAll('rect.wbar').data(validRows).join('rect')
      .attr('class', 'wbar')
      .attr('x', r => x(r.t) - barW / 2)
      .attr('y', r => y(valOf(r)))
      .attr('width', barW)
      .attr('height', r => Math.max(1, mb.h - y(valOf(r))))
      .attr('rx', Math.min(2.5, barW / 3))
      .attr('fill', r => (r.spike ? css('--warm') : css('--btc')))
      .attr('fill-opacity', r => (r.spike ? 0.92 : 0.55));
  }

  if (unit === 'mcap' && last.histMedPctMcap != null) {
    F.plot.append('line')
      .attr('x1', 0).attr('x2', inner)
      .attr('y1', y(last.histMedPctMcap)).attr('y2', y(last.histMedPctMcap))
      .attr('stroke', css('--muted')).attr('stroke-opacity', 0.75).attr('stroke-dasharray', '4 4');
  }

  const maPts = rows.filter(r => maOf(r) != null);
  if (maPts.length > 1) {
    F.plot.append('path').attr('d', d3.line().x(r => x(r.t)).y(r => y(maOf(r)))(maPts))
      .attr('fill', 'none').attr('stroke', css('--text')).attr('stroke-width', 1.8).attr('stroke-opacity', 0.9);
  }
  // subtle BTC price overlay
  const btcIn = trimWin(state.btc, x).filter(b => b.p > 0);
  if (btcIn.length > 1) {
    const yp = d3.scaleLog().domain([d3.min(btcIn, b => b.p) * 0.9, d3.max(btcIn, b => b.p) * 1.1]).range([mb.h, 0]);
    F.plot.append('path').attr('d', d3.line().x(b => x(b.t)).y(b => yp(b.p))(btcIn))
      .attr('fill', 'none').attr('stroke', css('--cool')).attr('stroke-width', 1.3).attr('stroke-opacity', 0.65).attr('stroke-dasharray', '3 3');
  }

  let ys = null;
  if (showSub) {
    const sg = F.plot.append('g').attr('transform', `translate(0,${sb.y0})`);
    if (hasDelta) {
      const subVal = r => (unit === 'mcap' ? r.whaleDeltaPct : r.whaleDeltaBtc);
      const dRows = rows.filter(r => subVal(r) != null);
      const mAbs = Math.max(unit === 'mcap' ? 0.01 : 10, d3.max(dRows, r => Math.abs(subVal(r))) || 1);
      ys = d3.scaleLinear().domain([-mAbs * 1.1, mAbs * 1.1]).range([sb.h, 0]);
      const subFmt = unit === 'mcap' ? (v => (v ? d3.format('+.2f')(v) + '%' : '0')) : (v => (v ? d3.format('+.2~s')(v) + ' ₿' : '0'));
      yAxis(F, ys, sb, { ticks: [-mAbs, 0, mAbs], zero: 0, fmt: subFmt, label: unit === 'mcap' ? 'Whale Δ%' : 'Whale Δ' });
      if (dense) {
        sg.append('path').attr('d', d3.area().x(r => x(r.t)).y0(ys(0)).y1(r => ys(subVal(r)))(dRows)).attr('fill', css('--aqua')).attr('fill-opacity', 0.18);
        sg.append('path').attr('d', d3.line().x(r => x(r.t)).y(r => ys(subVal(r)))(dRows)).attr('fill', 'none').attr('stroke', css('--aqua')).attr('stroke-width', 1.2);
      } else {
        sg.selectAll('rect.wd').data(dRows).join('rect').attr('class', 'wd')
          .attr('x', r => x(r.t) - barW / 2)
          .attr('y', r => (subVal(r) >= 0 ? ys(subVal(r)) : ys(0)))
          .attr('width', barW)
          .attr('height', r => Math.max(1, Math.abs(ys(subVal(r)) - ys(0))))
          .attr('fill', r => (subVal(r) >= 0 ? css('--aqua') : css('--red'))).attr('fill-opacity', 0.78);
      }
    } else {
      const subVal = r => (unit === 'mcap' ? r.meanPpmMcap : r.meanUsd);
      const mRows = rows.filter(r => subVal(r) > 0);
      const hiM = (d3.max(mRows, subVal) || 1) * 1.15;
      ys = d3.scaleLinear().domain([0, hiM]).nice(3).range([sb.h, 0]);
      const subFmt = unit === 'mcap' ? (v => `${v.toFixed(v < 10 ? 1 : 0)}ppm`) : fmt.axUsd;
      yAxis(F, ys, sb, { n: 3, zero: 0, fmt: subFmt, label: unit === 'mcap' ? 'Avg/MCap' : 'Avg tx' });
      vgrad(F, 'wh-avg', css('--violet'), 0.35, 0.04);
      sg.append('path').attr('d', d3.area().x(r => x(r.t)).y0(sb.h).y1(r => ys(subVal(r)))(mRows)).attr('fill', 'url(#wh-avg)');
      sg.append('path').attr('d', d3.line().x(r => x(r.t)).y(r => ys(subVal(r)))(mRows)).attr('fill', 'none').attr('stroke', css('--violet')).attr('stroke-width', 1.5);
    }
  }

  if (last && last.t >= x.t0 && last.t <= x.t1) {
    const lv = valOf(last);
    const lma = maOf(last);
    endLabels(F, [
      ...(lv != null ? [{ y: y(lv), text: `Vol ${unit === 'mcap' ? lv.toFixed(2) + '%' : fmtAx(lv)}`, color: last.spike ? css('--warm') : css('--btc') }] : []),
      ...(lma != null ? [{ y: y(lma), text: `MA ${unit === 'mcap' ? lma.toFixed(2) + '%' : fmtAx(lma)}`, color: css('--text') }] : []),
    ], { minY: 6, maxY: mb.h - 4 });
  }

  legend('whales', [
    { type: 'area', color: css('--btc'), op: 0.65, label: `${intv === 'week' ? 'Weekly' : 'Daily'} volume (${unit === 'mcap' ? '% MCap' : unit.toUpperCase()})` },
    { type: 'area', color: css('--warm'), op: 0.9, label: 'Whale spike (z ≥ +1.5σ)' },
    { color: css('--text'), label: `${intv === 'week' ? '12W' : '30D'} rolling avg`, w: 1.8 },
    ...(unit === 'mcap' && last.histMedPctMcap != null ? [{ color: css('--muted'), label: `All-history median (${last.histMedPctMcap.toFixed(2)}%)`, w: 1.2, dash: '4 4' }] : []),
    { color: css('--cool'), label: 'BTC price (log ref)', w: 1.3, dash: '3 3' },
    ...(showSub ? [{ type: 'area', color: hasDelta ? css('--aqua') : css('--violet'), op: 0.7, label: hasDelta ? (unit === 'mcap' ? '≥1K BTC whale Δ (% supply)' : '≥1K BTC whale net supply Δ') : (unit === 'mcap' ? 'Mean tx size (ppm MCap)' : 'Mean transfer size (USD)') }] : []),
  ]);

  overlay(F, (t, fg) => {
    const tt = t ?? tEnd;
    const r = snapBar(barRows, tt);
    const b = at(state.btc, r?.t ?? tt);
    if (t != null && r && valOf(r) != null) {
      fg.append('circle').attr('class', 'focus-dot').attr('cx', x(r.t)).attr('cy', y(valOf(r))).attr('r', 4).attr('fill', r.spike ? css('--warm') : css('--btc'));
    }
    const labelDate = r?.tStart && intv === 'week'
      ? `${fDate(new Date(r.tStart))} – ${fDate(new Date(r.t))}${r.days && r.days < 7 ? ` (${r.days}d)` : ''}`
      : (r ? fDate(new Date(r.t)) : fDate(new Date(tt)));
    const zR = r?.zNorm ?? r?.zUsd;
    readout('whales', null, [
      ['Vol (% MCap)', r?.volPctMcap != null ? `${r.volPctMcap.toFixed(2)}% MCap` : '—'],
      ['Raw Vol', r ? (r.volUsd != null ? `${fmt.usd(r.volUsd)}${r.volBtc != null ? ` (${fmt.btc(r.volBtc)})` : ''}` : fmt.btc(r.volBtc)) : '—'],
      ['Rolling Avg', r && maOf(r) != null ? fmtV(maOf(r)) : '—'],
      ['Relative', r ? `${r.relMcap != null ? fmt.x(r.relMcap) : '—'} · ${zR != null ? fmt.sig(zR) : '—'}${r.pctRank != null ? ` · ${Math.round(r.pctRank)}th pct` : ''}${r.spike ? ' · SPIKE' : ''}` : '—'],
      ['Market Cap', r?.mcapUsd != null ? fmt.usd(r.mcapUsd) : '—'],
      ['Mean / Med Tx', r?.meanUsd ? `${fmt.usd(r.meanUsd)}${r.medUsd ? ` / ${fmt.usd(r.medUsd)}` : ''}` : '—'],
      ...(hasDelta ? [['Whale Δ', r?.whaleDeltaPct != null ? `${r.whaleDeltaPct >= 0 ? '+' : ''}${r.whaleDeltaPct.toFixed(3)}% (${r.whaleDeltaBtc >= 0 ? '+' : ''}${fmt.btc(r.whaleDeltaBtc)})` : '—']] : []),
      ['BTC Close', b ? fmt.price(b.p) : '—'],
    ]);
    const rd = $('#ro-whales .rd');
    if (rd) rd.textContent = labelDate;
  });
}

// ------------------------------------------------------------------ 04 · Unified Weekly Technical Analysis
function renderDivergenceGuide($) {
  const el = $('#divGuide');
  if (!el) return;
  const items = [
    {
      title: 'Regular Bullish',
      tag: 'Reversal ↑',
      col: 'var(--aqua)',
      dash: false,
      desc: 'Price prints Lower Low; RSI/DSS prints Higher Low.',
      pricePts: '12,16 52,25 90,14 140,30 194,13',
      px1: 52, py1: 25, px2: 140, py2: 30, pL1: 'L', pL2: 'LL', pA1: -6, pA2: 9,
      oscPts: '12,53 52,66 90,48 140,58 194,45',
      ox1: 52, oy1: 66, ox2: 140, oy2: 58, oL1: 'L', oL2: 'HL', oA1: 9, oA2: 9,
    },
    {
      title: 'Hidden Bullish',
      tag: 'Continuation ↑',
      col: 'var(--aqua)',
      dash: true,
      desc: 'Price prints Higher Low; RSI/DSS prints Lower Low.',
      pricePts: '12,24 52,31 90,14 140,24 194,12',
      px1: 52, py1: 31, px2: 140, py2: 24, pL1: 'L', pL2: 'HL', pA1: 9, pA2: 9,
      oscPts: '12,50 52,55 90,44 140,66 194,46',
      ox1: 52, oy1: 55, ox2: 140, oy2: 66, oL1: 'L', oL2: 'LL', oA1: 9, oA2: 9,
    },
    {
      title: 'Regular Bearish',
      tag: 'Reversal ↓',
      col: 'var(--red)',
      dash: false,
      desc: 'Price prints Higher High; RSI/DSS prints Lower High.',
      pricePts: '12,30 52,20 90,31 140,14 194,30',
      px1: 52, py1: 20, px2: 140, py2: 14, pL1: 'H', pL2: 'HH', pA1: -6, pA2: -6,
      oscPts: '12,62 52,48 90,63 140,56 194,68',
      ox1: 52, oy1: 48, ox2: 140, oy2: 56, oL1: 'H', oL2: 'LH', oA1: -5, oA2: -5,
    },
    {
      title: 'Hidden Bearish',
      tag: 'Continuation ↓',
      col: 'var(--red)',
      dash: true,
      desc: 'Price prints Lower High; RSI/DSS prints Higher High.',
      pricePts: '12,26 52,14 90,30 140,21 194,32',
      px1: 52, py1: 14, px2: 140, py2: 21, pL1: 'H', pL2: 'LH', pA1: -6, pA2: -6,
      oscPts: '12,64 52,57 90,66 140,48 194,65',
      ox1: 52, oy1: 57, ox2: 140, oy2: 48, oL1: 'H', oL2: 'HH', oA1: -5, oA2: -5,
    },
  ];
  el.innerHTML = `<div class="dg-head">
    <div class="dg-title">Divergence Guide</div>
    <div class="dg-sub">How to spot Price vs. RSI / DSS divergences</div>
  </div><div class="dg-grid">${items.map(d => `<div class="dg-card">
    <div class="dg-card-head"><span>${d.title}</span><span class="dg-tag" style="color:${d.col}">${d.tag}</span></div>
    <svg class="dg-svg" viewBox="0 0 210 78" role="img" aria-label="${d.title} divergence diagram">
      <line x1="8" y1="40" x2="202" y2="40" stroke="var(--border-2)" stroke-dasharray="2 3"/>
      <text x="6" y="10" fill="var(--muted)" font-size="8" font-family="var(--mono)">PRICE</text>
      <text x="6" y="49" fill="var(--muted)" font-size="8" font-family="var(--mono)">OSC</text>
      <polyline points="${d.pricePts}" fill="none" stroke="var(--text-2)" stroke-width="1.35" stroke-linejoin="round"/>
      <polyline points="${d.oscPts}" fill="none" stroke="var(--cool)" stroke-width="1.35" stroke-linejoin="round"/>
      <line x1="${d.px1}" y1="${d.py1}" x2="${d.px2}" y2="${d.py2}" stroke="${d.col}" stroke-width="2" ${d.dash ? 'stroke-dasharray="3 2.5"' : ''}/>
      <line x1="${d.ox1}" y1="${d.oy1}" x2="${d.ox2}" y2="${d.oy2}" stroke="${d.col}" stroke-width="2" ${d.dash ? 'stroke-dasharray="3 2.5"' : ''}/>
      <circle cx="${d.px1}" cy="${d.py1}" r="2.5" fill="${d.col}"/><circle cx="${d.px2}" cy="${d.py2}" r="2.8" fill="${d.col}"/>
      <circle cx="${d.ox1}" cy="${d.oy1}" r="2.5" fill="${d.col}"/><circle cx="${d.ox2}" cy="${d.oy2}" r="2.8" fill="${d.col}"/>
      <text x="${d.px1}" y="${d.py1 + d.pA1}" fill="var(--muted)" font-size="7.5" font-family="var(--mono)" text-anchor="middle" paint-order="stroke" stroke="var(--bg-2)" stroke-width="2.5">${d.pL1}</text>
      <text x="${d.px2}" y="${d.py2 + d.pA2}" fill="${d.col}" font-size="8" font-weight="600" font-family="var(--mono)" text-anchor="middle" paint-order="stroke" stroke="var(--bg-2)" stroke-width="2.5">${d.pL2}</text>
      <text x="${d.ox1}" y="${d.oy1 + d.oA1}" fill="var(--muted)" font-size="7.5" font-family="var(--mono)" text-anchor="middle" paint-order="stroke" stroke="var(--bg-2)" stroke-width="2.5">${d.oL1}</text>
      <text x="${d.ox2}" y="${d.oy2 + d.oA2}" fill="${d.col}" font-size="8" font-weight="600" font-family="var(--mono)" text-anchor="middle" paint-order="stroke" stroke="var(--bg-2)" stroke-width="2.5">${d.oL2}</text>
    </svg>
    <div class="dg-desc">${d.desc}</div>
  </div>`).join('')}</div>`;
}

export function renderWeeklyTa(ctx) {
  const { state, d3, $, css, frame, yAxis, logTicks, endLabels, legend, readout, overlay, trimWin, emptyNote, fDate, getJSON } = ctx;
  if (!state.btcWeekly && !state.btcWeeklyLoading) {
    state.btcWeeklyLoading = true;
    getJSON('/api/btc-weekly').then(res => {
      state.btcWeekly = res;
      state.btcWeeklyLoading = false;
      if (state.page === 'bitcoin') renderWeeklyTa(ctx);
    }).catch(() => {
      state.btcWeekly = { source: null, rows: [] };
      state.btcWeeklyLoading = false;
    });
  }

  renderDivergenceGuide($);

  const win = state.taWin || '4y';
  const scale = state.taScale || 'log';
  document.querySelectorAll('#taWin button').forEach(b => b.classList.toggle('on', b.dataset.w === win));
  document.querySelectorAll('#taScale button').forEach(b => b.classList.toggle('on', b.dataset.s === scale));
  const layers = new Set([...document.querySelectorAll('#taLayers input:checked')].map(el => el.value));

  // the weekly feed is cached for an hour: carry the live BTC price into the running week's candle, and open this week's
  // candle from last week's close if the feed hasn't caught up with a new week yet
  const wRows = (state.btcWeekly?.rows || []).slice();
  const lw = wRows.at(-1), lp = state.btc.at(-1);
  if (lw && lp?.live && lp.p > 0 && lp.t > lw.tStart) {
    const day = Math.floor(lp.t / DAY), wkStart = (day - ((day + 3) % 7)) * DAY; // Monday 00:00 UTC
    if (wkStart > lw.tStart) wRows.push({ tStart: wkStart, t: lp.t, partial: true, o: lw.c, h: Math.max(lw.c, lp.p), l: Math.min(lw.c, lp.p), c: lp.p, v: null, qv: null });
    else if (lw.partial) wRows[wRows.length - 1] = { ...lw, t: Math.max(lw.t, lp.t), c: lp.p, h: Math.max(lw.h, lp.p), l: Math.min(lw.l, lp.p) };
  }
  const ta = computeWeeklyTa(state.btc, wRows, { includeDivergences: false });
  const srcTag = $('#taSrcTag');
  if (srcTag) {
    const src = state.btcWeekly?.source || '';
    srcTag.textContent = src.includes('BINANCE') ? 'BINANCE:BTCUSDT.P · 1W'
      : src.includes('BYBIT') ? 'BYBIT:BTCUSDT.P · 1W'
      : src.includes('COINBASE') ? 'COINBASE:BTCUSD · 1W'
      : src.includes('KRAKEN') ? 'KRAKEN:BTCUSD · 1W'
      : ta.bars.some(b => b.volVal > 0) ? 'BTC Weekly · 1W'
      : 'BTC Spot · 1W';
  }
  const chEl = $('#ch-ta');
  if (!chEl) return;
  if (!ta.bars.length) {
    chEl.innerHTML = '<div class="empty-note" style="padding:28px 22px">Waiting for weekly price history…</div>';
    return;
  }

  const tEnd = ta.bars.at(-1).t;
  const tFirst = Math.max(ta.bars[0].t, Date.UTC(2014, 0, 1));
  const tStart = win === '2y' ? tEnd - 2 * 365 * DAY
    : win === '4y' ? tEnd - 4 * 365 * DAY
    : win === '8y' ? tEnd - 8 * 365 * DAY
    : tFirst;
  const taWin = [Math.max(ta.bars[0].t - 7 * DAY, tStart), tEnd + 10 * DAY];
  const rows = trimWin(ta.bars, { t0: taWin[0], t1: taWin[1] });
  const barRows = rows.filter(r => r.t >= taWin[0] && r.t <= taWin[1]);

  const last = ta.bars.at(-1);
  const k = (l, v, s) => `<div class="kpi"><div class="kpi-l">${l}</div><div class="kpi-v">${v}</div><div class="kpi-s">${s}</div></div>`;
  const trendRegime = last.sma50 && last.sma200
    ? (last.c >= last.sma50 && last.c >= last.sma200 ? 'Above both' : last.c >= last.sma200 ? 'Between SMAs' : 'Below 200W')
    : (last.sma50 ? (last.c >= last.sma50 ? 'Above 50W' : 'Below 50W') : 'Warming up');
  const smaCross = last.sma50 && last.sma200
    ? `50W ${fmt.spct((last.c / last.sma50 - 1) * 100, 1)} · 200W ${fmt.spct((last.c / last.sma200 - 1) * 100, 1)}`
    : (last.sma50 ? `50W ${fmt.price(last.sma50)}` : 'Needs 50 weeks');
  $('#taKpis').innerHTML = [
    k('Trend (50W / 200W SMA)', trendRegime, smaCross),
    k('Bollinger (20, 2)', last.bbPctB != null ? `${(last.bbPctB * 100).toFixed(0)}% %B` : '—', `BW ${last.bbBwPct != null ? last.bbBwPct.toFixed(1) + '%' : '—'} · ${last.bbLower != null ? `${fmt.axUsd(last.bbLower)}–${fmt.axUsd(last.bbUpper)}` : '—'}`),
    k('Weekly RSI(14)', last.rsi != null ? last.rsi.toFixed(1) : '—', last.rsi >= 70 ? 'Overbought (≥70)' : last.rsi <= 30 ? 'Oversold (≤30)' : 'Neutral zone (30–70)'),
    k('DSS Bressert (10, 9, 5)', last.dss != null ? `${last.dss.toFixed(1)} · ${last.dssRising ? '↑' : '↓'}` : '—', `${last.dssZone || '—'}`),
  ].join('');

  const showSma = layers.has('sma'), showBb = layers.has('bb'), showVol = layers.has('vol');
  const showRsi = layers.has('rsi'), showDss = layers.has('dss');
  const bands = [
    { key: 'price', h: 330, gap: (showVol || showRsi || showDss) ? 16 : 0 },
    ...(showVol ? [{ key: 'vol', h: 68, gap: (showRsi || showDss) ? 16 : 0 }] : []),
    ...(showRsi ? [{ key: 'rsi', h: 114, gap: showDss ? 16 : 0 }] : []),
    ...(showDss ? [{ key: 'dss', h: 120 }] : []),
  ];

  const F = frame('ta', bands, taWin, { linearX: true });
  const { x, inner } = F;
  if (barRows.length < 2) { emptyNote(F, F.B.price, 'Not enough weekly candles in this window'); return; }

  for (const [bKey, bObj] of Object.entries(F.B)) {
    F.defs.append('clipPath').attr('id', `clip-ta-${bKey}`).append('rect')
      .attr('x', 0).attr('y', bObj.y0 - 3).attr('width', inner).attr('height', bObj.h + 6);
  }

  // ---- Pane 1: Price candles + Bollinger + 50W (blue) / 200W (red) SMA
  const pb = F.B.price;
  const cBars = barRows.filter(r => r.o > 0 && r.h > 0 && r.l > 0 && r.c > 0);
  const pVals = [];
  for (const r of cBars) {
    if (r.l > 0) pVals.push(r.l);
    if (r.h > 0) pVals.push(r.h);
    if (showBb && r.bbLower > 0) pVals.push(r.bbLower, r.bbUpper);
    if (showSma && r.sma50 > 0) pVals.push(r.sma50);
    if (showSma && r.sma200 > 0) pVals.push(r.sma200);
  }
  const loRaw = d3.min(pVals) ?? 100, hiRaw = d3.max(pVals) ?? 100000;
  const lo = scale === 'log' ? Math.max(1, loRaw * 0.9) : Math.max(0, loRaw * 0.95);
  const hi = scale === 'log' ? hiRaw * 1.1 : hiRaw * 1.05;
  const yP = scale === 'log' ? d3.scaleLog().domain([lo, hi]).range([pb.h, 0]) : d3.scaleLinear().domain([lo, hi]).nice(5).range([pb.h, 0]);
  yAxis(F, yP, pb, { ticks: scale === 'log' ? logTicks([lo, hi], true) : undefined, n: 6, fmt: fmt.axUsd });

  const pg = F.plot.append('g').attr('clip-path', 'url(#clip-ta-price)');
  if (showBb) {
    const bbDef = r => r.bbLower > 0 && r.bbUpper > 0 && r.bbMid > 0;
    if (rows.filter(bbDef).length > 1) {
      pg.append('path').attr('d', d3.area().defined(bbDef).x(r => x(r.t)).y0(r => yP(r.bbLower)).y1(r => yP(r.bbUpper))(rows))
        .attr('fill', css('--violet')).attr('fill-opacity', 0.08);
      pg.append('path').attr('d', d3.line().defined(bbDef).x(r => x(r.t)).y(r => yP(r.bbUpper))(rows))
        .attr('fill', 'none').attr('stroke', css('--violet')).attr('stroke-opacity', 0.48).attr('stroke-dasharray', '3 4');
      pg.append('path').attr('d', d3.line().defined(bbDef).x(r => x(r.t)).y(r => yP(r.bbLower))(rows))
        .attr('fill', 'none').attr('stroke', css('--violet')).attr('stroke-opacity', 0.48).attr('stroke-dasharray', '3 4');
      pg.append('path').attr('d', d3.line().defined(bbDef).x(r => x(r.t)).y(r => yP(r.bbMid))(rows))
        .attr('fill', 'none').attr('stroke', css('--violet')).attr('stroke-opacity', 0.32).attr('stroke-dasharray', '1 3');
    }
  }

  const cw = clamp((inner / Math.max(20, cBars.length)) * 0.62, 1.8, 12);
  const cg = pg.append('g');
  cg.selectAll('line.wick').data(cBars).join('line').attr('class', 'wick')
    .attr('x1', r => x(r.t)).attr('x2', r => x(r.t))
    .attr('y1', r => yP(r.h)).attr('y2', r => yP(r.l))
    .attr('stroke', r => (r.c >= r.o ? css('--aqua') : css('--red'))).attr('stroke-width', 1).attr('stroke-opacity', 0.78);
  cg.selectAll('rect.candle').data(cBars).join('rect').attr('class', 'candle')
    .attr('x', r => x(r.t) - cw / 2)
    .attr('y', r => Math.min(yP(r.o), yP(r.c)))
    .attr('width', cw)
    .attr('height', r => Math.max(1.5, Math.abs(yP(r.c) - yP(r.o))))
    .attr('rx', Math.min(1.5, cw / 4))
    .attr('fill', r => (r.c >= r.o ? css('--aqua') : css('--red'))).attr('fill-opacity', 0.9);

  if (showSma) {
    const s50 = rows.filter(r => r.sma50 > 0), s200 = rows.filter(r => r.sma200 > 0);
    if (s50.length > 1) pg.append('path').attr('d', d3.line().x(r => x(r.t)).y(r => yP(r.sma50))(s50)).attr('fill', 'none').attr('stroke', css('--sma50')).attr('stroke-width', 1.9);
    if (s200.length > 1) pg.append('path').attr('d', d3.line().x(r => x(r.t)).y(r => yP(r.sma200))(s200)).attr('fill', 'none').attr('stroke', css('--sma200')).attr('stroke-width', 2.0);
  }

  if (last.t >= x.t0 && last.t <= x.t1) {
    const priceEnds = [{ y: yP(last.c), text: `Close ${fmt.axUsd(last.c)}`, color: last.c >= last.o ? css('--aqua') : css('--red') }];
    if (showSma && last.sma50 > 0) priceEnds.push({ y: yP(last.sma50), text: `50W ${fmt.axUsd(last.sma50)}`, color: css('--sma50') });
    if (showSma && last.sma200 > 0) priceEnds.push({ y: yP(last.sma200), text: `200W ${fmt.axUsd(last.sma200)}`, color: css('--sma200') });
    endLabels(F, priceEnds, { minY: pb.y0 + 6, maxY: pb.y0 + pb.h - 4 });
  }

  // ---- Pane 2: Volume + 20W MA
  let yV = null;
  if (showVol) {
    const vb = F.B.vol;
    const vWrap = F.plot.append('g').attr('clip-path', 'url(#clip-ta-vol)');
    const vg = vWrap.append('g').attr('transform', `translate(0,${vb.y0})`);
    const vRows = cBars.filter(r => r.volVal > 0);
    const volUnit = rows.find(r => r.volUnit)?.volUnit || 'usd';
    const vFmt = volUnit === 'usd' ? fmt.axUsd : (v => (v ? d3.format('.3~s')(v) + ' ₿' : '0'));
    const maxVol = d3.max(vRows, r => r.volVal) || 1;
    yV = d3.scaleLinear().domain([0, maxVol * 1.15]).nice(3).range([vb.h, 0]);
    yAxis(F, yV, vb, { n: 3, zero: 0, fmt: vFmt, label: 'Vol' });
    if (vRows.length) {
      vg.selectAll('rect.vbar').data(vRows).join('rect').attr('class', 'vbar')
        .attr('x', r => x(r.t) - cw / 2).attr('y', r => yV(r.volVal))
        .attr('width', cw).attr('height', r => Math.max(1, vb.h - yV(r.volVal)))
        .attr('fill', r => (r.c >= r.o ? css('--aqua') : css('--red'))).attr('fill-opacity', 0.52);
      if (last.volVal > 0 && last.t >= x.t0 && last.t <= x.t1) {
        endLabels(F, [{ y: vb.y0 + yV(last.volVal), y0: vb.y0 + yV(last.volVal), text: `Vol ${vFmt(last.volVal)}`, color: last.c >= last.o ? css('--aqua') : css('--red') }], { minY: vb.y0 + 6, maxY: vb.y0 + vb.h - 4 });
      }
    } else {
      vg.append('text').attr('x', inner / 2).attr('y', vb.h / 2 + 4).attr('text-anchor', 'middle').attr('fill', css('--muted')).attr('font-size', 11)
        .text('Exchange volume loading or unavailable for this window');
    }
  }

  // ---- Pane 3: RSI(14)
  let yR = null;
  if (showRsi) {
    const rb = F.B.rsi;
    const rWrap = F.plot.append('g').attr('clip-path', 'url(#clip-ta-rsi)');
    const rg = rWrap.append('g').attr('transform', `translate(0,${rb.y0})`);
    yR = d3.scaleLinear().domain([0, 100]).range([rb.h, 0]);
    yAxis(F, yR, rb, { ticks: [0, 30, 50, 70, 100], fmt: v => v.toFixed(0), label: 'RSI(14)' });
    rg.append('rect').attr('x', 0).attr('width', inner).attr('y', yR(100)).attr('height', Math.max(0, yR(70) - yR(100))).attr('fill', css('--red')).attr('fill-opacity', 0.08);
    rg.append('rect').attr('x', 0).attr('width', inner).attr('y', yR(30)).attr('height', Math.max(0, yR(0) - yR(30))).attr('fill', css('--aqua')).attr('fill-opacity', 0.08);
    for (const lvl of [70, 50, 30]) {
      rg.append('line').attr('x1', 0).attr('x2', inner).attr('y1', yR(lvl)).attr('y2', yR(lvl))
        .attr('stroke', css('--muted')).attr('stroke-opacity', lvl === 50 ? 0.25 : 0.45).attr('stroke-dasharray', '3 4');
    }
    const rsiPts = rows.filter(r => r.rsi != null);
    if (rsiPts.length > 1) rg.append('path').attr('d', d3.line().x(r => x(r.t)).y(r => yR(r.rsi))(rsiPts)).attr('fill', 'none').attr('stroke', css('--cool')).attr('stroke-width', 1.8);
    if (last.rsi != null && last.t >= x.t0 && last.t <= x.t1) endLabels(F, [{ y: rb.y0 + yR(last.rsi), y0: rb.y0 + yR(last.rsi), text: `RSI ${last.rsi.toFixed(1)}`, color: css('--cool') }], { minY: rb.y0 + 6, maxY: rb.y0 + rb.h - 4 });
  }

  // ---- Pane 4: DSS Bressert (10, 9, 5)
  let yD = null;
  if (showDss) {
    const db = F.B.dss;
    const dWrap = F.plot.append('g').attr('clip-path', 'url(#clip-ta-dss)');
    const dg = dWrap.append('g').attr('transform', `translate(0,${db.y0})`);
    yD = d3.scaleLinear().domain([0, 100]).range([db.h, 0]);
    yAxis(F, yD, db, { ticks: [0, 20, 50, 80, 100], fmt: v => v.toFixed(0), label: 'DSS' });
    dg.append('rect').attr('x', 0).attr('width', inner).attr('y', yD(100)).attr('height', Math.max(0, yD(80) - yD(100))).attr('fill', css('--red')).attr('fill-opacity', 0.08);
    dg.append('rect').attr('x', 0).attr('width', inner).attr('y', yD(20)).attr('height', Math.max(0, yD(0) - yD(20))).attr('fill', css('--aqua')).attr('fill-opacity', 0.08);
    for (const lvl of [80, 50, 20]) {
      dg.append('line').attr('x1', 0).attr('x2', inner).attr('y1', yD(lvl)).attr('y2', yD(lvl))
        .attr('stroke', css('--muted')).attr('stroke-opacity', lvl === 50 ? 0.25 : 0.45).attr('stroke-dasharray', '3 4');
    }
    const dssPts = rows.filter(r => r.dss != null);
    const segG = dg.append('g').attr('fill', 'none').attr('stroke-width', 2).attr('stroke-linecap', 'round');
    for (let i = 1; i < dssPts.length; i++) {
      const p0 = dssPts[i - 1], p1 = dssPts[i];
      segG.append('line').attr('x1', x(p0.t)).attr('y1', yD(p0.dss)).attr('x2', x(p1.t)).attr('y2', yD(p1.dss))
        .attr('stroke', p1.dssRising ? css('--aqua') : css('--red'));
    }
    if (last.dss != null && last.t >= x.t0 && last.t <= x.t1) {
      endLabels(F, [{ y: db.y0 + yD(last.dss), y0: db.y0 + yD(last.dss), text: `DSS ${last.dss.toFixed(1)}`, color: last.dssRising ? css('--aqua') : css('--red') }], { minY: db.y0 + 6, maxY: db.y0 + db.h - 4 });
    }
  }

  // only the price overlays get a key; candles, volume, RSI and DSS are labelled by their own panes
  legend('ta', [
    ...(showSma ? [{ color: css('--sma50'), label: '50W SMA', w: 1.9 }, { color: css('--sma200'), label: '200W SMA', w: 2 }] : []),
    ...(showBb ? [{ type: 'area', color: css('--violet'), op: 0.25, label: 'Bollinger (20, 2)' }] : []),
  ]);

  const fmtVolVal = (v, unit) => (v == null ? '—' : unit === 'usd' ? fmt.usd(v) : fmt.btc(v));

  overlay(F, (t, fg) => {
    const tt = t ?? tEnd;
    const r = snapBar(cBars, tt);
    if (t != null && r) {
      fg.append('circle').attr('class', 'focus-dot').attr('cx', x(r.t)).attr('cy', yP(r.c)).attr('r', 4).attr('fill', r.c >= r.o ? css('--aqua') : css('--red'));
      if (showRsi && r.rsi != null && yR) fg.append('circle').attr('class', 'focus-dot').attr('cx', x(r.t)).attr('cy', F.B.rsi.y0 + yR(r.rsi)).attr('r', 3.5).attr('fill', css('--cool'));
      if (showDss && r.dss != null && yD) {
        fg.append('circle').attr('class', 'focus-dot').attr('cx', x(r.t)).attr('cy', F.B.dss.y0 + yD(r.dss)).attr('r', 3.5).attr('fill', r.dssRising ? css('--aqua') : css('--red'));
      }
    }
    const chgPct = r && r.o > 0 ? ((r.c / r.o) - 1) * 100 : null;
    readout('ta', null, [
      ['OHLC', r ? `${fmt.axUsd(r.o)} · ${fmt.axUsd(r.h)} · ${fmt.axUsd(r.l)} · ${fmt.price(r.c)}${chgPct != null ? ` (${fmt.spct(chgPct, 1)})` : ''}` : '—'],
      ...(showSma ? [['50W / 200W SMA', r ? `${r.sma50 ? fmt.price(r.sma50) : '—'} / ${r.sma200 ? fmt.price(r.sma200) : '—'}` : '—']] : []),
      ...(showBb ? [['BB (20, 2)', r?.bbLower != null ? `${fmt.axUsd(r.bbLower)}–${fmt.axUsd(r.bbUpper)} (%B ${(r.bbPctB * 100).toFixed(0)}%)` : '—']] : []),
      ...(showVol ? [['Volume', r?.volVal != null ? fmtVolVal(r.volVal, r.volUnit) : '—']] : []),
      ...(showRsi ? [['RSI(14)', r?.rsi != null ? r.rsi.toFixed(1) : '—']] : []),
      ...(showDss ? [['DSS (10,9,5)', r?.dss != null ? `${r.dss.toFixed(1)} (${r.dssZone})` : '—']] : []),
    ]);
    const rd = $('#ro-ta .rd');
    if (rd && r) rd.textContent = `${fDate(new Date(r.tStart))} – ${fDate(new Date(r.t))}`;
  });
}

export function renderBitcoinPage(ctx) {
  ctx.fitMargins();
  ctx.rowsReg.length = 0;
  ctx.hideTip();
  renderBitcoinHero(ctx);
  renderPowerLawBtc(ctx);
  renderSeasonality(ctx);
  renderWhales(ctx);
  renderWeeklyTa(ctx);
}

export function initBitcoinControls(ctx) {
  const { state, $, localGet, localSet } = ctx;
  const savedLayers = localGet('taLayers2');
  if (savedLayers) {
    try {
      const set = new Set(JSON.parse(savedLayers));
      document.querySelectorAll('#taLayers input').forEach(el => { el.checked = set.has(el.value); });
    } catch { /* ignore */ }
  }
  $('#plRange')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.plRange = b.dataset.r; localSet('plRange', state.plRange);
    renderPowerLawBtc(ctx);
  });
  $('#cycFilter')?.addEventListener('change', e => { state.cycFilter = e.target.value; renderSeasonality(ctx); });
  $('#cycScale')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.cycScale = b.dataset.s; localSet('cycScale', state.cycScale);
    renderSeasonality(ctx);
  });
  $('#whaleInt')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.whaleInt = b.dataset.i; localSet('whaleInt2', state.whaleInt);
    renderWhales(ctx); renderBitcoinHero(ctx);
  });
  $('#whaleUnit')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.whaleUnit = b.dataset.u; localSet('whaleUnit2', state.whaleUnit);
    renderWhales(ctx); renderBitcoinHero(ctx);
  });
  $('#whaleWin')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.whaleWin = b.dataset.w; localSet('whaleWin2', state.whaleWin);
    renderWhales(ctx);
  });
  $('#taWin')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.taWin = b.dataset.w; localSet('taWin', state.taWin);
    renderWeeklyTa(ctx);
  });
  $('#taScale')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    state.taScale = b.dataset.s; localSet('taScale', state.taScale);
    renderWeeklyTa(ctx);
  });
  $('#taLayers')?.addEventListener('change', () => {
    const list = [...document.querySelectorAll('#taLayers input:checked')].map(el => el.value);
    localSet('taLayers2', JSON.stringify(list));
    renderWeeklyTa(ctx);
  });
}
