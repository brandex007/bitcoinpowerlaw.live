/* calc.js — every number the app shows is computed here.
 * Pure functions only (no DOM, no network), shared by the browser, the server and the unit tests.
 *
 * CEBE construction (cebetracker.io/methodology, /attribution/spec):
 *   K  = debt + preferred(accrued liquidation preference) − cash − STRC held        [USD, may be negative]
 *        (or the issuer's filed net figure when claims_basis = 'filed_net')
 *   X  = BTC-indexed claims                                                            [BTC]
 *   Claims_BTC = max(0, K / B + X)          ← floor applies to the netted total, not per bucket
 *   Senior Claims % = Claims_BTC / Q, capped to [0, 100]
 *   CEBE_sats = (Q − min(Q, Claims_BTC)) / S × 1e8       S = basic shares
 *   NAV_common = (Q − Claims_BTC) × B ;  CEBE mNAV = S × P / NAV_common = P / (CEBE_sats/1e8 × B)
 *   Amplification = (1 − Indexed Claims %) / (1 − Senior Claims %)   (→ 1/(1−SC%) when X = 0)
 *   Return attribution (compression-first): 1+r_C = f(A0,B1)/f(A0,B0); 1+r_E = f(A1,B1)/f(A0,B1)
 */

export const DAY = 864e5;
export const SATS = 1e8;
export const GENESIS = Date.UTC(2009, 0, 3);
export const PL_FIT_START = Date.UTC(2010, 7, 18);
export const days = t => (t - GENESIS) / DAY;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const dayKey = t => Math.floor(t / DAY) * DAY;
export const parseDay = s => (s ? Date.parse(String(s).slice(0, 10) + 'T00:00:00Z') : NaN);

/** index of the last element with .t <= t (or -1) — arr sorted by t */
export function lastIndexAtOrBefore(arr, t) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].t <= t) lo = m + 1; else hi = m; }
  return lo - 1;
}
export const atStrict = (arr, t) => { const i = lastIndexAtOrBefore(arr, t); return i >= 0 ? arr[i] : null; };
export const at = (arr, t) => (arr.length ? arr[Math.max(0, lastIndexAtOrBefore(arr, t))] : null);

// ------------------------------------------------------------------ CEBE core
/** Net fiat senior claims K in USD (can be negative when cash exceeds fiat claims). */
export function netFiatClaims(r) {
  if (r.claims_basis === 'filed_net' && r.net_claims_usd != null) return +r.net_claims_usd;
  return (+r.debt_usd || 0) + (+r.preferred_usd || 0) - (+r.cash_usd || 0) - (+r.strc_holdings_usd || 0);
}
/** Uncapped net senior claims in BTC: max(0, K/B + X). */
export function claimsBTC(K, X, B) {
  if (!(B > 0)) throw new RangeError('BTC price must be > 0');
  return Math.max(0, K / B + (X || 0));
}
/**
 * Full CEBE state for balance sheet r at BTC price B (optionally a stock price P).
 * r: { btc_holdings, shares_outstanding|basic_shares, debt_usd, preferred_usd, cash_usd, strc_holdings_usd, btc_claim_static, claims_basis, net_claims_usd }
 */
export function cebe(r, B, P = null) {
  const Q = +r.btc_holdings, S = +(r.shares_outstanding ?? r.basic_shares), X = +r.btc_claim_static || 0;
  if (!(Q > 0) || !(S > 0)) return null;
  const K = netFiatClaims(r);
  const raw = claimsBTC(K, X, B);
  const claims = Math.min(Q, raw);
  const scp = (claims / Q) * 100;
  const cebeSats = ((Q - claims) / S) * SATS;
  const bps = (Q / S) * SATS;
  const navCommon = (Q - claims) * B;
  const navps = navCommon / S;
  const indexedPct = Math.min(100, (Math.max(0, X) / Q) * 100);
  const amplification = scp >= 100 ? null : raw <= 0 ? 1 : (1 - indexedPct / 100) / (1 - scp / 100);
  const out = { Q, S, K, X, B, claimsRaw: raw, claims, scp, scpUncapped: (raw / Q) * 100, equityPct: 100 - scp, cebeSats, bps, navCommon, navps, amplification };
  if (P != null && P > 0) {
    out.P = P;
    out.marketCap = P * S;
    out.mnav = navCommon > 0 ? out.marketCap / navCommon : null;
    // enterprise-value mNAV (Strategy's own KPI): (market cap + net senior claims) ÷ gross BTC NAV. Unlike CEBE mNAV it
    // does not blow up when claims approach the holdings, so it reads sensibly in deep bear markets.
    out.mnavEv = (out.marketCap + K + X * B) / (Q * B);
    out.satsPer100 = (cebeSats / P) * 100;
  }
  return out;
}
export const mnavOf = (P, navps) => (P > 0 && navps > 0 ? P / navps : null);

/** CEBE Sats Yield & friends (glossary). */
export const satsYield = (cebe0, cebe1) => (cebe0 > 0 ? cebe1 / cebe0 - 1 : null);
export const perShareAccretion = (yieldFrac, cebeSats) => yieldFrac * cebeSats;
export const growthMultiple = (mnav, yieldFrac) => (yieldFrac > 0 ? mnav / yieldFrac : null);
export const payback = (mnav, yieldPerPeriod, periodsPerYear) => (!(mnav > 0) || !(yieldPerPeriod > 0) || !(periodsPerYear > 0) ? null : mnav <= 1 ? 0 : Math.log(mnav) / (periodsPerYear * Math.log(1 + yieldPerPeriod)));

/**
 * Return attribution between two snapshot endpoints (attribution spec v1, compression-first).
 * r0/r1 balance sheets, B0/B1 BTC prices, P0/P1 stock prices (optional).
 * Undefined (null) where CEBE is not positive at an endpoint.
 */
export function attribution(r0, B0, r1, B1, P0 = null, P1 = null) {
  const f00 = cebe(r0, B0)?.cebeSats, f01 = cebe(r0, B1)?.cebeSats, f11 = cebe(r1, B1)?.cebeSats, f10 = cebe(r1, B0)?.cebeSats;
  if (!(f00 > 0 && f01 > 0 && f11 > 0)) return null;
  const compression = f01 / f00 - 1, engine = f11 / f01 - 1, cebeTotal = f11 / f00 - 1;
  const out = {
    cebe0: f00, cebe1: f11, cebeAtB1Opening: f01,
    btc: B1 / B0 - 1, compression, engine, cebeTotal,
    compressionSats: f01 - f00, engineSats: f11 - f01, totalSats: f11 - f00,
  };
  if (f10 > 0) { // engine-first disclosure
    out.engineFirst = { engine: f10 / f00 - 1, compression: f11 / f10 - 1 };
    out.interactionBp = 10000 * ((1 + out.engineFirst.engine) / (1 + engine) - 1);
  }
  if (P0 > 0 && P1 > 0) {
    out.stock = P1 / P0 - 1;
    out.rerate = (1 + out.stock) / ((1 + out.btc) * (1 + compression) * (1 + engine)) - 1;
    const m0 = cebe(r0, B0, P0).mnav, m1 = cebe(r1, B1, P1).mnav;
    out.mnav0 = m0; out.mnav1 = m1; out.rerateDirect = m0 && m1 ? m1 / m0 - 1 : null;
  }
  return out;
}

// ------------------------------------------------------------------ power law
/**
 * Santostasi & Perrenod (2026), "A mechanistic derivation of the Bitcoin price power law", Nonlinear Science 8:100172,
 * doi:10.1016/j.nls.2026.100172. Eq. (4): log10 P(t) = (−16.509 ± 0.009) + (5.690 ± 0.005) · log10 t, t in integer days
 * since the Genesis Block (3 Jan 2009); OLS on n = 5,696 daily closes, 17 Jul 2010 – 18 Feb 2026; R² = 0.961.
 * Log-residuals are stationary, mean ≈ 0, σ = 0.302 dex (Table 1, Section 6); Fig. 1c draws the ±2σ corridor.
 * Falsification test F1 (Section 10): price more than 3σ below the fit for more than a year.
 */
