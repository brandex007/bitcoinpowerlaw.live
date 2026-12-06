// Bitcoin & BTC Treasury Analyzer — local server (Node 18+)
// Proxies CEBE Tracker (open + licensed feeds + MCP), SEC EDGAR (auto-pull), BTC daily history and stock history (Yahoo),
// and exposes this app's own read-only MCP endpoint at POST /mcp.
// Import without side effects (tests); `node server.js` starts listening.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EdgarSync, EDGAR_COMPANIES } from './edgar.js';
import { RnsSync, RNS_COMPANIES } from './rns.js';
import { DocSync, DOC_COMPANIES } from './docs.js';
import { powerLawFit, cebe, netFiatClaims, at as atT, costBasisSeries } from './public/calc.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
loadEnv(path.join(ROOT, '.env'));
export const TICKERS = ['MSTR', 'ASST', 'SWC', '3350', 'ALCPB'];
// this app's ticker → CEBE Tracker's (Smarter Web and Metaplanet are listed there under their US OTC symbols)
export const CEBE_ALIAS = { SWC: 'TSWCF', 3350: 'MTPLF' };
// earlier ticker names still accepted by the API and MCP tools
const LEGACY_TICKERS = { MTPLF: '3350' };
const cebeTicker = t => CEBE_ALIAS[t] || t;
const ROUTE_ALIASES = ['bitcoin', 'treasury', 'strategy', 'microstrategy', 'strive', 'tswcf', 'smarterweb', 'metaplanet', 'mtplf', 'capitalb', 'cptlf'];
const appTicker = t => Object.keys(CEBE_ALIAS).find(k => CEBE_ALIAS[k] === t) || t;
const rawPort = process.env.PORT || '5173';
const parsedPort = Number(rawPort);
const PORT = Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 5173;
const CEBE_KEY = () => (process.env.CEBE_API_KEY || '').trim();
const CEBE = () => process.env.CEBE_BASE || 'https://cebetracker.io/api/v1';
const CACHE_DIR = process.env.BTA_CACHE_DIR || path.join(ROOT, '.cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) BtcTreasuryAnalyzer/1.0';
// SEC asks automated tools to identify themselves: set SEC_USER_AGENT="Your Name you@example.com" in .env
const SEC_UA = (process.env.SEC_USER_AGENT || 'BtcTreasuryAnalyzer research-tool contact@example.com').trim();
export const edgar = new EdgarSync({ cacheDir: CACHE_DIR, userAgent: SEC_UA, log: m => console.log('  ' + m) });
const EDGAR_REFRESH_MS = 30 * 60e3;
export const rns = new RnsSync({ cacheDir: CACHE_DIR, log: m => console.log('  ' + m) });
export const docs = new DocSync({ cacheDir: CACHE_DIR, log: m => console.log('  ' + m) });

async function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fsp.writeFile(tmp, content);
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    throw err;
  }
}

