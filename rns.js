// UK RNS auto-pull — the Smarter Web Company (LSE: SWC) files regulatory news, not SEC filings.
// Announcements are listed on Investegate (a public RNS archive); every announcement is fetched once, reduced to its
// plain text (the AI summary Investegate shows above some announcements is excluded) and cached on disk.
// The parser reads the company's standard phrasings: weekly "Bitcoin Purchase" tables, total voting rights / shares in
// issue, Coinbase credit-facility drawings, the Smarter Convert bitcoin-denominated note, MORE preferred shares and
// cash positions. All sterling figures are converted to USD at the GBP/USD close on the announcement date.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const RNS_PARSER_VERSION = 3;
const DAY = 864e5;
const iso = t => new Date(t).toISOString().slice(0, 10);
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
/** "04 Nov 2026" / "4 November 2026" → UTC ms */
export function parseUkDate(s) {
  const m = String(s).match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/);
  if (!m) return NaN;
  const mo = MONTHS[m[2].toLowerCase()]; if (mo == null) return NaN;
  return Date.UTC(+m[3], mo, +m[1]);
}
const num = s => (s == null ? NaN : +String(s).replace(/,/g, ''));

export const RNS_COMPANIES = {
  SWC: {
    name: 'The Smarter Web Company', investegate: 'SWC', start: '2025-04-25', currency: 'GBP',
    prefLiquidationGbp: 100, // MORE preferred: liquidation preference / reference amount £100 per share
    instrumentNames: { 'COINBASE-LOAN': 'Coinbase', 'SMARTER-CONVERT': 'Smarter Convert ₿', MORE: 'MORE pref.' },
  },
};