export const PAPER_2026 = {
  a: -16.509, aSE: 0.009, beta: 5.69, betaSE: 0.005, sigma: 0.302, r2: 0.961, n: 5696,
  fitFrom: Date.UTC(2010, 6, 17), fitTo: Date.UTC(2026, 1, 18), floorSigma: 3,
  cite: 'Santostasi & Perrenod (2026), Nonlinear Science 8:100172', doi: '10.1016/j.nls.2026.100172',
};
export const POWER_LAW_MODELS = {
  sp2026: { label: 'Santostasi & Perrenod (2026): log₁₀ P = −16.509 + 5.690 · log₁₀ t', beta: PAPER_2026.beta, a: PAPER_2026.a, sigma: PAPER_2026.sigma, paper: PAPER_2026 },
  ols: { label: 'Live OLS fit', beta: null },
  classic: { label: 'Santostasi classic: P = 1.0117×10⁻¹⁷ · d^5.82', beta: 5.82, a: Math.log10(1.0117e-17) },
};
/** rows: [{t,p}] daily prices. Fit log10(P) = a + b·log10(days since genesis). σ = RMS residual (log10). */
export function powerLawFit(rows, model = 'sp2026', from = PL_FIT_START, { beta } = {}) {
  const pts = rows.filter(d => d.t >= from && d.t > GENESIS && d.p > 0 && !d.live).map(d => [Math.log10(days(d.t)), Math.log10(d.p)]);
  const n = pts.length;
  if (n < 2) throw new Error('not enough points to fit');
  const mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
  const m = POWER_LAW_MODELS[model] || POWER_LAW_MODELS.sp2026;
  let a, b;
  if (beta != null) { b = beta; a = my - b * mx; } // slope pinned by the caller (e.g. an equity on Bitcoin's β)
  else if (m.a != null) { a = m.a; b = m.beta; }
  else if (m.beta != null) { b = m.beta; a = my - b * mx; }
  else {
    const denom = pts.reduce((s, [x]) => s + (x - mx) ** 2, 0);
    if (denom === 0) throw new Error('not enough distinct dates to fit');
    b = pts.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / denom;
    a = my - b * mx;
  }
  // σ: the published residual standard deviation for the paper's model, otherwise the RMS residual on these prices
  const sigma = beta == null && m.sigma != null ? m.sigma : Math.sqrt(pts.reduce((s, [x, y]) => s + (y - a - b * x) ** 2, 0) / n);
  const logFair = t => (t > GENESIS ? a + b * Math.log10(days(t)) : null);
  return {
    model, a, b, sigma, n, paper: beta == null ? m.paper || null : null,
    label: beta != null ? `Pinned-β OLS fit, β = ${b.toFixed(3)}` : (model === 'ols' ? `Live OLS fit, β = ${b.toFixed(3)}` : m.label),
    logFair,
    fair: t => { const lf = logFair(t); return lf == null ? null : 10 ** lf; },
    z: (t, p) => { const lf = logFair(t); return lf == null || !(p > 0) ? null : (sigma > 0 ? (Math.log10(p) - lf) / sigma : 0); },
    band: (t, k) => { const lf = logFair(t); return lf == null ? null : 10 ** (lf + k * sigma); },
  };
}

// ------------------------------------------------------------------ purchases & cost basis
/** Running holdings & average cost from purchases (sales leave average cost unchanged). */
export function costBasisSeries(buys) {
  let held = 0, cost = 0;
  return buys.map(b => {
    if (b.btc > 0) { held += b.btc; cost += b.btc * b.price; }
    else {
      const avg = held > 0 ? cost / held : 0;
      held = Math.max(0, held + b.btc);
      cost = held > 0 ? Math.max(0, cost + b.btc * avg) : 0;
    }
    return { t: b.t, held, cost, avg: held > 0 ? cost / held : 0 };
  });
}

/** Put pre-split share counts on today's basis. Only rows dated before the split whose count jumps by ~ratio are scaled. */
export function normalizeSplits(snaps, splits = []) {
  const ordered = (splits || [])
    .filter(sp => sp && Number.isFinite(sp.t) && sp.ratio > 0 && Number.isFinite(sp.ratio))
    .map(sp => ({ ...sp, spDay: sp.t >= DAY ? dayKey(sp.t) : sp.t }))
    .sort((a, b) => a.spDay - b.spDay);
  for (const sp of ordered) {
    const before = snaps.filter(s => s.t < sp.spDay), after = snaps.find(s => s.t >= sp.spDay);
    if (!before.length || !after) continue;
    const last = before[before.length - 1];
    if (Math.abs(Math.log((last.sh * sp.ratio) / after.sh)) < Math.abs(Math.log(last.sh / after.sh))) before.forEach(s => (s.sh *= sp.ratio));
  }
  return snaps;
}

/** Snapshot rows (history.json shape) → normalised snapshots. */
export function toSnapshots(history, quality = '') {
  return (history || []).map(r => ({
    t: parseDay(r.snapshot_date || r.as_of),
    row: { ...r, shares_outstanding: r.shares_outstanding ?? r.basic_shares },
    h: +r.btc_holdings || 0, sh: +(r.shares_outstanding ?? r.basic_shares) || 0,
    debt: +r.debt_usd || 0, pref: +r.preferred_usd || 0, cash: +r.cash_usd || 0, strc: +r.strc_holdings_usd || 0, stat: +r.btc_claim_static || 0,
    offCebe: r.cebe_sats ?? null, offScp: r.senior_claims_pct ?? null, offPrice: r.btc_price ?? null,
    pending: r.shares_pending ? String(r.shares_pending) : null,
    q: r.data_quality || quality,
  })).filter(s => isFinite(s.t) && s.h > 0 && s.sh > 0).sort((a, b) => a.t - b.t);
}
const snapRow = s => ({ ...s.row, btc_holdings: s.h, shares_outstanding: s.sh });

/**
 * Everything the charts need, from raw feeds.
 * btc: [{t,p}] ascending; tr: /api/treasury payload; stock: /api/stock payload (rows [[t,p]], splits)
 */
export function deriveTreasury({ btc, tr, stock }) {
  const c = tr.company || {};
  const licensed = tr.sources?.history === 'licensed';
  let snaps = toSnapshots(tr.history, licensed ? 'CEBE' : '');
  const ct = parseDay(c.as_of);
  if (c.btc_holdings && c.basic_shares && (!snaps.length || ct > snaps[snaps.length - 1].t)) {
    snaps.push(...toSnapshots([{ ...c, snapshot_date: c.as_of, shares_outstanding: c.basic_shares, data_quality: 'CEBE' }]));
  }
  normalizeSplits(snaps, stock?.splits || []);
  snaps.forEach(s => { s.r = snapRow(s); s.net = netFiatClaims(s.r); });

  // purchases (USD). Native-currency prices are tolerated: the reading closest to the USD market wins.
  const seen = new Set();
  const buys = (tr.deals || []).filter(d => !d.superseded && +d.btc_amount > 0 && +d.btc_price > 0).map(d => {
    const sell = /sale|sell|dispos/i.test(`${d.deal_type} ${d.direction}`);
    const t = parseDay(d.event_date || d.reported_date), mkt = at(btc, t)?.p;
    let price = +d.btc_price;
    if (mkt > 0 && +d.fx_rate > 0) price = [price, price / +d.fx_rate, price * +d.fx_rate].sort((a, b) => Math.abs(Math.log(a / mkt)) - Math.abs(Math.log(b / mkt)))[0];
    return { t, btc: (sell ? -1 : 1) * +d.btc_amount, price, q: d.data_quality || '', id: d.deal_id, src: d.source_url || '', kind: d.deal_type, name: d.display_name || null };
  }).filter(b => { const k = `${b.t}|${b.btc}|${b.price}`; if (seen.has(k) || !isFinite(b.t)) return false; seen.add(k); return true; }).sort((a, b) => a.t - b.t);
  const cb = costBasisSeries(buys);
  buys.forEach((b, i) => { b.cum = cb[i].held; b.avg = cb[i].avg; });
  // reported cost basis (issuer's own aggregate cost / holdings) beats the purchase-derived one when available
  const reported = (tr.costBasis || []).map(x => ({ t: parseDay(x.date), held: +x.btc, cost: +x.cost, avg: +x.cost / +x.btc })).filter(x => isFinite(x.t) && x.held > 0 && Number.isFinite(x.avg) && x.avg > 0).sort((a, b) => a.t - b.t);
  const avg = reported.length ? reported : cb;
  const cumAt = t => atStrict(cb, t)?.held ?? 0;

  const stockRows = (stock?.rows || []).map(([t, p]) => ({ t: dayKey(t), p })).filter(r => r.p > 0).sort((a, b) => a.t - b.t);
  const stockMap = new Map(stockRows.map(r => [r.t, r.p]));

  // daily mark: latest snapshot on or before the day, plus purchases since that snapshot, at that day's BTC price
  const daily = [];
  let si = -1;
  for (const { t, p } of btc) {
    if (!(p > 0 && Number.isFinite(p))) continue;
    while (si + 1 < snaps.length && snaps[si + 1].t <= t) si++;
    if (si < 0) continue;
    const s = snaps[si];
    const h = s.h + (buys.length ? cumAt(t) - cumAt(s.t) : 0);
    const P = stockMap.get(dayKey(t)) ?? null;
    const k = cebe({ ...s.r, btc_holdings: h }, p, P);
    if (!k) continue;
    daily.push({ t, p, h, claims: k.claims, cebe: s.pending ? null : k.cebeSats, bps: s.pending ? null : k.bps, scp: s.pending ? null : k.scp,
      navps: s.pending ? null : k.navps, amp: s.pending ? null : k.amplification, stock: P, mnav: s.pending ? null : (k.mnav ?? null),
      mnavEv: s.pending ? null : (k.mnavEv ?? null), pending: s.pending, s });
  }
  const holdings = [];
  for (const b of buys) if (!snaps.length || b.t < snaps[0].t) holdings.push({ t: b.t, h: b.cum });
  for (const d of daily) holdings.push({ t: d.t, h: d.h });

  // quarterly attribution between the last snapshot of each calendar quarter
  const qOf = t => { const d = new Date(t); return d.getUTCFullYear() * 4 + Math.floor(d.getUTCMonth() / 3); };
  const okSnaps = snaps.filter(s => !s.pending);
  const qEnds = okSnaps.filter((s, i) => i === okSnaps.length - 1 || qOf(okSnaps[i + 1].t) !== qOf(s.t));
  if (okSnaps.length && qEnds[0] !== okSnaps[0]) qEnds.unshift(okSnaps[0]); // first period runs from the first snapshot
  const acc = [];
  for (let i = 1; i < qEnds.length; i++) {
    const a = qEnds[i - 1], b = qEnds[i], B0 = at(btc, a.t)?.p, B1 = at(btc, b.t)?.p;
    if (!(B0 > 0 && B1 > 0)) continue;
    const P0 = atStrict(stockRows, a.t)?.p ?? null, P1 = atStrict(stockRows, b.t)?.p ?? null;
    const att = attribution(a.r, B0, b.r, B1, P0, P1);
    acc.push({ t0: a.t, t: b.t, B0, B1, P0, P1, att, bps0: (a.h / a.sh) * SATS, start: cebe(a.r, B0).cebeSats, end: cebe(b.r, B1).cebeSats });
  }

  // obligation events
  const instMap = new Map((tr.instruments || []).map(i => [i.inst_id, i]));
  const events = (tr.deals || []).filter(d => !d.superseded && Number.isFinite(+d.claims_added_usd) && +d.claims_added_usd !== 0).map(d => {
    let amt = +d.claims_added_usd;
    const type = `${d.deal_type || ''} ${d.direction || ''}`;
    if (amt > 0 && /repurchase|retire|redeem|repay|buyback/i.test(type)) amt = -amt;
    const inst = instMap.get(d.instrument_id);
    const cls = d.claims_class || (/pref/i.test(`${type} ${inst?.class || ''} ${inst?.type || ''} ${inst?.display_name || ''}`) ? 'preferred' : 'debt');
    const name = d.display_name || inst?.display_name || String(d.deal_type || 'event').replace(/_/g, ' ');
    return { t: parseDay(d.event_date || d.reported_date), amt, cls, name, rate: d.rate ?? inst?.rate_numeric ?? inst?.rate ?? null, q: d.data_quality || '', id: d.deal_id, url: d.source_url || null };
  }).filter(e => isFinite(e.t)).sort((a, b) => a.t - b.t);

  const lastBtc = btc.length ? btc[btc.length - 1].t : Date.now();
  return { snaps, qEnds, buys, avg, avgFromPurchases: cb, daily, holdings, acc, events, stockRows,
    first: buys[0]?.t ?? (snaps.length > 1 ? snaps[0].t : lastBtc - 730 * DAY) };
}

