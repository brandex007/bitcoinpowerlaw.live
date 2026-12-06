// PDF disclosure auto-pull for treasuries that publish neither SEC filings nor RNS: Capital B (Euronext Paris press
// releases) and Metaplanet (TSE timely disclosures). Each document is downloaded once, reduced to plain text with
// pdf.js (via the `unpdf` package) and cached on disk; a per-company adapter turns text into facts, and one builder
// turns facts into the same timeline shape the SEC EDGAR and RNS pulls produce.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export const DOCS_PARSER_VERSION = 4;
const DAY = 864e5;
const iso = t => new Date(t).toISOString().slice(0, 10);
const num = s => (s == null ? NaN : +String(s).replace(/[,\s]/g, ''));
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MRE = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';
/** "September 28, 2026" → UTC ms */
export function parseEnDate(s) {
  const m = String(s).match(/([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return NaN;
  const day = +m[2];
  if (day < 1 || day > 31) return NaN;
  const mo = MONTHS.findIndex(x => x.startsWith(m[1].toLowerCase().slice(0, 3)));
  return mo < 0 ? NaN : Date.UTC(+m[3], mo, day);
}

// ---------------------------------------------------------------- PDF → text
let unpdf = null;
let quietDepth = 0, origLog = null, origWarn = null;
/** Text of a PDF in this thread (pages joined, whitespace collapsed); script evaluation inside pdf.js is disabled. */
export async function pdfTextInline(bytes) {
  // pdf.js prints a one-off "Please use the legacy build" hint in Node; it is harmless, so keep it out of the logs
  if (quietDepth++ === 0) {
    origLog = console.log; origWarn = console.warn;
    const quiet = f => (...a) => { if (!/legacy`? build/i.test(String(a[0]))) f(...a); };
    console.log = quiet(origLog); console.warn = quiet(origWarn);
  }
  try {
    unpdf ??= await import('unpdf');
    const doc = await unpdf.getDocumentProxy(new Uint8Array(bytes), { verbosity: 0, isEvalSupported: false, disableFontFace: true });
    try { const { text } = await unpdf.extractText(doc, { mergePages: true }); return String(text).replace(/\s+/g, ' ').trim(); }
    finally { doc.destroy?.(); }
  } finally {
    if (--quietDepth === 0) { console.log = origLog; console.warn = origWarn; }
  }
}
// PDF parsing is CPU-bound (≈0.2–1 s a document); it runs in a worker thread so the web server keeps answering
// requests during the first pull of several hundred disclosures.
if (!isMainThread && workerData?.role === 'pdf-text') {
  parentPort.on('message', async ({ id, bytes }) => {
    try { parentPort.postMessage({ id, text: await pdfTextInline(bytes) }); } catch (e) { parentPort.postMessage({ id, error: String(e.message || e) }); }
  });
}
let worker = null, seq = 0;
const pending = new Map();
function pdfWorker() {
  if (worker) return worker;
  const w = new Worker(new URL(import.meta.url), { workerData: { role: 'pdf-text' } });
  worker = w;
  w.unref();
  w.on('message', ({ id, text, error }) => {
    const p = pending.get(id); if (!p) return;
    pending.delete(id); clearTimeout(p.timer);
    if (worker === w && !pending.size) w.unref();
    error ? p.reject(new Error(error)) : p.resolve(text);
  });
  const fail = e => {
    if (worker !== w) return;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(e); }
    pending.clear();
    worker = null;
  };
  w.on('error', fail);
  w.on('exit', code => fail(new Error(`pdf worker exited ${code}`)));
  return w;
}
/** Plain text of a PDF, extracted off the main thread (falls back to this thread if workers are unavailable). */
export async function pdfText(bytes, timeoutMs = 60000) {
  let w; try { w = pdfWorker(); } catch { return pdfTextInline(bytes); }
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.delete(id)) return;
      reject(new Error(`PDF extraction timed out after ${timeoutMs}ms`));
      const dead = worker; worker = null;
      dead?.terminate?.().catch(() => {});
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, { resolve, reject, timer });
    w.ref();
    w.postMessage({ id, bytes: new Uint8Array(bytes) });
  });
}

// ================================================================ Capital B
const CB_SPLIT = Date.UTC(2026, 8, 8); // 1-for-10 reverse split effective 8 Sep 2026 (press release of 8 Sep 2026)
/**
 * Capital B press release (English) → facts.
 * - "Detail of the Group's BTC acquisitions" table: every acquisition since 5 Nov 2024 with its € cost and running total.
 * - YTD / QTD KPI tables: issued common shares on each reported date (pre-split releases ÷ 10).
 * - "Outstanding Bitcoin Denominated Convertible Bonds (OCA)" table (from Aug 2026): bitcoin owed per bond line.
 */
export function parseCapitalB(text, t) {
  const f = { t, trades: [], holdings: [], shares: [], inst: [], cash: [] };
  const acq = text.indexOf('Detail of the Group'), acqEnd = acq < 0 ? -1 : text.indexOf('(1)', acq);
  if (acq >= 0) {
    const tab = text.slice(acq, acqEnd > 0 ? acqEnd : acq + 6000);
    for (const m of tab.matchAll(new RegExp(`(${MRE} \\d{1,2}, \\d{4}) ([\\d,.]+) €([\\d,.]+) ([\\d,.]+) €([\\d,.]+) €([\\d,.]+)`, 'g'))) {
      const d = parseEnDate(m[1]), btc = num(m[2]), eur = num(m[3]), total = num(m[4]);
      if (!Number.isFinite(d) || !(btc > 0)) continue;
      f.trades.push({ t: d, btc, price: { ccy: 'EUR', v: eur } });
      f.holdings.push({ t: d, btc: total, costTotal: { ccy: 'EUR', v: num(m[6]) } });
    }
  }
  const split = t < CB_SPLIT ? 10 : 1;
  for (const sec of text.matchAll(/(?:Year To Date \(YTD\)|Quarter To Date \(QTD\))[^:]{0,40}: Reported Date([\s\S]{0,4000}?)(?:Note on|Quarter To Date|\(1\)|Important)/g)) {
    for (const m of sec[1].matchAll(new RegExp(`(${MRE} \\d{1,2}, \\d{4}) ([\\d,.]+) ([\\d,]{6,}) ([\\d,]{6,})`, 'g'))) {
      const d = parseEnDate(m[1]); if (Number.isFinite(d)) f.shares.push({ t: d, n: Math.round(num(m[3]) / split) });
    }
  }
  const oca = text.match(/Outstanding debt \(BTC\)\*?([\s\S]{0,1600}?)TOTAL [\d,]+ [\d,]+ [\d,.]+/);
  if (oca) {
    for (const m of oca[1].matchAll(/OCA ([AB]-\d\d) ([A-Za-z][A-Za-z .&'’-]*?) (\d\d\/\d{4}) \d\d\/\d{4} [\d.]+% [\d.]+% €[\d.,]+ ([\d,]+) [\d,]+ ([\d,.]+)/g))
      f.inst.push({ key: `OCA ${m[1]}`, cls: 'btc', unit: 'BTC', t, set: num(m[5]), label: `${num(m[5])} ₿ owed (${m[2].trim()})`, kind: 'anchor' });
    // the table lists every outstanding bond line: one that is missing has been converted or repaid
    f.instComplete = { unit: 'BTC', keys: f.inst.filter(i => i.unit === 'BTC').map(i => i.key) };
  }
  return f;
}
// Bitcoin-denominated convertible bonds (OCA) before the company began tabulating them (Aug 2026). Nominal €1 per bond,
// subscribed in bitcoin and dated when that bitcoin arrived (the acquisition it funded): ₿ owed = nominal ÷ the € price of the bitcoin received (the acquisition price the company
// reported for that tranche). Conversions retire bonds pro rata. Sources: releases of 6 Mar, 12/22/26 May, 2/12 Jun,
// 1 Jul, 4/11/18 Aug, 25 Nov 2025 and 30 Mar, 13 Apr, 17 Aug 2026; outstanding lines match the Aug 2026 table (821 ₿).
const CB_OCA = [
  // key, issue date, nominal €, € per ₿ at subscription (or ₿ from the 2026 table), holder
  ['OCA A-01', '2025-03-26', 1000000, 81550, 'TOBAM'], ['OCA B-01', '2025-03-26', 48584905, 81550, 'Fulgur Ventures, Adam Back, UTXO, L. Chechin-Laurans'],
  ['OCA A-02', '2025-05-22', 1500000, 93518, 'TOBAM'], ['OCA B (Adam Back)', '2025-05-22', 12146942, 93518, 'Adam Back'],
  ['OCA B-02', '2025-06-02', 55279428, null, 'Fulgur Ventures → Blockstream', 544], ['OCA B-02 (UTXO)', '2025-06-02', 3030558, 96447, 'UTXO Management'],
  ['OCA B-03', '2025-06-02', 4610177, null, 'Moonlight Capital', 48],
  ['OCA A-03', '2025-06-17', 6000000, null, 'TOBAM', 62], ['OCA B-02 (L. C-L)', '2025-06-17', 2420431, 93264, 'Ludovic Chechin-Laurans'],
  ['OCA A-04', '2025-07-07', 5000000, null, 'TOBAM', 52], ['OCA B-04', '2025-07-07', 5045020, null, 'Adam Back', 53],
  ['OCA A-05', '2025-08-05', 6500000, null, 'TOBAM', 62],
];
const CB_CONV = [
  ['OCA B-01', '2025-06-12', 8097961, 'Adam Back'], ['OCA A-01', '2025-06-23', 1000000, 'TOBAM'],
  ['OCA B (Adam Back)', '2025-07-21', 12146942, 'Adam Back'], ['OCA A-02', '2025-08-11', 1500000, 'TOBAM'], ['OCA B-01', '2025-08-18', 4760000, 'Fulgur Ventures'],
  ['OCA B-02 (UTXO)', '2025-11-25', 3030558, 'UTXO Management'], ['OCA B-01', '2025-11-25', 1613620, 'L. Chechin-Laurans'], ['OCA B-02 (L. C-L)', '2025-11-25', 2420431, 'L. Chechin-Laurans'],
  ['OCA B-01', '2026-04-13', 19917972, 'Blockstream, UTXO Management'], ['OCA B-01', '2026-08-17', 14195352, 'Blockstream'],
];
function capitalBSeeds() {
  const inst = [];
  const btcOf = {};
  for (const [key, d, nominal, eurPerBtc, holder, btc] of CB_OCA) {
    const b = btc ?? nominal / eurPerBtc; btcOf[key] = { b, nominal };
    inst.push({ key, cls: 'btc', unit: 'BTC', t: Date.parse(d), add: b, label: `Issued: €${(nominal / 1e6).toFixed(1)}M → ${b.toFixed(1)} ₿ (${holder})`, kind: 'issue' });
  }
  for (const [key, d, bonds, holder] of CB_CONV) {
    const s = btcOf[key]; const b = s.b * bonds / s.nominal;
    inst.push({ key, cls: 'btc', unit: 'BTC', t: Date.parse(d), add: -b, label: `Converted: ${bonds.toLocaleString('en-US')} bonds → shares (${holder})`, kind: 'retire' });
  }
  return { t: Date.parse('2025-03-26'), trades: [], holdings: [], shares: [], inst, cash: [], seed: true };
}

// ================================================================ Metaplanet
const MP_SPLIT = Date.UTC(2025, 3, 1); // 10-for-1 stock split effective 1 Apr 2025
const usDate = s => {
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return NaN;
  const mo = +m[1], day = +m[2], y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
  if (mo < 1 || mo > 12 || day < 1 || day > 31) return NaN;
  return Date.UTC(y, mo - 1, day);
};
/**
 * Metaplanet timely disclosure (English) → facts.
 * - "Notice of Additional Purchase of Bitcoin": BTC bought, average yen price, total holdings; the KPI table of total
 *   holdings and issued common shares on each reported date (pre-split notices × 10).
 * - share-count statements ("total number of issued shares … was N", buyback status: outstanding excl. treasury).
 * - share repurchases under the Oct 2026 programme (treasury shares), credit-facility totals ("drawn a total of USD N
 *   million", "approximately US$N million" outstanding).
 */
export function parseMetaplanet(text, t) {
  const f = { t, trades: [], holdings: [], shares: [], inst: [], cash: [], treasury: [] };
  const x10 = t < MP_SPLIT ? 10 : 1;
  const nb = text.match(/Number of Bitcoins? Purchased\s*[：:]\s*([\d,.]+)\s*Bitcoins?\s*Average Purchase Price\s*[：:]\s*([\d,.]+)\s*yen/i);
  if (nb && num(nb[1]) > 0) f.trades.push({ t, btc: num(nb[1]), price: { ccy: 'JPY', v: num(nb[2]) } });
  const tot = text.match(/Total Bitcoin Holdings\s*[：:]\s*([\d,.]+)\s*Bitcoins?/i);
  if (tot) f.holdings.push({ t, btc: num(tot[1]) });
  const q = text.match(/total (?:Bitcoin )?holdings to ([\d,.]+) BTC as of (\w+ \d{1,2}, \d{4})/i);
  if (q) { const dt = parseEnDate(q[2]); if (Number.isFinite(dt)) f.holdings.push({ t: dt, btc: num(q[1]) }); }
  // KPI table: "6/30/2024 9/30/2024 12/23/24 Total Bitcoin Holdings 141.073 398.832 1,761.98 Issued Common Shares 18,169,218 …"
  const tb = text.match(/((?:\d{1,2}\/\d{1,2}\/\d{2,4}\s+){1,8})Total Bitcoin Holdings\s+((?:[\d,.]+\s+){1,8})Issued Common Shares\s+((?:[\d,]+\s+){1,8})/);
  if (tb) {
    const ds = tb[1].trim().split(/\s+/).map(usDate), hs = tb[2].trim().split(/\s+/).map(num), ss = tb[3].trim().split(/\s+/).map(num);
    // share counts only: the table's holdings are quarter-end figures that precede the notice dating the purchase
    ds.forEach((d, i) => { if (Number.isFinite(d) && ss[i] > 0) f.shares.push({ t: d, n: ss[i] * x10 }); });
    void hs;
  }
  for (const m of text.matchAll(/As of (\w+ \d{1,2}, \d{4}),? the (?:total )?number of (?:issued )?shares (?:issued )?(?:was|stood at|stands at)\s*([\d,]{9,})/gi)) { const d = parseEnDate(m[1]); if (Number.isFinite(d)) f.shares.push({ t: d, n: num(m[2]) * x10 }); }
  const ob = text.match(/\(as of (\w+ \d{1,2}, \d{4})\)[^●]*●\s*Total number of outstanding shares \(excluding treasury shares\):\s*([\d,]+)/i);
  if (ob) { const d = parseEnDate(ob[1]); if (Number.isFinite(d)) f.shares.push({ t: d, n: num(ob[2]) }); }
  // monthly exercise reports: "Total number of issued (and outstanding) common shares as of May 31, 2026: N shares (including M treasury shares)"
  for (const m of text.matchAll(/Total number of issued (?:and outstanding )?common shares as of (\w+ \d{1,2}, \d{4}):\s*([\d,]+) shares \(including ([\d,]+) treasury shares\)/gi)) {
    const d = parseEnDate(m[1]); if (Number.isFinite(d)) f.shares.push({ t: d, n: num(m[2]) - num(m[3]), excl: true });
  }
  if (t >= Date.UTC(2026, 9, 14)) {
    const trCum = text.match(/Total cumulative number of shares (?:acquired|repurchased):?\s*([\d,]+) shares/i);
    const tr = trCum || [...text.matchAll(/Total number of shares (?:acquired|repurchased):?\s*([\d,]+) shares/gi)].at(-1);
    if (tr) f.treasury.push({ t, n: num(tr[1]) });
  }
  f.inst.push(...creditFacility(text, t));
  return f;
}
/**
 * Metaplanet's bitcoin-collateralised credit facility: an outstanding total when a notice states one (several phrasings),
 * otherwise a repayment already made ("has repaid US$N million / ¥N billion of borrowings under the Credit Facility").
 * Planned uses ("expected to be applied to the repayment") are not events.
 */
export function creditFacility(text, t) {
  const out = [], mult = u => (/billion/i.test(u || '') ? 1e9 : 1e6);
  // most specific first: a drawdown notice's own running total beats boilerplate repeated from earlier notices
  const totals = [
    /(?:have|has) (?:currently )?drawn down (?:USD|US\$|\$)\s?([\d,.]+)\s*(million|billion)/i,
    /drawn a total of (?:USD|US\$)\s?([\d,.]+)\s*(million|billion) under the/i,
    /under which approximately (?:USD|US\$)\s?([\d,.]+)\s*(million|billion)/i,
    /(?:outstanding (?:balance|borrowings?|amount|principal)|total (?:outstanding )?borrowings?)[^.]{0,80}?(?:Credit Facility|credit facility)[^.]{0,40}?(?:is|was|of|stands at|stood at|totals?|totaling|totalling|amounts to|amounted to)\s*(?:approximately\s*)?(?:USD|US\$)\s?([\d,.]+)\s*(million|billion)/i,
    /(?:USD|US\$)\s?([\d,.]+)\s*(million|billion) (?:remains?|is|are) outstanding under the (?:Credit )?Facility/i,
    /(?:approximately\s*)?(?:USD|US\$)\s?([\d,.]+)\s*(million|billion) (?:had been |has been |is )?drawn as of/i,
  ];
  for (const re of totals) {
    const m = text.match(re);
    if (m) {
      // a balance stated "as of" an earlier date (e.g. a quarter end quoted in a later notice) is dated there
      const near = text.slice(m.index, m.index + m[0].length + 160).match(/as of (today|\w+ \d{1,2},? \d{4})/i);
      const asOf = near && !/today/i.test(near[1]) ? parseEnDate(near[1]) : NaN;
      const when = Number.isFinite(asOf) && asOf <= t ? asOf : t;
      out.push({ key: 'CREDIT-FACILITY', name: 'Credit facility', cls: 'debt', unit: 'USD', t: when, set: num(m[1]) * mult(m[2]), label: `$${+(num(m[1]) * mult(m[2]) / 1e6).toFixed(1)}M outstanding${when < t ? ` (as of ${iso(when)})` : ''}`, kind: 'anchor' });
      return out;
    }
  }
  const rp = text.match(/(?:has|have) (?:now )?(?:repaid|made (?:a )?repayment of)\s*(?:approximately\s*)?(USD|US\$|¥|JPY)\s?([\d,.]+)\s*(million|billion)[^.]{0,80}?(?:Credit Facility|credit facility|borrowings)/i);
  if (rp) {
    const v = num(rp[2]) * mult(rp[3]), ccy = /¥|JPY/i.test(rp[1]) ? 'JPY' : 'USD';
    out.push({ key: 'CREDIT-FACILITY', name: 'Credit facility', cls: 'debt', unit: 'USD', t, ...(ccy === 'USD' ? { add: -v } : { addIn: { ccy, v: -v } }), label: `Repaid ${ccy === 'USD' ? '$' + v / 1e6 + 'M' : '¥' + v / 1e9 + 'B'}`, kind: 'retire' });
  }
  return out;
}
// Debt and preferred history from the issuance / redemption notices (English and, for redemptions announced only in
// Japanese, the TDnet titles). Bonds: EVO FUND bridge bonds (series 2–20), BitBonds (21–24), the ¥52B Euro-Yen CB;
// credit facility drawings; Class B (MERCURY) preferred at ¥1,000 per share (23,610,000 shares, paid 29 Dec 2025).
const MP_BONDS = [
  // series, payment date, amount, ccy, [ [date, amount redeemed | 'all'] … ]
  ['2nd', '2024-06-26', 1e9, 'JPY', [['2024-10-23', 'all']]], ['3rd', '2024-11-18', 1.75e9, 'JPY', [['2025-06-30', 'all']]],
  ['4th', '2024-12-17', 4.5e9, 'JPY', [['2025-01-06', 'all']]], ['5th', '2024-12-20', 5e9, 'JPY', [['2025-01-06', 'all']]],
  ['6th', '2025-02-13', 4e9, 'JPY', [['2025-02-19', 2e9], ['2025-02-21', 'all']]], ['7th', '2025-02-27', 2e9, 'JPY', [['2025-03-04', 'all']]],
  ['8th', '2025-03-12', 2e9, 'JPY', [['2025-03-26', 'all']]], ['9th', '2025-03-18', 2e9, 'JPY', [['2025-04-07', 'all']]],
  ['10th', '2025-03-31', 2e9, 'JPY', [['2025-05-02', 'all']]], ['11th', '2025-04-15', 10e6, 'USD', [['2025-05-02', 'all']]],
  ['12th', '2025-05-02', 3.6e9, 'JPY', [['2025-05-09', 'all']]], ['13th', '2025-05-07', 25e6, 'USD', [['2025-05-13', 'all']]],
  ['14th', '2025-05-08', 21.25e6, 'USD', [['2025-05-15', 'all']]], ['15th', '2025-05-13', 15e6, 'USD', [['2025-05-20', 'all']]],
  ['16th', '2025-05-28', 50e6, 'USD', [['2025-06-25', 'all']]], ['17th', '2025-05-29', 21e6, 'USD', [['2025-06-25', 'all']]],
  ['18th', '2025-06-16', 210e6, 'USD', [['2025-06-25', 'all']]],
  ['19th', '2025-06-30', 30e9, 'JPY', [['2025-07-04', 6e9], ['2025-07-14', 6.75e9], ['2025-08-25', 2.25e9], ['2025-08-26', 3e9], ['2025-08-27', 3e9], ['2025-09-01', 1.5e9], ['2025-10-14', 0.75e9], ['2025-12-29', 'all']]],
  ['20th', '2026-04-24', 8e9, 'JPY', [['2026-11-02', 'all']]],
];
function metaplanetSeeds() {
  const inst = [];
  const ev = (key, name, cls, unit, d, add, label, kind) => inst.push({ key, name, cls, unit, t: Date.parse(d), add, label, kind });
  for (const [s, d, amt, ccy, red] of MP_BONDS) {
    const key = `BOND-${s}`, name = `EVO ${s}`; let left = amt;
    ev(key, name, 'debt', ccy, d, amt, `Issued ${ccy === 'USD' ? '$' + amt / 1e6 + 'M' : '¥' + amt / 1e9 + 'B'}`, 'issue');
    for (const [rd, ra] of red) { const a = ra === 'all' ? left : ra; left -= a; ev(key, name, 'debt', ccy, rd, -a, ra === 'all' ? 'Redeemed in full' : 'Partly redeemed early', 'retire'); }
  }
  ev('LOAN-2024', 'Loan (2024)', 'debt', 'JPY', '2024-08-08', 1e9, 'Borrowed ¥1B to buy bitcoin', 'issue');
  ev('LOAN-2024', 'Loan (2024)', 'debt', 'JPY', '2024-10-01', -1e9, 'Repaid early', 'retire');
  ev('BITBONDS', 'BitBonds', 'debt', 'JPY', '2026-08-13', 0.2e9, 'Inaugural issue, ~¥200M in four series', 'issue');
  ev('CB-2031', 'Euro-yen CB', 'debt', 'JPY', '2026-10-29', 52e9, 'Zero-coupon convertible bonds, ¥52B', 'issue');
  // credit facility (USD): drawdown notices give running totals; quarter-end balance sheets in between (short-term borrowings)
  for (const [d, usd, label] of [['2025-11-04', 100e6, '$100M drawn'], ['2025-11-21', 230e6, '$230M drawn'], ['2025-12-05', 280e6, '$280M drawn'], ['2026-01-30', 355e6, '$355M drawn']])
    inst.push({ key: 'CREDIT-FACILITY', name: 'Credit facility', cls: 'debt', unit: 'USD', t: Date.parse(d), set: usd, label, kind: 'issue' });
  for (const [d, jpyM] of [['2026-03-31', 61074], ['2026-06-30', 67486]])
    inst.push({ key: 'CREDIT-FACILITY', name: 'Credit facility', cls: 'debt', unit: 'USD', t: Date.parse(d), setIn: { ccy: 'JPY', v: jpyM * 1e6 }, label: `¥${(jpyM / 1e3).toFixed(1)}B on the balance sheet`, kind: 'anchor' });
  // paid 29 Dec 2025 (notice of 30 Dec 2025): issued at ¥900, carried at the ¥1,000 a share liquidation preference, as CEBE Tracker does
  ev('PREF-B', 'MERCURY pref.', 'preferred', 'JPY', '2025-12-29', 23610000 * 1000, '23,610,000 Class B shares issued at ¥900 (¥21.2B raised); ¥1,000 a share preference', 'issue');
  return { t: Date.parse('2024-04-01'), trades: [], holdings: [], shares: [], inst, cash: [], treasury: [], seed: true };
}

export const DOC_COMPANIES = {
  ALCPB: {
    name: 'Capital B', ccy: 'EUR', start: '2024-11-01', parse: parseCapitalB, seeds: capitalBSeeds,
    // CEBE Tracker counts 95% of the bitcoin owed on the OCAs (821 ₿ in the Aug 2026 table → 779.95 ₿)
    btcClaimFactor: 0.95, cebeDebtAnchor: true,
    instrumentNames: {}, source: 'Capital B press releases',
    async list(get) {
      const media = [];
      for (let p = 1; p <= 20; p++) {
        let page; try { page = JSON.parse(await get(`https://cptlb.com/wp-json/wp/v2/media?mime_type=application/pdf&per_page=100&page=${p}&_fields=id,date,source_url`)); } catch (e) { if (p > 1 && (e.status === 400 || /\b400\b/.test(e.message))) break; throw e; }
        if (!Array.isArray(page) || !page.length) break;
        media.push(...page);
      }
      // one entry per release: the English PDF of each dated "CP" (communiqué de presse)
      const byRelease = new Map();
      for (const m of media) {
        let file;
        try { file = decodeURIComponent(m.source_url.split('/').pop()); } catch { continue; }
        const d = file.match(/^(\d{4})(\d\d)(\d\d)[-_].*-CP-/); if (!d) continue;
        if (!/-ENG?[-_.]/i.test(file)) continue;
        const date = `${d[1]}-${d[2]}-${d[3]}`; if (date < this.start) continue;
        const key = `${date}|${(file.match(/\d\dh\d\d/) || [''])[0]}|${/AGM|Votaccess|CAPITAL-B-EN/i.test(file) ? file : ''}`;
        const prev = byRelease.get(key);
        if (!prev || m.id > prev.mid) byRelease.set(key, { id: `cb-${m.id}`, mid: m.id, date, title: file, url: m.source_url });
      }
      return [...byRelease.values()].sort((a, b) => a.date.localeCompare(b.date));
    },
  },
  3350: {
    // cacheKey: the cache folder keeps the earlier ticker name, so existing downloads are reused
    name: 'Metaplanet', ccy: 'JPY', cacheKey: 'MTPLF', start: '2024-04-01', parse: parseMetaplanet, seeds: metaplanetSeeds,
    btcClaimFactor: 1, cebeSharesAnchor: true, instrumentNames: {}, source: 'Metaplanet disclosures',
    // English timely disclosures listed on metaplanet.jp (the page embeds the full list as React Server Component data)
    async list(get) {
      const html = await get('https://metaplanet.jp/en/disclosures');
      const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)].map(m => {
        try { return JSON.parse(`"${m[1]}"`); } catch { return ''; }
      }).join('');
      const out = new Map();
      for (const m of chunks.matchAll(/"date":"(\d{4}-\d\d-\d\d)","title":"((?:[^"\\]|\\.)*)","filePath":"([^"]+)","isEnglish":true/g)) {
        if (m[1] < this.start) continue;
        const url = m[3].startsWith('http') ? m[3] : new URL(m[3], 'https://metaplanet.jp').href;
        const id = `mp-${url.split('/').pop().replace(/\.pdf$/, '')}`;
        let title; try { title = JSON.parse(`"${m[2]}"`); } catch { title = m[2]; }
        if (/Shareholder Benefit|Earnings Presentation|Quarterly Report|General Meeting|Reference Documents|Notice of Convocation|Matters For Electronic|Membership Status|Major Shareholder|Unconference|Conference|Appointment|Officer|Director/i.test(title) && !/Purchase of Bitcoin/.test(title)) continue;
        out.set(id, { id, date: m[1], title, url });
      }
      return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
    },
  },
};

