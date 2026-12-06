// SEC EDGAR auto-pull for Bitcoin treasury companies.
// Reads weekly 8-Ks (BTC purchases, holdings, ATM sales, preferred buybacks, USD reserve, Strive's snapshot tables),
// 8-K note / preferred offering announcements, 10-Q/10-K cover-page share counts and XBRL company facts,
// then rebuilds CEBE-style snapshot rows and deal events (same shape as CEBE's history.json / deals.json).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const SEC = 'https://www.sec.gov/Archives/edgar/data';
export const EDGAR_COMPANIES = {
  MSTR: { cik: 1050446, start: '2020-07-15', // includes the Q2-2020 10-Q cover (shares as of Jul 20, 2020), before the first purchase
    prefs: ['STRF', 'STRC', 'STRE', 'STRK', 'STRD'], common: 'MSTR', reportsCostBasis: true,
    instrumentRates: { STRF: 10, STRC: 'variable', STRE: 10, STRK: 8, STRD: 10 },
    instrumentNames: { STRF: 'STRF · Strife', STRC: 'STRC · Stretch', STRE: 'STRE · Stream (€)', STRK: 'STRK · Strike', STRD: 'STRD · Stride' },
    // 2020 facts the weekly parser cannot see (the Dec 2020 purchase was announced by press release only, no 8-K)
    seeds: {
      anchors: [
        { field: 'btc', date: '2020-08-11', v: 21454, cost: 250e6, src: '8-K 2020-08-11: 21,454 BTC for $250M', url: `${SEC}/1050446/000119312520215604/` },
        { field: 'btc', date: '2020-12-31', v: 70469, cost: 1.125e9, src: '10-K FY2020: ~70,469 BTC, $1.125B aggregate cost', url: `${SEC}/1050446/000156459021005783/mstr-10k_20201231.htm` },
      ],
      purchases: [
        { date: '2020-12-21', btc: 29645, price: 650e6 / 29645, src: '10-K FY2020: Q4-2020 purchases with the $650M 2025-note proceeds (70,469 − 40,824 BTC, $1.125B − $475M); completed Dec 21, 2020', url: `${SEC}/1050446/000156459021005783/mstr-10k_20201231.htm` },
      ],
    } },
  ASST: {
    cik: 1920406, start: '2025-09-01', prefs: ['SATA', 'SATS'], common: 'ASST', noteRegex: false, defaultPreferred: 'SATA',
    instrumentRates: { SATA: 'variable', SATS: 15, SEMLER: 4.25 }, instrumentAliases: { SEMLERCONVERTIBLENOTES: 'SEMLER' }, instrumentNames: { SATA: 'SATA', SATS: 'SATS', SEMLER: 'Semler 4.25% Convertible Notes 2030', 'COINBASE-LOAN': 'Semler Coinbase loan' },
    prefLiquidationPerShareConcept: { concept: 'TemporaryEquitySharesOutstanding', perShare: 100 },
    // Facts read from Strive's filings that the weekly 8-K parser cannot reach (pre-weekly-table era, merger, notes exchange).
    // postSplit: counts already restated for the 1:20 reverse split of 6 Feb 2026.
    seeds: {
      anchors: [
        { field: 'btc', date: '2025-09-12', v: 70, src: '8-K 2025-09-22: 5,886 BTC held less the 5,816 just bought = 70 BTC contributed at the 12 Sep 2025 merger close', url: `${SEC}/1920406/000095010325011965/` },
        { field: 'btc', date: '2025-09-22', v: 5886, src: '8-K 2025-09-22 (5,816 BTC purchase; total 5,886)', url: `${SEC}/1920406/000095010325011965/` },
        { field: 'btc', date: '2025-11-09', v: 7525, cost: 853218300, src: '8-K 2025-11-11: holdings ~7,525 BTC, total cost $853,218,300 (after 1,567.2 BTC bought Oct 28 – Nov 9)', url: `${SEC}/1920406/000114036125041298/ny20056805x11_8k.htm` },
        { field: 'btc', date: '2025-12-31', v: 7627, cost: 863.0e6, src: '10-K FY2025: ~7,627 BTC, $863.0M cost', url: `${SEC}/1920406/000162828026019879/asst-20251231.htm` },
        { field: 'btc', date: '2026-03-17', v: 13628, src: '10-K FY2025: 13,628 BTC as of Mar 17, 2026', url: `${SEC}/1920406/000162828026019879/asst-20251231.htm` },
        { field: 'btc', date: '2026-03-31', v: 13628, src: '10-Q Q1 2026', url: `${SEC}/1920406/000162828026034805/asst-20260331.htm` },
        { field: 'btc', date: '2026-05-12', v: 15009, src: '10-Q Q1 2026: 15,009 BTC as of May 12, 2026', url: `${SEC}/1920406/000162828026034805/asst-20260331.htm` },
        // treasury start: Asset Entities merger + PIPE closed 12 Sep 2025 (pre-split counts; the builder divides by 20)
        { field: 'shares', date: '2025-09-12', v: 624698859, src: '10-Q Q3 2025 statement of equity (successor, from 12 Sep 2025): 16,624,395 A + 248,911,564 B at merger close + 359,162,900 A issued (PIPE); excludes the 42,154,211 warrant exercises booked later in the period', url: `${SEC}/1920406/000162828025052343/asst-20250930.htm` },
        { field: 'shares', date: '2025-09-30', v: 666853070, src: '10-Q Q3 2025 balance sheet: 448,817,597 A + 218,035,473 B', url: `${SEC}/1920406/000162828025052343/asst-20250930.htm` },
        { field: 'shares', date: '2025-12-31', v: 44713285, postSplit: true, src: '10-Q Q1 2026 equity statement: 34,936,745 A + 9,776,540 B', url: `${SEC}/1920406/000162828026034805/asst-20260331.htm` },
        { field: 'shares', date: '2026-03-31', v: 69158785, postSplit: true, src: '10-Q Q1 2026 equity statement: 59,286,628 A + 9,872,157 B', url: `${SEC}/1920406/000162828026034805/asst-20260331.htm` },
        { field: 'pref', inst: 'SATA', date: '2025-12-31', v: 2012729 * 100, src: '10-Q Q1 2026: 2,012,729 SATA × $100', url: `${SEC}/1920406/000162828026034805/asst-20260331.htm` },
        { field: 'pref', date: '2025-09-30', v: 0, src: 'no preferred before SATA IPO (Nov 2025)' },
        { field: 'debt', date: '2025-09-30', v: 0, src: 'no debt before Semler merger' },
        { field: 'cash', date: '2025-12-31', v: 67.5e6, src: '10-K FY2025', url: `${SEC}/1920406/000162828026019879/asst-20251231.htm` },
        { field: 'debt', inst: 'SEMLER', date: '2026-10-23', v: 0, src: '424B5 2026-10-26: no consolidated indebtedness as of Oct 23, 2026' },
      ],
      deltas: [
        { field: 'shares', date: '2026-01-16', v: 16090786, postSplit: true, name: 'Semler Scientific merger: 16,090,786 Class A shares', src: '10-Q Q1 2026 equity statement' },
        { field: 'pref', inst: 'SATA', label: 'IPO (2,000,000 sh)', date: '2025-11-10', v: 200e6, cls: 'preferred', name: 'SATA IPO (2,000,000 sh × $100)', rate: 12, src: '8-K 2025-11-10' },
        { field: 'debt', inst: 'SEMLER', label: 'Assumed in Semler merger', date: '2026-01-16', v: 100e6, cls: 'debt', name: 'Semler 4.25% Convertible Notes due 2030 (assumed)', rate: 4.25, src: '8-K 2026-01-16', url: `${SEC}/1920406/000095010326000616/` },
        { field: 'debt', inst: 'COINBASE-LOAN', label: 'Assumed in Semler merger', date: '2026-01-16', v: 20.31e6, cls: 'debt', name: 'Semler Coinbase loan (assumed)', src: '10-Q Q1 2026 cash-flow: extinguished $20.3M' },
        { field: 'debt', inst: 'SEMLER', label: '$90M exchanged for SATA', date: '2026-01-27', v: -90e6, cls: 'debt', name: '$90M Semler notes exchanged for ~930k SATA', src: '8-K 2026-01-28' },
        { field: 'pref', inst: 'SATA', label: 'Issued in notes exchange', date: '2026-01-27', v: 93e6, cls: 'preferred', name: 'SATA issued in notes exchange (~930,000 sh)', rate: 13, src: '8-K 2026-01-28' },
        { field: 'debt', inst: 'COINBASE-LOAN', label: 'Extinguished', date: '2026-03-31', v: -20.31e6, cls: 'debt', name: 'Coinbase loan extinguished (Q1 2026)', src: '10-Q Q1 2026' },
      ],
      purchases: [
        { date: '2025-09-22', btc: 5816, price: 116047, src: '8-K 2025-09-22; XBRL PaymentForAcquisitionCryptoAsset Q3 2025 = $675.0M' },
      ],
      // period totals the issuer reported; residual purchases inside the window are priced so the window matches
      aggregates: [
        { from: '2026-01-01', to: '2026-03-17', btc: 953, price: 81092, src: '10-K FY2025: 953 BTC purchased Jan 1–Mar 17, 2026 at ~$81,092' },
      ],
      acquisitions: [
        { date: '2025-09-12', btc: 70, name: 'BTC held by Strive at the Asset Entities merger close (5,886 − 5,816)', src: '8-K 2025-09-22' },
        { date: '2026-01-16', btc: 5048, name: 'Acquired via Semler Scientific merger (5,048 BTC)', src: '10-K FY2025' },
      ],
    },
  },
};
const RELEVANT_ITEMS = /(^|,)(1\.01|2\.01|2\.03|3\.02|3\.03|5\.03|7\.01|8\.01)(,|$)/;
const MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };
const DATE_RE = '(January|February|March|April|May|June|July|August|September|October|November|December)\\s+(\\d{1,2})\\s*,\\s*(\\d{4})';
const PARSER_VERSION = 20;
const DAY = 864e5;