// ------------------------------------------------------------------ projector
/**
 * Claims-compression projector. Holds the balance sheet static except for the stated assumptions.
 * a = { btcPrice, holdings, netClaimsUsd, btcIndexedClaims, shares, mnav, years, annualDilutionPct, annualBtcAdded, claimsMode ('proportional' | 'pct'), claimsGrowthPct }
 */
export function project(a) {
  if (a.claimsMode === 'policy') {
    const pp = policyPath(a);
    if (!pp) return null;
    const X = a.btcIndexedClaims || 0;
    if (pp.holdings <= 0) {
      return {
        Q: 0, S: pp.shares, K: pp.K, X, B: a.btcPrice,
        claimsRaw: pp.K > 0 ? Infinity : 0, claims: 0, scp: 100, scpUncapped: 100, equityPct: 0,
        cebeSats: 0, bps: 0, navCommon: 0, navps: 0, amplification: null,
        shares: pp.shares, holdings: 0, regime: 'Critical', stress: 100,
        mnavUsed: pp.mnavEnd, impliedPrice: 0, path: pp,
      };
    }
    const k = cebe({ btc_holdings: pp.holdings, shares_outstanding: pp.shares, debt_usd: pp.K, btc_claim_static: X }, a.btcPrice);
    if (!k) return null;
    const risk = claimsRisk({ K: pp.K, X, holdings: pp.holdings, price: a.btcPrice, sma: a.smaH ?? a.sma0 });
    return { ...k, shares: pp.shares, holdings: pp.holdings, K: pp.K, regime: risk.regime, stress: risk.stress, mnavUsed: pp.mnavEnd, impliedPrice: k.navps * pp.mnavEnd, path: pp };
  }
  const yrs = Math.max(0, a.years || 0);
  const shares = a.shares * Math.max(0.01, 1 + (a.annualDilutionPct || 0) / 100) ** yrs;
  const holdings = a.holdings + (a.annualBtcAdded || 0) * yrs;
  // claimsMode 'proportional': new BTC is funded with today's claims-per-BTC mix (K/holdings held constant);
  // otherwise net claims compound at claimsGrowthPct per year
  const K = a.claimsMode === 'proportional'
    ? (a.holdings > 0 ? a.netClaimsUsd * (holdings / a.holdings) : a.netClaimsUsd)
    : a.netClaimsUsd * Math.max(0, 1 + (a.claimsGrowthPct || 0) / 100) ** yrs;
  const k = cebe({ btc_holdings: holdings, shares_outstanding: shares, debt_usd: K, btc_claim_static: a.btcIndexedClaims || 0 }, a.btcPrice);
  if (!k) return null;
  const risk = claimsRisk({ K, X: a.btcIndexedClaims || 0, holdings, price: a.btcPrice, sma: a.smaH ?? a.sma0 });
  const regime = risk.regime, stress = risk.stress;
  const mv = a.mnavPath ? mnavExpand(a.btcPrice, a.mnavPath) : a.mnav;
  return { ...k, shares, holdings, K, regime, stress, mnavUsed: mv ?? null, impliedPrice: mv != null ? k.navps * mv : null };
}
/**
 * Trailing accumulation rate — the projector's default for "BTC added / yr".
 * Net BTC bought (purchases minus sales; merger acquisitions excluded, they are not repeatable buying) over the
 * `windowDays` before `asOf`, annualised. A treasury younger than the window is annualised over its own life
 * (never less than `minDays`, so one early purchase is not extrapolated from a few days).
 */
export function trailingAccumulation(buys, asOf, windowDays = 365, minDays = 90) {
  const isBuy = b => !/acquisition/i.test(b.kind || '');
  const all = (buys || []).filter(b => isBuy(b) && b.t <= asOf);
  if (!all.length) return { btcPerYear: 0, btc: 0, days: 0, n: 0, from: null, to: asOf };
  const from = Math.max(asOf - windowDays * DAY, all[0].t);
  const inWin = all.filter(b => b.t > from || (b.t === from && from === all[0].t));
  const btc = inWin.reduce((s, b) => s + b.btc, 0);
  const days = Math.max(minDays, (asOf - from) / DAY);
  return { btcPerYear: (btc / days) * 365, btc, days, n: inWin.length, from, to: asOf };
}
/** Trailing growth of a snapshot field (e.g. basic shares) over the window, as a compound % per year. */
export function trailingGrowthPct(snaps, key, asOf, windowDays = 365, minDays = 90) {
  const end = atStrict(snaps, asOf); if (!end || !(end[key] > 0)) return null;
  const startT = Math.max(asOf - windowDays * DAY, snaps[0]?.t ?? asOf);
  const st = atStrict(snaps, startT); if (!st || !(st[key] > 0)) return null;
  if (end.t <= st.t) return 0;
  const yrs = Math.max(minDays, (end.t - st.t) / DAY) / 365;
  return ((end[key] / st[key]) ** (1 / yrs) - 1) * 100;
}
// ------------------------------------------------------------------ RSI
/**
 * Wilder's RSI on closes. With weekly=true the daily rows are first reduced to one close per UTC week
 * (Mon–Sun; the current, unfinished week uses its latest close). Returns [{t, v}] (t = that close's timestamp).
 */
export function rsi(rows, period = 14, weekly = true) {
  if (!(period >= 1)) return [];
  let closes = (rows || []).filter(r => r && Number.isFinite(r.t) && Number.isFinite(r.p)).sort((a, b) => a.t - b.t);
  if (weekly) {
    const wk = t => Math.floor((t / DAY + 3) / 7); // weeks since Mon 29 Dec 1969 → Monday-start weeks
    const m = new Map(); for (const r of closes) m.set(wk(r.t), r);
    closes = [...m.values()].sort((a, b) => a.t - b.t);
  }
  const vals = wilderRsiArray(closes.map(r => r.p), period);
  const out = [];
  for (let i = 0; i < closes.length; i++) if (vals[i] != null) out.push({ t: closes[i].t, v: vals[i] });
  return out;
}

// ------------------------------------------------------------------ 200-week SMA & amplification policy
/**
 * 200-week simple moving average of daily BTC closes (a 1,400-day window). Rows are {t, p} sorted by time;
 * returns [{t, v}] from the first day with a full window.
 */
export function sma200w(rows, windowDays = 1400, { partial = false, minDays = 140 } = {}) {
  const clean = (rows || []).filter(r => r && Number.isFinite(r.t) && Number.isFinite(r.p) && r.p > 0);
  const out = []; let sum = 0, j = 0;
  for (let i = 0; i < clean.length; i++) {
    sum += clean[i].p;
    while (clean[i].t - clean[j].t >= windowDays * DAY) { sum -= clean[j].p; j++; }
    const age = clean[i].t - clean[0].t;
    if (age >= (windowDays - 1) * DAY) out.push({ t: clean[i].t, v: sum / (i - j + 1) });
    // before a full 200 weeks exist: the mean of all history so far, flagged partial (drawn dashed, never used in maths)
    else if (partial && age >= minDays * DAY) out.push({ t: clean[i].t, v: sum / (i - j + 1), partial: true, weeks: age / DAY / 7 });
  }
  return out;
}
/**
 * Amplification target, proportional to how far BTC trades above its 200-week SMA:
 *   L = L0 × SMA ÷ P, never above L0 (atSma).
 * Equivalently the company sizes its claims as if each bitcoin were worth its 200-week SMA: claims ÷ (BTC × SMA) = L0.
 * As BTC gets heated above the SMA, amplification at market prices falls in proportion (half at 2× the SMA, a third
 * at 3×); at or below the SMA it is L0. Amplification = net senior claims ÷ BTC NAV (CEBE's Senior Claims %).
 */