const FALLBACK_SPLITS = {
  MSTR: [{ t: Date.UTC(2024, 7, 8), ratio: 10, label: '10:1' }],
  ASST: [{ t: Date.UTC(2026, 1, 3), ratio: 0.05, label: '1:20' }],
};
const lastKnownSplits = {};
let edgarLoopPromise = null, lastManualRefresh = 0;
export function edgarLoop() {
  if (edgarLoopPromise) return edgarLoopPromise;
  edgarLoopPromise = (async () => {
    let priceAt = null;
    try { const b = (await btc()).rows.map(([t, p]) => ({ t, p })); priceAt = t => atT(b, t)?.p ?? null; } catch { /* acquisitions stay unpriced */ }
    for (const t of Object.keys(EDGAR_COMPANIES)) {
      const t0 = Date.now();
      try {
        const s = await stock(t).catch(() => null);
        if (s?.splits) lastKnownSplits[t] = s.splits;
        const splits = s?.splits ?? lastKnownSplits[t] ?? FALLBACK_SPLITS[t] ?? [];
        await edgar.sync(t, splits, priceAt);
        const d = edgar.get(t), pr = edgar.progress(t);
        console.log(`  EDGAR ${t}: ${pr?.error ? 'error ' + pr.error : `${d?.coverage.filings} filings · ${d?.rows.length} snapshots · ${d?.coverage.purchases} purchases`} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      } catch (e) { console.log(`  EDGAR ${t}: ${e.message}`); }
    }
    // UK RNS (Smarter Web): sterling figures need GBP/USD; the CEBE snapshot's cash anchors the latest balance
    for (const t of Object.keys(RNS_COMPANIES)) {
      const t0 = Date.now();
      try {
        await rns.sync(t, await rnsInputs(t, priceAt));
        const d = rns.get(t), pr = rns.progress(t);
        console.log(`  RNS ${t}: ${pr?.error ? 'error ' + pr.error : `${d?.coverage.filings} announcements · ${d?.rows.length} snapshots · ${d?.coverage.purchases} purchases`} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      } catch (e) { console.log(`  RNS ${t}: ${e.message}`); }
    }
    for (const t of Object.keys(DOC_COMPANIES).filter(x => TICKERS.includes(x))) {
      const t0 = Date.now();
      try {
        await docs.sync(t, await docInputs(t, priceAt));
        const d = docs.get(t), pr = docs.progress(t);
        console.log(`  PDF ${t}: ${pr?.error ? 'error ' + pr.error : `${d?.coverage.filings} documents · ${d?.rows.length} snapshots · ${d?.coverage.purchases} purchases`} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      } catch (e) { console.log(`  PDF ${t}: ${e.message}`); }
    }
  })().finally(() => { edgarLoopPromise = null; });
  return edgarLoopPromise;
}
// Every CEBE Tracker snapshot seen is kept (by as_of date), so values only CEBE supplies — cash, Capital B's fiat debt,
// Metaplanet's latest share count — stay on their own dates instead of moving whenever CEBE publishes a newer snapshot.
const SNAP_FILE = path.join(CACHE_DIR, 'cebe_snapshot_history.json');
let snapHist = null, snapHistPromise = null, snapWrite = Promise.resolve();
export async function cebeSnapshots(t) {
  if (!snapHist) {
    snapHistPromise ??= fsp.readFile(SNAP_FILE, 'utf8').then(JSON.parse).catch(() => ({})).then(v => { snapHist = v && typeof v === 'object' ? v : {}; return snapHist; });
    await snapHistPromise;
  }
  const c = (await companies().catch(() => null))?.companies?.find(x => x.ticker === cebeTicker(t));
  const list = (snapHist[t] ||= []);
  if (c?.as_of) {
    const rec = { as_of: c.as_of, cash_usd: c.cash_usd ?? null, debt_usd: c.debt_usd ?? null, preferred_usd: c.preferred_usd ?? null, basic_shares: c.basic_shares ?? null, btc_holdings: c.btc_holdings ?? null };
    const i = list.findIndex(x => x.as_of === c.as_of);
    if (i < 0 || JSON.stringify(list[i]) !== JSON.stringify(rec)) {
      if (i < 0) list.push(rec); else list[i] = rec;
      list.sort((a, b) => a.as_of.localeCompare(b.as_of));
      const payload = JSON.stringify(snapHist);
      snapWrite = snapWrite.then(() => writeFileAtomic(SNAP_FILE, payload)).catch(() => {});
      await snapWrite;
    }
  }
  return list;
}
// Yahoo's daily FX rows are stamped 00:00 UTC (23:00 the day before in summer): +12h picks that same day's rate, never the next day's
const fxLookup = fx => (x => atT(fx, x + 432e5)?.p ?? fx[0]?.p ?? null);
// PDF disclosures (Capital B, Metaplanet): any currency → USD; CEBE's snapshots anchor cash (and, where the parser
// has no per-instrument fiat debt or a later share count, those)
async function docInputs(t, priceAt) {
  const cfg = DOC_COMPANIES[t];
  const fx = await fxSeries(FX_FOR[cfg.ccy]).catch(() => null);
  const at = fx ? fxLookup(fx) : () => null;
  const fxAt = (ccy, x) => (ccy === 'USD' ? 1 : ccy === cfg.ccy ? at(x) : null);
  if (!priceAt) { try { const b = (await btc()).rows.map(([x, p]) => ({ t: x, p })); priceAt = x => atT(b, x)?.p ?? null; } catch { priceAt = () => null; } }
  const anchors = (await cebeSnapshots(t)).map(c => ({ t: Date.parse(c.as_of + 'T00:00:00Z'), cashUsd: c.cash_usd != null ? +c.cash_usd : null,
    debtUsd: cfg.cebeDebtAnchor && c.debt_usd != null ? +c.debt_usd : null, shares: cfg.cebeSharesAnchor && c.basic_shares ? +c.basic_shares : null }));
  return { fxAt, priceAt, anchors };
}
async function rnsInputs(t, priceAt) {
  const fx = await fxSeries('GBPUSD=X').catch(() => null);
  const fxAt = fx ? fxLookup(fx) : () => null;
  if (!priceAt) { try { const b = (await btc()).rows.map(([x, p]) => ({ t: x, p })); priceAt = x => atT(b, x)?.p ?? null; } catch { priceAt = () => null; } }
  const anchors = (await cebeSnapshots(t)).filter(c => c.cash_usd != null).map(c => ({ t: Date.parse(c.as_of + 'T00:00:00Z'), cashUsd: +c.cash_usd }));
  return { fxAt, priceAt, anchors };
}

// Yahoo symbols; a list stitches venues in time order (Smarter Web: Frankfurt EUR until its LSE Main Market listing on 3 Feb 2026)
const YAHOO = { MSTR: 'MSTR', ASST: 'ASST', SWC: [{ symbol: '3M8.F', until: Date.UTC(2026, 1, 3) }, { symbol: 'SWC.L' }], ALCPB: 'ALCPB.PA', 3350: '3350.T' };

function loadEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim() || /^\s*#/.test(line)) continue;
      const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
      if (m && !(m[1] in process.env)) {
        let raw = m[2].trim();
        if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
          raw = raw.slice(1, -1);
        } else {
          raw = raw.replace(/\s+#.*$/, '').trim();
        }
        process.env[m[1]] = raw;
      }
    }
  } catch { /* no .env — fine */ }
}

// ---------- tiny cache (memory + disk) ----------
const mem = new Map();
const cacheMeta = new Map();
const inflight = new Map();
export function clearMemoryCache() { mem.clear(); cacheMeta.clear(); }
async function cached(key, ttlMs, fn) {
  const hit = mem.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  if (inflight.has(key)) return inflight.get(key);
  const run = (async () => {
    const file = path.join(CACHE_DIR, key.replace(/[^a-z0-9._-]/gi, '_') + '.json');
    try {
      const st = await fsp.stat(file);
      if (Date.now() - st.mtimeMs < ttlMs) {
        const v = JSON.parse(await fsp.readFile(file, 'utf8'));
        mem.set(key, { t: st.mtimeMs, v });
        cacheMeta.set(key, { updatedAt: st.mtimeMs, ttlMs, stale: false, error: null, source: v?.source || null });
        return v;
      }
    } catch { /* miss */ }
    try {
      const v = await fn();
      const now = Date.now();
      mem.set(key, { t: now, v });
      cacheMeta.set(key, { updatedAt: now, ttlMs, stale: false, error: null, source: v?.source || null });
      await writeFileAtomic(file, JSON.stringify(v)).catch(() => {});
      return v;
    } catch (err) {
      const prev = cacheMeta.get(key);
      try {
        const v = JSON.parse(await fsp.readFile(file, 'utf8'));
        if (v && typeof v === 'object' && !Array.isArray(v)) v.__stale = true;
        mem.set(key, { t: Date.now() - ttlMs + Math.min(ttlMs, 60e3), v });
        cacheMeta.set(key, { updatedAt: prev?.updatedAt ?? null, ttlMs, stale: true, error: String(err.message || err), source: v?.source || null });
        return v;
      } catch {
        if (hit?.v !== undefined) {
          mem.set(key, { t: Date.now() - ttlMs + Math.min(ttlMs, 60e3), v: hit.v });
          cacheMeta.set(key, { updatedAt: hit.t, ttlMs, stale: true, error: String(err.message || err), source: hit.v?.source || null });
          return hit.v;
        }
        cacheMeta.set(key, { updatedAt: prev?.updatedAt ?? null, ttlMs, stale: true, error: String(err.message || err), source: prev?.source || null });
        throw err;
      }
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}
async function getJSON(url, headers = {}, timeoutMs = 20000) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) { r.body?.cancel?.().catch(() => {}); const e = new Error(`${r.status} ${r.statusText || ''} for ${url}`.trim()); e.status = r.status; throw e; }
  return r.json();
}

// ---------- CEBE ----------
export const companies = () => cached('cebe_companies', 5 * 60e3, () => getJSON(`${CEBE()}/companies.json`));
async function licensed(feed, ticker) {
  if (!CEBE_KEY()) return { ok: false, reason: 'no_key' };
  try {
    const v = await cached(`cebe_${feed}_${ticker}`, 15 * 60e3, () => getJSON(`${CEBE()}/${feed}.json?ticker=${encodeURIComponent(ticker)}`, { 'x-cebe-key': CEBE_KEY() }));
    return { ok: true, data: v };
  } catch (e) { return { ok: false, reason: e.status === 401 ? 'unauthorized' : e.status === 404 ? 'not_found' : String(e.message) }; }
}
let rpcId = 1;
async function cebeMcp(method, params) {
  const r = await fetch(`${CEBE()}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) { r.body?.cancel?.().catch(() => {}); const e = new Error(`CEBE MCP ${r.status} ${r.statusText || ''}`.trim()); e.status = r.status; throw e; }
  const text = await r.text();
  let body = text.trim().startsWith('{') ? text : null;
  if (!body) {
    const dataLines = text.match(/^data:\s*(.*)$/gm) || [];
    for (let i = dataLines.length - 1; i >= 0; i--) {
      const payload = dataLines[i].replace(/^data:\s*/, '').trim();
      if (payload.startsWith('{')) { body = payload; break; }
    }
  }
  if (!body) throw new Error('Empty MCP response');
  const j = JSON.parse(body);
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
export async function mcpCompany(ticker) {
  return cached(`cebe_mcp_${ticker}`, 5 * 60e3, async () => {
    const res = await cebeMcp('tools/call', { name: 'get_company', arguments: { ticker } });
    if (res.structuredContent) return res.structuredContent;
    const t = res.content?.find(c => c.type === 'text')?.text;
    return t ? JSON.parse(t) : res;
  });
}
let curated = null;
async function curatedFor(ticker) {
  curated ??= JSON.parse(await fsp.readFile(path.join(ROOT, 'data', 'curated.json'), 'utf8'));
  return curated.companies.find(c => c.ticker === ticker) || null;
}

/** Source priority: CEBE licensed feeds > SEC EDGAR auto-pull > curated fallback > the open feed's single snapshot. */
export function mergeSources({ company, lic = {}, ed = null, cur = null }) {
  const out = { history: null, deals: null, instruments: lic.instruments ?? null, costBasis: [], sources: { history: null, deals: null, instruments: lic.instruments ? 'licensed' : null } };
  if (lic.history?.length) { out.history = lic.history; out.sources.history = 'licensed'; }
  else if (ed?.rows?.length) { out.history = ed.rows; out.sources.history = ed.source || 'edgar'; }
  else if (cur?.rows?.length) { out.history = cur.rows; out.sources.history = 'curated'; }
  else if (company?.btc_holdings) {
    const c = company;
    out.history = [{ snapshot_date: c.as_of, btc_holdings: c.btc_holdings, debt_usd: c.debt_usd, preferred_usd: c.preferred_usd, cash_usd: c.cash_usd,
      strc_holdings_usd: c.strc_holdings_usd, btc_claim_static: c.btc_claim_static, shares_outstanding: c.basic_shares, net_claims_usd: c.net_claims_usd,
      claims_basis: c.claims_basis, btc_price: c.btc_price, cebe_sats: c.cebe_sats, senior_claims_pct: c.senior_claims_pct }];
    out.sources.history = 'snapshot';
  } else out.history = [];
  if (lic.deals?.length) { out.deals = lic.deals; out.sources.deals = 'licensed'; }
  else if (ed?.deals?.length) { out.deals = ed.deals; out.sources.deals = ed.source || 'edgar'; }
  else if (cur?.deals?.length) { out.deals = cur.deals; out.sources.deals = 'curated'; }
  else out.deals = [];
  const fromFilings = out.sources.history === (ed?.source || 'edgar');
  if (fromFilings && ed?.costBasis?.length) out.costBasis = ed.costBasis;
  out.instrumentsTimeline = ed?.instruments || [];
  return out;
}

export function reconcileTreasury(ed, company) {
  const row = ed?.rows?.at(-1);
  if (!row || !company) return null;
  const USD_FLOOR = 5e6;
  const rowCebe = cebe(row, company.btc_price)?.cebeSats ?? null;
  const specs = [
    ['btc_holdings', +row.btc_holdings, +company.btc_holdings, 0],
    ['shares_outstanding', +(row.shares_outstanding ?? row.basic_shares), +company.basic_shares, 0],
    ['debt_usd', +row.debt_usd, +company.debt_usd, USD_FLOOR],
    ['preferred_usd', +row.preferred_usd, +company.preferred_usd, USD_FLOOR],
    ['cash_usd', +row.cash_usd, +company.cash_usd, USD_FLOOR],
    ['cebe_sats', rowCebe, +company.cebe_sats, 0],
  ];
  const diffs = [];
  for (const [field, filing, cebeVal, floor] of specs) {
    if (!Number.isFinite(filing) || !Number.isFinite(cebeVal)) continue;
    const absDiff = Math.abs(filing - cebeVal);
    const driftPct = cebeVal !== 0 ? ((filing - cebeVal) / Math.abs(cebeVal)) * 100 : (filing === 0 ? 0 : 100);
    const flagged = Math.abs(driftPct) > 1 && (!floor || absDiff >= floor);
    diffs.push({ field, filing, cebe: cebeVal, absDiff, driftPct: +driftPct.toFixed(2), flagged });
  }
  const flagged = diffs.filter(d => d.flagged);
  return {
    ok: flagged.length === 0,
    filingDate: row.snapshot_date || null,
    cebeDate: company.as_of || null,
    maxDriftPct: flagged.length ? Math.max(...flagged.map(d => Math.abs(d.driftPct))) : 0,
    diffs,
  };
}

export async function treasury(tickerIn) {
  const t0 = String(tickerIn).toUpperCase(), t = LEGACY_TICKERS[t0] || t0;
  if (!TICKERS.includes(t)) { const e = new Error(`${t} is not covered (${TICKERS.join(', ')} only)`); e.status = 404; throw e; }
  const feed = await companies();
  const ct = cebeTicker(t);
  const raw = feed.companies.find(c => c.ticker === ct || c.former_ticker === ct);
  if (!raw) { const e = new Error(`Unknown ticker ${t}`); e.status = 404; throw e; }
  const ticker = raw.ticker; // CEBE's ticker for its feeds
  const company = { ...raw, ticker: t, cebe_ticker: ticker };
  const [hist, deals, inst, mcp, cur] = await Promise.all([
    licensed('history', ticker), licensed('deals', ticker), licensed('instruments', ticker),
    mcpCompany(ticker).catch(e => ({ error: String(e.message) })), curatedFor(ticker),
  ]);
  const pick = (r, key) => (r.ok ? r.data.companies?.[0]?.[key] ?? [] : null);
  const S = EDGAR_COMPANIES[t] ? edgar : RNS_COMPANIES[t] ? rns : DOC_COMPANIES[t] ? docs : null;
  const ed = S ? S.get(t) : null;
  const merged = mergeSources({ company, lic: { history: pick(hist, 'rows'), deals: pick(deals, 'deals'), instruments: pick(inst, 'instruments') }, ed, cur });
  company.live_fx = await liveFx(t, company, merged.instrumentsTimeline).catch(() => null);
  await primaryListingPrice(t, company).catch(() => {});
  return {
    ticker: t, company,
    feed: { as_of: feed.as_of, btc_price_live: feed.btc_price_live, btc_price_live_as_of: feed.btc_price_live_as_of, btc_price_live_source: feed.btc_price_live_source,
      license: feed.license, rules_version: feed.rules_version, methodology: feed.methodology, terms_date: feed.terms_date },
    mcp, ...merged,
    reasons: { history: hist.reason, deals: deals.reason, instruments: inst.reason },
    keyConfigured: Boolean(CEBE_KEY()),
    // filings sync status (SEC EDGAR for US issuers, UK RNS for Smarter Web) — the UI polls it while the first pull runs
    edgar: S ? { ...(S.progress(t) || { running: true, done: 0, total: 0 }), source: S === rns ? 'UK RNS' : S === docs ? DOC_COMPANIES[t].source : 'SEC EDGAR', coverage: ed?.coverage || null, userAgentSet: Boolean(process.env.SEC_USER_AGENT) } : null,
    reconciliation: reconcileTreasury(ed, company),
    curatedNote: merged.sources.history === 'curated' ? curated?.notes : null,
  };
}
// ---------- BTC daily ----------
export async function btc() {
  return cached('btc_daily_v2', 6 * 3600e3, async () => {
    const j = await getJSON('https://api.blockchain.info/charts/market-price?timespan=all&format=json&sampled=false');
    if (!Array.isArray(j?.values)) throw new Error('Unexpected blockchain.info BTC response');
    // blockchain.com stamps each value at 00:00 UTC of the day after it closes (its 17 Nov 2026 value is Coinbase's
    // 16 Nov close to within 0.02%; same-day it is off by 1.6% on average), so it is dated back one day: every row is that
    // day's close, lined up with that day's stock close and with the Coinbase closes appended below
    const byTs = new Map();
    for (const v of j.values) {
      if (Number.isFinite(v?.x) && Number.isFinite(v?.y) && v.y > 0) byTs.set(v.x * 1000 - 864e5, v.y);
    }
    try {
      const cb = await getJSON('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400');
      if (Array.isArray(cb)) {
        let last = -Infinity;
        for (const k of byTs.keys()) if (k > last) last = k;
        cb.filter(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[4]) && c[4] > 0)
          .map(c => [c[0] * 1000, c[4]])
          .filter(c => c[0] > last)
          .sort((a, b) => a[0] - b[0])
          .forEach(([t, p]) => byTs.set(t, p));
      }
    } catch { /* optional */ }
    const rows = [...byTs.entries()].sort((a, b) => a[0] - b[0]);
    if (!rows.length) throw new Error('No BTC price rows available');
    return { source: 'blockchain.com market-price (00:00 UTC values, dated to the day they close) + Coinbase daily close', rows };
  });
}

// ---------- On-chain Whale Volume ----------
const CM_BASE = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics';
const numOrNull = v => (v == null || v === '' ? null : Number.isFinite(+v) ? +v : null);
async function fetchCmSeries(metrics, startTime = '2017-01-01') {
  const out = [];
  let url = `${CM_BASE}?assets=btc&metrics=${metrics}&start_time=${startTime}&frequency=1d&page_size=10000`;
  for (let page = 0; page < 5 && url; page++) {
    const j = await getJSON(url, {}, 20000);
    if (Array.isArray(j?.data)) out.push(...j.data);
    const nxt = j?.next_page_url;
    let nextUrl = null;
    if (typeof nxt === 'string' && nxt.startsWith('https://community-api.coinmetrics.io/')) {
      try {
        const u = new URL(nxt);
        if (u.origin === 'https://community-api.coinmetrics.io' && nxt !== url) nextUrl = nxt;
      } catch { /* ignore malformed pagination url */ }
    }
    url = nextUrl;
  }
  return out;
}
export async function whales() {
  return cached('whales_daily_v3', 2 * 3600e3, async () => {
    const groups = [
      'TxTfrValAdjNtv,TxTfrValAdjUSD,TxTfrValMeanUSD,TxTfrValMedUSD,TxTfrCnt',
      'AdrBalNtv1KCnt,SplyAdrBalNtv1K',
      'CapMrktCurUSD,SplyCur',
      'FlowInExUSD,FlowOutExUSD',
    ];
    const settled = await Promise.allSettled(groups.map(m => fetchCmSeries(m, '2017-01-01')));
    const byDate = new Map();
    const put = (day, patch) => {
      const t = Date.parse(day + 'T00:00:00Z');
      if (!Number.isFinite(t)) return;
      const cur = byDate.get(day) || { t, volUsd: null, volBtc: null, meanUsd: null, medUsd: null, txCount: null, whaleSupply: null, whaleCount: null, mcapUsd: null, supplyBtc: null, exInUsd: null, exOutUsd: null };
      Object.assign(cur, patch);
      byDate.set(day, cur);
    };
    const cmRows = settled.map(s => (s.status === 'fulfilled' && Array.isArray(s.value) ? s.value : []));
    for (const d of cmRows[0]) {
      const day = String(d.time || '').slice(0, 10);
      put(day, {
        volBtc: numOrNull(d.TxTfrValAdjNtv),
        volUsd: numOrNull(d.TxTfrValAdjUSD),
        meanUsd: numOrNull(d.TxTfrValMeanUSD),
        medUsd: numOrNull(d.TxTfrValMedUSD),
        txCount: numOrNull(d.TxTfrCnt),
      });
    }
    let hasCohorts = false;
    for (const d of cmRows[1]) {
      const day = String(d.time || '').slice(0, 10);
      const whaleCount = numOrNull(d.AdrBalNtv1KCnt), whaleSupply = numOrNull(d.SplyAdrBalNtv1K);
      if (whaleCount != null || whaleSupply != null) hasCohorts = true;
      put(day, { whaleCount, whaleSupply });
    }
    for (const d of cmRows[2]) {
      const day = String(d.time || '').slice(0, 10);
      put(day, { mcapUsd: numOrNull(d.CapMrktCurUSD), supplyBtc: numOrNull(d.SplyCur) });
    }
    let hasExchangeFlows = false;
    for (const d of cmRows[3]) {
      const day = String(d.time || '').slice(0, 10);
      const exInUsd = numOrNull(d.FlowInExUSD), exOutUsd = numOrNull(d.FlowOutExUSD);
      if (exInUsd != null || exOutUsd != null) hasExchangeFlows = true;
      put(day, { exInUsd, exOutUsd });
    }
    let rows = [...byDate.values()].filter(r => r.volUsd != null || r.volBtc != null).sort((a, b) => a.t - b.t);
    if (rows.length && rows.filter(r => r.mcapUsd != null).length < rows.length / 2) {
      try {
        const mc = await getJSON('https://api.blockchain.info/charts/market-cap?timespan=all&format=json&sampled=false');
        const mcByDay = new Map();
        for (const p of mc?.values || []) {
          if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.y > 0) mcByDay.set(new Date(p.x * 1000 - 864e5).toISOString().slice(0, 10), p.y);
        }
        for (const r of rows) {
          if (r.mcapUsd == null) {
            const day = new Date(r.t).toISOString().slice(0, 10);
            if (mcByDay.has(day)) r.mcapUsd = mcByDay.get(day);
          }
        }
      } catch { /* optional market-cap backfill */ }
    }
    let source = hasCohorts
      ? 'Coin Metrics Community API (on-chain transfer volume, market cap & ≥1K BTC cohorts)'
      : 'Coin Metrics Community API (on-chain transfer volume & market cap)';
    if (!rows.length) {
      // Fallback: Blockchain.com public charts API (estimated BTC & USD volume + tx count + market cap)
      const fbSettled = await Promise.allSettled([
        getJSON('https://api.blockchain.info/charts/estimated-transaction-volume?timespan=all&format=json&sampled=false'),
        getJSON('https://api.blockchain.info/charts/estimated-transaction-volume-usd?timespan=all&format=json&sampled=false'),
        getJSON('https://api.blockchain.info/charts/n-transactions?timespan=all&format=json&sampled=false'),
        getJSON('https://api.blockchain.info/charts/market-cap?timespan=all&format=json&sampled=false'),
      ]);
      const [vBtc, vUsd, nTx, mCap] = fbSettled.map(s => (s.status === 'fulfilled' ? s.value : null));
      const tMin = Date.UTC(2017, 0, 1), fb = new Map();
      const ensure = ts => {
        const day = new Date(ts).toISOString().slice(0, 10), t = Date.parse(day + 'T00:00:00Z');
        if (!Number.isFinite(t) || t < tMin) return null;
        if (!fb.has(day)) fb.set(day, { t, volUsd: null, volBtc: null, meanUsd: null, medUsd: null, txCount: null, whaleSupply: null, whaleCount: null, mcapUsd: null, supplyBtc: null, exInUsd: null, exOutUsd: null });
        return fb.get(day);
      };
      for (const p of vBtc?.values || []) if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.y > 0) { const r = ensure(p.x * 1000 - 864e5); if (r) r.volBtc = p.y; }
      for (const p of vUsd?.values || []) if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.y > 0) { const r = ensure(p.x * 1000 - 864e5); if (r) r.volUsd = p.y; }
      for (const p of nTx?.values || []) if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.y > 0) { const r = ensure(p.x * 1000 - 864e5); if (r) r.txCount = p.y; }
      for (const p of mCap?.values || []) if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.y > 0) { const r = ensure(p.x * 1000 - 864e5); if (r) r.mcapUsd = p.y; }
      rows = [...fb.values()].filter(r => r.volUsd != null || r.volBtc != null).sort((a, b) => a.t - b.t);
      for (const r of rows) if (r.txCount > 0 && r.volUsd != null) r.meanUsd = r.volUsd / r.txCount;
      source = 'Blockchain.com on-chain transfer volume & market cap';
      hasCohorts = false; hasExchangeFlows = false;
    }
    if (!rows.length) throw new Error('No on-chain whale volume rows available');
    return { source, as_of: new Date(rows.at(-1).t).toISOString().slice(0, 10), hasCohorts, hasExchangeFlows, rows };
  });
}