// ================================================================ timeline builder
/**
 * docs: [{ id, date, url, title, t, f: facts }]. fxAt(ccy, t) → USD per unit; priceAt(t) → BTC/USD.
 * anchors: [{ t, cashUsd?, debtUsd? }] from CEBE Tracker's latest snapshot.
 */
export function buildDocs(ticker, cfg, docs, fxAt, priceAt = () => null, anchors = []) {
  const D = docs.filter(d => d.f && Number.isFinite(d.t)).sort((a, b) => a.t - b.t);
  const usd = (ccy, v, t) => (ccy === 'USD' ? v : v * (fxAt(ccy, t) || NaN));
  // ---- bitcoin trades: a later document's figure for the same date wins (tables are restated cumulatively)
  const tradeBy = new Map(), holdBy = new Map();
  for (const d of D) {
    for (const x of d.f.trades || []) if (Number.isFinite(x.t)) tradeBy.set(`${iso(x.t)}|${x.key || ''}`, { ...x, url: d.url });
    for (const h of d.f.holdings || []) if (Number.isFinite(h.t)) holdBy.set(iso(h.t), { ...h, url: d.url });
  }
  const trades = [...tradeBy.values()].map(x => ({ t: x.t, btc: x.btc, price: x.price.ccy === 'USD' ? x.price.v : usd(x.price.ccy, x.price.v, x.t), url: x.url, how: 'doc', name: x.name || null }));
  trades.sort((a, b) => a.t - b.t);
  const holds = [...holdBy.values()].sort((a, b) => a.t - b.t);
  for (const h of holds) {
    const held = trades.filter(x => x.t <= h.t).reduce((s, x) => s + x.btc, 0), gap = h.btc - held;
    if (Math.abs(gap) >= 0.5) trades.push({ t: h.t, btc: gap, price: priceAt(h.t), url: h.url, how: 'derived', name: null });
    trades.sort((a, b) => a.t - b.t);
  }
  // ---- shares (latest document's figure per date)
  const shareBy = new Map(); for (const d of D) for (const s of d.f.shares || []) if (Number.isFinite(s.t)) shareBy.set(iso(s.t), { t: s.t, v: s.n, excl: !!s.excl });
  for (const a of anchors) if (Number.isFinite(a.t) && a.shares > 0) shareBy.set(iso(a.t), { t: a.t, v: a.shares, excl: true });
  const shares = [...shareBy.values()].sort((a, b) => a.t - b.t);
  // treasury shares (bought back, not cancelled) are not outstanding; an "excluding treasury" figure already nets them
  const treasury = D.flatMap(d => (d.f.treasury || []).filter(x => Number.isFinite(x.t))).sort((a, b) => a.t - b.t);
  const trAt = t => { let n = 0; for (const x of treasury) { if (x.t <= t) n = x.n; else break; } return n; };
  const sharesAt = t => { const s = [...shares].reverse().find(x => x.t <= t); if (!s) return null; return s.excl ? s.v - Math.max(0, trAt(t) - trAt(s.t)) : s.v - trAt(t); };
  // ---- instruments: per key, add/set events in date order (a set is an absolute balance from a filing table)
  const instEv = new Map();
  for (const d of D) for (const e of d.f.inst || []) { if (!Number.isFinite(e.t)) continue; if (!instEv.has(e.key)) instEv.set(e.key, []); instEv.get(e.key).push({ ...e, url: e.url || d.url, seeded: !!d.f.seed }); }
  for (const a of anchors) if (Number.isFinite(a.t) && a.debtUsd != null) { if (!instEv.has('OTHER-DEBT')) instEv.set('OTHER-DEBT', []); instEv.get('OTHER-DEBT').push({ key: 'OTHER-DEBT', name: 'Other debt', cls: 'debt', unit: 'USD', t: a.t, set: a.debtUsd, label: 'Balance per CEBE Tracker', kind: 'anchor' }); }
  for (const d of D) {
    const c = d.f.instComplete; if (!c?.keys?.length) continue;
    for (const [key, ev] of instEv) if (ev[0].unit === c.unit && !c.keys.includes(key) && ev.some(e => e.t < d.t))
      ev.push({ key, cls: ev[0].cls, unit: c.unit, t: d.t, set: 0, label: 'No longer in the outstanding-bond table (converted or repaid)', kind: 'retire', url: d.url });
  }
  const series = [...instEv.entries()].map(([key, ev]) => {
    // same day: adds before absolute balances, curated (seeded) balances last so they win over a parsed one
    ev.sort((a, b) => a.t - b.t || (a.set != null || a.setIn != null) - (b.set != null || b.setIn != null) || (a.kind === 'retire' && a.set === 0) - (b.kind === 'retire' && b.set === 0) || a.seeded - b.seeded);
    const pts = []; let v = 0;
    for (const e of ev) { if (e.setIn) e.set = usd(e.setIn.ccy, e.setIn.v, e.t); if (e.addIn) e.add = usd(e.addIn.ccy, e.addIn.v, e.t); const prev = v; v = Math.max(0, e.set != null ? e.set : v + (e.add || 0)); e.delta = v - prev; pts.push({ t: e.t, v }); }
    const at = t => { let x = 0; for (const p of pts) { if (p.t <= t) x = p.v; else break; } return x; };
    return { key, name: ev.find(e => e.name)?.name || cfg.instrumentNames[key] || key, cls: ev[0].cls, unit: ev[0].unit, rate: ev.find(e => e.rate != null)?.rate ?? null, ev, pts, at };
  });
  const factor = cfg.btcClaimFactor ?? 1;
  const claimUsd = (s, t) => s.unit === 'BTC' ? 0 : usd(s.unit, s.at(t), t);
  // ---- cash (absolute anchors in any currency; CEBE's latest snapshot last)
  const cash = []; for (const d of D) for (const c of d.f.cash || []) if (Number.isFinite(c.t)) cash.push({ t: c.t, v: c.v, ccy: c.ccy });
  for (const a of anchors) if (Number.isFinite(a.t) && a.cashUsd != null) cash.push({ t: a.t, v: a.cashUsd, ccy: 'USD' });
  cash.sort((a, b) => a.t - b.t);
  const cashAt = t => { let c = null; for (const x of cash) { if (x.t <= t) c = x; else break; } return c ? usd(c.ccy, c.v, t) : 0; };
  // ---- rows
  const dates = [...new Set([...trades.map(x => x.t), ...shares.map(s => s.t), ...treasury.map(x => x.t), ...series.flatMap(s => s.pts.map(p => p.t)), ...cash.map(c => c.t)])].sort((a, b) => a - b);
  const rows = []; let held = 0, ti = 0;
  for (const t of dates) {
    while (ti < trades.length && trades[ti].t <= t) held += trades[ti++].btc;
    const sh = sharesAt(t);
    if (!(held > 0) || !sh) continue;
    const sum = cls => series.filter(s => s.cls === cls).reduce((a, s) => a + claimUsd(s, t), 0);
    rows.push({ snapshot_date: iso(t), btc_holdings: Math.round(held * 1e8) / 1e8, shares_outstanding: sh,
      debt_usd: Math.round(sum('debt')), preferred_usd: Math.round(sum('preferred')), cash_usd: Math.round(cashAt(t)), strc_holdings_usd: 0,
      btc_claim_static: Math.round(series.filter(s => s.unit === 'BTC').reduce((a, s) => a + s.at(t), 0) * factor * 1e4) / 1e4, data_quality: cfg.source });
  }
  // ---- deals
  const deals = trades.filter(x => x.price > 0).map((x, i) => ({
    deal_id: `${ticker}-P${i + 1}`, ticker, reported_date: iso(x.t), event_date: iso(x.t), deal_type: x.btc < 0 ? 'btc_sale' : 'btc_purchase', direction: x.btc < 0 ? 'sell' : 'buy',
    btc_amount: Math.abs(x.btc), btc_price: x.price, display_name: x.name, data_quality: x.how === 'derived' ? `${cfg.source} (derived from holdings)` : cfg.source, superseded: false, source_url: x.url,
  }));
  // ---- per-instrument layers ($ value; bitcoin-denominated ones marked weekly at the BTC price)
  const instruments = [];
  for (const s of series) {
    const first = s.pts[0]?.t; if (first == null) continue;
    const valAt = t => (s.unit === 'BTC' ? s.at(t) * factor * (priceAt(t) || 0) : claimUsd(s, t));
    // yen / euro layers are re-valued on every row date (as the rows are), so the stack always adds up to the net line
    const ts = s.unit === 'BTC' ? [] : s.unit === 'USD' ? s.pts.map(p => p.t) : [...new Set([...s.pts.map(p => p.t), ...dates.filter(t => t >= first)])];
    if (s.unit === 'BTC') { const end = Math.max(...s.pts.map(p => p.t)), alive = s.pts.at(-1).v > 0; for (let t = first; t <= (alive ? Date.now() : end); t += 7 * DAY) ts.push(t); ts.push(...s.pts.map(p => p.t)); }
    ts.sort((a, b) => a - b);
    const points = []; let last = null;
    for (const t of ts) { const v = Math.round(valAt(t)); if (last === null || Math.abs(v - last) > 0.5) { points.push({ date: iso(t), v }); last = v; } }
    const evOut = s.ev.filter(e => e.kind !== 'anchor' && Math.abs(e.delta || 0) > 0).map(e => ({ date: iso(e.t), amt: Math.round((e.delta ?? 0) * (s.unit === 'BTC' ? factor * (priceAt(e.t) || 0) : (s.unit === 'USD' ? 1 : fxAt(s.unit, e.t) || 0))), label: e.label, kind: e.kind, url: e.url || null }));
    instruments.push({ key: s.key, name: s.name, cls: s.cls === 'btc' ? 'debt' : s.cls, rate: s.rate, points, events: evOut });
    for (const e of evOut) deals.push({ deal_id: `${ticker}-O${deals.length + 1}`, ticker, reported_date: e.date, event_date: e.date,
      deal_type: e.amt >= 0 ? `${s.cls === 'preferred' ? 'preferred' : 'debt'}_issuance` : `${s.cls === 'preferred' ? 'preferred_repurchase' : 'debt_retirement'}`, direction: e.amt >= 0 ? 'raise' : 'retire',
      claims_added_usd: e.amt, claims_class: s.cls === 'preferred' ? 'preferred' : 'debt', display_name: `${s.name}: ${e.label}`, rate: s.rate, instrument_id: s.key, data_quality: cfg.source, superseded: false, source_url: e.url });
  }
  const bad = rows.find(r => !['btc_holdings', 'shares_outstanding', 'debt_usd', 'preferred_usd', 'cash_usd', 'btc_claim_static'].every(k => Number.isFinite(r[k])));
  if (bad) throw new Error(`non-numeric balance on ${bad.snapshot_date} (missing exchange rate?)`);
  return { ticker, source: 'docs', rows, deals, costBasis: [], instruments, builtAt: Date.now(),
    coverage: { filings: D.filter(d => !d.f.seed).length, purchases: trades.filter(x => x.btc > 0).length, firstRow: rows[0]?.snapshot_date, lastRow: rows.at(-1)?.snapshot_date } };
}