export function ampTarget(P, sma, { atSma, build } = {}, t = 0) {
  if (build) return buildTarget(build, t);
  const m = sma > 0 && P > 0 ? P / sma : 1;
  return clamp(m > 1 ? atSma / m : atSma, 0, 95) / 100;
}
/**
 * Build-up playbook (companies still growing their preferred / credit programmes): amplification rises in a straight
 * line from today's level (`from`, %) to `goal` % over `years`, then holds at the goal. It depends on time only, so it
 * is not cut back as BTC rises: credit is issued to keep amplification on this path.
 */
export function buildTarget({ from, goal, years }, t = 0) {
  const f = years > 0 ? clamp(t / years, 0, 1) : 1;
  return clamp(from + (goal - from) * f, 0, 95) / 100;
}
/**
 * mNAV that expands as BTC rises, as a power of BTC's move from today's price (each % BTC rises lifts mNAV by a fixed %):
 *   mNAV = start × (P ÷ p0)^k, held at `start` at or below p0 and capped at `cap`.
 * With `pCap`, k = ln(cap ÷ start) ÷ ln(pCap ÷ p0), so the ceiling is reached exactly when BTC gets to pCap; without it
 * k = ½ (√ growth: BTC 2× → about 1.41× today's mNAV, 4× → 2×). Never below today's mNAV.
 */
export function mnavExpand(P, { start, cap, p0, pCap }) {
  if (!(start > 0) || !(p0 > 0)) return start;
  if (!(P > p0)) return start;
  if (pCap != null && !(pCap > p0)) return Math.max(start, cap ?? start); // BTC already beyond the ceiling price
  const k = pCap != null && cap > start ? Math.log(cap / start) / Math.log(pCap / p0) : 0.5;
  return Math.max(start, Math.min(cap ?? Infinity, start * (P / p0) ** k));
}
/**
 * Policy path: BTC moves geometrically from P0 to P1 (and the SMA from sma0 to smaH) over `years`, in n steps.
 * Senior claims are kept as a ledger: each known instrument (a.instruments) with its own balance and coupon / dividend
 * rate, plus "other" claims (the rest of the gross debt + preferred, at costPct) and "new" credit issued by the
 * playbook (at newRate). Each step of length dt, at time τ (years from today):
 *  (1) coupons and dividends on every balance: paid by selling common at the path mNAV while mNAV > 1 (or
 *      issueBelowNav), otherwise out of cash, so net claims K rise.
 *  (2) instrument events, judged at the implied share price (CEBE NAV/share × mNAV):
 *      - conversion: after its call date (or any time, for perpetual convertible preferred), once the share price is at
 *        least trigger × the conversion price, the claim becomes shares (balance ÷ conversion price) and leaves K;
 *      - holder put: on the put date, holders sell the notes back if the share price is below the conversion price;
 *      - maturity: converted if the share price is at or above the conversion price, otherwise repaid.
 *      A repayment is refinanced with new credit as far as the amplification target allows, then paid by selling
 *      common above 1× mNAV, otherwise by selling bitcoin.
 *  (3) credit is issued to bring amplification back up to the target at that price and time, never retired, and buys
 *      BTC; at most creditCapPerYr × BTC NAV a year, so a scenario with no time to run issues nothing.
 *  (4) the rest of the year's planned buying (btcPerYear) is funded with common, only while mNAV > 1 unless issueBelowNav.
 * Amplification here is CEBE's Senior Claims %: (K ÷ P + X) ÷ H, X = bitcoin-denominated claims.
 */
export function policyPath(a) {
  const yrs = Math.max(0, a.years || 0), n = Math.max(40, Math.min(400, Math.round(yrs * 52)));
  let H = a.holdings, S = a.shares, K = a.netClaimsUsd;
  const X = a.btcIndexedClaims || 0; // bitcoin-denominated claims (e.g. Capital B's OCAs) count toward amplification
  const otherRate = Math.max(0, a.costPct || 0), newRate = Math.max(0, a.newRate ?? a.costPct ?? 0), capYr = a.creditCapPerYr ?? Infinity;
  const inst = (a.instruments || []).filter(i => i.usd > 0).map(i => ({ ...i, bal: i.usd, putDone: false }));
  // claims not itemised (or no ledger at all) carry costPct
  let other = Math.max(0, (a.grossClaimsUsd ?? Math.max(0, K)) - inst.reduce((s, i) => s + i.bal, 0)), fresh = 0;
  const P0 = a.startPrice, P1 = a.btcPrice, s0 = a.sma0, s1 = a.smaH ?? a.sma0;
  if (!(P0 > 0 && P1 > 0 && H > 0 && S > 0)) return null;
  const mAt = P => (a.mnavPath ? mnavExpand(P, a.mnavPath) : a.mnav ?? 1);
  const navpsAt = P => ((H - Math.max(0, K / P + X)) * P) / S; // CEBE NAV per share (X counts, as in cebe())
  const out = { creditUsd: 0, equityUsd: 0, boughtCredit: 0, boughtEquity: 0, costUsd: 0, costFromEquity: 0, costFromCash: 0, creditCapped: false,
    convertedUsd: 0, convertedShares: 0, repaidUsd: 0, refinancedUsd: 0, repaidFromEquity: 0, repaidFromBtc: 0, events: [] };
  for (let k = 1; k <= n; k++) {
    const f = k / n, tau = f * yrs, P = P0 * (P1 / P0) ** f, sma = s0 > 0 && s1 > 0 ? s0 * (s1 / s0) ** f : P, dt = yrs / n, m = mAt(P);
    const canSell = m > 1 || a.issueBelowNav;
    const L = ampTarget(P, sma, a.policy, tau);
    // (1) coupons and dividends for this step
    const cost = ((other * otherRate + fresh * newRate + inst.reduce((s, i) => s + i.bal * (i.rate || 0), 0)) / 100) * dt;
    if (cost > 0) {
      const nv = navpsAt(P);
      if (canSell && nv > 0) { S += cost / (m * nv); out.costFromEquity += cost; } else { K += cost; out.costFromCash += cost; }
      out.costUsd += cost;
    }
    // (2) conversions, puts and maturities
    for (const i of inst) {
      if (!(i.bal > 0)) continue;
      const price = Math.max(0, navpsAt(P)) * m; // implied share price, USD
      const conv = i.conv > 0 ? i.conv : null, callable = i.callT == null || tau >= i.callT;
      let action = null;
      if (conv && callable && price >= (i.trigger ?? 1.3) * conv) action = 'convert';
      else if (i.putT != null && !i.putDone && tau >= i.putT) { i.putDone = true; if (!conv || price < conv) action = 'put'; }
      if (!action && i.matT != null && tau >= i.matT) action = conv && price >= conv ? 'convert' : 'mature';
      if (!action) continue;
      const amt = i.bal; i.bal = 0;
      if (action === 'convert') {
        const sh = amt / conv; S += sh; K -= amt; out.convertedUsd += amt; out.convertedShares += sh;
        out.events.push({ t: tau, key: i.key, name: i.name, action, usd: amt, shares: sh, price });
        continue;
      }
      // repayment: refinance up to the target, then common above NAV, then bitcoin
      const kAfter = Math.max(0, K - amt);
      const willSellBtc = !(canSell && navpsAt(P) > 0);
      const room = L < 1 ? Math.max(0, willSellBtc ? (L * (H * P - amt) - X * P - kAfter) / (1 - L) : L * H * P - X * P - kAfter) : amt;
      const refi = Math.min(amt, room), rest = amt - refi;
      fresh += refi; out.refinancedUsd += refi; out.repaidUsd += amt;
      let via = refi >= amt ? 'refinanced' : null;
      if (rest > 0) {
        const nv = navpsAt(P);
        if (canSell && nv > 0) { S += rest / (m * nv); K -= rest; out.repaidFromEquity += rest; via = refi > 0 ? 'refinanced + common' : 'common'; }
        else {
          // sell bitcoin; whatever the bitcoin cannot cover stays owed (carried as new credit)
          const paid = Math.min(rest, Math.max(0, H) * P);
          H -= paid / P; K -= paid; out.repaidFromBtc += paid; via = refi > 0 ? 'refinanced + bitcoin sold' : 'bitcoin sold';
          if (paid < rest) { fresh += rest - paid; out.repaidUsd -= rest - paid; via += ' (part unpaid)'; }
        }
      }
      out.events.push({ t: tau, key: i.key, name: i.name, action, usd: amt, via, price });
    }
    // (3) credit up to the target, within what can be raised in dt
    const need = L < 1 ? Math.max(0, (L * H * P - X * P - Math.max(0, K)) / (1 - L)) : 0;
    const room = Number.isFinite(capYr) ? Math.max(0, capYr) * H * P * dt : Infinity;
    const dK = Math.min(need, room);
    if (need > room + 1e-6) out.creditCapped = true;
    if (dK > 0) { K += dK; fresh += dK; H += dK / P; out.creditUsd += dK; out.boughtCredit += dK / P; }
    // (4) planned buying beyond what credit paid for, with common above NAV
    const want = Math.max(0, (a.btcPerYear || 0) * dt * P - dK);
    const navps = navpsAt(P);
    if (want > 0 && navps > 0 && canSell) {
      S += want / (m * navps); H += want / P; out.equityUsd += want; out.boughtEquity += want / P;
    }
  }
  const G = other + fresh + inst.reduce((s, i) => s + i.bal, 0);
  return { holdings: H, shares: S, K, G, ...out, outstanding: inst.filter(i => i.bal > 0).map(i => i.key), steps: n, mnavEnd: mAt(P1) };
}
/**
 * Claims risk, judged against the 200-week SMA. Senior claims % is re-marked at a stress price: today's price when
 * BTC is at or below its SMA; above it, BTC falls halfway (geometric mean of price and SMA) back toward the SMA, but
 * never more than 50%. The same amplification is therefore riskier the further BTC trades above its SMA, while claims
 * BTC has long outgrown read as safe. Bands: Minimal < 15% · Healthy < 40% · Elevated < 65% · Critical ≥ 65%.
 */