// ---------- stocks ----------
async function yahoo(symbol) {
  const now = Math.floor(Date.now() / 1000);
  const qs = `period1=1262304000&period2=${now}&interval=1d&events=split`;
  let j;
  try { j = await getJSON(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${qs}`); }
  catch { j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${qs}`); }
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error(`No Yahoo chart data for ${symbol}`);
  const close = r.indicators?.quote?.[0]?.close || [];
  const byTs = new Map();
  for (let i = 0; i < (r.timestamp || []).length; i++) {
    const t = r.timestamp[i], p = close[i];
    if (Number.isFinite(t) && Number.isFinite(p) && p > 0) byTs.set(t * 1000, p);
  }
  const rows = [...byTs.entries()].sort((a, b) => a[0] - b[0]);
  const splits = Object.values(r.events?.splits || {})
    .filter(s => s && Number.isFinite(s.date) && s.numerator > 0 && s.denominator > 0)
    .map(s => ({ t: s.date * 1000, ratio: s.numerator / s.denominator, label: s.splitRatio }))
    .sort((a, b) => a.t - b.t);
  return { currency: r.meta?.currency || 'USD', rows, splits };
}
/** Daily FX close series [{t, p}] (e.g. GBPUSD=X = USD per GBP). */
export async function fxSeries(symbol) {
  const v = await cached(`fx_${symbol}`, 6 * 3600e3, async () => { const s = await yahoo(symbol); return { symbol, rows: s.rows }; });
  return v.rows.map(([t, p]) => ({ t, p }));
}
const FX_FOR = { GBP: 'GBPUSD=X', GBp: 'GBPUSD=X', GBX: 'GBPUSD=X', EUR: 'EURUSD=X', JPY: 'JPYUSD=X' };
async function usdRateFor(ccy) {
  if (!ccy || ccy === 'USD') return 1;
  const fx = await fxSeries(FX_FOR[ccy] || `${ccy}USD=X`).catch(() => null);
  const p = fx?.at(-1)?.p;
  if (!(p > 0)) return null;
  return p * (ccy === 'GBp' || ccy === 'GBX' ? 0.01 : 1);
}
/** Native closes → USD (pence-quoted London prices are divided by 100 first). */
async function toUsd(rows, currency) {
  if (!currency || currency === 'USD') return rows;
  const fx = await fxSeries(FX_FOR[currency] || `${currency}USD=X`);
  if (!fx.length) throw new Error(`No FX data for ${currency}`);
  const scale = currency === 'GBp' || currency === 'GBX' ? 0.01 : 1;
  return rows.map(([t, p]) => { const dayMid = Math.floor(t / 864e5) * 864e5 + 432e5; const r = atT(fx, dayMid)?.p ?? fx[0]?.p; return [t, p * scale * r]; }).filter(([, p]) => Number.isFinite(p));
}
export async function stock(ticker) {
  const t0 = String(ticker).toUpperCase(), t = LEGACY_TICKERS[t0] || t0;
  if (!TICKERS.includes(t)) { const e = new Error(`${t} is not covered`); e.status = 404; throw e; }
  const spec = YAHOO[t];
  if (!Array.isArray(spec)) {
    // cache keyed by the Yahoo symbol; the ticker is stamped on the way out (it may have been cached under an earlier name).
    // usdPerNative: today's exchange rate, for terms stated in the home currency (e.g. a yen conversion price)
    const out = await cached(`stock_${spec}`, 60 * 60e3, async () => {
      const s = await yahoo(spec);
      // Yahoo lists a 1:10 'split' for 3350.T on 30 Jul 2024 that never happened (Metaplanet's only split: 10-for-1, Apr 2025)
      const splits = s.splits.filter(x => !(t === '3350' && x.ratio < 1 && x.t < Date.UTC(2025, 0, 1)));
      return { ticker: t, symbol: spec, nativeCurrency: s.currency, rows: await toUsd(s.rows, s.currency), splits, source: 'Yahoo Finance daily close (split-adjusted)' };
    });
    return { ...out, ticker: t, usdPerNative: await usdRateFor(out.nativeCurrency) };
  }
  // several venues stitched in time order, each converted to USD
  const out = await cached(`stock_${t}_stitched`, 60 * 60e3, async () => {
    const parts = await Promise.all(spec.map(async v => ({ ...v, s: await yahoo(v.symbol) })));
    const rows = []; let from = -Infinity;
    for (const v of parts) {
      const usd = await toUsd(v.s.rows, v.s.currency);
      rows.push(...usd.filter(([x]) => x >= from && x < (v.until ?? Infinity)));
      from = v.until ?? from;
    }
    const last = parts.at(-1);
    return { ticker: t, symbol: parts.map(v => v.symbol).join(' → '), nativeCurrency: last.s.currency, rows, splits: last.s.splits,
      source: `Yahoo Finance daily close, ${parts.map(v => `${v.symbol} (${v.s.currency})`).join(' then ')}, converted to USD` };
  });
  return { ...out, ticker: t, usdPerNative: await usdRateFor(out.nativeCurrency) };
}