// ================================================================ sync (fetch + cache)
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) BtcTreasuryAnalyzer/1.0';
async function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try { await fsp.writeFile(tmp, content); await fsp.rename(tmp, file); }
  catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
}
const RETRY_STATUS = new Set([429, 502, 503, 504]);
export class DocSync {
  constructor({ cacheDir, log = () => {}, fetchImpl = fetch, minGapMs = 250, extract = pdfText, maxRetries = 2 }) {
    this.dir = path.join(cacheDir, 'docs'); fs.mkdirSync(this.dir, { recursive: true });
    this.log = log; this.fetch = fetchImpl; this.gap = minGapMs; this.extract = extract; this.maxRetries = maxRetries;
    this.status = {}; this.data = {}; this.docs = {}; this.lastReq = 0;
  }
  async req(url, { bytes = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      const next = Math.max(Date.now(), this.lastReq + this.gap);
      this.lastReq = next;
      const wait = next - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      let r;
      try {
        r = await this.fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(45000) });
      } catch (err) {
        if (attempt < this.maxRetries) { await new Promise(res => setTimeout(res, this.gap === 0 ? 0 : 400 * (attempt + 1))); continue; }
        throw err;
      }
      if (!r.ok) {
        if (RETRY_STATUS.has(r.status) && attempt < this.maxRetries) {
          const ra = Number(r.headers?.get?.('retry-after'));
          const delay = this.gap === 0 ? 0 : (Number.isFinite(ra) && ra > 0 ? Math.min(5000, ra * 1000) : 500 * (attempt + 1));
          await r.body?.cancel?.().catch(() => {});
          if (delay > 0) await new Promise(res => setTimeout(res, delay));
          continue;
        }
        r.body?.cancel?.().catch(() => {});
        const e = new Error(`${r.status} ${url}`); e.status = r.status; throw e;
      }
      return bytes ? Buffer.from(await r.arrayBuffer()) : r.text();
    }
  }
  async sync(ticker, { fxAt, priceAt, anchors = [] } = {}) {
    const cfg = DOC_COMPANIES[ticker]; if (!cfg) return null;
    if (this.status[ticker]?.running) return this.status[ticker].promise;
    const st = this.status[ticker] = { running: true, done: 0, total: 0, errors: 0, failed: [], started: Date.now(), lastSync: this.status[ticker]?.lastSync || null };
    st.promise = (async () => {
      try {
        if (!(fxAt?.(cfg.ccy, Date.now()) > 0)) throw new Error(`no ${cfg.ccy}/USD exchange rate`);
        const list = await cfg.list.call(cfg, u => this.req(u));
        st.total = list.length;
        const dir = path.join(this.dir, cfg.cacheKey || ticker); await fsp.mkdir(dir, { recursive: true });
        const docs = [];
        for (const it of list) {
          const safe = /^[\w.-]{1,90}$/.test(it.id) ? it.id : crypto.createHash('sha1').update(it.id).digest('hex').slice(0, 24);
          const file = path.join(dir, `${safe}.json`);
          let c = null;
          try { c = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { /* not cached */ }
          if (!c) {
            try { c = { id: it.id, url: it.url, text: await this.extract(await this.req(it.url, { bytes: true })) }; if (!c.text) throw new Error('PDF yielded empty text'); await writeFileAtomic(file, JSON.stringify(c)); }
            catch (e) { st.errors++; st.failed.push({ date: it.date, title: it.title, url: it.url, error: String(e.message).slice(0, 200) }); this.log(`${ticker} ${it.url}: ${e.message}`); }
          }
          if (c?.text) { const t = Date.parse(it.date + 'T00:00:00Z'); docs.push({ ...it, t, f: cfg.parse(c.text, t, it) }); }
          st.done++;
        }
        const seed = cfg.seeds?.(); if (seed) docs.push({ id: 'seed', date: iso(seed.t), url: null, title: 'seed', t: seed.t, f: seed });
        this.docs[ticker] = docs;
        this.data[ticker] = buildDocs(ticker, cfg, docs, fxAt, priceAt, anchors);
        st.lastSync = Date.now();
      } catch (e) { st.error = String(e.message); this.log(`${ticker} sync failed: ${e.message}`); }
      finally { st.running = false; }
      return this.data[ticker];
    })();
    return st.promise;
  }
  get(ticker) { return this.data[ticker] || null; }
  progress(ticker) { const s = this.status[ticker]; return s ? { running: s.running, done: s.done, total: s.total, errors: s.errors, failed: (s.failed || []).slice(0, 20), error: s.error || null, lastSync: s.lastSync || null } : null; }
}