export const RISK_BANDS = [[15, 'Minimal'], [40, 'Healthy'], [65, 'Elevated'], [Infinity, 'Critical']];
export const riskRegime = stress => (stress == null || !isFinite(stress) ? null : RISK_BANDS.find(([hi]) => stress < hi)[1]);
export function claimsRisk({ K, X = 0, holdings, price, sma }) {
  if (!(holdings > 0) || !(price > 0)) return { stress: null, regime: null, atPrice: null };
  const atPrice = sma > 0 && price > sma ? Math.max(Math.sqrt(price * sma), price / 2) : price;
  const stress = clamp(Math.max(0, K / atPrice + X) / holdings * 100, 0, 100);
  return { stress, regime: riskRegime(stress), atPrice };
}
/** Price where common is wiped out (claims = holdings) — used only to shade the projector curve. */
export const wipeoutPrice = (K, holdings, X = 0) => (K > 0 && holdings - X > 0 ? K / (holdings - X) : null);

// ------------------------------------------------------------------ formatting (no dependencies)
const nf = (dp, opts = {}) => new Intl.NumberFormat('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp, ...opts });
const si = v => { const a = Math.abs(v); for (const [d, s] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (a >= d) return `${+(v / d).toPrecision(3)}${s}`; return `${+v.toPrecision(3)}`; };
export const fmt = {
  usd(v) { if (v == null || !isFinite(v)) return '—'; const a = Math.abs(v), s = v < 0 ? '−' : '';
    return a >= 1e12 ? `${s}$${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(1)}M` : `${s}$${nf(0).format(a)}`; },
  price(v) { if (v == null || !isFinite(v)) return '—'; const a = Math.abs(v), s = v < 0 ? '−' : '';
    return s + (a >= 1000 ? '$' + nf(0).format(a) : a >= 1 ? '$' + a.toFixed(2) : '$' + a.toPrecision(3)); },
  axUsd(v) { return v == null || !isFinite(v) ? '—' : (v < 0 ? '−$' : '$') + si(Math.abs(v)); },
  short(v) { return v == null || !isFinite(v) ? '—' : (v < 0 ? '−' : '') + si(Math.abs(v)); },
  btc(v) { return v == null || !isFinite(v) ? '—' : nf(Math.abs(v) >= 100 ? 0 : 2).format(v) + ' ₿'; },
  sats(v) { return v == null || !isFinite(v) ? '—' : nf(0).format(v); },
  pct(v, dp = 1) { return v == null || !isFinite(v) ? '—' : `${v.toFixed(dp)}%`; },
  spct(v, dp = 1) { return v == null || !isFinite(v) ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(dp)}%`; },
  x(v) { return v == null || !isFinite(v) ? '—' : `${v.toFixed(2)}×`; },
  sig(v) { return v == null || !isFinite(v) ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}σ`; },
};

// ------------------------------------------------------------------ 4-year cycle seasonality
const CYCLE_PHASES = [
  { phase: 0, label: 'Year 2 (Halving)', shortLabel: 'Year 2', isMidterm: false },
  { phase: 1, label: 'Year 3 (Post-Halving)', shortLabel: 'Year 3', isMidterm: false },
  { phase: 2, label: 'Midterm Year', shortLabel: 'Midterm Year', isMidterm: true },
  { phase: 3, label: 'Year 1 (Recovery)', shortLabel: 'Year 1', isMidterm: false },
];
/** Classify a calendar year within Bitcoin's 4-year halving / US-election cycle. */
export function cyclePhaseOf(year) {
  const y = Math.trunc(year);
  const phase = ((y % 4) + 4) % 4;
  return { ...CYCLE_PHASES[phase], halvingYear: y - phase };
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const medianOf = arr => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * 4-year cycle YTD seasonality and monthly return distributions with ±1σ / ±2σ bands.
 * Bands are computed in log-return space ln(P / P_open) and converted back to % so lower bands stay > -100%.
 */
export function cycleSeasonality(btcRows, { targetYear = null, filter = 'phase', excludeTarget = true } = {}) {
  const clean = (btcRows || []).filter(d => d && d.p > 0 && Number.isFinite(d.p) && !d.live && Number.isFinite(d.t)).sort((a, b) => a.t - b.t);
  const byYearRaw = new Map();
  let last2011 = null;
  for (const r of clean) {
    const y = new Date(r.t).getUTCFullYear();
    if (y === 2011) last2011 = r;
    if (y < 2012) continue;
    if (!byYearRaw.has(y)) byYearRaw.set(y, []);
    byYearRaw.get(y).push(r);
  }
  const yearsAvailable = [...byYearRaw.keys()].sort((a, b) => a - b);
  const tgt = targetYear != null ? Math.trunc(targetYear) : (yearsAvailable.at(-1) ?? new Date().getUTCFullYear());
  const phaseInfo = cyclePhaseOf(tgt);

  const yearData = new Map();
  let prevClose = last2011?.p ?? null, prevYear = last2011 ? 2011 : null, prevT = last2011?.t ?? null;
  for (const y of yearsAvailable) {
    const rows = byYearRaw.get(y);
    const jan1 = Date.UTC(y, 0, 1);
    const isLeap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const openP = rows[0].p;
    const daysArr = new Array(365).fill(null);
    let maxDoy = -1;
    const monthLast = new Array(12).fill(null);
    for (const r of rows) {
      const dt = new Date(r.t);
      const mo = dt.getUTCMonth();
      const dom = dt.getUTCDate();
      monthLast[mo] = r.p;
      if (isLeap && mo === 1 && dom === 29) continue;
      let doy = Math.floor((r.t - jan1) / DAY);
      if (isLeap && mo >= 2) doy -= 1;
      doy = clamp(doy, 0, 364);
      daysArr[doy] = r.p;
      if (doy > maxDoy) maxDoy = doy;
    }
    // forward-fill missing days up to maxDoy, then convert to log-return & % vs openP
    let lastP = openP;
    const series = new Array(365).fill(null);
    for (let d = 0; d <= maxDoy; d++) {
      if (daysArr[d] != null) lastP = daysArr[d];
      series[d] = { logRet: Math.log(lastP / openP), pct: (lastP / openP - 1) * 100, p: lastP };
    }
    const monthlyRet = new Array(12).fill(null);
    let baseP = prevClose != null && prevYear === y - 1 && prevT != null && (rows[0].t - prevT) <= 5 * DAY ? prevClose : openP;
    for (let m = 0; m < 12; m++) {
      if (monthLast[m] != null && baseP > 0) {
        monthlyRet[m] = (monthLast[m] / baseP - 1) * 100;
        baseP = monthLast[m];
      }
    }
    prevClose = rows.at(-1).p;
    prevYear = y;
    prevT = rows.at(-1).t;
    yearData.set(y, { series, monthlyRet });
  }

  const matchesFilter = y => {
    const p = cyclePhaseOf(y).phase;
    if (filter === 'all') return true;
    if (filter === 'midterm') return p === 2;
    if (filter === 'phase') return p === phaseInfo.phase;
    const s = typeof filter === 'number' ? String(filter) : typeof filter === 'string' ? filter.trim() : '';
    return /^[0-3]$/.test(s) ? p === +s : p === phaseInfo.phase;
  };
  let cohortYears = yearsAvailable.filter(y => matchesFilter(y) && (!excludeTarget || y !== tgt));
  if (!cohortYears.length) cohortYears = yearsAvailable.filter(matchesFilter);

  const daysOut = new Array(365);
  const refJan1 = Date.UTC(2025, 0, 1); // non-leap reference year for day-of-year axis labels
  for (let d = 0; d < 365; d++) {
    const logRets = [], pcts = [], byYear = {};
    for (const y of cohortYears) {
      const pt = yearData.get(y)?.series[d];
      if (!pt) continue;
      logRets.push(pt.logRet);
      pcts.push(pt.pct);
      byYear[y] = pt.pct;
    }
    const n = logRets.length;
    let meanPct = null, medianPct = null, p1Pct = null, m1Pct = null, p2Pct = null, m2Pct = null;
    if (n > 0) {
      const mu = logRets.reduce((s, x) => s + x, 0) / n;
      meanPct = (Math.exp(mu) - 1) * 100;
      if (n >= 2) {
        const sd = Math.sqrt(logRets.reduce((s, x) => s + (x - mu) ** 2, 0) / (n - 1));
        p1Pct = (Math.exp(mu + sd) - 1) * 100;
        m1Pct = (Math.exp(mu - sd) - 1) * 100;
        p2Pct = (Math.exp(mu + 2 * sd) - 1) * 100;
        m2Pct = (Math.exp(mu - 2 * sd) - 1) * 100;
      }
      medianPct = medianOf(pcts);
    }
    const targetPct = yearData.get(tgt)?.series[d]?.pct ?? null;
    daysOut[d] = { day: d, tRef: refJan1 + d * DAY, n, meanPct, medianPct, p1Pct, m1Pct, p2Pct, m2Pct, targetPct, byYear };
  }

  const months = MONTH_NAMES.map((name, m) => {
    const vals = [];
    for (const y of cohortYears) {
      const r = yearData.get(y)?.monthlyRet[m];
      if (r != null && Number.isFinite(r)) vals.push(r);
    }
    const n = vals.length;
    const meanPct = n ? vals.reduce((s, x) => s + x, 0) / n : null;
    const stdPct = n >= 2 ? Math.sqrt(vals.reduce((s, x) => s + (x - meanPct) ** 2, 0) / (n - 1)) : null;
    const winRatePct = n ? (vals.filter(x => x > 0).length / n) * 100 : null;
    return {
      month: m, name, n, meanPct, medianPct: medianOf(vals), stdPct, winRatePct,
      minPct: n ? Math.min(...vals) : null, maxPct: n ? Math.max(...vals) : null,
      targetPct: yearData.get(tgt)?.monthlyRet[m] ?? null,
    };
  });

  const targetSeries = daysOut.filter(d => d.targetPct != null).map(d => ({ day: d.day, tRef: d.tRef, pct: d.targetPct }));
  return { targetYear: tgt, phaseInfo, filter, yearsAvailable, cohortYears, days: daysOut, months, targetSeries };
}

// ------------------------------------------------------------------ Whale on-chain volume aggregation
const SUPPLY_MARKS = [
  [Date.UTC(2009, 0, 3), 0],
  [Date.UTC(2012, 10, 28), 10500000],
  [Date.UTC(2016, 6, 9), 15750000],
  [Date.UTC(2020, 4, 11), 18375000],
  [Date.UTC(2024, 3, 20), 19687500],
  [Date.UTC(2028, 3, 1), 20343750],
];

/** Approximate circulating BTC supply at UTC timestamp t using halving schedule milestones. */
export function approxBtcSupply(t) {
  if (!Number.isFinite(t) || t <= SUPPLY_MARKS[0][0]) return 0;
  for (let i = 1; i < SUPPLY_MARKS.length; i++) {
    const [t0, s0] = SUPPLY_MARKS[i - 1], [t1, s1] = SUPPLY_MARKS[i];
    if (t <= t1) return s0 + ((t - t0) / (t1 - t0)) * (s1 - s0);
  }
  let [curT, curS] = SUPPLY_MARKS[SUPPLY_MARKS.length - 1];
  for (let era = 5; era < 34; era++) {
    const sub = Math.floor(50e8 / 2 ** era) / 1e8;
    const eraBtc = 210000 * sub;
    if (eraBtc <= 0) break;
    const nextT = curT + 1460 * DAY;
    if (t <= nextT) return Math.min(21000000, curS + ((t - curT) / (nextT - curT)) * eraBtc);
    curT = nextT;
    curS += eraBtc;
  }
  return Math.min(21000000, curS);
}

function lowerBound(sorted, v) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * Aggregate daily on-chain whale volume metrics to 'day' or Monday-start UTC 'week' intervals,
 * computing market-cap-normalized volume (% MCap), rolling MAs, z-scores, relative intensity, and all-history percentiles.
 */
export function aggregateWhales(rows, interval = 'day') {
  const sorted = (rows || []).filter(r => r && Number.isFinite(r.t)).map(r => ({ ...r })).sort((a, b) => a.t - b.t);
  if (!sorted.length) return [];
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i], prev = i > 0 ? sorted[i - 1] : null;
    const supplyBtc = r.supplyBtc > 0 ? r.supplyBtc : approxBtcSupply(r.t);
    const mcapUsd = r.mcapUsd > 0 ? r.mcapUsd : (r.volUsd > 0 && r.volBtc > 0 && supplyBtc > 0 ? (r.volUsd / r.volBtc) * supplyBtc : null);
    const volPctMcap = (r.volUsd != null && mcapUsd > 0) ? (r.volUsd / mcapUsd) * 100 : (r.volBtc != null && supplyBtc > 0 ? (r.volBtc / supplyBtc) * 100 : null);
    const whaleDeltaBtc = prev && r.t - prev.t <= 1.5 * DAY && r.whaleSupply != null && prev.whaleSupply != null ? r.whaleSupply - prev.whaleSupply : null;
    r.supplyBtc = supplyBtc;
    r.mcapUsd = mcapUsd;
    r.volPctMcap = volPctMcap;
    r.whaleDeltaBtc = whaleDeltaBtc;
    r.whaleDeltaPct = whaleDeltaBtc != null && supplyBtc > 0 ? (whaleDeltaBtc / supplyBtc) * 100 : null;
    r.whaleSupplyPct = r.whaleSupply != null && supplyBtc > 0 ? (r.whaleSupply / supplyBtc) * 100 : null;
    r.meanPpmMcap = r.meanUsd != null && mcapUsd > 0 ? (r.meanUsd / mcapUsd) * 1e6 : null;
    r.exNetUsd = r.exInUsd != null && r.exOutUsd != null ? r.exInUsd - r.exOutUsd : null;
  }
  let out = sorted;
  if (interval === 'week') {
    const wk = t => Math.floor((t / DAY + 3) / 7);
    const buckets = new Map();
    for (const r of sorted) {
      const k = wk(r.t);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(r);
    }
    const sumOpt = (arr, k) => {
      let s = 0, has = false;
      for (const x of arr) if (x[k] != null && Number.isFinite(x[k])) { s += x[k]; has = true; }
      return has ? s : null;
    };
    const avgOpt = (arr, k) => {
      let s = 0, c = 0;
      for (const x of arr) if (x[k] != null && Number.isFinite(x[k])) { s += x[k]; c++; }
      return c ? s / c : null;
    };
    const firstOpt = (arr, k) => {
      for (let i = 0; i < arr.length; i++) if (arr[i][k] != null && Number.isFinite(arr[i][k])) return arr[i][k];
      return null;
    };
    const lastOpt = (arr, k) => {
      for (let i = arr.length - 1; i >= 0; i--) if (arr[i][k] != null && Number.isFinite(arr[i][k])) return arr[i][k];
      return null;
    };
    let prevWhaleSupply = null, prevWeekLastT = null;
    out = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([, arr]) => {
      const volUsd = sumOpt(arr, 'volUsd'), volBtc = sumOpt(arr, 'volBtc'), txCount = sumOpt(arr, 'txCount');
      let mw = 0, mc = 0;
      for (const x of arr) {
        if (x.meanUsd > 0 && Number.isFinite(x.meanUsd) && x.txCount > 0 && Number.isFinite(x.txCount)) {
          mw += x.meanUsd * x.txCount; mc += x.txCount;
        }
      }
      const meanUsd = mc > 0 ? mw / mc : (avgOpt(arr, 'meanUsd') ?? (txCount > 0 && volUsd != null ? volUsd / txCount : null));
      const mcapUsd = avgOpt(arr, 'mcapUsd'), supplyBtc = avgOpt(arr, 'supplyBtc');
      const whaleSupply = lastOpt(arr, 'whaleSupply'), whaleCount = lastOpt(arr, 'whaleCount');
      const firstWhale = firstOpt(arr, 'whaleSupply');
      const lastT = arr.at(-1).t;
      const whaleDeltaBtc = whaleSupply != null
        ? (prevWhaleSupply != null && prevWeekLastT != null && lastT - prevWeekLastT <= 10 * DAY
          ? whaleSupply - prevWhaleSupply
          : (firstWhale != null && arr.length > 1 ? whaleSupply - firstWhale : sumOpt(arr, 'whaleDeltaBtc')))
        : null;
      if (whaleSupply != null) { prevWhaleSupply = whaleSupply; prevWeekLastT = lastT; }
      const pctSum = sumOpt(arr, 'volPctMcap');
      const volPctMcap = pctSum != null ? pctSum : ((volUsd != null && mcapUsd > 0) ? (volUsd / mcapUsd) * 100 : (volBtc != null && supplyBtc > 0 ? (volBtc / supplyBtc) * 100 : null));
      return {
        t: lastT, tStart: arr[0].t, days: arr.length, partial: arr.length < 7,
        volUsd, volBtc, txCount, meanUsd, medUsd: avgOpt(arr, 'medUsd'),
        mcapUsd, supplyBtc, volPctMcap,
        whaleSupply, whaleCount, whaleDeltaBtc,
        whaleDeltaPct: whaleDeltaBtc != null && supplyBtc > 0 ? (whaleDeltaBtc / supplyBtc) * 100 : null,
        whaleSupplyPct: whaleSupply != null && supplyBtc > 0 ? (whaleSupply / supplyBtc) * 100 : null,
        meanPpmMcap: meanUsd != null && mcapUsd > 0 ? (meanUsd / mcapUsd) * 1e6 : null,
        exInUsd: sumOpt(arr, 'exInUsd'), exOutUsd: sumOpt(arr, 'exOutUsd'), exNetUsd: sumOpt(arr, 'exNetUsd'),
      };
    });
  }
  const W = interval === 'week' ? 12 : 30;
  for (let i = 0; i < out.length; i++) {
    const rawSlice = out.slice(Math.max(0, i - W + 1), i + 1);
    const fullSlice = rawSlice.filter(x => !x.partial);
    const slice = fullSlice.length ? fullSlice : rawSlice;
    const pctVals = slice.map(x => x.volPctMcap).filter(v => v != null && Number.isFinite(v));
    const usdVals = slice.map(x => x.volUsd).filter(v => v != null && Number.isFinite(v));
    const btcVals = slice.map(x => x.volBtc).filter(v => v != null && Number.isFinite(v));
    const maPctMcap = pctVals.length ? pctVals.reduce((s, x) => s + x, 0) / pctVals.length : null;
    const maUsd = usdVals.length ? usdVals.reduce((s, x) => s + x, 0) / usdVals.length : null;
    const maBtc = btcVals.length ? btcVals.reduce((s, x) => s + x, 0) / btcVals.length : null;
    const metricVals = usdVals.length ? usdVals : btcVals;
    const metricCur = usdVals.length ? out[i].volUsd : out[i].volBtc;
    const metricMa = usdVals.length ? maUsd : maBtc;
    let zUsd = null;
    if (metricVals.length >= 5 && metricCur != null && Number.isFinite(metricCur) && metricMa != null && Number.isFinite(metricMa)) {
      const sd = Math.sqrt(metricVals.reduce((s, x) => s + (x - metricMa) ** 2, 0) / metricVals.length);
      zUsd = sd > 0 ? (metricCur - metricMa) / sd : 0;
    }
    let zNorm = null;
    if (pctVals.length >= 5 && out[i].volPctMcap != null && Number.isFinite(out[i].volPctMcap) && maPctMcap != null && Number.isFinite(maPctMcap)) {
      const sdN = Math.sqrt(pctVals.reduce((s, x) => s + (x - maPctMcap) ** 2, 0) / pctVals.length);
      zNorm = sdN > 0 ? (out[i].volPctMcap - maPctMcap) / sdN : 0;
    }
    out[i].maPctMcap = maPctMcap;
    out[i].maUsd = maUsd;
    out[i].maBtc = maBtc;
    out[i].zNorm = zNorm;
    out[i].relMcap = out[i].volPctMcap != null && Number.isFinite(out[i].volPctMcap) && maPctMcap > 0 ? out[i].volPctMcap / maPctMcap : null;
    out[i].zUsd = zUsd;
    const zSpike = zNorm != null ? zNorm : zUsd;
    out[i].spike = !out[i].partial && zSpike != null && zSpike >= 1.5;
    out[i].meanMedRatio = out[i].meanUsd > 0 && out[i].medUsd > 0 ? out[i].meanUsd / out[i].medUsd : null;
  }
  const fullOut = out.filter(r => !r.partial);
  const rankPool = fullOut.length ? fullOut : out;
  const sortedNorm = rankPool.map(r => r.volPctMcap).filter(v => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  const histMedPctMcap = medianOf(sortedNorm);
  for (const r of out) {
    r.histMedPctMcap = histMedPctMcap;
    r.pctRank = sortedNorm.length && r.volPctMcap != null && Number.isFinite(r.volPctMcap)
      ? (sortedNorm.length > 1 ? (clamp(lowerBound(sortedNorm, r.volPctMcap), 0, sortedNorm.length - 1) / (sortedNorm.length - 1)) * 100 : 50)
      : null;
  }
  return out;
}