// ---------- this app's MCP endpoint ----------
export const TOOLS = [
  { name: 'power_law_now', description: 'Bitcoin power-law position today: fair value, sigma deviation, ±2σ corridor and −3σ floor from Santostasi & Perrenod (2026), Eq. 4: log10 P = −16.509 + 5.690 · log10(days since 3 Jan 2009), σ = 0.302 dex.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'treasury_summary', description: 'MSTR, ASST, SWC, 3350 (Metaplanet) or ALCPB: CEBE on snapshot and live basis (recomputed and checked against CEBE Tracker), average cost basis and power-law context.', inputSchema: { type: 'object', properties: { ticker: { type: 'string', enum: TICKERS } }, required: ['ticker'], additionalProperties: false } },
];
export async function powerLawNow() {
  const rows = (await btc()).rows.map(([t, p]) => ({ t, p }));
  const f = powerLawFit(rows, 'sp2026');
  const { t, p } = rows.at(-1);
  const fair = f.fair(t);
  return { date: new Date(t).toISOString().slice(0, 10), price: p, fair_value: fair, sigma_log10: f.sigma, deviation_sigma: f.z(t, p),
    multiple_of_fair: p / fair, band_minus2: f.band(t, -2), band_plus2: f.band(t, 2), floor_minus3: f.band(t, -3),
    model: `log10(P) = ${f.a} + ${f.b.toFixed(3)} · log10(days since 2009-01-03), σ = ${f.sigma} dex`,
    citation: 'Santostasi, G. & Perrenod, S. (2026). A mechanistic derivation of the Bitcoin price power law. Nonlinear Science 8, 100172. https://doi.org/10.1016/j.nls.2026.100172' };
}
// Share price from the primary listing. CEBE Tracker sometimes quotes a thin secondary line (Metaplanet: the US OTC
// symbol, ~4% below the Tokyo close on 13 Nov 2026); mNAV and the projector use the primary market's last close.
const PRIMARY = { 3350: { venue: 'TSE', ccy: 'JPY' } };
export async function primaryListingPrice(t, c) {
  const p = PRIMARY[t]; if (!p || c.stock_price_venue === p.venue) return;
  const s = await stock(t), last = s.rows.at(-1);
  if (!last || !(last[1] > 0) || !(s.usdPerNative > 0)) return;
  Object.assign(c, { cebe_stock_price: c.stock_price, cebe_stock_price_venue: c.stock_price_venue, stock_price: last[1], stock_price_native: last[1] / s.usdPerNative,
    stock_price_currency: p.ccy, stock_price_venue: p.venue, stock_price_as_of: new Date(last[0]).toISOString() });
}
// CEBE Tracker re-marks claims held in other currencies at today's exchange rate for its live basis; so do we.
// Per company: which share of debt / preferred / cash is in which currency (whole components, or instrument keys).
const CLAIM_CCY = {
  // Smarter Web's Coinbase facility is a US-dollar loan (quoted in sterling in its RNS), so only MORE and cash move with GBP
  SWC: { pref: { GBP: 1 }, cash: { GBP: 1 } },
  ALCPB: { debt: { EUR: 1 }, pref: { EUR: 1 }, cash: { EUR: 1 } },
  3350: { debt: { JPY: ['CB-2031', 'BITBONDS'] }, pref: { JPY: 1 }, cash: { JPY: 1 } },
  MSTR: { pref: { EUR: ['STRE'] } },
};
export async function liveFx(t, c, instruments = []) {
  const cfg = CLAIM_CCY[t]; if (!cfg || !c.as_of) return null;
  const asOf = Date.parse(c.as_of + 'T00:00:00Z'), factors = {};
  if (!Number.isFinite(asOf)) return null;
  for (const ccy of new Set(Object.values(cfg).flatMap(o => Object.keys(o)))) {
    const fx = await fxSeries(FX_FOR[ccy]); const then = fxLookup(fx)(asOf), now = fx.at(-1)?.p;
    if (!(then > 0 && now > 0)) return null;
    factors[ccy] = now / then;
  }
  const lastV = key => { const i = instruments.find(x => x.key === key); let v = 0; for (const p of i?.points || []) { if (Date.parse(p.date + 'T00:00:00Z') <= asOf) v = p.v; } return v; };
  const adj = (usd, part) => {
    if (!part || !(usd > 0)) return usd;
    let d = 0;
    for (const [ccy, share] of Object.entries(part)) d += (Array.isArray(share) ? Math.min(usd, share.reduce((s, k) => s + lastV(k), 0)) : usd * share) * (factors[ccy] - 1);
    return usd + d;
  };
  const d0 = +c.debt_usd || 0, p0 = +c.preferred_usd || 0, ca0 = +c.cash_usd || 0;
  const debt = adj(d0, cfg.debt), pref = adj(p0, cfg.pref), cash = adj(ca0, cfg.cash);
  const out = { debt_usd: debt, preferred_usd: pref, cash_usd: cash, factors, as_of: c.as_of };
  if (c.claims_basis === 'filed_net' && c.net_claims_usd != null) out.net_claims_usd = +c.net_claims_usd + (debt - d0) + (pref - p0) - (cash - ca0);
  return out;
}
export async function treasurySummary(ticker) {
  const tr = await treasury(ticker);
  const c = tr.company, feed = await companies();
  const snap = cebe(c, c.btc_price, c.stock_price), live = feed.btc_price_live ? cebe({ ...c, ...(c.live_fx || {}) }, feed.btc_price_live, c.stock_price) : null;
  const deals = tr.deals.filter(d => !d.superseded && +d.btc_amount > 0 && +d.btc_price > 0).map(d => {
    const sell = /sale|sell|dispos/i.test(`${d.deal_type} ${d.direction}`);
    const t = Date.parse((d.event_date || d.reported_date || '').slice(0, 10) + 'T00:00:00Z') || 0;
    return { t, btc: (sell ? -1 : 1) * +d.btc_amount, price: +d.btc_price };
  }).sort((a, b) => a.t - b.t);
  const buys = deals.filter(d => d.btc > 0);
  const cb = deals.length ? costBasisSeries(deals) : [];
  const cbLast = cb.at(-1);
  const btcSum = buys.reduce((s, d) => s + d.btc, 0), cost = buys.reduce((s, d) => s + d.btc * d.price, 0);
  const rep = tr.costBasis?.at(-1);
  return { ticker: tr.ticker, name: c.name, as_of: c.as_of,
    snapshot_basis: { btc_price: c.btc_price, cebe_sats: snap?.cebeSats, senior_claims_pct: snap?.scp, cebe_mnav: snap?.mnav, cebe_tracker_cebe_sats: c.cebe_sats },
    live_basis: live ? { btc_price: feed.btc_price_live, cebe_sats: live.cebeSats, senior_claims_pct: live.scp, cebe_mnav: live.mnav, cebe_tracker_cebe_sats: c.cebe_sats_live } : null,
    net_fiat_claims_usd: netFiatClaims(c), purchases_recorded: buys.length, btc_in_recorded_purchases: btcSum,
    average_cost_basis_usd: rep ? rep.cost / rep.btc : cbLast?.avg ? cbLast.avg : btcSum ? cost / btcSum : null, average_cost_basis_source: rep ? `issuer-reported aggregate cost as of ${rep.date}` : 'sum of recorded purchases',
    data_sources: tr.sources, edgar: tr.edgar?.coverage || null, attribution: 'Data via CEBE Tracker, cebetracker.io', power_law: await powerLawNow() };
}
export async function handleMcp(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.method !== 'string') {
    return { jsonrpc: '2.0', id: body && typeof body === 'object' && !Array.isArray(body) ? (body.id ?? null) : null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const { id = null, method, params } = body;
  const ok = result => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'btc-treasury-analyzer', version: '1.2.0' } });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS });
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
    try {
      const data = name === 'power_law_now' ? await powerLawNow() : name === 'treasury_summary' ? await treasurySummary(String(args.ticker || '')) : null;
      if (!data) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${name}` } };
      return ok({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data });
    } catch (e) { return ok({ isError: true, content: [{ type: 'text', text: String(e.message) }] }); }
  }
  if (method.startsWith('notifications/')) return null;
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

// ---------- BTC Perp Weekly OHLC ----------
const optPos = x => (x != null && x !== '' && Number.isFinite(+x) ? +x : null);
const stampWeek = (tStart, now = Date.now()) => {
  const rawEnd = tStart + 6 * 864e5;
  const partial = tStart + 7 * 864e5 > now;
  const t = partial ? Math.max(tStart + 1, Math.min(rawEnd, now)) : rawEnd;
  return { t, tStart, partial };
};
// Daily candles (t = the day's 00:00 UTC) → Monday–Sunday UTC weekly OHLCV; the running week is marked partial.
export function mondayWeeks(days, now = Date.now()) {
  const byWeek = new Map();
  for (const d of [...days].sort((a, b) => a.t - b.t)) {
    if (!(d.t <= now)) continue;
    const day = Math.floor(d.t / 864e5), wkStart = (day - ((day + 3) % 7)) * 864e5; // 1970-01-01 was a Thursday
    if (!byWeek.has(wkStart)) byWeek.set(wkStart, []);
    byWeek.get(wkStart).push(d);
  }
  return [...byWeek.entries()].sort((a, b) => a[0] - b[0]).map(([tStart, arr]) => {
    const v = arr.every(d => d.v == null) ? null : arr.reduce((s, d) => s + (d.v || 0), 0);
    const qv = arr.every(d => d.qv == null) ? null : arr.reduce((s, d) => s + (d.qv || 0), 0);
    return { ...stampWeek(tStart, now), o: arr[0].o, h: Math.max(...arr.map(d => d.h)), l: Math.min(...arr.map(d => d.l)), c: arr.at(-1).c, v, qv };
  });
}
// Coinbase BTC-USD daily candles back to 2015 (the API returns at most 300 a call), newest call first.
async function coinbaseDailyCandles(now = Date.now()) {
  const DAYMS = 864e5, first = Date.UTC(2015, 0, 5), seen = new Map();
  for (let end = Math.floor(now / DAYMS) * DAYMS + DAYMS, i = 0; end > first && i < 25; i++) {
    const start = Math.max(first, end - 299 * DAYMS);
    const rows = await getJSON(`https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`, {}, 15000);
    if (!Array.isArray(rows)) throw new Error('Coinbase candles: unexpected response');
    for (const k of rows) { // [time, low, high, open, close, volume]
      if (!Array.isArray(k) || ![1, 2, 3, 4].every(j => +k[j] > 0)) continue;
      const t = +k[0] * 1000, v = optPos(k[5]);
      seen.set(t, { t, o: +k[3], h: +k[2], l: +k[1], c: +k[4], v, qv: v != null ? v * (+k[2] + +k[1] + +k[4]) / 3 : null });
    }
    end = start - DAYMS;
  }
  return [...seen.values()];
}
export async function btcWeekly() {
  return cached('btc_weekly_ohlcv_v4', 3600e3, async () => {
    const now = Date.now();
    try {
      const bn = await getJSON('https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1w&limit=500', {}, 15000);
      if (Array.isArray(bn)) {
        const rows = bn
          .filter(k => Array.isArray(k) && Number.isFinite(+k[0]) && Number.isFinite(+k[1]) && +k[1] > 0 && Number.isFinite(+k[2]) && +k[2] > 0 && Number.isFinite(+k[3]) && +k[3] > 0 && Number.isFinite(+k[4]) && +k[4] > 0)
          .map(k => ({
            ...stampWeek(+k[0], now),
            o: +k[1], h: +k[2], l: +k[3], c: +k[4],
            v: optPos(k[5]),
            qv: optPos(k[7]),
          }))
          .sort((a, b) => a.t - b.t);
        if (rows.length) return { source: 'BINANCE:BTCUSDT.P (weekly OHLC)', rows };
      }
    } catch { /* fallback to Bybit */ }
    try {
      const by = await getJSON('https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=W&limit=500', {}, 15000);
      const list = by?.retCode === 0 ? by?.result?.list : null;
      if (Array.isArray(list)) {
        const rows = list
          .filter(k => Array.isArray(k) && Number.isFinite(+k[0]) && Number.isFinite(+k[1]) && +k[1] > 0 && Number.isFinite(+k[2]) && +k[2] > 0 && Number.isFinite(+k[3]) && +k[3] > 0 && Number.isFinite(+k[4]) && +k[4] > 0)
          .map(k => ({
            ...stampWeek(+k[0], now),
            o: +k[1], h: +k[2], l: +k[3], c: +k[4],
            v: optPos(k[5]),
            qv: optPos(k[6]),
          }))
          .sort((a, b) => a.t - b.t);
        if (rows.length) return { source: 'BYBIT:BTCUSDT.P (weekly OHLC)', rows };
      }
    } catch { /* fallback to Kraken */ }
    // Spot fallbacks are built from daily candles and grouped into Monday–Sunday UTC weeks, the same weeks as the
    // perpetual feeds above and as TradingView. (Kraken's own weekly candles run Thursday to Wednesday, so the newest
    // one never matched the current calendar week.)
    try {
      const days = await coinbaseDailyCandles(now);
      const rows = mondayWeeks(days, now);
      if (rows.length >= 10) return { source: 'COINBASE:BTCUSD (weekly OHLCV from daily)', rows };
    } catch { /* fallback to Kraken */ }
    try {
      const kr = await getJSON('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440', {}, 15000);
      const pairKey = kr?.result && !(kr.error?.length) && Object.keys(kr.result).find(k => k !== 'last' && Array.isArray(kr.result[k]));
      if (pairKey) {
        const days = kr.result[pairKey]
          .filter(k => Array.isArray(k) && [1, 2, 3, 4].every(i => Number.isFinite(+k[i]) && +k[i] > 0))
          .map(k => {
            const v = optPos(k[6]);
            const avgP = Number.isFinite(+k[5]) && +k[5] > 0 ? +k[5] : +k[4];
            return { t: +k[0] * 1000, o: +k[1], h: +k[2], l: +k[3], c: +k[4], v, qv: v != null ? avgP * v : null };
          });
        const rows = mondayWeeks(days, now);
        if (rows.length) return { source: 'KRAKEN:BTCUSD (weekly OHLCV from daily)', rows };
      }
    } catch { /* fallback to Blockchain.com */ }
    const [btcData, volData] = await Promise.all([
      btc(),
      getJSON('https://api.blockchain.info/charts/trade-volume?timespan=all&format=json&sampled=false', {}, 15000).catch(() => null),
    ]);
    const wk = t => Math.floor((t / 864e5 + 3) / 7);
    const volByDay = new Map();
    for (const p of volData?.values || []) {
      if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.y > 0) volByDay.set(Math.floor((p.x * 1000 - 864e5) / 864e5), p.y);
    }
    const volByWk = new Map();
    for (const [d, y] of volByDay) {
      const k = Math.floor((d + 3) / 7);
      volByWk.set(k, (volByWk.get(k) || 0) + y);
    }
    const buckets = new Map();
    for (const [t, p] of (btcData?.rows || []).slice().sort((a, b) => a[0] - b[0])) {
      if (!(Number.isFinite(t) && Number.isFinite(p) && p > 0)) continue;
      const k = wk(t);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push([t, p]);
    }
    const rows = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([k, arr]) => {
      let hi = -Infinity, lo = Infinity;
      for (const [, p] of arr) { if (p > hi) hi = p; if (p < lo) lo = p; }
      const c = arr.at(-1)[1], qv = volByWk.get(k) ?? null;
      return {
        t: arr.at(-1)[0], tStart: arr[0][0], o: arr[0][1], h: hi, l: lo, c,
        v: c > 0 && qv > 0 ? qv / c : null, qv,
      };
    });
    if (!rows.length) throw new Error('No weekly OHLCV available');
    return { source: 'Blockchain.com weekly OHLC + exchange volume', rows };
  }).catch(() => ({ source: null, rows: [] }));
}

// ---------- http ----------
const PUBLIC_DIR = path.resolve(ROOT, 'public');
const SHARE_DIR = path.join(CACHE_DIR, 'shares');
const MAX_MCP_BYTES = 1024 * 1024;
const MAX_SHARE_BODY_BYTES = 1536 * 1024;
const MAX_SHARE_PNG_BYTES = 1024 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SHARE_SECTIONS = {
  'row-pl': { page: 'bitcoin', title: 'Bitcoin Power Law Corridor', desc: 'Bitcoin daily price history plotted against its long-run power-law fair value and ±2σ volatility corridor.' },
  'row-ta': { page: 'bitcoin', title: 'Bitcoin Technical Analysis', desc: 'Weekly BTC candles with 50W & 200W SMAs, Bollinger Bands, Volume, RSI(14), and DSS Bressert.' },
  'row-cycle': { page: 'bitcoin', title: '4-Year Cycle Seasonality', desc: 'Current-year BTC path benchmarked against historical 4-year halving cycle cohorts with ±1σ / ±2σ bands.' },
  'row-whales': { page: 'bitcoin', title: 'Bitcoin Whale Activity', desc: 'Market-cap-normalized on-chain transfer volume (% MCap), rolling intensity, and ≥1K BTC whale holdings.' },
  'projector': { page: 'treasury', title: 'Treasury Price & CEBE Projection', desc: 'Scenario modeling for CEBE per share, Senior Claims amplification, and implied equity price.' },
  'row-cebe': { page: 'treasury', title: 'CEBE Per Share & Return Attribution', desc: 'Common Equity Bitcoin Exposure (sats/share) vs. gross BTC/share and return attribution.' },
  'row-stock': { page: 'treasury', title: 'Common Stock & Market Cap vs. CEBE NAV', desc: 'Equity share price and market cap compared against Bitcoin holdings and senior claims.' },
  'row-obl': { page: 'treasury', title: 'Senior Claims & Capital Structure', desc: 'Historical evolution of debt, preferred equity, cash, and net senior claims across filings.' },
};
const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
async function readJsonBody(req, maxBytes) {
  const chunks = []; let total = 0;
  for await (const ch of req) {
    const buf = Buffer.isBuffer(ch) ? ch : Buffer.from(ch);
    total += buf.length;
    if (total > maxBytes) { const e = new Error('Payload too large'); e.status = 413; throw e; }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function pruneShares(maxKeep = 200) {
  try {
    const entries = (await fsp.readdir(SHARE_DIR)).filter(f => f.endsWith('.png'));
    if (entries.length <= maxKeep) return;
    const stats = await Promise.all(entries.map(async f => ({ f, m: (await fsp.stat(path.join(SHARE_DIR, f))).mtimeMs })));
    stats.sort((a, b) => a.m - b.m);
    for (const { f } of stats.slice(0, stats.length - maxKeep)) {
      const id = f.slice(0, -4);
      await fsp.unlink(path.join(SHARE_DIR, f)).catch(() => {});
      await fsp.unlink(path.join(SHARE_DIR, id + '.json')).catch(() => {});
    }
  } catch { /* best-effort */ }
}
const ALLOWED_MNAV_MODES = new Set(['expand', 'live', 'nav', 'custom']);
const ALLOWED_CLAIMS_MODES = new Set(['policy', 'proportional', 'pct']);
function sanitizeShareParams(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (Number.isFinite(+raw.btc) && +raw.btc >= 1000 && +raw.btc <= 1e8) out.btc = String(Math.round(+raw.btc));
  if (ALLOWED_MNAV_MODES.has(raw.mnavMode)) out.mnavMode = raw.mnavMode;
  if (Number.isFinite(+raw.mnav) && +raw.mnav >= 0.05 && +raw.mnav <= 100) out.mnav = String(+Number(+raw.mnav).toFixed(2));
  if (Number.isFinite(+raw.mnavCap) && +raw.mnavCap >= 0.1 && +raw.mnavCap <= 100) out.mnavCap = String(+Number(+raw.mnavCap).toFixed(2));
  if (Number.isFinite(+raw.mnavCapAt) && +raw.mnavCapAt >= 1000 && +raw.mnavCapAt <= 1e8) out.mnavCapAt = String(Math.round(+raw.mnavCapAt));
  if (ALLOWED_CLAIMS_MODES.has(raw.claimsMode)) out.claimsMode = raw.claimsMode;
  return out;
}
async function createShare(body) {
  const section = String(body?.section || '');
  const meta = SHARE_SECTIONS[section];
  if (!meta) { const e = new Error('Invalid section'); e.status = 400; throw e; }
  const b64 = String(body?.png || '').replace(/^data:image\/png;base64,/i, '').trim();
  if (!b64) { const e = new Error('Missing PNG data'); e.status = 400; throw e; }
  const png = Buffer.from(b64, 'base64');
  if (png.length < 16 || png.length > MAX_SHARE_PNG_BYTES || !png.subarray(0, 8).equals(PNG_SIG)) {
    const e = new Error('Invalid PNG image'); e.status = 400; throw e;
  }
  const rawTicker = String(body?.ticker || '').toUpperCase();
  const normTicker = LEGACY_TICKERS[rawTicker] || rawTicker;
  const page = body?.page === 'treasury' ? 'treasury' : meta.page;
  const ticker = page === 'treasury' && TICKERS.includes(normTicker) ? normTicker : null;
  const title = String(body?.title || meta.title).replace(/[\r\n]+/g, ' ').trim().slice(0, 140) || meta.title;
  const description = String(body?.description || meta.desc).replace(/[\r\n]+/g, ' ').trim().slice(0, 260) || meta.desc;
  const params = sanitizeShareParams(body?.params);
  const id = crypto.createHash('sha256').update(png).update('|').update(section).update('|').update(ticker || '').update('|').update(title).update('|').update(JSON.stringify(params)).digest('hex').slice(0, 12);
  await fsp.mkdir(SHARE_DIR, { recursive: true });
  await writeFileAtomic(path.join(SHARE_DIR, `${id}.png`), png);
  await writeFileAtomic(path.join(SHARE_DIR, `${id}.json`), JSON.stringify({ id, section, page, ticker, title, description, params, createdAt: Date.now() }));
  pruneShares().catch(() => {});
  const basePath = ticker ? `/${ticker.toLowerCase()}` : '/';
  const qs = new URLSearchParams({ share: id, section, ...params }).toString();
  return { id, section, page, ticker, params, path: `${basePath}?${qs}#${section}`, imageUrl: `/share/${id}.png` };
}
async function injectOgMeta(htmlBuf, req, url, pDec) {
  const shareId = url.searchParams.get('share');
  const secParam = url.searchParams.get('section');
  const validId = shareId && /^[a-f0-9]{12}$/.test(shareId) ? shareId : null;
  let shareMeta = null;
  let hasImg = false;
  if (validId) {
    try { shareMeta = JSON.parse(await fsp.readFile(path.join(SHARE_DIR, `${validId}.json`), 'utf8')); } catch { /* ignore */ }
    try { await fsp.access(path.join(SHARE_DIR, `${validId}.png`)); hasImg = true; } catch { /* ignore */ }
  }
  const section = (secParam && SHARE_SECTIONS[secParam]) ? secParam : (shareMeta?.section && SHARE_SECTIONS[shareMeta.section] ? shareMeta.section : null);
  const seg = pDec.replace(/^\/+|\/+$/g, '').toUpperCase();
  const routeTicker = TICKERS.includes(LEGACY_TICKERS[seg] || seg) ? (LEGACY_TICKERS[seg] || seg) : shareMeta?.ticker || null;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.headers.host ? 'http' : 'https');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'bitcoinpowerlaw.live').split(',')[0].trim();
  const origin = /^[a-z0-9.-]+(?::\d+)?$/i.test(host) ? `${proto === 'https' ? 'https' : 'http'}://${host}` : 'https://bitcoinpowerlaw.live';
  if (!validId && !section && !routeTicker) {
    // any other query (e.g. ?v=2 to get a fresh link preview): og:url must name this exact URL, or X and others treat it as
    // the bare page and reuse that page's cached card
    if (!url.search) return htmlBuf;
    return Buffer.from(htmlBuf.toString('utf8').replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, `$1${escHtml(`${origin}${url.pathname}${url.search}`)}$2`), 'utf8');
  }
  const baseMeta = section ? SHARE_SECTIONS[section] : null;
  const prefix = routeTicker ? `${routeTicker} · ` : '';
  const ogTitle = shareMeta?.title || (baseMeta ? `${prefix}${baseMeta.title} · Bitcoin & BTC Treasury Analyzer` : `${routeTicker} · Bitcoin & BTC Treasury Analyzer`);
  const ogDesc = shareMeta?.description || baseMeta?.desc || 'Bitcoin power-law corridor, technical analysis, 4-year cycle seasonality, whale activity, plus amplification playbooks and CEBE treasury analytics.';
  const ogImg = hasImg ? `${origin}/share/${validId}.png` : `${origin}/og.png?v=4`; // ?v=: link previews cache images by URL
  const ogUrl = `${origin}${url.pathname}${url.search}`;

  let html = htmlBuf.toString('utf8');
  html = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escHtml(ogTitle)}</title>`)
    .replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, `$1${escHtml(ogUrl)}$2`)
    .replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/i, `$1${escHtml(ogTitle)}$2`)
    .replace(/(<meta\s+property="og:description"\s+content=")[^"]*(")/i, `$1${escHtml(ogDesc)}$2`)
    .replace(/(<meta\s+property="og:image"\s+content=")[^"]*(")/i, `$1${escHtml(ogImg)}$2`)
    .replace(/(<meta\s+property="og:image:alt"\s+content=")[^"]*(")/i, `$1${escHtml(ogTitle)}$2`)
    .replace(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/i, `$1${escHtml(ogTitle)}$2`)
    .replace(/(<meta\s+name="twitter:description"\s+content=")[^"]*(")/i, `$1${escHtml(ogDesc)}$2`)
    .replace(/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/i, `$1${escHtml(ogImg)}$2`);
  return Buffer.from(html, 'utf8');
}
function safeDecode(s) {
  try { return decodeURIComponent(s); }
  catch { const e = new Error('Bad URL encoding'); e.status = 400; throw e; }
}
const SEC_HEADERS = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
function send(res, status, obj) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SEC_HEADERS }); res.end(JSON.stringify(obj)); }
export async function handler(req, res) {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const p = url.pathname;
    if (p === '/api/companies') { const f = await companies(); return send(res, 200, { ...f, companies: f.companies.map(c => ({ ...c, cebe_ticker: c.ticker, ticker: appTicker(c.ticker) })).filter(c => TICKERS.includes(c.ticker)) }); }
    if (p === '/api/btc') return send(res, 200, await btc());
    if (p === '/api/btc-weekly') return send(res, 200, await btcWeekly());
    if (p === '/api/whales') return send(res, 200, await whales());
    if (p.startsWith('/api/stock/')) return send(res, 200, await stock(safeDecode(p.slice(11))));
    if (p.startsWith('/api/treasury/')) return send(res, 200, await treasury(safeDecode(p.slice(14))));
    if (p.startsWith('/api/mcp/company/')) {
      const t0 = safeDecode(p.slice(17)).toUpperCase();
      const t = LEGACY_TICKERS[t0] || appTicker(t0);
      if (!TICKERS.includes(t)) { const e = new Error(`${t0} is not covered`); e.status = 404; throw e; }
      return send(res, 200, await mcpCompany(cebeTicker(t)));
    }
    if (p === '/api/status') {
      const now = Date.now();
      const feedSummary = key => {
        const m = cacheMeta.get(key);
        if (!m) return { cached: false };
        const ageSec = m.updatedAt ? Math.round((now - m.updatedAt) / 1000) : null;
        // stale: the last refresh failed and the cached copy was served; overdue: older than twice its refresh interval
        return { cached: true, ageSec, ttlSec: m.ttlMs ? Math.round(m.ttlMs / 1000) : null, stale: m.stale, overdue: ageSec != null && m.ttlMs ? ageSec * 1000 > 2 * m.ttlMs : false, source: m.source, error: m.error };
      };
      const cebeList = mem.get('cebe_companies')?.v?.companies || [];
      const sync = {}, reconciliation = {};
      for (const t of TICKERS) {
        const S = RNS_COMPANIES[t] ? rns : DOC_COMPANIES[t] ? docs : edgar;
        const ed = S?.get(t), pr = S?.progress(t);
        sync[t] = {
          source: S === rns ? 'UK RNS' : S === docs ? DOC_COMPANIES[t].source : 'SEC EDGAR',
          running: !!pr?.running,
          lastSync: pr?.lastSync || null,
          errors: pr?.errors || 0,
          filings: ed?.coverage?.filings ?? null,
          lastRow: ed?.coverage?.lastRow ?? null,
        };
        const comp = cebeList.find(c => c.ticker === cebeTicker(t) || c.former_ticker === cebeTicker(t));
        reconciliation[t] = ed && comp ? reconcileTreasury(ed, comp) : null;
      }
      return send(res, 200, {
        keyConfigured: Boolean(CEBE_KEY()),
        node: process.version,
        tickers: TICKERS,
        feeds: {
          companies: feedSummary('cebe_companies'),
          btc: feedSummary('btc_daily_v2'),
          btcWeekly: feedSummary('btc_weekly_ohlcv_v4'),
          whales: feedSummary('whales_daily_v3'),
        },
        sync,
        reconciliation,
      });
    }
    if (p.startsWith('/api/edgar/')) {
      const t0 = safeDecode(p.slice(11)).toUpperCase();
      const t = LEGACY_TICKERS[t0] || appTicker(t0);
      if (!TICKERS.includes(t)) { const e = new Error(`${t0} is not covered`); e.status = 404; throw e; }
      const S = RNS_COMPANIES[t] ? rns : DOC_COMPANIES[t] ? docs : edgar;
      return send(res, 200, { ticker: t, ...(S.progress(t) || {}), coverage: S.get(t)?.coverage || null });
    }
    if (p === '/api/edgar-refresh') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST required' });
      const now = Date.now();
      if (now - lastManualRefresh < 30e3) return send(res, 429, { error: 'Refresh already requested recently' });
      lastManualRefresh = now;
      edgarLoop().catch(e => console.error('edgarLoop error:', e));
      return send(res, 202, { started: true });
    }
    if (p === '/api/share') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST required' });
      const raw = await readJsonBody(req, MAX_SHARE_BODY_BYTES);
      let parsed;
      try { parsed = JSON.parse(raw || '{}'); }
      catch { return send(res, 400, { error: 'Invalid JSON' }); }
      return send(res, 200, await createShare(parsed));
    }
    const shareImg = p.match(/^\/share\/([a-f0-9]{12})\.png$/);
    if (shareImg) {
      const imgBuf = await fsp.readFile(path.join(SHARE_DIR, `${shareImg[1]}.png`));
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400', ...SEC_HEADERS });
      return res.end(imgBuf);
    }
    if (p === '/mcp') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST JSON-RPC 2.0' });
      const raw = await readJsonBody(req, MAX_MCP_BYTES).catch(e => {
        if (e.status === 413) { send(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large' } }); return null; }
        throw e;
      });
      if (raw == null) return;
      let parsed;
      try { parsed = JSON.parse(raw || '{}'); }
      catch { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      const out = await handleMcp(parsed);
      if (!out) { res.writeHead(202, SEC_HEADERS); return res.end(); }
      return send(res, 200, out);
    }
    // shareable per-treasury URLs (/mstr, /asst, /swc, aliases) serve the app; the client reads the path
    const pDec = safeDecode(p);
    if (pDec.includes('\0')) { const e = new Error('Bad path'); e.status = 400; throw e; }
    const seg = pDec.replace(/^\/+|\/+$/g, '').toLowerCase();
    const isRoute = seg && !seg.includes('/') && !seg.includes('.') && (TICKERS.includes(seg.toUpperCase()) || ROUTE_ALIASES.includes(seg));
    const rel = pDec === '/' || isRoute ? 'index.html' : pDec.replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_DIR, rel);
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'forbidden' });
    let buf = await fsp.readFile(file);
    if (rel === 'index.html') buf = await injectOgMeta(buf, req, url, pDec);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', ...SEC_HEADERS });
    res.end(buf);
  } catch (e) {
    if (res.headersSent) return;
    const status = e.status || (e.code === 'ENOENT' || e.code === 'EISDIR' ? 404 : 500);
    if (status >= 500) console.error('server error:', e);
    send(res, status, { error: status >= 500 ? 'Internal server error' : String(e.message || e) });
  }
}
export function createServer() { return http.createServer(handler); }

export function start(port = PORT) {
  const server = createServer();
  server.listen(port, () => {
    console.log(`\n  ₿  Bitcoin & BTC Treasury Analyzer → http://localhost:${port}`);
    console.log(`     Treasuries:          ${TICKERS.join(', ')}`);
    console.log(`     CEBE licensed feeds: ${CEBE_KEY() ? 'key configured ✓' : 'no key (open feed + SEC EDGAR)'}`);
    console.log(`     MCP endpoint:        POST http://localhost:${port}/mcp`);
    console.log(`     SEC EDGAR auto-pull: every ${EDGAR_REFRESH_MS / 60e3} min (UA: ${SEC_UA})\n`);
    edgarLoop().catch(e => console.error('edgarLoop error:', e));
    setInterval(() => edgarLoop().catch(e => console.error('edgarLoop error:', e)), EDGAR_REFRESH_MS).unref();
  });
  const shutdown = () => {
    server.closeIdleConnections?.();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
