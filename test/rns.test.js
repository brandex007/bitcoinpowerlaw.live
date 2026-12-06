// UK RNS parser (Smarter Web Company) against real announcements saved as fixtures (no network).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rnsText, parseIndex, parseAnnouncement, buildRns, parseUkDate, RNS_COMPANIES, RnsSync } from '../rns.js';

const fx = name => new URL(`./fixtures/${name}`, import.meta.url);
const ANN = JSON.parse(fs.readFileSync(fx('rns-swc.json')));
const t = d => parseUkDate(d);
const one = (date, title) => { const a = ANN.find(x => x.date === date && x.title.startsWith(title)); assert.ok(a, `${date} ${title}`); return parseAnnouncement(a.text, t(a.date), a.title); };

describe('RNS text and listing', () => {
  test('announcement body only — the AI summary above it is excluded', () => {
    const h = fs.readFileSync(fx('rns-swc-2026-10-15.html'), 'utf8');
    assert.match(h, /Summary by AI/);
    const txt = rnsText(h);
    assert.doesNotMatch(txt, /Summary by AI/);
    assert.match(txt, /Number of Bitcoin Purchased: 83 Bitcoin/);
  });
  test('Investegate listing → id, url, ISO date, title', () => {
    const items = parseIndex(fs.readFileSync(fx('rns-swc-index-p1.html'), 'utf8'));
    assert.ok(items.length >= 45);
    assert.deepEqual(Object.keys(items[0]).sort(), ['date', 'id', 'title', 'url']);
    assert.equal(items[0].date, '2026-11-04'); assert.equal(items[0].title, 'MORE Preferred Shares Buyback');
  });
  test('UK dates', () => {
    assert.equal(parseUkDate('04 Nov 2026'), Date.UTC(2026, 10, 4));
    assert.equal(parseUkDate('5 August 2025'), Date.UTC(2025, 7, 5));
  });
});

describe('RNS facts', () => {
  test('weekly Bitcoin Purchase table (GBP only) + Coinbase reduction', () => {
    const f = one('15 Oct 2026', 'Bitcoin Purchase');
    assert.deepEqual(f.purchases, [{ btc: 83, priceGbp: 62676, priceUsd: null, amountGbp: 5202111 }]);
    assert.equal(f.holdings, 2830);
    assert.equal(f.loanGbp, 16e6);
  });
  test('early tables carry a USD price; "Total …" figures are not the trade', () => {
    const f = one('30 Apr 2025', 'Bitcoin Purchase');
    assert.deepEqual(f.purchases, [{ btc: 3.44, priceGbp: 71012, priceUsd: 95184, amountGbp: 244000 }]);
    assert.equal(f.holdings, 5.74);
  });
  test('first holdings disclosure: total and average, no trade', () => {
    const f = one('28 Apr 2025', 'Bitcoin Treasury');
    assert.equal(f.purchases.length, 0); assert.equal(f.holdings, 2.3);
    assert.deepEqual(f.totalAvg, { gbp: 73834, usd: 98216 });
  });
  test('shares in issue: admission, TVR and "following admission" phrasings', () => {
    assert.equal(one('25 Apr 2025', 'First Day of Dealings').shares, 146901357);
    assert.equal(one('12 Oct 2026', 'Subscription Agreement, Warrant').shares, 378240705);
    assert.equal(one('12 Oct 2026', 'Results of Offer').shares, 378240705);
  });
  test('Coinbase facility: short-term debt figure and "from … to" reductions', () => {
    assert.equal(one('09 Apr 2026', 'Existing Warrants').loanGbp, 9.5e6);
    assert.equal(one('05 Oct 2026', 'Subscription Agreement Update').loanGbp, 17e6);
  });
  test('cash: deployable cash and period-end balances (incl. "£1.3 million")', () => {
    assert.deepEqual(one('01 Jul 2025', 'BTC Purchase').cash, [{ t: t('01 Jul 2025'), v: 38e6 }]);
    assert.deepEqual(one('30 Jun 2026', 'Interim Results').cash, [{ t: Date.UTC(2026, 3, 30), v: 1.3e6 }]);
  });
  test('Smarter Convert: issue (from the FY25 accounts) and repayment by disposal', () => {
    assert.deepEqual(one('20 Feb 2026', 'FY25 Results').convertIssue, { t: Date.UTC(2025, 7, 5), gbp: 15803733, btc: 177.8909127 });
    const r = one('23 Jul 2026', 'Repayment of Smarter Convert');
    assert.deepEqual(r.sale, { btc: 177.8909127, priceUsd: 65762, convertRepaid: true });
    assert.equal(r.holdings, 2700);
  });
  test('MORE preferred: IPO on admission day, ATM sales, buyback → holders', () => {
    const ipo = one('12 Oct 2026', 'Results of Offer');
    assert.deepEqual(ipo.prefIssue, { n: 111112, priceGbp: 90, t: Date.UTC(2026, 9, 14) });
    assert.equal(ipo.prefRate, 12);
    const atm = one('22 Oct 2026', 'Ordinary and Preferred');
    assert.deepEqual(atm.prefSold, { n: 25, since: '14 October 2026' }); assert.equal(atm.prefAtmUnsold, 99975);
    assert.equal(ipo.prefAtmIssued, 100000);
    assert.equal(one('04 Nov 2026', 'MORE Preferred Shares Buyback').prefHolders, 109362);
  });
});