// ------------------------------------------------------------------ 21M Halving Schedule
const HALVING_YEARS = [2009, 2012, 2016, 2020, 2024];
/** Bitcoin halving & issuance schedule using Bitcoin Core's integer-satoshi subsidy truncation. */
export function halvingSchedule(maxEras = 12) {
  const eras = [];
  let cumulativeBtc = 0;
  for (let era = 0; era < maxEras; era++) {
    const startBlock = era * 210000;
    const endBlock = startBlock + 209999;
    const approxYear = era < HALVING_YEARS.length ? HALVING_YEARS[era] : 2024 + (era - 4) * 4;
    const subsidyBtc = Math.floor(50e8 / 2 ** era) / 1e8;
    const eraBtc = 210000 * subsidyBtc;
    cumulativeBtc += eraBtc;
    const pctOfMax = (cumulativeBtc / 21000000) * 100;
    const annualizedInflationPct = cumulativeBtc > 0 ? ((52500 * subsidyBtc) / cumulativeBtc) * 100 : 0;
    eras.push({ era, startBlock, endBlock, approxYear, subsidyBtc, eraBtc, cumulativeBtc, pctOfMax, annualizedInflationPct });
  }
  return eras;
}

const posNum = (...vs) => vs.find(v => Number.isFinite(v) && v > 0) ?? null;

