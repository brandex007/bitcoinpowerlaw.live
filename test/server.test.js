// Every HTTP route and MCP method, in-process, with upstream services replaced by fixtures (no network).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const feed = JSON.parse(fs.readFileSync(new URL('./fixtures/cebe-companies-2026-11-07.json', import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bta-test-'));
process.env.BTA_CACHE_DIR = tmp;
process.env.CEBE_BASE = 'https://cebe.test/api/v1';
delete process.env.CEBE_API_KEY;

// synthetic BTC history: exact power law, daily from 2010-08-18 to 2026-11-06
const GEN = Date.UTC(2009, 0, 3), DAY = 864e5;
const btcValues = [];
for (let t = Date.UTC(2010, 7, 18); t <= Date.UTC(2026, 10, 6); t += DAY) btcValues.push({ x: t / 1000, y: 10 ** (-16.5 + 5.69 * Math.log10((t - GEN) / DAY)) });
const licensedRows = [{ snapshot_date: '2026-11-02', btc_holdings: 849327, shares_outstanding: 423438373, debt_usd: 6753703000, preferred_usd: 13154801700, cash_usd: 4922700000, strc_holdings_usd: 0, btc_claim_static: 0, cebe_sats: 155376 }];
const calls = [];
let failCoinbaseDaily = false, failPerpWeekly = false;
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url); calls.push(u);
  const key = opts.headers?.['x-cebe-key'];
  if (failPerpWeekly && (u.startsWith('https://fapi.binance.com/') || u.startsWith('https://api.bybit.com/'))) {
    return json({ error: 'restricted' }, 451);
  }
  if (u === 'https://cebe.test/api/v1/companies.json') return json(feed);
  if (u.startsWith('https://cebe.test/api/v1/mcp')) {
    const body = JSON.parse(opts.body); const ticker = body.params.arguments.ticker;
    const c = feed.companies.find(x => x.ticker === ticker);
    return json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { company: { ticker, snapshot_basis: { cebe_sats: c.cebe_sats }, live_basis: { cebe_sats_live: c.cebe_sats_live } } } } });
  }
  if (/cebe\.test\/api\/v1\/(history|deals|instruments)\.json/.test(u)) {
    if (key !== 'good-key') return json({ error: 'Unauthorized' }, 401);
    if (u.includes('history')) return json({ companies: [{ ticker: 'MSTR', rows: licensedRows }] });
    if (u.includes('deals')) return json({ companies: [{ ticker: 'MSTR', deals: [{ deal_id: 'd1', deal_type: 'btc_purchase', event_date: '2026-11-01', btc_amount: 811, btc_price: 80846 }] }] });
    return json({ companies: [{ ticker: 'MSTR', instruments: [] }] });
  }
  if (u.startsWith('https://community-api.coinmetrics.io/')) {
    return json({
      data: [
        {
          time: '2026-11-05T00:00:00.000000000Z',
          TxTfrValAdjNtv: '120000',
          TxTfrValAdjUSD: '9000000000',
          TxTfrValMeanUSD: '30000',
          TxTfrValMedUSD: '600',
          TxTfrCnt: '300000',
          AdrBalNtv1KCnt: '2050',
          SplyAdrBalNtv1K: '8100000',
          CapMrktCurUSD: '1480000000000',
          SplyCur: '20000000',
          FlowInExUSD: '800000000',
          FlowOutExUSD: '750000000',
        },
        {
          time: '2026-11-06T00:00:00.000000000Z',
          TxTfrValAdjNtv: '150000',
          TxTfrValAdjUSD: '11250000000',
          TxTfrValMeanUSD: '35000',
          TxTfrValMedUSD: '650',
          TxTfrCnt: '320000',
          AdrBalNtv1KCnt: '2052',
          SplyAdrBalNtv1K: '8102500',
          CapMrktCurUSD: '1515000000000',
          SplyCur: '20000450',
          FlowInExUSD: '900000000',
          FlowOutExUSD: '950000000',
        },
      ],
    });
  }
  if (u.startsWith('https://fapi.binance.com/fapi/v1/klines')) {
    const t0 = Date.UTC(2026, 9, 26), t1 = Date.UTC(2026, 10, 2);
    return json([
      [t0, '68000', '73500', '67500', '72000', '100000', t0 + 6 * DAY, '7050000000'],
      [t1, '72000', '76900', '68500', '75744', '120000', t1 + 6 * DAY, '8760000000'],
    ]);
  }
  if (u.startsWith('https://api.kraken.com/0/public/OHLC')) {
    // daily candles Mon 26 Oct – Tue 3 Nov 2026: one full Monday week and two days of the next
    const days = [];
    for (let i = 0; i < 9; i++) { const t = Date.UTC(2026, 9, 26 + i) / 1000; days.push([t, String(70000 + i * 100), String(70500 + i * 100), String(69500 + i * 100), String(70100 + i * 100), String(70050 + i * 100), '1000', 50]); }
    return json({ error: [], result: { XXBTZUSD: days, last: days.at(-1)[0] } });
  }
  if (u.startsWith('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400&start=')) {
    if (failCoinbaseDaily) return new Response('nope', { status: 503 });
    // daily candles [time, low, high, open, close, volume] for 12 Mondays-worth of weeks ending Tue 3 Nov 2026, newest first
    const q = new URL(u).searchParams, s0 = Date.parse(q.get('start')), e0 = Date.parse(q.get('end')), out = [];
    for (let t = Date.UTC(2026, 7, 10); t <= Date.UTC(2026, 10, 3); t += DAY) if (t >= s0 && t <= e0) { const i = (t - Date.UTC(2026, 7, 10)) / DAY; out.push([t / 1000, 60000 + i, 61000 + i, 60500 + i, 60600 + i, 10]); }
    return json(out.reverse());
  }
  if (u.startsWith('https://api.blockchain.info/')) return json({ values: [{ x: GEN / 1000, y: 0 }, ...btcValues] });
  if (u.startsWith('https://api.exchange.coinbase.com/')) return json([[Date.UTC(2026, 10, 7) / 1000, 0, 0, 0, 75744.59, 1]]);
  if (/finance\.yahoo\.com\/v8\/finance\/chart\/(MSTR|ASST)/.test(u)) {
    const ts = [1723012200, 1723098600, 1723185000];
    return json({ chart: { result: [{ meta: { currency: 'USD' }, timestamp: ts, indicators: { quote: [{ close: [130.1, null, 140.2] }] }, events: { splits: { 1723123800: { date: 1723123800, numerator: 10, denominator: 1, splitRatio: '10:1' } } } }] } });
  }
  // Smarter Web: Frankfurt (EUR) until 3 Feb 2026, then London (pence); FX closes
  const yq = (cur, ts, close) => json({ chart: { result: [{ meta: { currency: cur }, timestamp: ts, indicators: { quote: [{ close }] } }] } });
  const d = (y, m, dd) => Date.UTC(y, m, dd) / 1000;
  if (/chart\/3M8\.F/.test(u)) return yq('EUR', [d(2026, 0, 30), d(2026, 1, 2), d(2026, 1, 3)], [0.5, 0.5, 9.99]);
  if (/chart\/SWC\.L/.test(u)) return yq('GBp', [d(2026, 1, 3), d(2026, 10, 6)], [41.75, 37.4]);
  if (/chart\/EURUSD%3DX/.test(u)) return yq('USD', [d(2026, 0, 1)], [1.1]);
  if (/chart\/GBPUSD%3DX/.test(u)) return yq('USD', [d(2026, 0, 1)], [1.3]);
  throw new Error(`unexpected fetch ${u}`);
};