const iso = t => new Date(t).toISOString().slice(0, 10);
const num = s => {
  if (s == null) return null;
  const str = String(s).trim().replace(/[$,\s]/g, '');
  const m = str.match(/^\(?(-?\d+(?:\.\d+)?|\.\d+)\)?$/);
  if (!m) return null;
  const neg = str.startsWith('(') && str.endsWith(')');
  const v = parseFloat(m[1]);
  return Number.isFinite(v) ? (neg && v > 0 ? -v : v) : null;
};
const scale = u => (!u ? 1 : /billion/i.test(u) ? 1e9 : /million/i.test(u) ? 1e6 : /thousand/i.test(u) ? 1e3 : 1);
function parseDate(str) { const m = String(str).match(new RegExp(DATE_RE, 'i')); return m ? Date.UTC(+m[3], MONTHS[m[1].toLowerCase()], +m[2]) : null; }
function allDates(str) { return [...String(str).matchAll(new RegExp(DATE_RE, 'gi'))].map(m => Date.UTC(+m[3], MONTHS[m[1].toLowerCase()], +m[2])); }

function decode(s) {
  return s.replace(/&nbsp;|&#160;|&#xa0;/gi, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;|&#x2019;|&#39;|&#x27;|&apos;/gi, '’')
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;|&quot;|&#x201[cd];/gi, '"')
    .replace(/&#8212;|&mdash;|&#x2014;/gi, '—').replace(/&#8211;|&ndash;|&#x2013;/gi, '–')
    .replace(/&#36;|&#x24;/gi, '$').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(?:x[0-9a-f]+|\d+);/gi, ' ');
}
const cellText = h => decode(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
export function htmlToTables(html) {
  const out = [];
  for (const t of html.match(/<table[\s\S]*?<\/table>/gi) || []) {
    const rows = [];
    for (const tr of t.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
      const cells = (tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map(cellText).filter(c => c && !/^[$%)(]$/.test(c));
      if (cells.length) rows.push(cells);
    }
    if (rows.length) out.push(rows);
  }
  return out;
}
export function htmlToText(html) {
  return decode(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<\/(p|div|tr|li|h\d)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n');
}

// ---------------------------------------------------------------- 8-K parser
export function parse8K(html, filingDate, cfg) {
  const fd = Date.parse(filingDate + 'T00:00:00Z');
  const tables = htmlToTables(html);
  const text = htmlToText(html).replace(/\s+/g, ' ');
  const f = { purchases: [], holdings: [], cash: [], strc: [], shares: [], sharesDelta: [], pref: [], prefShares: [], notes: [] };
  const seenPurch = new Set();
  // a weekly figure dated long before its own filing is almost always a year typo in the release
  // (Strive, 16 Jan 2026: "12,797.9 bitcoins as of January 16, 2025") → same day in the filing's year, else drop
  const sane = t => {
    if (!t || t >= fd - 120 * DAY) return t;
    const d = new Date(t), y = new Date(fd).getUTCFullYear();
    for (const yy of [y, y - 1]) { const c = Date.UTC(yy, d.getUTCMonth(), d.getUTCDate()); if (c <= fd + 5 * DAY && c >= fd - 60 * DAY) return c; }
    return null;
  };
  const addPurchase = (t, btc, price, how) => {
    t = sane(t);
    if (!(btc > 0 && price > 1000 && price < 1e7 && t)) return;
    const k = `${t}|${Math.round(btc)}`; if (seenPurch.has(k)) return; seenPurch.add(k);
    f.purchases.push({ t, btc, price, how });
  };

  // ---- tables
  for (const rows of tables) {
    const flat = rows.map(r => r.join(' | ')).join('\n');
    const periodRow = rows.find(r => /During Period|As of/i.test(r.join(' ')));
    const dts = periodRow ? allDates(periodRow.join(' ')) : [];
    const asOf = sane(dts.length ? dts[dts.length - 1] : fd) ?? fd;
    // Strategy: BTC purchased/acquired table
    const hi = rows.findIndex(r => r.some(c => /^BTC (Purchased|Acquired)/i.test(c)) && r.some(c => /Aggregate BTC Holdings/i.test(c)));
    if (hi >= 0 && rows[hi + 1]) {
      const v = rows[hi + 1].map(num);
      const pMult = /in billions/i.test(rows[hi][1] || '') ? 1e9 : 1e6;
      if (v.length >= 4 && v[0] != null) {
        if (v[0] > 0) addPurchase(asOf, v[0], v[2] ?? (v[1] * pMult) / v[0], 'table');
        if (v[3] > 0) f.holdings.push({ t: asOf, btc: v[3], cost: v[4] != null ? v[4] * (/in millions/i.test(rows[hi][4] || '') ? 1e6 : 1e9) : null });
      }
    }
    // Strategy (Oct 2026 split layout): one small table per period — "BTC Acquired | Aggregate Purchase Price (in millions) | Average"
    // and separately "Aggregate BTC Holdings | Aggregate Purchase Price (in billions) | Average", each under its own date row
    if (hi < 0) {
      const ph = rows.findIndex(r => /^BTC (Purchased|Acquired)/i.test(r[0] || '') && !r.some(c => /Aggregate BTC Holdings/i.test(c)));
      if (ph >= 0 && rows[ph + 1]) {
        const v = rows[ph + 1].map(num);
        const pMult = /in billions/i.test(rows[ph][1] || '') ? 1e9 : 1e6;
        if (v[0] > 0) addPurchase(asOf, v[0], v[2] ?? (v[1] * pMult) / v[0], 'table');
      }
      const hh = rows.findIndex(r => /^Aggregate BTC Holdings/i.test(r[0] || ''));
      if (hh >= 0 && rows[hh + 1]) {
        const v = rows[hh + 1].map(num);
        if (v[0] > 0) f.holdings.push({ t: asOf, btc: v[0], cost: v[1] != null ? v[1] * (/in millions/i.test(rows[hh][1] || '') ? 1e6 : 1e9) : null });
      }
    }
    // Strategy: ATM table (shares sold + notional per security)
    if (rows.some(r => r[0] === 'Security') && /Shares Sold/i.test(flat)) {
      for (const r of rows) {
        const m = r[0].match(/^([A-Z]{3,5}) Stock/); if (!m) continue;
        const sold = num(r[1]) || 0, notional = num(r[2]);
        if (m[1] === cfg.common) { if (sold) f.sharesDelta.push({ t: asOf, t0: dts.length > 1 ? dts[0] : null, n: sold, how: 'atm' }); }
        else if (cfg.prefs.includes(m[1]) && notional) f.pref.push({ t: asOf, usd: notional * 1e6, sec: m[1], kind: 'atm', name: `${m[1]} ATM sales` });
      }
    }
    // Strategy (2025 format): "ATM Program Summary" — "STRK ATM | 276,071 STRK Shares | $27.6 | ..."
    if (/ATM Program Summary/i.test(flat)) {
      for (const r of rows) {
        if (!/ATM$/i.test(r[0]) || !r[1]) continue;
        const m = r[1].match(/([\d,]+)\s+([A-Z]{3,5})\s+Shares/); if (!m) continue;
        const n = num(m[1]), sec = m[2], notional = num(r[2]);
        if (sec === cfg.common) { if (n) f.sharesDelta.push({ t: asOf, t0: dts.length > 1 ? dts[0] : null, n, how: 'atm' }); }
        else if (cfg.prefs.includes(sec) && notional) f.pref.push({ t: asOf, usd: notional * 1e6, sec, kind: 'atm', name: `${sec} ATM sales` });
      }
    }
    // Strategy: repurchase table
    if (/Shares Repurchased/i.test(flat)) {
      for (const r of rows) {
        const m = r[0].match(/^([A-Z]{3,5}) Stock/); if (!m) continue;
        const n = num(r[1]) || 0; if (!n) continue;
        if (m[1] === cfg.common) f.sharesDelta.push({ t: asOf, n: -n, how: 'buyback' });
        else if (cfg.prefs.includes(m[1])) f.pref.push({ t: asOf, usd: -n * 100, sec: m[1], kind: 'repurchase', name: `${m[1]} repurchases` });
      }
    }
    // Strive-style snapshot table: "As of X | As of Y | Change"
    if (rows[0] && rows[0].filter(c => /^As of/i.test(c)).length >= 1 && rows.some(r => /^Bitcoin held/i.test(r[0]))) {
      const hdr = rows[0].filter(c => /^As of/i.test(c));
      const col = hdr.length >= 2 ? 1 : 0; // value column for the latest date
      const t = sane(parseDate(hdr[hdr.length - 1])) ?? fd;
      for (const r of rows) {
        const vals = r.slice(1).map(num).filter(v => v != null);
        const v = vals[col]; if (v == null) continue;
        if (/^Bitcoin held/i.test(r[0])) f.holdings.push({ t, btc: v });
        else if (/^Cash and cash equivalents/i.test(r[0])) f.cash.push({ t, usd: v * (/thousand/i.test(r[0]) ? 1e3 : /million/i.test(r[0]) ? 1e6 : 1) });
        else if (/^Fair value of STRC/i.test(r[0])) f.strc.push({ t, usd: v * (/thousand/i.test(r[0]) ? 1e3 : /million/i.test(r[0]) ? 1e6 : 1) });
        else if (/^Effective Common Shares Outstanding/i.test(r[0])) f.shares.push({ t, n: v, how: '8-K table' });
        else { const m = r[0].match(/^([A-Z]{4}) Stock$/); if (m && cfg.prefs.includes(m[1])) f.prefShares.push({ t, sec: m[1], n: v }); }
      }
    }
  }

  // ---- prose
  // purchases: "... during the period between X and Y, <co> acquired approximately 12,000 bitcoins for approximately $821.7 million ... average price of approximately $68,477 per bitcoin"
  const sentences = text.split(/(?<=\.)\s+(?=[A-Z(“"])/);
  for (const s of sentences) {
    if (!/bitcoin/i.test(s)) continue;
    // "acquired 12,000 bitcoins", "completed its acquisition of 16,796 additional bitcoins" (Sep 2020)
    const buy = s.match(/(?:acquired|purchased|bought|acquisition of|purchase of)\s+(?:an aggregate of\s+)?(?:approximately\s+)?([\d,]+(?:\.\d+)?)\s+(?:additional\s+)?(?:bitcoins?|BTC)\b/i);
    if (buy && !/held an aggregate|holds an aggregate|which were acquired|a total of\s*$/i.test(s.slice(0, s.indexOf(buy[0])))) {
      const btc = num(buy[1]);
      const avg = s.match(/average (?:purchase )?price of (?:approximately )?\$([\d,]+(?:\.\d+)?)\s+per bitcoin/i);
      const agg = s.match(/for (?:an aggregate (?:purchase price )?of )?(?:approximately )?\$([\d,.]+)\s*(million|billion)/i) || s.match(/aggregate purchase price of (?:approximately )?\$([\d,.]+)\s*(million|billion)/i);
      const price = avg ? num(avg[1]) : agg ? (num(agg[1]) * scale(agg[2])) / btc : null;
      addPurchase(periodEnd(s) ?? fd, btc, price, 'prose');
    }
    // "holds an aggregate of 40,824 bitcoins", "has purchased a total of 38,250 bitcoins" (Sep 2020)
    const held = s.match(/(?:held|holds|holding|now owns|owned|(?:has|have) (?:purchased|acquired) a total of)\s+(?:an aggregate of\s+|a total of\s+)?(?:approximately\s+)?([\d,]+(?:\.\d+)?)\s+(?:bitcoins?|BTC)\b/i);
    if (held) {
      const dts = allDates(s), asOfHeld = s.match(new RegExp(`as of ${DATE_RE}`, 'i'));
      const aggc = s.slice(s.indexOf(held[0])).match(/aggregate purchase price of (?:approximately )?\$([\d,.]+)\s*(million|billion)/i);
      const ht = sane(asOfHeld ? parseDate(asOfHeld[0]) : dts.length ? dts.at(-1) : fd);
      if (ht) f.holdings.push({ t: ht, btc: num(held[1]), cost: aggc ? num(aggc[1]) * scale(aggc[2]) : null });
    }
  }
  // ATM sales in prose (Strategy, 2023 – early 2025, before the ATM table): "during the period between November 18, 2024
  // and November 24, 2024, the Company had sold an aggregate of 5,597,849 Shares under the Sales Agreement". Only a
  // dated weekly period counts (never a cumulative "as of" total); tables, where present, take precedence.
  if (!f.sharesDelta.length) {
    const seenAtm = new Set();
    for (const s of sentences) {
      const m = s.match(/(?:had )?(?:issued and )?sold an aggregate of ([\d,]+) (?:Shares|shares)(?: of (?:its |the Company[’']s )?class A common stock)?[^.]{0,80}?(?:under|pursuant to) (?:the|its) (?:[\w-]+ )?(?:Sales Agreement|sales agreement|Equity Distribution Agreement)/i);
      if (!m) continue;
      // "as of November 10, 2024, the Company had sold an aggregate of 7,854,647 Shares": counted only when the same filing
      // reports a purchase period ending that day ("between October 31, 2024 and November 10, 2024"), which it then spans
      let pm = s.match(new RegExp(`between ${DATE_RE}\\s*,?\\s*and ${DATE_RE}`, 'i'));
      if (!pm) {
        // "as of" totals are usually cumulative since the agreement began (26 Feb 2024: 1,272,077 Shares since 30 Nov 2023);
        // accept one only when its proceeds equal this filing's bitcoin purchases for the period ending that day
        const asOf = s.match(new RegExp(`as of ${DATE_RE}`, 'i')); if (!asOf) continue;
        pm = [...text.matchAll(new RegExp(`between ${DATE_RE}\\s*,?\\s*and ${DATE_RE}`, 'gi'))].find(x => x[4] === asOf[1] && x[5] === asOf[2] && x[6] === asOf[3]);
        if (!pm) continue;
        const pr = s.match(/proceeds[^.]{0,120}?of approximately \$([\d.,]+)\s*(million|billion)/i);
        const tEnd = Date.UTC(+pm[6], MONTHS[pm[4].toLowerCase()], +pm[5]);
        const spent = f.purchases.filter(p => p.t === sane(tEnd)).reduce((x, p) => x + p.btc * p.price, 0);
        if (!pr || !(spent > 0) || Math.abs(num(pr[1]) * scale(pr[2]) / spent - 1) > 0.1) continue;
      }
      const t0 = Date.UTC(+pm[3], MONTHS[pm[1].toLowerCase()], +pm[2]), t = sane(Date.UTC(+pm[6], MONTHS[pm[4].toLowerCase()], +pm[5])), n = num(m[1]);
      if (!t || !(n > 0) || seenAtm.has(`${t}|${n}`)) continue; seenAtm.add(`${t}|${n}`);
      f.sharesDelta.push({ t, t0, n, how: 'atm-prose' });
    }
  }
  // USD reserve / USD cash (Strategy)
  const ur = text.match(new RegExp(`As of ${DATE_RE}, the balances? of the USD Reserve(?: and USD Cash)? (?:were|was) \\$([\\d.,]+) (billion|million)(?:,? and \\$([\\d.,]+) (billion|million))?`, 'i'));
  const urT = ur ? sane(Date.UTC(+ur[3], MONTHS[ur[1].toLowerCase()], +ur[2])) : null;
  if (ur && urT) f.cash.push({ t: urT, usd: num(ur[4]) * scale(ur[5]) + (ur[6] ? num(ur[6]) * scale(ur[7]) : 0) });
  // convertible / secured notes issued
  const noteRe = /(?:completed|closed|consummated|issued)[^.]{0,200}?\$([\d.,]+)(?:\s*(million|billion))? (?:in )?aggregate principal amount of (?:its |the Company’s |the Company's )?([\d.]+%)\s+(convertible senior notes|senior secured notes|convertible notes|senior notes)\s+due\s+(\d{4})/gi;
  const noteRe2 = /(?:completed|closed)[^.]{0,120}?offering of (?:its |the )?([\d.]+%)\s+(convertible senior notes|senior secured notes)\s+due\s+(\d{4})[^]{0,600}?\$([\d.,]+)\s*(million|billion) (?:in )?aggregate principal amount/gi;
  if (cfg.noteRegex !== false && /Item 2\.03/i.test(text)) {
    const cand = [];
    for (const m of text.matchAll(noteRe)) cand.push({ usd: num(m[1]) * scale(m[2]), year: m[5], kind: title(m[4]), rate: m[3] });
    for (const m of text.matchAll(noteRe2)) cand.push({ usd: num(m[4]) * scale(m[5]), year: m[3], kind: title(m[2]), rate: m[1] });
    if (!cand.length) {
      const ser = text.match(/([\d.]+%)\s+(convertible senior notes|senior secured notes|convertible notes)\s+due\s+(\d{4})/i);
      const amts = [...text.matchAll(/\$([\d.,]+)(?:\s*(million|billion))?(?: in)? aggregate principal amount/gi), ...text.matchAll(/aggregate principal amount of the notes[^.]{0,80}?\$([\d.,]+)\s*(million|billion)/gi)].map(m => num(m[1]) * scale(m[2]));
      const okA = amts.filter(v => v >= 1e7); if (ser && okA.length) cand.push({ usd: Math.max(...okA), year: ser[3], kind: title(ser[2]), rate: ser[1] });
    }
    const bySeries = new Map();
    for (const c of cand.filter(c => c.usd >= 1e7)) { const k = c.year + c.kind; if (!bySeries.has(k) || bySeries.get(k).usd < c.usd) bySeries.set(k, c); }
    for (const c of bySeries.values()) f.notes.push({ t: fd, usd: c.usd, name: `${c.year} ${c.kind} (${c.rate})`, series: c.year + c.kind, rate: parseFloat(c.rate) });
  }
  // preferred offerings: "priced/closed its (initial public) offering of 7,300,000 shares of 8% Series A Perpetual Strike Preferred Stock"
  const prefRe = /(?:priced|closed|completed|consummated|issuance|issued)[^.]{0,140}?(?:offering|issuance|sale)[^.]{0,60}? of ([\d,]{6,}) shares of (?:a new class of its capital stock titled |its |the Company’s |the Company's )?[“"]?([^.;”"]{0,90}?Preferred Stock)[”"]?(?: \(the “?"?([A-Z]{4})[^)]*\))?/gi;
  for (const m of text.matchAll(prefRe)) {
    if (/\bATM\b|at-the-market|sales agreement/i.test(m[0])) continue;
    const n = num(m[1]); if (!n) continue;
    const sec = m[3] || guessPref(m[2], cfg);
    const isEuro = /euro|€/i.test(m[2]) || sec === 'STRE';
    f.pref.push({ t: fd, usd: n * 100 * (isEuro ? 1.15 : 1), sec, kind: 'offering', name: `${sec || 'Preferred'} offering`, shares: n, rate: parseFloat((m[2].match(/([\d.]+)%/) || [])[1]) || null });
  }
  return f;
}
const title = s => s.replace(/\b\w/g, c => c.toUpperCase());
/** End date of the period a purchase sentence describes ("between X and Y", "from X through Y", "on/as of X"); never an unrelated date later in the sentence. */
export function periodEnd(s) {
  const D = DATE_RE;
  let m = s.match(new RegExp(`between ${D}\\s*,?\\s*and ${D}`, 'i')) || s.match(new RegExp(`from ${D}\\s*,?\\s*(?:through|to|until) ${D}`, 'i'));
  if (m) return Date.UTC(+m[6], MONTHS[m[4].toLowerCase()], +m[5]);
  m = s.match(new RegExp(`(?:on|as of|through|ended) ${D}`, 'i'));
  if (m) return Date.UTC(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  const all = allDates(s);
  return all.length ? all[0] : null;
}
function guessPref(name, cfg) {
  const map = { strike: 'STRK', strife: 'STRF', stride: 'STRD', stretch: 'STRC', stream: 'STRE', sats: 'SATS' };
  for (const [k, v] of Object.entries(map)) if (new RegExp(k, 'i').test(name)) return v;
  if (cfg.prefs.includes('SATA') && /Variable Rate Series A/i.test(name)) return 'SATA';
  return null;
}

// 10-Q / 10-K cover page share counts
export function parseCover(html) {
  const text = htmlToText(html).replace(/\s+/g, ' ').slice(0, 80000);
  const m = text.match(new RegExp(`(?:As of|As at|On) ${DATE_RE}\\s*,?\\s*(?:there were|the registrant had|the Registrant had|the issuer had)([\\s\\S]{0,320}?)outstanding`, 'i'));
  if (!m) return null;
  const t = Date.UTC(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
  const n = [...m[4].matchAll(/(?<![\d.$])(\d{1,3}(?:,\d{3})+)(?![\d.])/g)].map(x => num(x[1])).filter(v => v >= 1000).reduce((a, b) => a + b, 0);
  return n > 0 ? { t, n } : null;
}

/** 10-Q / 10-K balance sheet: "… Preferred Stock … liquidation preference of $ 1,332,115 at September 30, 2025" (in thousands) → summed per date. */
export function parseBalanceSheetPreferred(html) {
  const sums = new Map();
  for (const rows of htmlToTables(html)) for (const r of rows) {
    const label = r[0] || '';
    const m = label.match(new RegExp(`Preferred Stock[\\s\\S]*?liquidation preference of \\$\\s*([\\d,]+)(?:\\s*(thousand|million))?\\s+(?:at|as of) ${DATE_RE}`, 'i'));
    if (!m) continue;
    const t = Date.UTC(+m[5], MONTHS[m[3].toLowerCase()], +m[4]);
    const unit = m[2] ? scale(m[2]) : 1e3; // statements are presented in thousands
    sums.set(t, (sums.get(t) || 0) + num(m[1]) * unit);
  }
  return [...sums].map(([t, usd]) => ({ t, usd }));
}

// ---------------------------------------------------------------- XBRL instance (per-instrument balances)
const WORDNUM = { One: 1, Two: 2, Three: 3, Four: 4, Five: 5, Six: 6, Seven: 7, Eight: 8, Nine: 9 };
/** Instrument member name → stable key + display name. Returns null for aggregate/type members. */
export function instrumentFromMember(member, cls, cfg = {}) {
  const m = member.replace(/^[a-z-]+:/, '').replace(/Member$/, '');
  if (cls === 'preferred') {
    if (/And[A-Z]{4}Stock|Preferred(Stock)?s$|^PerpetualPreferred/i.test(m)) return null; // combined / aggregate members
    const map = [[/Stretch|STRC/i, 'STRC'], [/Strike|STRK/i, 'STRK'], [/Strife|STRF/i, 'STRF'], [/Stride|STRD/i, 'STRD'], [/Stream|STRE/i, 'STRE'], [/SATS/i, 'SATS'], [/SATA/i, 'SATA']];
    for (const [re, k] of map) if (re.test(m)) return { key: k, name: k, cls };
    if (cfg.defaultPreferred && /SeriesAPreferred/i.test(m)) return { key: cfg.defaultPreferred, name: cfg.defaultPreferred, cls };
    return null;
  }
  if (/^(ConvertibleDebt|LongTermDebt|SeniorNotes|NotesPayable|Debt)$/i.test(m)) return null;
  if (/OtherLongTermSecuredDebt/i.test(m)) return { key: 'OTHER-SECURED', name: 'Other secured debt', cls: 'debt' };
  if (/Coinbase/i.test(m)) return { key: 'COINBASE-LOAN', name: 'Coinbase loan', cls: 'debt' };
  if (/Silvergate|TermLoan/i.test(m)) return { key: 'TERM-LOAN', name: 'Secured term loan', cls: 'debt' };
  let year = (m.match(/20\d\d/) || [])[0];
  // "DueTwentyTwentyFive", "DueTwentyThirtyA", and the abbreviated "DueThirtyOne" all name 20xx
  const YW = '(?:Due)?(?:Twenty)?(Twenty|Thirty)(One|Two|Three|Four|Five|Six|Seven|Eight|Nine)?';
  if (!year) { const w = m.match(new RegExp(`Due(?:Twenty)?(Twenty|Thirty)(One|Two|Three|Four|Five|Six|Seven|Eight|Nine)?`)) || m.match(/Twenty(Twenty|Thirty)(One|Two|Three|Four|Five|Six|Seven|Eight|Nine)?/); if (w) year = String(2000 + (w[1] === 'Twenty' ? 20 : 30) + (w[2] ? WORDNUM[w[2]] : 0)); }
  const letter = (m.match(new RegExp(`(?:20\\d\\d|${YW})([AB])(?=[A-Z]|$)`)) || []).pop() || '';
  const kind = /Secured/i.test(m) ? 'Senior Secured Notes' : /Convertible/i.test(m) ? 'Convertible Notes' : /Loan/i.test(m) ? 'Loan' : 'Notes';
  const pre = /Semler/i.test(m) ? 'Semler ' : '';
  if (!year) return { key: m.toUpperCase(), name: pre + m.replace(/([a-z])([A-Z])/g, '$1 $2'), cls: 'debt' };
  return { key: `${pre}${year}${letter} ${kind}`.toUpperCase(), name: `${pre}${year}${letter} ${kind}`, cls: 'debt', year: +year, letter };
}
/** Parse an XBRL instance: per-instrument debt principal / carrying and preferred liquidation preference by date. */
export function parseXbrlInstance(xml, cfg = {}) {
  const ctx = new Map();
  for (const m of xml.matchAll(/<(?:xbrli:)?context id="([^"]+)">([\s\S]*?)<\/(?:xbrli:)?context>/g)) {
    const dims = [...m[2].matchAll(/<xbrldi:explicitMember dimension="([^"]+)">([^<]+)<\/xbrldi:explicitMember>/g)].map(x => ({ axis: x[1], member: x[2] }));
    const inst = m[2].match(/<(?:xbrli:)?instant>([^<]+)</);
    if (inst && dims.length) ctx.set(m[1], { dims, date: inst[1].trim() });
  }
  const PRIO = { DebtInstrumentCarryingAmount: 3, LongTermDebt: 2, DebtInstrumentFaceAmount: 0, TemporaryEquityLiquidationPreference: 3, PreferredStockLiquidationPreferenceValue: 2, TemporaryEquitySharesOutstanding: 1 };
  const best = new Map(); const rates = {}; const issues = [];
  for (const m of xml.matchAll(/<(us-gaap):([A-Za-z0-9]+)\s[^>]*?contextRef="([^"]+)"[^>]*>([^<]+)</g)) {
    const [, , concept, cid, raw] = m; const c = ctx.get(cid); if (!c) continue;
    const val = parseFloat(raw); if (!isFinite(val)) continue;
    let inst = null, cls = null;
    if (/^(DebtInstrumentCarryingAmount|LongTermDebt|DebtInstrumentInterestRateStatedPercentage|DebtInstrumentFaceAmount)$/.test(concept)) {
      if (!c.dims.every(x => /DebtInstrumentAxis|LongtermDebtTypeAxis/.test(x.axis))) continue;
      const cands = [...c.dims.filter(x => /DebtInstrumentAxis/.test(x.axis)), ...c.dims.filter(x => /LongtermDebtTypeAxis/.test(x.axis))];
      inst = cands.map(x => instrumentFromMember(x.member, 'debt', cfg)).find(Boolean) || null; cls = 'debt';
    } else if (/^(TemporaryEquityLiquidationPreference|PreferredStockLiquidationPreferenceValue|TemporaryEquitySharesOutstanding)$/.test(concept)) {
      if (c.dims.length !== 1) continue;
      const d = c.dims.find(x => /ClassOfStockAxis/.test(x.axis)); if (!d) continue;
      inst = instrumentFromMember(d.member, 'preferred', cfg); cls = 'preferred';
    } else continue;
    if (!inst) continue;
    if (concept === 'DebtInstrumentInterestRateStatedPercentage') { rates[inst.key] = val * 100; continue; }
    if (concept === 'DebtInstrumentFaceAmount') { issues.push({ key: inst.key, date: c.date, v: val }); continue; }
    let v = val;
    if (concept === 'TemporaryEquitySharesOutstanding') {
      const perShare = cfg.prefPerShare ?? (cfg.prefLiquidationPerShareConcept?.concept === concept ? cfg.prefLiquidationPerShareConcept.perShare : null);
      if (!perShare) continue;
      v = val * perShare;
    }
    if (cls === 'preferred' && v < 1e5) continue; // per-share figures
    const k = `${inst.key}|${c.date}`, prio = PRIO[concept] ?? 0;
    const prev = best.get(k);
    if (!prev || prio > prev.prio) best.set(k, { ...inst, date: c.date, v, prio, concept });
  }
  return { balances: [...best.values()].map(({ prio, ...b }) => b), rates, issues };
}

async function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try { await fsp.writeFile(tmp, content); await fsp.rename(tmp, file); }
  catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
}
const RETRY_STATUS = new Set([429, 502, 503, 504]);

// ---------------------------------------------------------------- sync engine
export class EdgarSync {
  constructor({ cacheDir, userAgent, log = () => {} }) {
    this.dir = path.join(cacheDir, 'edgar'); fs.mkdirSync(this.dir, { recursive: true });
    this.ua = userAgent; this.log = log;
    this.status = {}; this.data = {}; this.lastReq = 0;
  }
  async sec(url, { bytes } = {}) {
    for (let attempt = 0; ; attempt++) {
      // SEC fair-access: ≤10 req/s; reserve slot before awaiting
      const next = Math.max(Date.now(), this.lastReq + 160);
      this.lastReq = next;
      const wait = next - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      let r;
      try {
        r = await fetch(url, { headers: { 'user-agent': this.ua, 'accept-encoding': 'gzip, deflate' }, signal: AbortSignal.timeout(30000) });
      } catch (err) {
        if (attempt < 2) { await new Promise(res => setTimeout(res, 400 * (attempt + 1))); continue; }
        throw err;
      }
      if (!r.ok) {
        if (RETRY_STATUS.has(r.status) && attempt < 2) {
          const ra = Number(r.headers?.get?.('retry-after'));
          const delay = Number.isFinite(ra) && ra > 0 ? Math.min(5000, ra * 1000) : 500 * (attempt + 1);
          await r.body?.cancel?.().catch(() => {});
          await new Promise(res => setTimeout(res, delay));
          continue;
        }
        const e = new Error(`SEC ${r.status} ${url}`); e.status = r.status; throw e;
      }
      if (!bytes) return r.text();
      // read only the first N bytes (cover pages)
      const reader = r.body.getReader(); let got = 0; const chunks = [];
      while (got < bytes) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; }
      reader.cancel().catch(() => {});
      return Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8');
    }
  }
  async cachedJSON(name, ttl, fn) {
    const file = path.join(this.dir, name);
    try { const st = await fsp.stat(file); if (Date.now() - st.mtimeMs < ttl) return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { /* miss */ }
    try { const v = await fn(); await writeFileAtomic(file, JSON.stringify(v)); return v; }
    catch (e) { try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { throw e; } }
  }
  async filings(cfg) {
    const cik10 = String(cfg.cik).padStart(10, '0');
    const sub = await this.cachedJSON(`sub_${cik10}.json`, 30 * 60e3, async () => JSON.parse(await this.sec(`https://data.sec.gov/submissions/CIK${cik10}.json`)));
    const lists = [sub.filings.recent];
    for (const f of sub.filings.files || []) {
      if (f.filingTo < cfg.start) continue;
      lists.push(await this.cachedJSON(f.name, 30 * 864e5, async () => JSON.parse(await this.sec(`https://data.sec.gov/submissions/${f.name}`))));
    }
    const out = [];
    for (const r of lists) for (let i = 0; i < r.form.length; i++) {
      if (r.filingDate[i] < cfg.start) continue;
      out.push({ form: r.form[i], date: r.filingDate[i], acc: r.accessionNumber[i], doc: r.primaryDocument[i], items: r.items?.[i] || '', report: r.reportDate?.[i] });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }
  async sync(ticker, splits = [], priceAt = null) {
    const cfg = EDGAR_COMPANIES[ticker]; if (!cfg) return null;
    if (this.status[ticker]?.running) return this.status[ticker].promise;
    const st = this.status[ticker] = { running: true, done: 0, total: 0, errors: 0, started: Date.now(), lastSync: this.status[ticker]?.lastSync || null };
    st.promise = (async () => {
      try {
        const all = await this.filings(cfg);
        const eightKs = all.filter(f => /^8-K/.test(f.form) && RELEVANT_ITEMS.test(f.items));
        const covers = all.filter(f => /^10-[QK]$/.test(f.form));
        st.total = eightKs.length + covers.length + 1;
        const facts = await this.cachedJSON(`facts_${cfg.cik}.json`, 12 * 3600e3, async () => JSON.parse(await this.sec(`https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cfg.cik).padStart(10, '0')}.json`)));
        st.done++;
        const parsed = [];
        for (const f of [...eightKs, ...covers]) {
          const safeAcc = String(f.acc).replace(/[^A-Za-z0-9._-]/g, '');
          const file = path.join(this.dir, `${safeAcc}.json`);
          let p = null;
          try { p = JSON.parse(await fsp.readFile(file, 'utf8')); if (p.v !== PARSER_VERSION) p = null; } catch { /* not cached */ }
          if (!p) {
            try {
              let partial = false;
              const url = `https://www.sec.gov/Archives/edgar/data/${cfg.cik}/${safeAcc.replace(/-/g, '')}/${f.doc}`;
              if (/^10-/.test(f.form)) {
                const h = await this.sec(url, { bytes: 1800000 });
                p = { v: PARSER_VERSION, cover: parseCover(h), prefLiq: parseBalanceSheetPreferred(h) };
                try { // per-instrument balances from the filing's XBRL instance
                  const dir = `https://www.sec.gov/Archives/edgar/data/${cfg.cik}/${safeAcc.replace(/-/g, '')}`;
                  const idx = JSON.parse(await this.sec(`${dir}/index.json`));
                  const name = idx.directory.item.map(i => i.name).find(n => /_htm\.xml$/i.test(n)) || idx.directory.item.map(i => i.name).find(n => /\.xml$/i.test(n) && !/(_cal|_def|_lab|_pre|FilingSummary)/i.test(n));
                  if (name) p.xbrl = parseXbrlInstance(await this.sec(`${dir}/${name}`), cfg);
                } catch (e) { partial = true; this.log(`XBRL instance ${f.acc}: ${e.message}`); }
              }
              else {
                const h = await this.sec(url);
                p = { v: PARSER_VERSION, ...parse8K(h, f.date, cfg) };
                p.url = url;
                // some weekly updates live only in the press release (Exhibit 99.1); read it when the cover 8-K has nothing
                const empty = ['purchases', 'holdings', 'pref', 'sharesDelta', 'shares', 'cash', 'notes'].every(k => !(p[k] || []).length);
                if (empty && /Exhibit\s*99\.1|press release/i.test(htmlToText(h))) {
                  try {
                    const dir = `https://www.sec.gov/Archives/edgar/data/${cfg.cik}/${safeAcc.replace(/-/g, '')}`;
                    const idx = JSON.parse(await this.sec(`${dir}/index.json`));
                    const ex = idx.directory.item.map(i => i.name).find(n => /ex-?99[_.-]?0?1.*\.htm$/i.test(n));
                    if (ex) { const q = parse8K(await this.sec(`${dir}/${ex}`), f.date, cfg); Object.assign(p, q, { v: PARSER_VERSION, url: `${dir}/${ex}`, exhibit: true }); }
                  } catch (e) { partial = true; this.log(`EX-99.1 ${f.acc}: ${e.message}`); }
                }
              }
              p.url ??= url;
              if (!partial) await writeFileAtomic(file, JSON.stringify(p));
            } catch (e) { st.errors++; this.log(`EDGAR ${ticker} ${f.acc}: ${e.message}`); if (e.status === 403) throw e; }
          }
          if (p) parsed.push({ ...f, p });
          st.done++;
        }
        this.data[ticker] = build(ticker, cfg, parsed, facts, splits, priceAt);
        st.lastSync = Date.now();
      } catch (e) { st.error = String(e.message); this.log(`EDGAR ${ticker} sync failed: ${e.message}`); }
      finally { st.running = false; }
      return this.data[ticker];
    })();
    return st.promise;
  }
  get(ticker) { return this.data[ticker] || null; }
  progress(ticker) { const s = this.status[ticker]; return s ? { running: s.running, done: s.done, total: s.total, errors: s.errors, error: s.error || null, lastSync: s.lastSync || null } : null; }
}

// ---------------------------------------------------------------- timeline builder
function xbrlSeries(facts, concept, unit = 'USD') {
  const c = facts?.facts?.['us-gaap']?.[concept]; if (!c) return [];
  const arr = c.units[unit] || Object.values(c.units)[0] || [];
  const best = new Map();
  for (const x of arr) { if (!/^10-[QK]/.test(x.form) || x.start) continue; const prev = best.get(x.end); if (!prev || x.filed > prev.filed) best.set(x.end, x); }
  return [...best.values()].map(x => ({ t: Date.parse(x.end + 'T00:00:00Z'), v: x.val, src: `${x.form} ${x.end}` })).sort((a, b) => a.t - b.t);
}

/**
 * Per-instrument outstanding amounts: filing balances (XBRL / share counts / seeds) are anchors; 8-K events roll forward between them.
 * Where a new anchor disagrees with the rolled-forward amount the gap becomes a labelled event, so Σ events always explains the series.
 */
export function buildInstruments({ instRaw, instAnch, instRates = {}, instIssues = [], cfg = {} }) {
  const meta = new Map();
  // an unlettered series that later gained an "A" sibling (2030 → 2030A once 2030B existed) is the same instrument
  const keys = new Set(instAnch.map(a => (cfg.instrumentAliases || {})[a.key] || a.key));
  const alias = cfg.instrumentAliases || {};
  const canon = k0 => { const k = alias[k0] || k0; const m = k.match(/^(\d{4})( .*)$/); return m && keys.has(`${m[1]}A${m[2]}`) ? `${m[1]}A${m[2]}` : k; };
  instAnch = instAnch.map(a => ({ ...a, key: canon(a.key) }));
  instIssues = instIssues.map(x => ({ ...x, key: canon(x.key) }));
  for (const k of Object.keys(instRates)) if (canon(k) !== k && instRates[canon(k)] == null) instRates[canon(k)] = instRates[k];
  const ensure = (key, cls, name) => { if (!meta.has(key)) meta.set(key, { key, cls, name: (cfg.instrumentNames || {})[key] || name || key, anchors: [], events: [] }); return meta.get(key); };
  for (const a of instAnch) ensure(a.key, a.cls, a.name);
  // resolve 8-K note issues to an instrument (same year and kind; rate breaks ties such as 2030A vs 2030B)
  for (const r of instRaw) {
    if (r.note) {
      const yr = (r.note.name.match(/^(\d{4})/) || [])[1], kind = /Secured/i.test(r.note.name) ? 'SENIOR SECURED NOTES' : 'CONVERTIBLE NOTES';
      const c = [...meta.values()].filter(m => m.cls === 'debt' && m.key.startsWith(yr) && m.key.endsWith(kind));
      const pick = c.length === 1 ? c[0] : c.find(m => instRates[m.key] != null && Math.abs(instRates[m.key] - r.note.rate) < 0.01) || null;
      const m = pick || ensure(`${yr} ${kind}`, 'debt', `${yr} ${kind.toLowerCase().replace(/\b\w/g, x => x.toUpperCase())}`);
      m.events.push({ t: r.t, v: r.v, label: r.label, kind: r.kind, fold: r.fold, url: r.url });
    } else { const k = canon(r.key); ensure(k, r.cls, (cfg.instrumentNames || {})[k]).events.push(r); }
  }
  // principal basis (CEBE's): older 10-Qs tag only LongTermDebt per note, the net carrying value (face less unamortised
  // issuance costs / discount). When that sits within −10%…+6% of the note's face amount, the face is the principal.
  const face = new Map(); for (const x of instIssues) face.set(x.key, Math.max(face.get(x.key) || 0, x.v));
  instAnch = instAnch.map(a => {
    const F = face.get(a.key);
    return a.cls === 'debt' && F && /LongTermDebt\b/.test(a.src || '') && a.v >= 0.9 * F && a.v <= 1.06 * F ? { ...a, v: F, src: a.src.replace('LongTermDebt', 'LongTermDebt→face') } : a;
  });
  for (const a of instAnch) meta.get(a.key).anchors.push(a);
  // a filing that reports a class's instruments but omits one that was outstanding means it is gone → zero at that filing
  const filingDates = cls => [...new Set(instAnch.filter(a => a.cls === cls && /XBRL/.test(a.src || '')).map(a => a.t))].sort((x, y) => x - y);
  for (const m of meta.values()) {
    const xb = m.anchors.filter(a => /XBRL/.test(a.src || '')); if (!xb.length) continue;
    const last = xb.reduce((x, y) => (y.t > x.t ? y : x));
    if (last.v <= 0) continue;
    const lastEvent = Math.max(-Infinity, ...m.events.map(e => e.t));
    const gone = filingDates(m.cls).find(t => t > last.t && t > lastEvent && instAnch.filter(a => a.t === t && a.cls === m.cls && a.key !== m.key).length >= 2);
    if (gone) m.anchors.push({ key: m.key, cls: m.cls, t: gone, v: 0, src: '10-Q/10-K XBRL (no longer reported)', url: null, filed: iso(gone) });
  }
  // issuance date: the face-amount fact dated before the instrument's first balance moves "first reported" to when it was issued
  for (const m of meta.values()) {
    if (m.cls !== 'debt' || m.events.some(e => e.v > 0)) continue;
    const firstA = m.anchors.reduce((x, y) => (!x || y.t < x.t ? y : x), null); if (!firstA) continue;
    const iss = instIssues.filter(x => x.key === m.key && x.t < firstA.t).sort((x, y) => x.t - y.t)[0];
    if (iss) m.events.push({ t: iss.t, v: firstA.v, label: `Issued ($${(iss.v / 1e6).toFixed(0)}M face)`, kind: 'issue', url: firstA.url });
  }
  const out = [];
  for (const m of meta.values()) {
    // one anchor per date; a later filing's restatement wins
    const byDate = new Map(); for (const a of m.anchors.sort((x, y) => String(x.filed).localeCompare(String(y.filed)))) byDate.set(a.t, a);
    const A = [...byDate.values()].sort((x, y) => x.t - y.t);
    const E = m.events.sort((x, y) => x.t - y.t);
    // an issue/offering announced in an 8-K is often a partial figure (an option tranche, a share count); the first
    // per-instrument balance that follows within ~4 months, with nothing else in between, is the real size → fold it in
    // an 8-K offering announcement followed within three weeks by a cited issue of the same instrument is the same raise
    for (let i = E.length - 1; i >= 0; i--) if (E[i].fold && E.some(o => o !== E[i] && o.kind === 'issue' && !o.fold && o.t >= E[i].t && o.t - E[i].t <= 21 * 864e5)) E.splice(i, 1);
    for (const e of E) {
      if (!e.fold || !(e.v > 0)) continue;
      const a = A.find(a => a.t >= e.t); if (!a || a.t - e.t > 125 * 864e5) continue;
      if (E.some(o => o !== e && o.t > e.t && o.t <= a.t)) continue;
      const prior = A.filter(x => x.t < e.t).pop();
      const base = (prior ? prior.v : 0) + E.filter(o => o !== e && o.t > (prior ? prior.t : -Infinity) && o.t < e.t).reduce((s2, o) => s2 + o.v, 0);
      // only when the announcement was clearly partial (an option tranche, a launch size); small gaps stay visible as ATM/reconcile events
      if (a.v - base > 1.5 * e.v) e.v = a.v - base;
    }
    const valueAt = t => {
      let a = null; for (let i = A.length - 1; i >= 0; i--) if (A[i].t <= t) { a = A[i]; break; }
      let v = a ? a.v : 0; const from = a ? a.t : -Infinity;
      for (const e of E) if (e.t > from && e.t <= t) v += e.v;
      return Math.max(0, v);
    };
    // events shown: explicit events + gaps found at anchors; ATM sales folded by month
    const shown = [];
    const monthKey = t => new Date(t).toISOString().slice(0, 7);
    const atm = new Map();
    for (const e of E) {
      if (e.kind === 'atm') { const k = monthKey(e.t); const g = atm.get(k) || { t: e.t, v: 0, label: 'ATM sales', kind: 'atm', url: e.url, n: 0 }; g.v += e.v; g.t = e.t; g.n++; atm.set(k, g); }
      else shown.push(e);
    }
    shown.push(...[...atm.values()].map(g => ({ ...g, label: g.n > 1 ? `ATM sales (${g.n} weeks)` : 'ATM sales' })));
    const peak = Math.max(1, ...A.map(a => a.v), ...E.map(e => Math.abs(e.v)));
    for (const a of A) {
      const before = valueAt(a.t - 1) + E.filter(e => e.t === a.t).reduce((s, e) => s + e.v, 0);
      const diff = a.v - before;
      if (Math.abs(diff) > Math.max(25e6, 0.025 * peak) || (before === 0 && diff > 0)) shown.push({ t: a.t, v: diff, kind: before === 0 && diff > 0 ? 'issue' : diff > 0 ? 'reconcile' : 'retire', url: a.url,
        label: before === 0 && diff > 0 ? `Outstanding when first reported (${a.src.replace(/ XBRL.*/, '')})` : diff > 0 ? `Increase per ${a.src.replace(/ XBRL.*/, '')}` : `Retired — converted, repaid or repurchased (per ${a.src.replace(/ XBRL.*/, '')})` });
    }
    const dates = [...new Set([...A.map(a => a.t), ...E.map(e => e.t)])].sort((x, y) => x - y);
    const pts = []; let last = null;
    for (const t of dates) { const v = valueAt(t); if (last === null || Math.abs(v - last) > 0.5) { pts.push({ date: iso(t), v }); last = v; } }
    if (!pts.length) continue;
    const first = dates[0];
    out.push({ key: m.key, name: m.name, cls: m.cls, rate: instRates[m.key] ?? (cfg.instrumentRates || {})[m.key] ?? null,
      points: pts, events: shown.sort((x, y) => x.t - y.t).map(e => ({ date: iso(e.t), amt: e.v, label: e.label, kind: e.kind, url: e.url || null })),
      first, firstAnchor: A.length ? A[0].t : Infinity, valueAt });
  }
  // order: debt by maturity, then preferred by seniority
  const pref = cfg.prefs || [];
  return out.sort((a, b) => (a.cls === b.cls ? (a.cls === 'debt' ? a.key.localeCompare(b.key) : pref.indexOf(a.key) - pref.indexOf(b.key)) : a.cls === 'debt' ? -1 : 1));
}

export function build(ticker, cfg, parsed, facts, splits = [], priceAt = null) {
  const ev = { btc: [], cash: [], strc: [], shares: [], debt: [], pref: [] }; // anchors
  const deltas = { shares: [], pref: [], debt: [], cash: [] };
  const purchases = [], obligations = [];
  const prefShares = new Map(); // sec -> [{t,n}]
  const seenSeries = new Set(), seenDelta = new Set();
  const costAnchors = [];
  const offers = [];
  const instRaw = [], instAnch = [], instRates = {}, instIssues = [];
  for (const f of parsed) {
    const p = f.p, src = p.url;
    if (p.cover) ev.shares.push({ t: p.cover.t, v: p.cover.n, src: `${f.form} cover`, url: src });
    for (const x of p.prefLiq || []) ev.pref.push({ t: x.t, v: x.usd, src: `${f.form} balance sheet`, url: src });
    for (const x of p.holdings || []) if (x.btc > 0) { ev.btc.push({ t: x.t, v: x.btc, src: '8-K', url: src }); if (x.cost > 0) costAnchors.push({ t: x.t, btc: x.btc, cost: x.cost }); }
    for (const x of p.cash || []) ev.cash.push({ t: x.t, v: x.usd, src: '8-K', url: src });
    for (const x of p.strc || []) ev.strc.push({ t: x.t, v: x.usd, src: '8-K', url: src });
    for (const x of p.shares || []) ev.shares.push({ t: x.t, v: x.n, src: '8-K', url: src });
    for (const x of p.sharesDelta || []) { const k = `${x.t}|${x.n}`; if (seenDelta.has(k)) continue; seenDelta.add(k); deltas.shares.push({ t: x.t, t0: x.t0 ?? null, v: x.n }); }
    for (const x of p.prefShares || []) { if (!prefShares.has(x.sec)) prefShares.set(x.sec, []); prefShares.get(x.sec).push({ t: x.t, n: x.n, url: src }); }
    for (const x of p.purchases || []) purchases.push({ ...x, url: src, date: f.date });
    for (const x of p.notes || []) { if (seenSeries.has(x.series)) continue; seenSeries.add(x.series); deltas.debt.push({ t: x.t, v: x.usd }); obligations.push({ t: x.t, amt: x.usd, cls: 'debt', name: x.name, rate: x.rate, url: src }); instRaw.push({ note: x, t: x.t, v: x.usd, label: 'Issued', kind: 'issue', fold: true, url: src }); }
    for (const x of p.pref || []) { const dk = `${x.t}|${x.sec}|${Math.round(x.usd)}`; if (x.kind !== 'offering' && seenDelta.has(dk)) continue; seenDelta.add(dk); if (x.kind === 'offering') { offers.push({ ...x, url: src }); continue; } deltas.pref.push({ t: x.t, v: x.usd }); obligations.push({ t: x.t, amt: x.usd, cls: 'preferred', name: x.name, rate: x.rate ?? null, url: src, kind: x.kind }); if (x.sec) instRaw.push({ key: x.sec, cls: 'preferred', t: x.t, v: x.usd, label: x.kind === 'repurchase' ? 'Repurchased' : 'ATM sales', kind: x.kind, url: src }); }
    for (const b of p.xbrl?.balances || []) instAnch.push({ key: b.key, name: b.name, cls: b.cls, t: Date.parse(b.date + 'T00:00:00Z'), v: b.v, src: `${f.form} XBRL ${b.concept}`, url: src, filed: f.date });
    Object.assign(instRates, p.xbrl?.rates || {});
    for (const x of p.xbrl?.issues || []) instIssues.push({ ...x, t: Date.parse(x.date + 'T00:00:00Z') });
  }
  // preferred offerings: announcements are often re-stated or upsized — keep the largest mention per security within 60 days of the first
  const bySec = new Map();
  for (const o of offers.sort((a, b) => a.t - b.t)) { const k = o.sec || o.name; if (!bySec.has(k)) bySec.set(k, []); bySec.get(k).push(o); }
  for (const arr of bySec.values()) {
    const win = arr.filter(o => o.t - arr[0].t <= 60 * 864e5);
    const best = win.reduce((a, b) => (b.usd > a.usd ? b : a));
    // a cited seed for the same security within three weeks is the closed deal; the announcement would double-count it
    if ((cfg.seeds?.deltas || []).some(x => x.field === 'pref' && x.inst === best.sec && Math.abs(Date.parse(x.date + 'T00:00:00Z') - best.t) <= 21 * 864e5)) continue;
    deltas.pref.push({ t: best.t, v: best.usd });
    obligations.push({ t: best.t, amt: best.usd, cls: 'preferred', name: best.name, rate: best.rate ?? null, url: best.url, kind: 'offering' });
    if (best.sec) instRaw.push({ key: best.sec, cls: 'preferred', t: best.t, v: best.usd, label: 'Initial offering', kind: 'issue', fold: true, url: best.url });
  }
  // seeded facts from filings the weekly parser cannot read
  const S = cfg.seeds || {};
  const dT = d => Date.parse(d + 'T00:00:00Z');
  for (const x of S.anchors || []) {
    if (x.inst) instAnch.push({ key: x.inst, cls: x.field === 'pref' ? 'preferred' : 'debt', t: dT(x.date), v: x.v, src: x.src, url: x.url || null, filed: x.date });
    ev[x.field].push({ t: dT(x.date), v: x.v, src: x.src, url: x.url, post: !!x.postSplit, seed: true });
    if (x.field === 'btc' && x.cost) costAnchors.push({ t: dT(x.date), btc: x.v, cost: x.cost });
  }
  for (const x of S.deltas || []) {
    if (x.inst) instRaw.push({ key: x.inst, cls: x.cls, t: dT(x.date), v: x.v, label: x.label || x.name, kind: x.v >= 0 ? 'issue' : 'retire', url: x.url || null });
    deltas[x.field].push({ t: dT(x.date), v: x.v, post: !!x.postSplit });
    if (x.cls) obligations.push({ t: dT(x.date), amt: x.v, cls: x.cls, name: x.name, rate: x.rate ?? null, url: x.url || null, kind: 'filing' });
  }
  for (const x of S.purchases || []) purchases.push({ t: dT(x.date), btc: x.btc, price: x.price, how: 'filing', url: x.url || null });
  // XBRL quarterly anchors
  const ltd = xbrlSeries(facts, 'LongTermDebt'), ltdN = xbrlSeries(facts, 'LongTermDebtNoncurrent'), ltdC = xbrlSeries(facts, 'LongTermDebtCurrent');
  for (const x of ltd) ev.debt.push({ ...x, src: `XBRL ${x.src}` });
  for (const x of ltdN) if (!ltd.some(y => y.t === x.t)) ev.debt.push({ t: x.t, v: x.v + (ltdC.find(y => y.t === x.t)?.v || 0), src: `XBRL ${x.src}` });
  for (const x of xbrlSeries(facts, 'TemporaryEquityLiquidationPreference')) ev.pref.push({ ...x, src: `XBRL ${x.src}` });
  if (cfg.prefLiquidationPerShareConcept) {
    const { concept, perShare } = cfg.prefLiquidationPerShareConcept;
    for (const x of xbrlSeries(facts, concept, 'shares')) ev.pref.push({ t: x.t, v: x.v * perShare, src: `XBRL ${x.src} (${concept} × $${perShare})` });
  }
  for (const x of xbrlSeries(facts, 'CashAndCashEquivalentsAtCarryingValue')) ev.cash.push({ ...x, src: `XBRL ${x.src}` });
  for (const x of xbrlSeries(facts, 'CryptoAssetNumberOfUnits', 'Bitcoin')) ev.btc.push({ ...x, src: `XBRL ${x.src}` });
  // preferred from share counts (Strive: SATA/SATS weekly tables) → $100 liquidation preference per share
  for (const [sec, arr] of prefShares) for (const x of arr) instAnch.push({ key: sec, cls: 'preferred', t: x.t, v: x.n * 100, src: '8-K share count × $100', url: x.url, filed: iso(x.t) });
  if (prefShares.size) {
    const dates = [...new Set([...prefShares.values()].flat().map(x => x.t))].sort((a, b) => a - b);
    for (const t of dates) {
      let v = 0;
      for (const arr of prefShares.values()) { const last = arr.filter(x => x.t <= t).sort((a, b) => a.t - b.t).pop(); if (last) v += last.n * 100; }
      ev.pref.push({ t, v, src: '8-K pref shares' });
    }
  }
  // express every share count on today's split basis (Yahoo split events: ratio = new shares per old share)
  for (const sp of splits) {
    for (const x of ev.shares) if (x.t < sp.t && !x.post) x.v *= sp.ratio;
    for (const x of deltas.shares) if (x.t < sp.t && !x.post) x.v *= sp.ratio;
  }
  for (const k in ev) ev[k].sort((a, b) => a.t - b.t);
  for (const k in deltas) deltas[k].sort((a, b) => a.t - b.t);
  // XBRL BTC unit counts are often rounded ("approximately 846,000"); use them only where no filing states holdings within 30 days
  ev.btc = ev.btc.filter(x => !/^XBRL/.test(x.src || '') || !ev.btc.some(y => !/^XBRL/.test(y.src || '') && Math.abs(y.t - x.t) <= 30 * 864e5));

  // value(field,t) = last anchor ≤ t plus deltas after that anchor (or deltas from zero when no anchor yet)
  const valueAt = (field, t, startZero) => {
    const A = ev[field]; let a = null;
    for (let i = A.length - 1; i >= 0; i--) if (A[i].t <= t) { a = A[i]; break; }
    const D = deltas[field] || [];
    if (!a && !startZero) return null;
    let v = a ? a.v : 0; const from = a ? a.t : -Infinity;
    for (const d of D) {
      if (!(d.t > from && d.t <= t)) continue;
      // a weekly ATM period that straddles the anchor date is pro-rated by days (the anchor already counts the part before it)
      v += d.t0 != null && d.t0 < from && d.t > d.t0 ? d.v * ((d.t - from) / (d.t - d.t0)) : d.v;
    }
    return v;
  };
  // reconciliation events where a fresh anchor disagrees with the rolled-forward value (conversions, redemptions, unparsed issues)
  for (const field of ['debt', 'pref']) {
    for (const a of ev[field]) {
      const before = valueAt(field, a.t - 1, true);
      const D = (deltas[field] || []).filter(d => d.t === a.t).reduce((s, d) => s + d.v, 0);
      const diff = a.v - (before + D);
      if (Math.abs(diff) > Math.max(30e6, 0.02 * Math.abs(a.v))) obligations.push({
        t: a.t, amt: diff, cls: field === 'pref' ? 'preferred' : 'debt', kind: 'reconcile',
        name: diff > 0 ? `${field === 'pref' ? 'Preferred' : 'Debt'} added (per ${a.src.replace('XBRL ', '')})` : `${field === 'pref' ? 'Preferred' : 'Debt'} retired / converted (per ${a.src.replace('XBRL ', '')})`,
      });
    }
  }
  // purchases reconciled to the 8-K holdings anchors: Σ purchases between anchors must equal the change in holdings
  // holdings anchors from every source; on the same day prefer filings (8-K / seed) over XBRL
  // a holdings figure dated before the treasury program began is a parsing/typo artefact — never an anchor
  const tStart = cfg.start ? Date.parse(cfg.start + 'T00:00:00Z') : -Infinity;
  ev.btc = ev.btc.filter(x => x.t >= tStart);
  const H = ev.btc.map(x => ({ t: x.t, btc: x.v, cost: costAnchors.find(c => c.t === x.t && Math.abs(c.btc - x.v) < 1)?.cost ?? null, xbrl: /^XBRL/.test(x.src || '') }))
    .sort((a, b) => a.t - b.t || a.xbrl - b.xbrl);
  const anchors = H.filter((x, i) => i === 0 || x.t !== H[i - 1].t);
  for (const x of S.acquisitions || []) purchases.push({ t: dT(x.date), btc: x.btc, price: priceAt ? priceAt(dT(x.date)) : null, how: 'acquisition', name: x.name, url: x.url || null });
  const cand = purchases.sort((a, b) => a.t - b.t);
  const final = []; let prev = { t: -Infinity, btc: 0, cost: 0 };
  const aggs = (S.aggregates || []).map(g => ({ ...g, t0: dT(g.from), t1: dT(g.to) }));
  const aggPrice = t => {
    const g = aggs.find(g => t >= g.t0 && t <= g.t1); if (!g) return null;
    const known = purchases.filter(p => p.t >= g.t0 && p.t <= g.t1 && p.how !== 'acquisition' && p.price > 0);
    const kb = known.reduce((s, p) => s + p.btc, 0), kc = known.reduce((s, p) => s + p.btc * p.price, 0);
    return g.btc - kb > 0 ? (g.btc * g.price - kc) / (g.btc - kb) : g.price;
  };
  const fallbackPrice = t => aggPrice(t) ?? (priceAt ? priceAt(t) : null);
  const near = (a, b) => Math.abs(a - b) <= Math.max(3, 0.02 * Math.abs(b));
  for (const a of anchors) {
    const dH = a.btc - prev.btc;
    const inWin = cand.filter(p => p.t > prev.t && p.t <= a.t);
    const uniq = []; for (const p of inWin) if (!uniq.some(u => near(u.btc, p.btc) && Math.abs(u.t - p.t) < 9 * 864e5)) uniq.push(p);
    const beforeLen = final.length;
    if (dH > 0.5) {
      const sum = uniq.reduce((s, p) => s + p.btc, 0);
      const one = uniq.filter(p => near(p.btc, dH)).pop();
      const residual = (chosen, sumC) => {
        const r = dH - sumC;
        if (r > 0.5) final.push({ t: a.t, btc: r, price: fallbackPrice(a.t) ?? (chosen.reduce((s, p) => s + p.btc * p.price, 0) / sumC), how: 'derived', url: null });
        else if (r < -0.5) final.push({ t: a.t, btc: r, price: prev.cost && prev.btc ? prev.cost / prev.btc : chosen[0].price, how: 'adjustment', url: null });
      };
      if (uniq.length && near(sum, dH)) { final.push(...uniq); residual(uniq, sum); }
      else if (one) { final.push(one); residual([one], one.btc); }
      else if (uniq.length && sum < dH) {
        final.push(...uniq);
        const rest = dH - sum, dC = a.cost != null && prev.cost != null ? a.cost - prev.cost - uniq.reduce((s, p) => s + p.btc * p.price, 0) : null;
        const px = dC && dC / rest > 1000 && dC / rest < 2e6 ? dC / rest : fallbackPrice(a.t) ?? uniq.reduce((s, p) => s + p.btc * p.price, 0) / sum;
        final.push({ t: a.t, btc: rest, price: px, how: 'derived', url: null });
      } else if (prev.btc === 0 && !uniq.length) {
        // opening balance (holdings first seen in filings) — not a purchase
      } else {
        const dC = a.cost != null && prev.cost != null ? a.cost - prev.cost : null;
        const px = dC && dC / dH > 1000 && dC / dH < 2e6 ? dC / dH : fallbackPrice(a.t) ?? (uniq.length ? uniq.reduce((s, p) => s + p.btc * p.price, 0) / uniq.reduce((s, p) => s + p.btc, 0) : null);
        if (px) final.push({ t: a.t, btc: dH, price: px, how: 'derived', url: null });
      }
    } else if (dH < -0.5) {
      const dC = a.cost != null && prev.cost != null ? prev.cost - a.cost : null;
      final.push({ t: a.t, btc: dH, price: dC && -dC / dH > 1000 ? dC / -dH : (prev.cost && prev.btc ? prev.cost / prev.btc : 0), how: 'sale', url: null });
    }
    const added = final.slice(beforeLen);
    const addedCost = added.length && added.every(p => p.price > 0) ? added.reduce((s, p) => s + p.btc * p.price, 0) : (final.length ? dH * final.at(-1).price : null);
    prev = { t: a.t, btc: a.btc, cost: a.cost ?? (prev.cost != null && dH > 0 && addedCost != null ? prev.cost + addedCost : null) };
  }
  // purchases after the last anchor (none usually)
  for (const p of cand) if (p.t > prev.t) final.push(p);
  // ---- per-instrument timeline (each note, loan and preferred series)
  const instruments = buildInstruments({ instRaw, instAnch, instRates, instIssues, cfg });
  const instTotal = (cls, t) => {
    const list = instruments.filter(i => i.cls === cls); if (!list.length) return null;
    // only for a class grounded by per-instrument balances (10-Q/10-K XBRL or a cited seed); then from its first event
    if (!list.some(i => Number.isFinite(i.firstAnchor))) return null;
    const first = Math.min(...list.map(i => i.first)); if (t < first) return null;
    return list.reduce((s, i) => s + i.valueAt(t), 0);
  };

  // per-instrument XBRL facts are often rounded (e.g. $437.3M); an exact class total filed for the same date wins when they agree to 0.5%
  const claimTotal = (cls, field, t) => {
    const it = instTotal(cls, t); if (it == null) return valueAt(field, t, true);
    const exact = ev[field].filter(a => a.t === t).pop()?.v;
    return exact != null && Math.abs(exact - it) <= 0.005 * Math.max(1, Math.abs(exact)) ? exact : it;
  };
  // snapshot rows: every anchor, purchase and balance-sheet event date.
  // Holdings between anchors roll forward with the reconciled purchases (incl. acquisitions), so a merger shows up on its own date.
  // note proceeds sit in cash until they buy bitcoin (e.g. Dec 11 → Dec 21, 2020): without this the new debt counts as a
  // claim for days before its bitcoin arrives, and net claims / mNAV spike. Converted at the first purchase within 60 days.
  for (const i of instruments) {
    if (i.cls !== 'debt') continue;
    for (const e of i.events) {
      if (e.kind !== 'issue' || !(e.amt > 0)) continue;
      const t0 = Date.parse(e.date + 'T00:00:00Z');
      const buy = final.filter(p => p.t > t0 && p.t - t0 <= 60 * DAY && p.btc > 0).sort((a, b) => a.t - b.t)[0];
      if (!buy || ev.cash.some(c => c.t >= t0 && c.t < buy.t)) continue; // a balance dated in between already counts it
      deltas.cash.push({ t: t0, v: e.amt }, { t: buy.t, v: -e.amt });
    }
  }
  deltas.btc = final.map(p => ({ t: p.t, v: p.btc })).sort((a, b) => a.t - b.t);
  deltas.cash.sort((a, b) => a.t - b.t);
  const dates = [...new Set([...Object.values(ev).flat().map(x => x.t), ...final.map(p => p.t), ...Object.values(deltas).flat().map(d => d.t)])].sort((a, b) => a - b);
  const rows = [];
  for (const t of dates) {
    const btc = valueAt('btc', t, false), shares = valueAt('shares', t, false);
    if (!btc || !shares) continue;
    rows.push({
      snapshot_date: iso(t), btc_holdings: Math.round(btc * 1e8) / 1e8, shares_outstanding: Math.round(shares),
      debt_usd: Math.max(0, claimTotal('debt', 'debt', t)), preferred_usd: Math.max(0, claimTotal('preferred', 'pref', t)),
      cash_usd: Math.max(0, valueAt('cash', t, false) ?? 0), strc_holdings_usd: Math.max(0, valueAt('strc', t, false) ?? 0), btc_claim_static: 0,
      data_quality: 'EDGAR',
    });
  }
  const seen = new Set();
  const deals = final.sort((a, b) => a.t - b.t).filter(p => { const k = `${iso(p.t)}|${Math.round(p.btc)}`; if (seen.has(k)) return false; seen.add(k); return p.price > 0; })
    .map((p, i) => ({ deal_id: `${ticker}-E${i + 1}`, ticker, reported_date: iso(p.t), event_date: iso(p.t),
      deal_type: p.how === 'acquisition' ? 'btc_acquisition' : p.btc < 0 ? 'btc_sale' : 'btc_purchase', direction: p.btc < 0 ? 'sell' : 'buy', btc_amount: Math.abs(p.btc), btc_price: p.price,
      display_name: p.name || null,
      data_quality: p.how === 'derived' ? 'EDGAR (derived from holdings)' : p.how === 'adjustment' ? 'EDGAR (holdings adjustment)' : p.how === 'acquisition' ? 'EDGAR (acquired in merger, at BTC price on closing)' : p.how === 'filing' ? 'EDGAR (10-K/10-Q/8-K)' : 'EDGAR',
      superseded: false, source_url: p.url }));
  const instEvents = instruments.flatMap(i => i.events.map(e => ({ t: Date.parse(e.date + 'T00:00:00Z'), amt: e.amt, cls: i.cls, name: `${i.name}: ${e.label}`, rate: i.rate, url: e.url, kind: ['reconcile', 'retire'].includes(e.kind) ? 'reconcile' : 'filing', inst: i.key })));
  const covered = new Set(instruments.filter(i => Number.isFinite(i.firstAnchor)).map(i => i.cls === 'preferred' ? 'preferred' : 'debt'));
  const instEventsCovered = instEvents.filter(e => covered.has(e.cls));
  const allObl = [...obligations.filter(o => !covered.has(o.cls)), ...instEventsCovered];
  const seenO = new Set();
  allObl.sort((a, b) => a.t - b.t).forEach((o, i) => {
    const k = `${iso(o.t)}|${o.name}|${Math.round(o.amt / 1e5)}`; if (seenO.has(k)) return; seenO.add(k);
    deals.push({ deal_id: `${ticker}-O${i + 1}`, ticker, reported_date: iso(o.t), event_date: iso(o.t), deal_type: o.amt >= 0 ? `${o.cls === 'preferred' ? 'preferred' : 'debt'}_issuance` : `${o.cls === 'preferred' ? 'preferred_repurchase' : 'debt_retirement'}`,
      direction: o.amt >= 0 ? 'raise' : 'retire', claims_added_usd: o.amt, claims_class: o.cls, display_name: o.name, rate: o.rate ?? null, instrument_id: o.inst || null, data_quality: o.kind === 'reconcile' ? 'EDGAR (reconciled)' : 'EDGAR', superseded: false, source_url: o.url || null });
  });
  const costBasis = cfg.reportsCostBasis ? costAnchors.sort((a, b) => a.t - b.t).map(c => ({ date: iso(c.t), btc: c.btc, cost: c.cost })) : [];
  const instrumentsOut = instruments.filter(i => covered.has(i.cls)).map(({ valueAt: _v, first: _f, firstAnchor: _a, ...i }) => i);
  return {
    ticker, rows, deals, costBasis, instruments: instrumentsOut, builtAt: Date.now(),
    coverage: { filings: parsed.length, purchases: deals.filter(d => /btc_(purchase|acquisition)/.test(d.deal_type)).length, firstRow: rows[0]?.snapshot_date, lastRow: rows.at(-1)?.snapshot_date },
  };
}