describe('RNS timeline', () => {
  const anns = ANN.map(a => ({ ...a, t: t(a.date), f: parseAnnouncement(a.text, t(a.date), a.title) }));
  const fxAt = () => 1.34, priceAt = () => 70000;
  const out = buildRns('SWC', RNS_COMPANIES.SWC, anns, fxAt, priceAt, [{ t: Date.UTC(2026, 10, 4), cashUsd: 7604071.43 }]);
  const row = d => [...out.rows].filter(r => r.snapshot_date <= d).pop();
  test('first disclosure priced at its stated average; later gaps derived from reported totals', () => {
    const first = out.deals.find(d => d.data_quality === 'RNS (first holdings disclosure)');
    assert.equal(first.btc_amount, 2.3); assert.equal(first.btc_price, 98216);
    // fixture set skips most weeks → the missing purchases appear as derived trades at the market price
    assert.ok(out.deals.some(d => /derived/.test(d.data_quality)));
  });
  test('Smarter Convert is a bitcoin-denominated claim (X) until repaid; disposal is a sale', () => {
    assert.equal(row('2026-02-20').btc_claim_static, 177.8909127);
    assert.equal(row('2026-07-23').btc_claim_static, 0);
    const sale = out.deals.find(d => d.deal_type === 'btc_sale');
    assert.equal(sale.btc_amount, 177.8909127); assert.equal(sale.btc_price, 65762);
  });
  test('latest row reproduces CEBE Tracker\'s snapshot inputs', () => {
    const r = row('2026-11-04');
    assert.equal(r.shares_outstanding, 378240705);
    assert.equal(r.preferred_usd, Math.round(109362 * 100 * 1.34));
    assert.equal(r.debt_usd, Math.round(16e6 * 1.34));
    assert.equal(r.cash_usd, Math.round(7604071.43));
  });
  test('per-instrument layers: Coinbase loan, Smarter Convert, MORE preferred', () => {
    assert.deepEqual(out.instruments.map(i => i.key), ['COINBASE-LOAN', 'SMARTER-CONVERT', 'MORE']);
    const more = out.instruments.find(i => i.key === 'MORE');
    assert.equal(more.cls, 'preferred'); assert.equal(more.rate, 12);
    assert.equal(more.points.at(-1).v, Math.round(109362 * 100 * 1.34));
    assert.equal(out.instruments.find(i => i.key === 'SMARTER-CONVERT').points.at(-1).v, 0);
  });
});