// ------------------------------------------------------------------ Weekly OHLC & DSS Bressert
/** Aggregate daily prices or bars into Monday-start UTC weekly OHLC candles. */
export function weeklyOhlc(rows) {
  const clean = (rows || []).filter(r => r && Number.isFinite(r.t) && ((Number.isFinite(r.c) && r.c > 0) || (Number.isFinite(r.p) && r.p > 0))).sort((a, b) => a.t - b.t);
  if (!clean.length) return [];
  const wk = t => Math.floor((t / DAY + 3) / 7);
  const buckets = new Map();
  for (const r of clean) {
    const k = wk(r.t);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(r);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([, arr]) => {
    const o = posNum(arr[0].o, arr[0].c, arr[0].p);
    const c = posNum(arr.at(-1).c, arr.at(-1).p);
    let hi = Math.max(o, c), lo = Math.min(o, c);
    for (const x of arr) {
      const cx = posNum(x.c, x.p);
      const h = posNum(x.h, cx), l = posNum(x.l, cx);
      if (h != null && h > hi) hi = h;
      if (l != null && l < lo) lo = l;
    }
    return { t: arr.at(-1).t, tStart: arr[0].t, o, h: hi, l: lo, c };
  });
}

function emaSeries(vals, len) {
  if (!(len >= 1)) return new Array(vals.length).fill(null);
  const k = 2 / (len + 1);
  let ema = null;
  return vals.map(v => {
    if (v == null || !Number.isFinite(v)) return null;
    ema = ema == null ? v : v * k + ema * (1 - k);
    return ema;
  });
}

/**
 * Double Smoothed Stochastic (Walter Bressert / William Blau).
 * Two passes of Stochastic(pds) + EMA(emaLen), plus EMA(triggerLen) signal line.
 */
export function dssBressert(bars, { pds = 10, emaLen = 9, triggerLen = 5 } = {}) {
  if (!(pds >= 1 && emaLen >= 1 && triggerLen >= 1)) return [];
  const clean = (bars || []).filter(b => b && Number.isFinite(b.t) && ((Number.isFinite(b.c) && b.c > 0) || (Number.isFinite(b.p) && b.p > 0))).sort((a, b) => a.t - b.t);
  const n = clean.length;
  if (n < pds) return [];

  const stoch1 = new Array(n).fill(null);
  for (let i = pds - 1; i < n; i++) {
    let lo = Infinity, hi = -Infinity;
    for (let j = i - pds + 1; j <= i; j++) {
      const b = clean[j], cVal = posNum(b.c, b.p), hVal = posNum(b.h, cVal), lVal = posNum(b.l, cVal);
      if (hVal > hi) hi = hVal;
      if (lVal < lo) lo = lVal;
    }
    const curC = posNum(clean[i].c, clean[i].p);
    stoch1[i] = hi > lo ? clamp(((curC - lo) / (hi - lo)) * 100, 0, 100) : 50;
  }

  const ema1 = emaSeries(stoch1, emaLen);
  const stoch2 = new Array(n).fill(null);
  for (let i = pds - 1; i < n; i++) {
    let lo = Infinity, hi = -Infinity, ok = true;
    for (let j = i - pds + 1; j <= i; j++) {
      const v = ema1[j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      if (v > hi) hi = v;
      if (v < lo) lo = v;
    }
    if (!ok) continue;
    stoch2[i] = hi > lo ? clamp(((ema1[i] - lo) / (hi - lo)) * 100, 0, 100) : 50;
  }

  const dss = emaSeries(stoch2, emaLen);
  const trigger = emaSeries(dss, triggerLen);
  const out = [];
  let prevDss = null;
  for (let i = 0; i < n; i++) {
    const d = dss[i];
    if (d == null || !Number.isFinite(d)) continue;
    out.push({
      t: clean[i].t,
      tStart: clean[i].tStart ?? clean[i].t,
      c: posNum(clean[i].c, clean[i].p),
      dss: d,
      trigger: trigger[i],
      rising: prevDss != null ? d >= prevDss : true,
      zone: d >= 80 ? 'overbought' : d <= 20 ? 'oversold' : 'neutral',
    });
    prevDss = d;
  }
  return out;
}

function smaArray(vals, period) {
  const out = new Array(vals.length).fill(null);
  let sum = 0, start = 0;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (v == null || !Number.isFinite(v)) { sum = 0; start = i + 1; continue; }
    sum += v;
    if (i - start + 1 > period) { sum -= vals[start]; start++; }
    if (i - start + 1 === period) out[i] = sum / period;
  }
  return out;
}