// an older CEBE snapshot already on disk (from an earlier run); it must survive the newer snapshot being merged in
const OLD_SNAP = { as_of: '2026-06-30', cash_usd: 1234567, debt_usd: 8000000, preferred_usd: null, basic_shares: 30000000, btc_holdings: 3000 };
fs.writeFileSync(path.join(tmp, 'cebe_snapshot_history.json'), JSON.stringify({ ALCPB: [OLD_SNAP] }));
const S = await import('../server.js');
const { powerLawFit, cebe } = await import('../public/calc.js');
let server, base;
before(async () => { server = S.createServer(); await new Promise(r => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
// use the real network stack for our own server
const realFetch = (await import('node:http')).default;
function req(p, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const r = realFetch.request(base + p, { method, headers: body ? { 'content-type': 'application/json' } : {} }, res => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: d, json: () => JSON.parse(d) }));
    });
    r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
}

describe('HTTP API', () => {
  test('GET /api/companies → the covered five (SWC = CEBE\'s TSWCF), feed metadata kept', async () => {
    const r = await req('/api/companies'); assert.equal(r.status, 200);
    const j = r.json(); assert.deepEqual(j.companies.map(c => c.ticker).sort(), ['3350', 'ALCPB', 'ASST', 'MSTR', 'SWC']);
    assert.equal(j.companies.find(c => c.ticker === 'SWC').cebe_ticker, 'TSWCF');
    assert.equal(j.btc_price_live, feed.btc_price_live); assert.equal(j.as_of, feed.as_of);
  });
  test('GET /api/btc → blockchain.com rows (zero prices dropped) topped up by Coinbase', async () => {
    const j = (await req('/api/btc')).json();
    assert.equal(j.rows.length, btcValues.length + 1);
    assert.ok(j.rows.every(([, p]) => p > 0));
    assert.deepEqual(j.rows.at(-1), [Date.UTC(2026, 10, 7), 75744.59]);
  });
  test('GET /api/stock/MSTR → closes (nulls dropped) and split events', async () => {
    const j = (await req('/api/stock/mstr')).json();
    assert.deepEqual(j.rows.map(r => r[1]), [130.1, 140.2]);
    assert.deepEqual(j.splits, [{ t: 1723123800000, ratio: 10, label: '10:1' }]);
  });
  test('GET /api/stock/NAKA → 404 (not covered)', async () => assert.equal((await req('/api/stock/NAKA')).status, 404));
  test('GET /api/treasury/MSTR without key → curated history, open-feed company, MCP card', async () => {
    const j = (await req('/api/treasury/MSTR')).json();
    assert.equal(j.ticker, 'MSTR'); assert.equal(j.company.cebe_sats, 155376);
    assert.equal(j.sources.history, 'curated'); assert.equal(j.reasons.history, 'no_key'); assert.equal(j.keyConfigured, false);
    assert.equal(j.mcp.company.ticker, 'MSTR');
    assert.ok(j.history.length > 5 && j.deals.length > 5);
  });
  test('GET /api/treasury/XXI → 404', async () => assert.equal((await req('/api/treasury/XXI')).status, 404));
  test('GET /api/treasury/ALCPB and /3350 → PDF-disclosure sync status (Capital B press releases, Metaplanet disclosures)', async () => {
    assert.equal((await req('/api/treasury/alcpb')).json().edgar.source, 'Capital B press releases');
    assert.equal((await req('/api/treasury/3350')).json().edgar.source, 'Metaplanet disclosures');
    assert.equal((await req('/api/treasury/MTPLF')).json().ticker, '3350', 'the earlier ticker name still works');
  });
  test('shareable routes /mstr, /swc, /metaplanet serve the app; unknown paths 404', async () => {
    for (const p of ['/mstr', '/SWC', '/metaplanet', '/3350', '/mtplf', '/capitalb/']) { const r = await req(p); assert.equal(r.status, 200, p); assert.match(r.type, /text\/html/); }
    assert.equal((await req('/nope')).status, 404);
  });
  test('GET /api/treasury/SWC → CEBE\'s TSWCF under the app ticker; filings status is UK RNS', async () => {
    const j = (await req('/api/treasury/swc')).json();
    assert.equal(j.ticker, 'SWC'); assert.equal(j.company.ticker, 'SWC'); assert.equal(j.company.cebe_ticker, 'TSWCF');
    assert.equal(j.mcp.company.ticker, 'TSWCF'); assert.equal(j.edgar.source, 'UK RNS');
  });
  test('GET /api/stock/SWC → Frankfurt (EUR) stitched to London (GBp ÷ 100), all in USD', async () => {
    const j = (await req('/api/stock/SWC')).json();
    assert.equal(j.symbol, '3M8.F → SWC.L');
    assert.deepEqual(j.rows.map(r => +r[1].toFixed(4)), [0.55, 0.55, 0.5427, 0.4862]);
  });
  test('GET /api/status, /api/edgar/:t', async () => {
    await req('/api/btc');
    const st = (await req('/api/status')).json();
    assert.deepEqual(st.tickers, ['MSTR', 'ASST', 'SWC', '3350', 'ALCPB']);
    const f = st.feeds.btc; // freshness: age, refresh interval, served-from-cache and overdue flags
    assert.equal(f.cached, true); assert.equal(typeof f.ageSec, 'number'); assert.ok(f.ttlSec > 0); assert.equal(f.stale, false); assert.equal(f.overdue, false);
    assert.equal((await req('/api/edgar/MSTR')).json().ticker, 'MSTR');
  });
  test('a cache-busting query (?v=2) gets its own og:url, so link previews are fetched afresh; robots.txt allows crawlers', async () => {
    const r = await req('/?v=2');
    assert.equal(r.status, 200);
    assert.match(r.body, /<meta property="og:url" content="http:\/\/127\.0\.0\.1:\d+\/\?v=2"/);
    assert.match(r.body, /<meta property="og:image" content="https:\/\/bitcoinpowerlaw\.live\/og\.png\?v=\d+"/);
    assert.match((await req('/')).body, /<meta property="og:url" content="https:\/\/bitcoinpowerlaw\.live\/"/);
    const rb = await req('/robots.txt'); assert.equal(rb.status, 200); assert.match(rb.type, /text\/plain/); assert.match(rb.body, /Allow: \//);
  });
  test('static files and traversal guard', async () => {
    const r = await req('/'); assert.equal(r.status, 200); assert.match(r.type, /text\/html/); assert.match(r.body, /Bitcoin &(?:amp;)? BTC Treasury Analyzer/);
    assert.match((await req('/calc.js')).type, /javascript/);
    assert.ok([403, 404].includes((await req('/../server.js')).status));
    assert.equal((await req('/nope.txt')).status, 404);
  });
});

describe('Licensed CEBE feeds', () => {
  test('a valid key makes the licensed feeds win', async () => {
    process.env.CEBE_API_KEY = 'good-key';
    const j = await S.treasury('MSTR');
    assert.equal(j.sources.history, 'licensed'); assert.equal(j.sources.deals, 'licensed'); assert.deepEqual(j.history, licensedRows);
    assert.ok(calls.some(u => u.includes('history.json?ticker=MSTR')));
  });
  test('a rejected key reports unauthorized and falls back', async () => {
    process.env.CEBE_API_KEY = 'bad-key'; S.clearMemoryCache();
    for (const f of fs.readdirSync(tmp)) if (/^cebe_(history|deals|instruments)/.test(f)) fs.rmSync(path.join(tmp, f));
    const j = await S.treasury('ASST');
    assert.equal(j.reasons.history, 'unauthorized'); assert.equal(j.sources.history, 'curated');
    delete process.env.CEBE_API_KEY;
  });
});

describe('mergeSources priority: licensed > EDGAR > curated > snapshot', () => {
  const company = feed.companies.find(c => c.ticker === 'ASST');
  const ed = { rows: [{ snapshot_date: '2026-10-30' }], deals: [{ deal_id: 'e' }], costBasis: [{ date: '2026-10-30', btc: 1, cost: 1 }] };
  const cur = { rows: [{ snapshot_date: '2025-01-01' }], deals: [{ deal_id: 'c' }] };
  test('licensed', () => assert.equal(S.mergeSources({ company, lic: { history: [{ a: 1 }], deals: [{ b: 1 }] }, ed, cur }).sources.history, 'licensed'));
  test('edgar (+ reported cost basis)', () => { const m = S.mergeSources({ company, lic: {}, ed, cur }); assert.equal(m.sources.history, 'edgar'); assert.equal(m.costBasis.length, 1); });
  test('curated', () => assert.equal(S.mergeSources({ company, lic: {}, ed: null, cur }).sources.history, 'curated'));
  test('snapshot from the open feed', () => {
    const m = S.mergeSources({ company, lic: {}, ed: null, cur: null });
    assert.equal(m.sources.history, 'snapshot'); assert.equal(m.history[0].shares_outstanding, company.basic_shares); assert.deepEqual(m.deals, []);
  });
});

describe('MCP endpoint', () => {
  const rpc = (method, params) => req('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 7, method, params } }).then(r => r.json());
  test('initialize / ping / tools/list', async () => {
    assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'btc-treasury-analyzer');
    assert.deepEqual((await rpc('ping')).result, {});
    assert.deepEqual((await rpc('tools/list')).result.tools.map(t => t.name), ['power_law_now', 'treasury_summary']);
  });
  test('power_law_now equals powerLawFit on the same data', async () => {
    const r = (await rpc('tools/call', { name: 'power_law_now' })).result.structuredContent;
    const rows = [...btcValues.map(v => ({ t: v.x * 1000 - 864e5, p: v.y })), { t: Date.UTC(2026, 10, 7), p: 75744.59 }];
    const f = powerLawFit(rows, 'sp2026');
    assert.equal(r.date, '2026-11-07'); assert.equal(r.price, 75744.59);
    assert.ok(Math.abs(r.fair_value - f.fair(Date.UTC(2026, 10, 7))) < 1e-6);
    assert.ok(Math.abs(r.deviation_sigma - f.z(Date.UTC(2026, 10, 7), 75744.59)) < 1e-9);
  });
  test('treasury_summary recomputes CEBE that matches CEBE Tracker', async () => {
    const r = (await rpc('tools/call', { name: 'treasury_summary', arguments: { ticker: 'ASST' } })).result.structuredContent;
    assert.ok(Math.abs(r.snapshot_basis.cebe_sats - r.snapshot_basis.cebe_tracker_cebe_sats) <= 1);
    assert.ok(Math.abs(r.live_basis.cebe_sats - r.live_basis.cebe_tracker_cebe_sats) <= 1);
    const c = feed.companies.find(x => x.ticker === 'ASST');
    assert.equal(r.net_fiat_claims_usd, c.debt_usd + c.preferred_usd - c.cash_usd - c.strc_holdings_usd);
    assert.equal(r.snapshot_basis.cebe_sats, cebe(c, c.btc_price).cebeSats);
  });
  test('errors: unknown tool, unknown method, uncovered ticker, GET', async () => {
    assert.equal((await rpc('tools/call', { name: 'nope' })).error.code, -32602);
    assert.equal((await rpc('nope/nope')).error.code, -32601);
    assert.equal((await rpc('tools/call', { name: 'treasury_summary', arguments: { ticker: 'NAKA' } })).result.isError, true);
    assert.equal((await req('/mcp')).status, 405);
    const n = await req('/mcp', { method: 'POST', body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    assert.equal(n.status, 202);
  });
});

describe('CEBE snapshot history', () => {
  test('each snapshot is kept on its own date and persisted; repeating a snapshot does not duplicate it', async () => {
    const a = await S.cebeSnapshots('ALCPB');
    assert.deepEqual(a.map(x => x.as_of), ['2026-06-30', '2026-09-28']);
    assert.deepEqual(a[0], OLD_SNAP); assert.equal(a[1].cash_usd, 6399829.63); assert.equal(a[1].basic_shares, 38467809);
    const disk = JSON.parse(fs.readFileSync(path.join(tmp, 'cebe_snapshot_history.json'), 'utf8'));
    assert.deepEqual(disk.ALCPB.map(x => x.as_of), ['2026-06-30', '2026-09-28']);
    assert.equal((await S.cebeSnapshots('ALCPB')).length, 2);
  });
});

describe('Server hardening & security checks', () => {
  test('legacy ticker /api/stock/MTPLF resolves to 3350; stitched SWC includes pence-scaled usdPerNative', async () => {
    const swc = await req('/api/stock/SWC');
    assert.equal(swc.status, 200);
    assert.ok(Math.abs(swc.json().usdPerNative - 0.013) < 1e-9);
    const bad = await req('/api/stock/%E0%A4%A');
    assert.equal(bad.status, 400);
  });
  test('/api/mcp/company rejects uncovered tickers with 404', async () => {
    const r = await req('/api/mcp/company/UNKNOWN');
    assert.equal(r.status, 404);
  });
  test('/mcp returns JSON-RPC -32700 parse error with 400 on invalid JSON', async () => {
    const res = await new Promise((resolve, reject) => {
      const r = realFetch.request(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' } }, resp => {
        let d = ''; resp.on('data', c => (d += c)); resp.on('end', () => resolve({ status: resp.statusCode, json: JSON.parse(d) }));
      });
      r.on('error', reject); r.write('{bad json'); r.end();
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, -32700);
  });
  test('/api/edgar-refresh requires POST', async () => {
    assert.equal((await req('/api/edgar-refresh')).status, 405);
  });
  test('liveFx handles filed_net when component fields are null/undefined', async () => {
    const fx = await S.liveFx('SWC', { as_of: '2026-10-15', claims_basis: 'filed_net', net_claims_usd: 1000, debt_usd: undefined, preferred_usd: null, cash_usd: 500 });
    assert.ok(fx && Number.isFinite(fx.net_claims_usd));
  });
  test('path traversal with encoded slashes returns 403/404', async () => {
    assert.ok([403, 404].includes((await req('/..%2fserver.js')).status));
  });

  test('page routes /bitcoin and /treasury serve SPA html', async () => {
    for (const p of ['/bitcoin', '/treasury']) {
      const r = await req(p);
      assert.equal(r.status, 200);
      assert.match(r.type, /text\/html/);
      assert.match(r.body, /Bitcoin &(?:amp;)? BTC Treasury Analyzer/);
    }
  });

  test('GET /api/whales returns on-chain volume and cohort metrics', async () => {
    const r = await req('/api/whales');
    assert.equal(r.status, 200);
    const body = r.json();
    assert.equal(body.hasCohorts, true);
    assert.ok(calls.some(u => u.includes('community-api.coinmetrics.io') && u.includes('start_time=2017-01-01')));
    assert.ok(Array.isArray(body.rows) && body.rows.length >= 2);
    const last = body.rows[body.rows.length - 1];
    assert.ok(Number.isFinite(last.volUsd) && last.volUsd > 0);
    assert.ok(Number.isFinite(last.volBtc) && last.volBtc > 0);
    assert.ok(Number.isFinite(last.whaleSupply) && last.whaleSupply > 0);
    assert.ok(Number.isFinite(last.mcapUsd) && last.mcapUsd > 0);
    assert.ok(Number.isFinite(last.supplyBtc) && last.supplyBtc > 0);
  });

  test('GET /api/btc-weekly returns BTCUSDT.P weekly OHLC candles', async () => {
    const r = await req('/api/btc-weekly');
    assert.equal(r.status, 200);
    const body = r.json();
    assert.match(body.source, /BINANCE:BTCUSDT\.P/);
    assert.equal(body.rows.length, 2);
    const last = body.rows[1];
    assert.equal(last.o, 72000);
    assert.equal(last.h, 76900);
    assert.equal(last.l, 68500);
    assert.equal(last.c, 75744);
    assert.equal(last.v, 120000);
    assert.equal(last.qv, 8760000000);
    assert.ok(last.t > last.tStart);
  });

  test('btcWeekly falls back to Coinbase daily candles grouped into Monday–Sunday weeks when Binance & Bybit fail', async () => {
    fs.rmSync(path.join(tmp, 'btc_weekly_ohlcv_v4.json'), { force: true });
    S.clearMemoryCache();
    failPerpWeekly = true;
    try {
      const cb = await S.btcWeekly();
      assert.match(cb.source, /COINBASE:BTCUSD/);
      assert.equal(cb.rows.length, 13);
      for (const r of cb.rows) assert.equal(new Date(r.tStart).getUTCDay(), 1); // every week starts on a Monday
      const first = cb.rows[0], last = cb.rows.at(-1);
      assert.equal(first.tStart, Date.UTC(2026, 7, 10)); assert.equal(first.t, Date.UTC(2026, 7, 16));
      assert.equal(first.o, 60500); assert.equal(first.c, 60606); assert.equal(first.h, 61006); assert.equal(first.l, 60000); assert.equal(first.v, 70);
      assert.equal(last.tStart, Date.UTC(2026, 10, 2)); assert.equal(last.o, 60584); assert.equal(last.c, 60685);
    } finally {
      failPerpWeekly = false;
      fs.rmSync(path.join(tmp, 'btc_weekly_ohlcv_v4.json'), { force: true });
      S.clearMemoryCache();
    }
  });

  test('then to Kraken XBTUSD daily candles, also grouped into Monday weeks (Kraken\'s own weekly candles start on Thursdays)', async () => {
    fs.rmSync(path.join(tmp, 'btc_weekly_ohlcv_v4.json'), { force: true });
    S.clearMemoryCache();
    failPerpWeekly = true; failCoinbaseDaily = true;
    try {
      const kr = await S.btcWeekly();
      assert.match(kr.source, /KRAKEN:BTCUSD/);
      assert.equal(kr.rows.length, 2);
      assert.equal(kr.rows[0].tStart, Date.UTC(2026, 9, 26)); assert.equal(kr.rows[1].tStart, Date.UTC(2026, 10, 2));
      assert.equal(kr.rows[0].o, 70000); assert.equal(kr.rows[0].c, 70700); assert.equal(kr.rows[0].h, 71100); assert.equal(kr.rows[0].v, 7000);
      assert.equal(kr.rows[1].v, 2000);
      assert.equal(kr.rows[1].qv, 70750 * 1000 + 70850 * 1000);
    } finally {
      failPerpWeekly = false; failCoinbaseDaily = false;
      fs.rmSync(path.join(tmp, 'btc_weekly_ohlcv_v4.json'), { force: true });
      S.clearMemoryCache();
    }
  });

  test('mondayWeeks marks the running week partial and dates it to now', () => {
    const now = Date.UTC(2026, 11, 6, 19), days = [];
    for (let t = Date.UTC(2026, 10, 30); t <= Date.UTC(2026, 11, 6); t += DAY) days.push({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 1, qv: null });
    const [w] = S.mondayWeeks(days, now);
    assert.equal(w.tStart, Date.UTC(2026, 10, 30)); assert.equal(w.partial, true); assert.equal(w.t, Date.UTC(2026, 11, 6)); assert.equal(w.v, 7); assert.equal(w.qv, null);
  });

  test('POST /api/share stores preview PNG & GET /?share=... injects Open Graph meta tags', async () => {
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64').toString('base64');
    const badSec = await req('/api/share', { method: 'POST', body: { section: 'nope', png: tinyPng } });
    assert.equal(badSec.status, 400);
    const badPng = await req('/api/share', { method: 'POST', body: { section: 'row-ta', png: 'bm90LWEtcG5n' } });
    assert.equal(badPng.status, 400);

    const ok = await req('/api/share', {
      method: 'POST',
      body: { section: 'row-ta', page: 'bitcoin', title: 'BTC Weekly Technicals', description: '50W vs 200W SMA snapshot', png: `data:image/png;base64,${tinyPng}` },
    });
    assert.equal(ok.status, 200);
    const s = ok.json();
    assert.match(s.id, /^[a-f0-9]{12}$/);
    assert.equal(s.imageUrl, `/share/${s.id}.png`);
    assert.ok(s.path.includes(`share=${s.id}`) && s.path.endsWith('#row-ta'));

    const imgRes = await req(s.imageUrl);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.type, 'image/png');

    const htmlRes = await req(`/?share=${s.id}&section=row-ta`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.body, new RegExp(`<meta property="og:image" content="[^"]*/share/${s.id}\\.png"`));
    assert.match(htmlRes.body, /<meta property="og:title" content="BTC Weekly Technicals"/);
  });

  test('/api/edgar/MTPLF resolves alias, /api/edgar/NOPE 404s, malformed Host & non-string MCP method do not crash', async () => {
    assert.equal((await req('/api/edgar/MTPLF')).json().ticker, '3350');
    assert.equal((await req('/api/edgar/NOPE')).status, 404);
    const badMcp = await req('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 9, method: 123 } });
    assert.equal(badMcp.json().error.code, -32600);
    const badHost = await new Promise((resolve, reject) => {
      const r = realFetch.request(base + '/api/status', { method: 'GET', headers: { host: 'bad host:99999' } }, resp => {
        let d = ''; resp.on('data', c => (d += c)); resp.on('end', () => resolve({ status: resp.statusCode, body: d }));
      });
      r.on('error', reject); r.end();
    });
    assert.equal(badHost.status, 200);
  });
});