describe('MORE preferred counting (no double counts)', () => {
  const base = ANN;
  const build = extra => {
    const anns = [...base, ...extra].map(a => ({ ...a, t: t(a.date), f: parseAnnouncement(a.text, t(a.date), a.title) }));
    const out = buildRns('SWC', RNS_COMPANIES.SWC, anns, () => 1.34, () => 70000, []);
    return out.rows.at(-1).preferred_usd / (100 * 1.34); // latest row (rows need bitcoin and shares, so the whole fixture set is used)
  };
  test('baseline: 111,112 IPO + 25 ATM − 1,775 bought back = 109,362', () => assert.equal(Math.round(build([])), 109362));
  test('a later recap repeating the IPO sentence is not counted again', () => {
    const ipo = ANN.find(a => a.title.startsWith('Results of Offer'));
    assert.equal(Math.round(build([{ ...ipo, id: 'recap', date: '06 Nov 2026', title: 'Annual report recap' }])), 109362);
  });
  test('an ATM report restating a running total "since 14 October" replaces, not adds', () => {
    const txt = 'Ordinary and Preferred Shares ATM Update. 2,000 Ordinary Shares and 60 Preferred Shares have been sold since 14 October 2026. Preferred Shares sold: 60';
    assert.equal(Math.round(build([{ id: 'atm2', date: '06 Nov 2026', title: 'Ordinary and Preferred Shares ATM Update', text: txt }])), 109362 + 35);
  });
  test('a report for a new period ("since 5 November") adds to the earlier ones', () => {
    const txt = '400 Ordinary Shares and 10 Preferred Shares have been sold since 5 November 2026. Preferred Shares sold: 10';
    assert.equal(Math.round(build([{ id: 'atm3', date: '12 Nov 2026', title: 'ATM Update', text: txt }])), 109362 + 10);
  });
});

describe('RNS exchange rates', () => {
  test('a missing GBP/USD rate fails the build (previous data kept) instead of guessing', () => {
    const anns = ANN.map(a => ({ ...a, t: t(a.date), f: parseAnnouncement(a.text, t(a.date), a.title) }));
    assert.throws(() => buildRns('SWC', RNS_COMPANIES.SWC, anns, () => null, () => 70000, []), /exchange rate/);
  });
});

describe('RnsSync (fetch + cache, mocked network)', () => {
  test('lists, fetches each announcement once, builds; second sync reads the cache', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rns-test-'));
    const page1 = fs.readFileSync(fx('rns-swc-index-p1.html'), 'utf8');
    const ann = '<div class="art-board py-3 news-window">The Company hereby announces that it has 378,240,705 ordinary shares of £0.001 each. Number of Bitcoin Purchased: 1 Bitcoin · Average Purchase Price: £60,000 per Bitcoin · Total Bitcoin Holdings: 2,850 Bitcoin</div><footer>';
    let n = 0;
    const fetchImpl = async url => { n++; const u = String(url); const body = /company\/SWC\?page=1$/.test(u) ? page1 : /company\/SWC\?page=/.test(u) ? '<table></table>' : ann; return { ok: true, status: 200, text: async () => body }; };
    const s = new RnsSync({ cacheDir: dir, fetchImpl, minGapMs: 0 });
    const d = await s.sync('SWC', { fxAt: () => 1.34, priceAt: () => 70000 });
    assert.ok(d.rows.length > 0); assert.equal(s.progress('SWC').error, null);
    const first = n; await s.sync('SWC', { fxAt: () => 1.34, priceAt: () => 70000 });
    assert.ok(n - first <= 2, 'second sync only re-reads the listing');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('RNS hardening edge cases', () => {
  test('parseIndex skips rows with invalid UK dates instead of throwing RangeError', () => {
    const html = '<table><tr><td><a href="https://www.investegate.co.uk/announcement/rns/swc/test/123">Bad Date</a></td><td>31 Foo 2026</td></tr><tr><td><a href="https://www.investegate.co.uk/announcement/rns/swc/test/124">Good Date</a></td><td>04 Nov 2026</td></tr></table>';
    const items = parseIndex(html);
    assert.equal(items.length, 1);
    assert.equal(items[0].id, '124');
  });
  test('parseAnnouncement falls back to announcement date when admission date is unparseable', () => {
    const fallbackT = t('12 Oct 2026');
    const f = parseAnnouncement('will issue a total of 10,000 Preferred Shares at the Offer Price of £100. unconditional dealings in the Preferred Shares to commence at 8:00 a.m. on 14 Foo 2026', fallbackT);
    assert.equal(f.prefIssue.t, fallbackT);
  });
  test('rnsText leaves out-of-range numeric HTML entities intact without crashing', () => {
    const txt = rnsText('<div class="news-window">Hello &#99999999; world</div><footer>');
    assert.equal(txt, 'Hello &#99999999; world');
  });
});