function wilderRsiArray(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (!(period >= 1) || closes.length <= period) return out;
  for (let i = 0; i <= period; i++) if (!Number.isFinite(closes[i])) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) g += d; else l -= d;
  }
  g /= period; l /= period;
  const val = () => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
  out[period] = val();
  for (let i = period + 1; i < closes.length; i++) {
    if (!Number.isFinite(closes[i]) || !Number.isFinite(closes[i - 1])) continue;
    const d = closes[i] - closes[i - 1];
    g = (g * (period - 1) + Math.max(0, d)) / period;
    l = (l * (period - 1) + Math.max(0, -d)) / period;
    out[i] = val();
  }
  return out;
}

/** Bollinger Bands (mid SMA, upper/lower ±mult*σ, bandwidth %, %B). */
export function bollingerBands(closes, period = 20, mult = 2) {
  if (!Array.isArray(closes) || !(period >= 1)) return [];
  const n = closes.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    if (i < period - 1) { out[i] = { mid: null, upper: null, lower: null, bwPct: null, pctB: null }; continue; }
    let sum = 0, valid = true;
    for (let j = i - period + 1; j <= i; j++) {
      if (!(closes[j] > 0 && Number.isFinite(closes[j]))) { valid = false; break; }
      sum += closes[j];
    }
    if (!valid) { out[i] = { mid: null, upper: null, lower: null, bwPct: null, pctB: null }; continue; }
    const mid = sum / period;
    let varSum = 0;
    for (let j = i - period + 1; j <= i; j++) varSum += (closes[j] - mid) ** 2;
    const sd = Math.sqrt(varSum / period);
    const upper = mid + mult * sd;
    const lower = mid - mult * sd;
    const bwPct = mid > 0 ? ((upper - lower) / mid) * 100 : null;
    const pctB = upper > lower ? (closes[i] - lower) / (upper - lower) : 0.5;
    out[i] = { mid, upper, lower, bwPct, pctB };
  }
  return out;
}

/** Detect confirmed Regular and Hidden Bullish/Bearish divergences between price and an oscillator. */
export function detectDivergences(bars, oscVals, { left = 2, right = 2, minSpan = 4, maxSpan = 52, minOscDiff = 2.0, minPriceDiffPct = 1.5 } = {}) {
  const n = Math.min(bars?.length || 0, oscVals?.length || 0);
  if (n < left + right + minSpan + 1) return [];
  const lowPivs = [], highPivs = [];
  for (let i = left; i < n - right; i++) {
    const v = oscVals[i];
    if (v == null || !Number.isFinite(v)) continue;
    let isLo = true, isHi = true, strictLo = false, strictHi = false;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      const o = oscVals[j];
      if (o == null || !Number.isFinite(o)) { isLo = false; isHi = false; break; }
      if (o < v) isLo = false; else if (o > v) strictLo = true;
      if (o > v) isHi = false; else if (o < v) strictHi = true;
    }
    if (isLo && strictLo && (!lowPivs.length || i - lowPivs.at(-1) > 1 || oscVals[lowPivs.at(-1)] !== v)) lowPivs.push(i);
    if (isHi && strictHi && (!highPivs.length || i - highPivs.at(-1) > 1 || oscVals[highPivs.at(-1)] !== v)) highPivs.push(i);
  }

  const out = [];
  const checkPair = (i1, i2, isLow) => {
    const span = i2 - i1;
    if (span < minSpan || span > maxSpan) return null;
    const o1 = oscVals[i1], o2 = oscVals[i2];
    if (Math.abs(o2 - o1) < minOscDiff) return null;
    const p1 = isLow ? (bars[i1].l ?? bars[i1].c) : (bars[i1].h ?? bars[i1].c);
    const p2 = isLow ? (bars[i2].l ?? bars[i2].c) : (bars[i2].h ?? bars[i2].c);
    if (!(p1 > 0 && p2 > 0)) return null;
    if ((Math.abs(p2 - p1) / p1) * 100 < minPriceDiffPct) return null;
    if (isLow) {
      if (p2 < p1 && o2 > o1) return { type: 'reg_bull', label: 'Bull Div', shortLabel: 'Bull', bullish: true, hidden: false, i1, i2, t1: bars[i1].t, t2: bars[i2].t, p1, p2, o1, o2 };
      if (p2 > p1 && o2 < o1) return { type: 'hid_bull', label: 'Hidden Bull', shortLabel: 'H.Bull', bullish: true, hidden: true, i1, i2, t1: bars[i1].t, t2: bars[i2].t, p1, p2, o1, o2 };
    } else {
      if (p2 > p1 && o2 < o1) return { type: 'reg_bear', label: 'Bear Div', shortLabel: 'Bear', bullish: false, hidden: false, i1, i2, t1: bars[i1].t, t2: bars[i2].t, p1, p2, o1, o2 };
      if (p2 < p1 && o2 > o1) return { type: 'hid_bear', label: 'Hidden Bear', shortLabel: 'H.Bear', bullish: false, hidden: true, i1, i2, t1: bars[i1].t, t2: bars[i2].t, p1, p2, o1, o2 };
    }
    return null;
  };

  for (let k = 1; k < lowPivs.length; k++) {
    const div = checkPair(lowPivs[k - 1], lowPivs[k], true) || (k >= 2 ? checkPair(lowPivs[k - 2], lowPivs[k], true) : null);
    if (div) out.push(div);
  }
  for (let k = 1; k < highPivs.length; k++) {
    const div = checkPair(highPivs[k - 1], highPivs[k], false) || (k >= 2 ? checkPair(highPivs[k - 2], highPivs[k], false) : null);
    if (div) out.push(div);
  }
  return out.sort((a, b) => a.t2 - b.t2);
}

/** Stitch spot + perp weekly OHLC and compute 50W/200W SMAs, Bollinger Bands, Volume MA, RSI(14), DSS Bressert, and divergences. */
export function computeWeeklyTa(spotDailyRows, perpWeeklyRows = [], { includeDivergences = true } = {}) {
  const spotW = weeklyOhlc(spotDailyRows);
  const perpW = (Array.isArray(perpWeeklyRows) ? perpWeeklyRows : [])
    .filter(w => w && Number.isFinite(w.t) && Number.isFinite(w.c) && w.c > 0)
    .map(w => ({ ...w, tStart: w.tStart ?? w.t }))
    .sort((a, b) => a.t - b.t);
  const hasPerp = perpW.length >= 10;
  const perpCut = hasPerp ? (perpW[0].tStart ?? perpW[0].t) : Infinity;
  const stitched = (hasPerp
    ? [...spotW.filter(w => w.t < perpCut).map(w => ({ ...w, v: null, qv: null, isPerp: false })), ...perpW.map(w => ({ ...w, isPerp: true }))]
    : spotW.map(w => ({ ...w, v: null, qv: null, isPerp: false })))
    .sort((a, b) => a.t - b.t);

  if (!stitched.length) return { bars: [], rsiDivs: [], dssDivs: [], hasPerp };

  const closes = stitched.map(b => b.c);
  const sma50 = smaArray(closes, 50);
  const sma200 = smaArray(closes, 200);
  const bb = bollingerBands(closes, 20, 2);
  const rsiVals = wilderRsiArray(closes, 14);
  const dssArr = dssBressert(stitched, { pds: 10, emaLen: 9, triggerLen: 5 });
  const dssMap = new Map(dssArr.map(d => [d.t, d]));
  const hasQv = stitched.some(b => b.qv > 0);
  const hasV = stitched.some(b => b.v > 0);
  const volUnit = hasQv ? 'usd' : hasV ? 'btc' : null;
  const volVals = stitched.map(b => (volUnit === 'usd' ? (b.qv > 0 ? b.qv : null) : volUnit === 'btc' ? (b.v > 0 ? b.v : null) : null));
  const volMa20 = smaArray(volVals, 20);

  const bars = stitched.map((b, i) => {
    const d = dssMap.get(b.t);
    return {
      ...b,
      sma50: sma50[i],
      sma200: sma200[i],
      bbMid: bb[i].mid,
      bbUpper: bb[i].upper,
      bbLower: bb[i].lower,
      bbBwPct: bb[i].bwPct,
      bbPctB: bb[i].pctB,
      rsi: rsiVals[i],
      dss: d ? d.dss : null,
      dssTrig: d ? d.trigger : null,
      dssRising: d ? d.rising : null,
      dssZone: d ? d.zone : null,
      volVal: volVals[i],
      volMa20: volMa20[i],
      volUnit,
    };
  });

  const rsiDivs = includeDivergences ? detectDivergences(bars, bars.map(b => b.rsi), { left: 2, right: 2, minSpan: 4, maxSpan: 52, minOscDiff: 2.0, minPriceDiffPct: 1.5 }) : [];
  const dssDivs = includeDivergences ? detectDivergences(bars, bars.map(b => b.dss), { left: 2, right: 2, minSpan: 4, maxSpan: 52, minOscDiff: 4.0, minPriceDiffPct: 1.5 }) : [];
  return { bars, rsiDivs, dssDivs, hasPerp };
}