// ---------------------------------------------------------------- html → text
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', pound: '£', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•', euro: '€' };
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : m;
  }
  return ENT[e.toLowerCase()] ?? m;
});
const toText = h => decode(h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
/** Body of an Investegate announcement page: the "news-window" block only (never the AI summary above it). */
export function rnsText(html) {
  const m = html.match(/<(?:div|section)\b[^>]*\b(?:id|class)="[^"]*news-window[^"]*"[^>]*>/i);
  const i = m ? m.index : html.indexOf('news-window');
  if (i < 0) return '';
  const ends = ['imc-container-widget', '<footer'].map(k => html.indexOf(k, i)).filter(k => k > 0);
  return toText(html.slice(i, ends.length ? Math.min(...ends) : html.length).replace(/^[^>]*>/, ''));
}
/** Investegate company listing page → [{ id, url, date, title }] */
export function parseIndex(html) {
  const out = [];
  for (const row of html.match(/<tr[\s\S]*?<\/tr>/g) || []) {
    const a = row.match(/href="(https:\/\/www\.investegate\.co\.uk\/announcement\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    const d = row.match(/(\d{2} [A-Z][a-z]{2} \d{4})/);
    if (!a || !d) continue;
    const ts = parseUkDate(d[1]);
    if (!Number.isFinite(ts)) continue;
    const id = a[1].replace(/\/$/, '').split('/').pop();
    out.push({ id, url: a[1], date: iso(ts), title: toText(a[2]) });
  }
  return out;
}

// ---------------------------------------------------------------- one announcement → facts
/**
 * Facts in one announcement. Amounts in GBP unless named Usd. `t` is the announcement date (UTC ms).
 * Returns { purchases[], holdings, shares, loanGbp, cashGbp[{t,v}], pref{...}, convert{...}, sale{...}, rate }
 */
export function parseAnnouncement(text, t, title = '') {
  const f = { t, title, purchases: [], holdings: null, shares: null, loanGbp: null, cash: [], prefIssue: null, prefAtmIssued: null, prefAtmUnsold: null, prefSold: null, prefBought: null, prefHolders: null, convertIssue: null, sale: null, loanRate: null, prefRate: null };
  // ---- bitcoin purchase table ("Number of Bitcoin Purchased: 83 Bitcoin · Average Purchase Price: £62,676 per Bitcoin ($…) · …")
  const nb = text.match(/Number of Bitcoin Purchased:?\s*([\d,.]+)\s*Bitcoin/i);
  const avg = text.match(/(?<!Total |Net )Average Purchase Price:?\s*£\s?([\d,.]+)\s*per Bitcoin(?:\s*\(\$\s?([\d,.]+)\s*per Bitcoin\))?/i);
  const amt = text.match(/(?<!Total )Amount Purchased:?\s*£\s?([\d,.]+)/i);
  if (nb && num(nb[1]) > 0) f.purchases.push({ btc: num(nb[1]), priceGbp: avg ? num(avg[1]) : (amt ? num(amt[1]) / num(nb[1]) : NaN), priceUsd: avg && avg[2] ? num(avg[2]) : null, amountGbp: amt ? num(amt[1]) : null });
  const tot = text.match(/Total Bitcoin Holdings:?\s*([\d,.]+)\s*Bitcoin/i);
  if (tot) f.holdings = num(tot[1]);
  // the first disclosure (28 Apr 2025) is a holdings statement with an average price: priced from it
  const tavg = text.match(/Total Average Purchase Price:?\s*£\s?([\d,.]+)\s*per Bitcoin(?:\s*\(\$\s?([\d,.]+)\s*per Bitcoin\))?/i);
  if (tavg) f.totalAvg = { gbp: num(tavg[1]), usd: tavg[2] ? num(tavg[2]) : null };
  // ---- disposal (Smarter Convert repayment): "disposal of 177.8909127 Bitcoin at an average price of $65,762" … "the Company holds 2,700 Bitcoin"
  const dis = text.match(/disposal of\s*([\d,.]+)\s*Bitcoin at an average price of\s*\$\s?([\d,.]+)/i);
  if (dis) f.sale = { btc: num(dis[1]), priceUsd: num(dis[2]), convertRepaid: /Smarter Convert/i.test(text) };
  const holds = text.match(/(?:Following the disposal, )?the Company holds\s*([\d,.]+)\s*Bitcoin/i);
  if (holds && f.holdings == null) f.holdings = num(holds[1]);
  // ---- ordinary shares in issue (total voting rights)
  const sharePats = [
    /will have\s*([\d,]{9,})\s*Ordinary Shares in issue/i,
    /total number of Ordinary Shares in issue[^.]{0,80}?(?:will be|is)\s*([\d,]{9,})/i,
    /announces that it has\s*([\d,]{9,})\s*ordinary shares/i,
    /issued share capital comprises\s*([\d,]{9,})\s*ordinary shares/i,
    /same as the number of ordinary shares in issue, which is\s*([\d,]{9,})/i,
    /total number of voting rights in the Company is\s*([\d,]{9,})/i,
    /issued ordinary share capital will consist of\s*([\d,]{9,})/i,
  ];
  for (const re of sharePats) { const m = text.match(re); if (m) { f.shares = num(m[1]); break; } }
  // ---- Coinbase strategic credit facility (absolute drawings after the announcement, in GBP)
  const loanPats = [
    [/total drawings under the facility (?:are|remain unchanged at|will be)\s*£\s?([\d,.]+)(\s*million)?/i, 1],
    [/facility will decrease from approximately £\s?[\d.]+\s*million to approximately £\s?([\d.]+)\s*million/i, 1e6],
    [/credit facility with Coinbase from approximately £\s?[\d.]+\s*million to approximately £\s?([\d.]+)\s*million/i, 1e6],
    [/short-term debt figure of £\s?([\d,.]+)/i, 1],
  ];
  for (const [re, mult] of loanPats) {
    const m = text.match(re);
    if (m) { f.loanGbp = num(m[1]) * (m[2] ? 1e6 : mult); break; }
  }
  const lr = text.match(/variable interest rate[^.]{0,60}?(?:increased|decreased|changed) from\s*[\d.]+%\s*to\s*([\d.]+)%/i) || text.match(/competitive variable interest rate of\s*([\d.]+)%/i);
  if (lr) f.loanRate = num(lr[1]);
  // ---- cash: "Approximate net cash in treasury available to be deployed into Bitcoin: £38,000,000"; period-end balances
  const mil = (v, m) => num(v) * (m ? 1e6 : 1);
  const nc = text.match(/Approximate net cash in treasury[^:£]{0,60}:?\s*£\s?([\d,.]*\d)(\s*million)?/i);
  if (nc) f.cash.push({ t, v: mil(nc[1], nc[2]) });
  for (const m of text.matchAll(/As at (\d{1,2} [A-Za-z]+ \d{4}) the Group had a cash balance of £\s?([\d,.]*\d)(\s*million)?/gi)) {
    const d = parseUkDate(m[1]); if (Number.isFinite(d)) f.cash.push({ t: d, v: mil(m[2], m[3]) });
  }
  // ---- Smarter Convert: bitcoin-denominated convertible ("issued … raising gross proceeds of £15,803,733, which were used to acquire 177.8909127 Bitcoins")
  const cv = text.match(/On (\d{1,2} [A-Za-z]+ \d{4}),? the Company issued a convertible loan note \("Smarter Convert CLN"\) raising gross proceeds of £\s?([\d,.]+), which were used to acquire\s*([\d.]+)\s*Bitcoins?/i);
  if (cv) {
    const cvT = parseUkDate(cv[1]);
    if (Number.isFinite(cvT)) f.convertIssue = { t: cvT, gbp: num(cv[2]), btc: num(cv[3]) };
  }
  // ---- MORE preferred shares (holders' count; Tennyson's unsold ATM inventory is excluded, as CEBE does)
  const pi = text.match(/will issue a total of\s*([\d,]+)\s*Preferred Shares at the Offer Price of £\s?([\d.]+)/i);
  if (pi) {
    const adm = text.match(/unconditional dealings in the Preferred Shares to commence,? at [\d.:]+\s*[ap]\.?m\.? on (\d{1,2} [A-Za-z]+ \d{4})/i);
    const admT = adm ? parseUkDate(adm[1]) : NaN;
    f.prefIssue = { n: num(pi[1]), priceGbp: num(pi[2]), t: Number.isFinite(admT) ? admT : t };
  }
  // ATM: an absolute "remaining unsold" figure when given; otherwise "sold: N" counted per "since <date>" period, so a
  // later report restating a running total is not added twice
  const pa = text.match(/issue ([\d,]+) Preferred Shares into the Preferred Shares ATM Facility/i);
  if (pa) f.prefAtmIssued = num(pa[1]);
  const pu = text.match(/Preferred Shares issued under the Preferred Shares ATM Facility and remaining unsold:?\s*([\d,]+)/i);
  if (pu) f.prefAtmUnsold = num(pu[1]);
  const ps = text.match(/Preferred Shares sold:?\s*([\d,]+)/i);
  if (ps) { const since = text.match(/Preferred Shares[^.]{0,120}?sold since (\d{1,2} [A-Za-z]+ \d{4})/i); f.prefSold = { n: num(ps[1]), since: since ? since[1] : `doc ${t}` }; }
  const pb = text.match(/purchased ([\d,]+) of its MORE Preferred Shares/i);
  if (pb) f.prefBought = num(pb[1]);
  const ph = text.match(/([\d,]+) Preferred Shares remain in issue, excluding[^.]*\.\s*Of these,\s*([\d,]+) are held by or on behalf of Tennyson/i);
  if (ph) f.prefHolders = num(ph[1]) - num(ph[2]);
  const pr = text.match(/initial (?:annual variable )?dividend rate (?:will be|of)\s*([\d.]+)%/i);
  if (pr) f.prefRate = num(pr[1]);
  return f;
}

// ---------------------------------------------------------------- timeline
/**
 * Build the treasury timeline from parsed announcements.
 * fxAt(t) → GBP/USD; priceAt(t) → BTC/USD; anchors: optional [{ t, cashUsd }] (e.g. the CEBE snapshot's cash).
 */
export function buildRns(ticker, cfg, anns, fxAt, priceAt = () => null, anchors = []) {
  const A = anns.filter(a => a.f && Number.isFinite(a.t)).sort((a, b) => a.t - b.t || String(a.id).localeCompare(String(b.id)));
  const fx = t => { const r = fxAt(t); if (!(r > 0)) throw new Error('no GBP/USD exchange rate'); return r; };
  // ---- bitcoin: explicit purchases + the disposal; residuals between reported totals become derived trades
  const trades = []; const seen = new Set();
  let first = true;
  for (const a of A) {
    const f = a.f;
    for (const p of f.purchases) {
      const k = `${iso(a.t)}|${p.btc}`; if (seen.has(k)) continue; seen.add(k);
      const usd = p.priceUsd || (p.priceGbp > 0 ? p.priceGbp * fx(a.t) : null);
      trades.push({ t: a.t, btc: p.btc, price: usd, gbp: p.priceGbp, how: 'rns', url: a.url, name: null });
    }
    if (f.sale) {
      const k = `${iso(a.t)}|-${f.sale.btc}`; if (!seen.has(k)) { seen.add(k); trades.push({ t: a.t, btc: -f.sale.btc, price: f.sale.priceUsd, how: 'rns', url: a.url, name: f.sale.convertRepaid ? 'Sold to repay Smarter Convert' : 'Bitcoin sale' }); }
    }
    if (f.holdings != null) {
      const held = trades.filter(x => x.t <= a.t).reduce((s, x) => s + x.btc, 0);
      const gap = f.holdings - held;
      // totals are rounded to whole bitcoin in later announcements: only a gap ≥ 0.5 ₿ is a real unreported trade
      if (Math.abs(gap) >= (first ? 0.001 : 0.5)) {
        const priced = first && f.totalAvg ? (f.totalAvg.usd || f.totalAvg.gbp * fx(a.t)) : priceAt(a.t);
        trades.push({ t: a.t, btc: gap, price: priced, how: first ? 'disclosed' : 'derived', url: a.url, name: first ? 'Holdings first disclosed' : null });
      }
      first = false;
    }
  }
  trades.sort((a, b) => a.t - b.t);
  // ---- step series (GBP or units), keyed by date
  const steps = { shares: [], loanGbp: [], cashGbp: [], prefN: [], X: [] };
  let prefN = 0, loanRate = null, prefRate = null;
  // MORE preferred held by investors = IPO + ATM sold − bought back (Tennyson's unsold ATM inventory excluded, as CEBE does)
  const pref = { ipo: 0, ipoKey: null, atmIssued: 0, atmBase: 0, atmSince: {}, atmSold: 0, bought: 0 };
  const prefEvents = [], loanEvents = [];
  let convert = null;
  for (const a of A) {
    const f = a.f;
    if (f.shares) steps.shares.push({ t: a.t, v: f.shares });
    if (f.loanGbp != null) {
      const prev = steps.loanGbp.at(-1)?.v ?? 0;
      steps.loanGbp.push({ t: a.t, v: f.loanGbp });
      if (Math.abs(f.loanGbp - prev) > 1) loanEvents.push({ t: a.t, amt: (f.loanGbp - prev) * fx(a.t), label: f.loanGbp > prev ? `Drawn (£${((f.loanGbp - prev) / 1e6).toFixed(2)}M)` : `Repaid (£${((prev - f.loanGbp) / 1e6).toFixed(2)}M)`, kind: f.loanGbp > prev ? 'issue' : 'retire', url: a.url });
    }
    if (f.loanRate) loanRate = f.loanRate;
    for (const c of f.cash) steps.cashGbp.push({ t: c.t, v: c.v });
    const before = prefN, tp = f.prefIssue && !pref.ipoKey ? f.prefIssue.t : a.t;
    if (f.prefIssue && !pref.ipoKey) { pref.ipo = f.prefIssue.n; pref.ipoKey = `${f.prefIssue.n}@${f.prefIssue.priceGbp}`; }
    if (f.prefAtmIssued && !pref.atmIssued) pref.atmIssued = f.prefAtmIssued;
    const normSince = s => { const d = Date.parse(String(s || '') + ' UTC'); return Number.isFinite(d) ? iso(d) : String(s || ''); };
    if (f.prefAtmUnsold != null && pref.atmIssued) {
      // absolute; keep this report's own period so a later restatement of the same period replaces it
      pref.atmSold = pref.atmIssued - f.prefAtmUnsold;
      pref.atmSince = f.prefSold ? { [normSince(f.prefSold.since)]: f.prefSold.n } : {};
      pref.atmBase = pref.atmSold - (f.prefSold ? f.prefSold.n : 0);
    }
    else if (f.prefSold) { pref.atmSince[normSince(f.prefSold.since)] = f.prefSold.n; pref.atmSold = pref.atmBase + Object.values(pref.atmSince).reduce((x, y) => x + y, 0); }
    if (f.prefBought) pref.bought += f.prefBought;
    if (f.prefHolders != null) pref.bought = pref.ipo + pref.atmSold - f.prefHolders; // the company's own count wins
    prefN = pref.ipo + pref.atmSold - pref.bought;
    if (prefN !== before) {
      const d = prefN - before;
      const label = f.prefIssue && before === 0 ? `IPO: ${pref.ipo.toLocaleString('en-US')} shares at £${f.prefIssue.priceGbp}` : d < 0 ? `Bought back (${-d})` : `ATM sales (${d})`;
      prefEvents.push({ t: tp, amt: d * cfg.prefLiquidationGbp * fx(tp), label, kind: f.prefIssue && before === 0 ? 'issue' : d < 0 ? 'repurchase' : 'atm', url: a.url });
      steps.prefN.push({ t: tp, v: prefN });
    }
    if (f.prefRate) prefRate = f.prefRate;
    if (f.convertIssue && !convert) convert = { ...f.convertIssue, url: a.url };
    if (f.sale?.convertRepaid && convert) convert.repaid = { t: a.t, url: a.url, priceUsd: f.sale.priceUsd };
  }
  if (convert) { steps.X.push({ t: convert.t, v: convert.btc }); if (convert.repaid) steps.X.push({ t: convert.repaid.t, v: 0 }); }
  for (const c of anchors) if (c.cashUsd != null && Number.isFinite(c.t)) steps.cashGbp.push({ t: c.t, v: c.cashUsd / fx(c.t), usd: c.cashUsd });
  for (const k of Object.keys(steps)) steps[k].sort((a, b) => a.t - b.t);
  const stepAt = (k, t) => { let v = null; for (const s of steps[k]) { if (s.t <= t) v = s; else break; } return v; };
  // the facility is a USD loan; announcements quote its sterling equivalent → hold the USD amount fixed between updates
  const loanUsdAt = t => { const s = stepAt('loanGbp', t); return s ? s.v * fx(s.t) : 0; };
  const cashUsdAt = t => { const s = stepAt('cashGbp', t); return s ? (s.usd ?? s.v * fx(t)) : 0; };
  // ---- rows on every date something changed
  const dates = [...new Set([...trades.map(x => x.t), ...Object.values(steps).flat().map(s => s.t)])].sort((a, b) => a - b);
  const rows = [];
  let held = 0, ti = 0;
  for (const t of dates) {
    while (ti < trades.length && trades[ti].t <= t) held += trades[ti++].btc;
    const sh = stepAt('shares', t)?.v;
    if (!(held > 0) || !sh) continue;
    rows.push({ snapshot_date: iso(t), btc_holdings: Math.round(held * 1e8) / 1e8, shares_outstanding: sh,
      debt_usd: Math.max(0, Math.round(loanUsdAt(t))), preferred_usd: Math.max(0, Math.round((stepAt('prefN', t)?.v || 0) * cfg.prefLiquidationGbp * fx(t))),
      cash_usd: Math.max(0, Math.round(cashUsdAt(t))), strc_holdings_usd: 0, btc_claim_static: stepAt('X', t)?.v || 0, data_quality: 'RNS' });
  }
  // ---- deals: bitcoin trades + obligation events
  const deals = trades.filter(x => x.price > 0).map((x, i) => ({
    deal_id: `${ticker}-R${i + 1}`, ticker, reported_date: iso(x.t), event_date: iso(x.t), deal_type: x.btc < 0 ? 'btc_sale' : 'btc_purchase', direction: x.btc < 0 ? 'sell' : 'buy',
    btc_amount: Math.abs(x.btc), btc_price: x.price, display_name: x.name,
    data_quality: x.how === 'derived' ? 'RNS (derived from holdings)' : x.how === 'disclosed' ? 'RNS (first holdings disclosure)' : 'RNS', superseded: false, source_url: x.url,
  }));
  // ---- instruments (per-obligation layers)
  const instruments = [];
  const pts = (fnV, from, to) => { const out = []; let last = null; for (const t of dates.filter(d => d >= from && d <= to)) { const v = fnV(t); if (last === null || Math.abs(v - last) > 0.5) { out.push({ date: iso(t), v }); last = v; } } return out; };
  if (steps.loanGbp.length) instruments.push({ key: 'COINBASE-LOAN', name: cfg.instrumentNames['COINBASE-LOAN'], cls: 'debt', rate: loanRate,
    points: pts(loanUsdAt, steps.loanGbp[0].t, Infinity), events: loanEvents.map(e => ({ date: iso(e.t), amt: e.amt, label: e.label, kind: e.kind, url: e.url })) });
  if (convert) {
    // bitcoin-denominated: its dollar value moves with BTC → weekly points at the market price
    const end = convert.repaid?.t ?? Date.now(), wk = [];
    for (let t = convert.t; t < end; t += 7 * DAY) { const p = priceAt(t); if (p) wk.push({ date: iso(t), v: Math.round(convert.btc * p) }); }
    const endP = convert.repaid ? 0 : priceAt(end);
    if (endP != null) wk.push({ date: iso(end), v: Math.round(convert.btc * endP) });
    instruments.push({ key: 'SMARTER-CONVERT', name: cfg.instrumentNames['SMARTER-CONVERT'], cls: 'debt', rate: 0,
      points: wk, events: [{ date: iso(convert.t), amt: convert.gbp * fx(convert.t), label: `Issued: £${(convert.gbp / 1e6).toFixed(1)}M → ${convert.btc.toFixed(2)} ₿ owed (interest-free)`, kind: 'issue', url: convert.url },
        ...(convert.repaid ? [{ date: iso(convert.repaid.t), amt: -convert.btc * convert.repaid.priceUsd, label: `Repaid by selling ${convert.btc.toFixed(2)} ₿`, kind: 'retire', url: convert.repaid.url }] : [])] });
  }
  if (steps.prefN.length) instruments.push({ key: 'MORE', name: cfg.instrumentNames.MORE, cls: 'preferred', rate: prefRate,
    points: pts(t => Math.round((stepAt('prefN', t)?.v || 0) * cfg.prefLiquidationGbp * fx(t)), steps.prefN[0].t, Infinity), events: prefEvents.map(e => ({ date: iso(e.t), amt: e.amt, label: e.label, kind: e.kind, url: e.url })) });
  for (const i of instruments) for (const e of i.events) deals.push({ deal_id: `${ticker}-O${deals.length + 1}`, ticker, reported_date: e.date, event_date: e.date,
    deal_type: e.amt >= 0 ? `${i.cls === 'preferred' ? 'preferred' : 'debt'}_issuance` : `${i.cls === 'preferred' ? 'preferred_repurchase' : 'debt_retirement'}`, direction: e.amt >= 0 ? 'raise' : 'retire',
    claims_added_usd: e.amt, claims_class: i.cls, display_name: `${i.name}: ${e.label}`, rate: i.rate, instrument_id: i.key, data_quality: 'RNS', superseded: false, source_url: e.url });
  return {
    ticker, source: 'rns', rows, deals, costBasis: [], instruments, builtAt: Date.now(),
    coverage: { filings: A.length, purchases: trades.filter(x => x.btc > 0).length, firstRow: rows[0]?.snapshot_date, lastRow: rows.at(-1)?.snapshot_date },
  };
}

// ---------------------------------------------------------------- sync (fetch + cache)
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) BtcTreasuryAnalyzer/1.0';
// announcements that never carry treasury figures (shareholder notifications, appointments, dividends…) are not fetched,
// which keeps the first pull short; anything mentioning TVR / shares / bitcoin is always read
const SKIP = /^(Holding\(s\) in Company|Director\/PDMR Shareholding|PDMR\/Director Dealing|Change of Corporate Adviser|Change Of Auditor|Updated Corporate Website|Bitcoin Treasuries Unconference UK|Employee Update|Board Update|Board Change|Change of Name Effective|Completion of Name Change|The 10 Year Plan|FTSE UK Index Series Inclusion|Coinbase Institutional as a Custody Partner|Bitcoin Custody Arrangements|MORE Weekly Dividend.*|.*Appointment(?!.*TVR).*)$/i;
export const skipTitle = title => SKIP.test(String(title).trim()) && !/TVR|Voting|Shares? in issue|Bitcoin Purchase|BTC Purchase/i.test(title);
async function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try { await fsp.writeFile(tmp, content); await fsp.rename(tmp, file); }
  catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
}
const RETRY_STATUS = new Set([429, 502, 503, 504]);
export class RnsSync {
  constructor({ cacheDir, log = () => {}, fetchImpl = fetch, minGapMs = 200, maxRetries = 2 }) {
    this.dir = path.join(cacheDir, 'rns'); fs.mkdirSync(this.dir, { recursive: true });
    this.log = log; this.fetch = fetchImpl; this.gap = minGapMs; this.maxRetries = maxRetries;
    this.status = {}; this.data = {}; this.lastReq = 0;
  }
  async get_(url) {
    for (let attempt = 0; ; attempt++) {
      const next = Math.max(Date.now(), this.lastReq + this.gap);
      this.lastReq = next;
      const wait = next - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      let r;
      try {
        r = await this.fetch(url, { headers: { 'user-agent': UA, accept: 'text/html' }, signal: AbortSignal.timeout(25000) });
      } catch (err) {
        if (attempt < this.maxRetries) { await new Promise(res => setTimeout(res, this.gap === 0 ? 0 : 300 * (attempt + 1))); continue; }
        throw err;
      }
      if (!r.ok) {
        if (RETRY_STATUS.has(r.status) && attempt < this.maxRetries) {
          const ra = Number(r.headers?.get?.('retry-after'));
          const delay = this.gap === 0 ? 0 : (Number.isFinite(ra) && ra > 0 ? Math.min(5000, ra * 1000) : 400 * (attempt + 1));
          await r.body?.cancel?.().catch(() => {});
          if (delay > 0) await new Promise(res => setTimeout(res, delay));
          continue;
        }
        r.body?.cancel?.().catch(() => {});
        const e = new Error(`RNS ${r.status} ${url}`); e.status = r.status; throw e;
      }
      return r.text();
    }
  }
  /** All announcements since cfg.start (listing pages are re-read until one holds nothing new). */
  async index(cfg) {
    const file = path.join(this.dir, `${cfg.investegate}-index.json`);
    let known = []; try { known = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { /* first run */ }
    const ids = new Set(known.map(k => k.id));
    try {
      for (let page = 1; page <= 40; page++) {
        const items = parseIndex(await this.get_(`https://www.investegate.co.uk/company/${cfg.investegate}?page=${page}`));
        if (!items.length) break;
        const fresh = items.filter(i => !ids.has(i.id));
        for (const i of fresh) { ids.add(i.id); known.push(i); }
        if (!fresh.length || items.every(i => i.date < cfg.start)) break;
      }
      known.sort((a, b) => a.date.localeCompare(b.date));
      await writeFileAtomic(file, JSON.stringify(known)).catch(() => {});
    } catch (err) {
      if (!known.length) throw err;
      this.log(`RNS index fallback (${cfg.investegate}): ${err.message}`);
    }
    return known.filter(k => k.date >= cfg.start);
  }
  async sync(ticker, { fxAt, priceAt, anchors = [] } = {}) {
    const cfg = RNS_COMPANIES[ticker]; if (!cfg) return null;
    if (this.status[ticker]?.running) return this.status[ticker].promise;
    const st = this.status[ticker] = { running: true, done: 0, total: 0, errors: 0, failed: [], started: Date.now(), lastSync: this.status[ticker]?.lastSync || null };
    st.promise = (async () => {
      try {
        const list = (await this.index(cfg)).filter(it => !skipTitle(it.title));
        st.total = list.length;
        const dir = path.join(this.dir, cfg.investegate); await fsp.mkdir(dir, { recursive: true });
        const anns = [];
        for (const it of list) {
          const safe = /^[\w.-]{1,90}$/.test(it.id) ? it.id : crypto.createHash('sha1').update(String(it.id)).digest('hex').slice(0, 24);
          const file = path.join(dir, `${safe}.json`);
          let c = null;
          try { c = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { /* not cached */ }
          if (!c) {
            try { c = { id: it.id, text: rnsText(await this.get_(it.url)) }; if (!c.text) throw new Error('page has no announcement body'); await writeFileAtomic(file, JSON.stringify(c)); }
            catch (e) { st.errors++; st.failed.push({ date: it.date, title: it.title, url: it.url, error: String(e.message).slice(0, 200) }); this.log(`RNS ${ticker} ${it.id}: ${e.message}`); }
          }
          if (c?.text) { const t = Date.parse(it.date + 'T00:00:00Z'); anns.push({ ...it, t, f: parseAnnouncement(c.text, t, it.title) }); }
          st.done++;
        }
        this.anns = this.anns || {}; this.anns[ticker] = anns;
        this.data[ticker] = buildRns(ticker, cfg, anns, fxAt, priceAt, anchors);
        st.lastSync = Date.now();
      } catch (e) { st.error = String(e.message); this.log(`RNS ${ticker} sync failed: ${e.message}`); }
      finally { st.running = false; }
      return this.data[ticker];
    })();
    return st.promise;
  }
  /** Rebuild from cached announcements (e.g. when FX / CEBE anchors refresh) without refetching. */
  rebuild(ticker, { fxAt, priceAt, anchors = [] }) {
    const cfg = RNS_COMPANIES[ticker], anns = this.anns?.[ticker];
    if (cfg && anns) this.data[ticker] = buildRns(ticker, cfg, anns, fxAt, priceAt, anchors);
    return this.data[ticker] || null;
  }
  get(ticker) { return this.data[ticker] || null; }
  progress(ticker) { const s = this.status[ticker]; return s ? { running: s.running, done: s.done, total: s.total, errors: s.errors, failed: (s.failed || []).slice(0, 20), error: s.error || null, lastSync: s.lastSync || null } : null; }
}
