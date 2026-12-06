// SEC EDGAR parsers and the timeline builder, tested against real filings (test/fixtures) and synthetic edge cases.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse8K, parseCover, parseBalanceSheetPreferred, periodEnd, build, EDGAR_COMPANIES, htmlToTables, parseXbrlInstance } from '../edgar.js';

const fx = f => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const D = s => Date.parse(s + 'T00:00:00Z');
const day = t => new Date(t).toISOString().slice(0, 10);
const MSTR = EDGAR_COMPANIES.MSTR, ASST = EDGAR_COMPANIES.ASST;

describe('parse8K — Strategy weekly 8-K, 2 Nov 2026 (table format)', () => {
  const f = parse8K(fx('mstr-8k-2026-11-02.htm'), '2026-11-02', MSTR);
  test('purchase: 811 BTC at $80,846 for the week to 1 Nov', () => assert.deepEqual(f.purchases.map(p => [day(p.t), p.btc, p.price]), [['2026-11-01', 811, 80846]]));
  test('holdings 849,327 with $64.08B aggregate cost', () => assert.deepEqual(f.holdings.map(h => [day(h.t), h.btc, h.cost]), [['2026-11-01', 849327, 64.08e9]]));
  test('USD Reserve $4.79B + USD Cash $132.7M = $4.9227B (CEBE cash_usd)', () => assert.equal(f.cash[0].usd, 4922700000));
  test('ATM: 1,178,552 MSTR shares sold Oct 26 – Nov 1', () => assert.deepEqual(f.sharesDelta.map(d => [day(d.t), d.n, day(d.t0)]), [['2026-11-01', 1178552, '2026-10-26']]));
  test('STRC buyback: 2,092,035 shares × $100 removed from preferred', () => assert.deepEqual(f.pref.map(p => [p.sec, p.usd, p.kind]), [['STRC', -209203500, 'repurchase']]));
});

describe('parse8K — prose era (11 Mar 2024)', () => {
  const f = parse8K(fx('mstr-8k-2024-03-11.htm'), '2024-03-11', MSTR);
  test('purchase dated to the period end, not the 10-K date in the same sentence', () => assert.deepEqual(f.purchases.map(p => [day(p.t), p.btc, p.price]), [['2024-03-10', 12000, 68477]]));
  test('holdings 205,000 at $6.91B', () => assert.deepEqual(f.holdings.map(h => [day(h.t), h.btc, h.cost]), [['2024-03-10', 205000, 6.91e9]]));
});

describe('parse8K — 2025 "ATM Program Summary" format (30 Jun 2025)', () => {
  const f = parse8K(fx('mstr-8k-2025-06-30.htm'), '2025-06-30', MSTR);
  test('common ATM shares', () => assert.deepEqual(f.sharesDelta.map(d => [d.n, day(d.t0)]), [[1354500, '2025-06-23']]));
  test('preferred ATM notional', () => assert.deepEqual(f.pref.map(p => [p.sec, p.usd]), [['STRK', 27.6e6], ['STRF', 28.4e6]]));
  test('purchase & holdings', () => {
    assert.deepEqual(f.purchases.map(p => [day(p.t), p.btc, p.price]), [['2025-06-29', 4980, 106801]]);
    assert.deepEqual(f.holdings.map(h => [h.btc, h.cost]), [[597325, 42.4e9]]);
  });
});

describe('parse8K — ATM sales in prose (Nov 2024, before the ATM table)', () => {
  test('a weekly "during the period between … sold an aggregate of N Shares" sentence is a share delta for that week', () => {
    const f = parse8K(fx('mstr-8k-2024-11-25.htm'), '2024-11-25', MSTR);
    assert.deepEqual(f.sharesDelta.map(x => [x.t0, x.t, x.n]), [[Date.UTC(2024, 10, 18), Date.UTC(2024, 10, 24), 5597849]]);
  });
  test('a cumulative "as of" total since the agreement began is not a weekly sale (26 Feb 2024: 1,272,077 Shares since 30 Nov 2023)', () => {
    assert.deepEqual(parse8K(fx('mstr-8k-2024-02-26.htm'), '2024-02-26', MSTR).sharesDelta, []);
  });
  test('"as of November 10, 2024 … had sold an aggregate of 7,854,647 Shares" spans the purchase period ending that day (its proceeds equal that period’s purchases)', () => {
    const f = parse8K(fx('mstr-8k-2024-11-12.htm'), '2024-11-12', MSTR);
    assert.deepEqual(f.sharesDelta.map(x => [x.t0, x.t, x.n]), [[Date.UTC(2024, 9, 31), Date.UTC(2024, 10, 10), 7854647]]);
  });
});
describe('parse8K — convertible notes (21 Nov 2024)', () => {
  test('$3.0B 0% 2029 notes', () => {
    const f = parse8K(fx('mstr-8k-2024-11-21.htm'), '2024-11-21', MSTR);
    assert.deepEqual(f.notes.map(n => [day(n.t), n.usd, n.name]), [['2024-11-21', 3e9, '2029 Convertible Senior Notes (0%)']]);
  });
  test('note regex is disabled for Strive (its debt comes from filings seeds)', () => {
    assert.deepEqual(parse8K(fx('mstr-8k-2024-11-21.htm'), '2024-11-21', ASST).notes, []);
  });
});

describe('parse8K — Strive weekly snapshot table (2 Nov 2026)', () => {
  const f = parse8K(fx('asst-8k-2026-11-02.htm'), '2026-11-02', ASST);
  test('values from the "As of October 30, 2026" column', () => {
    assert.deepEqual(f.holdings.map(h => [day(h.t), h.btc]), [['2026-10-30', 43124]]);
    assert.equal(f.cash[0].usd, 490.4e6); assert.equal(f.strc[0].usd, 50.061e6);
    assert.equal(f.shares[0].n, 127331109);
    assert.deepEqual(f.prefShares.map(p => [p.sec, p.n]).sort(), [['SATA', 14030176], ['SATS', 7003418]]);
  });
  test('purchase 124 BTC at $80,526', () => assert.deepEqual(f.purchases.map(p => [day(p.t), p.btc, p.price]), [['2026-10-30', 124, 80526]]));
  test('matches CEBE Tracker inputs: preferred = (14,030,176 + 7,003,418) × $100 = $2,103,359,400', () => {
    assert.equal(f.prefShares.reduce((s, p) => s + p.n * 100, 0), 2103359400);
  });
});

describe('cover pages, balance sheets, dates', () => {
  test('cover share count (two classes, odd spacing)', () => {
    const c = parseCover('<p>As of October 21, 2024 , the registrant had 183,003,980 and 19,640,250 shares of class A common stock and class B common stock outstanding, respectively.</p>');
    assert.deepEqual([day(c.t), c.n], ['2024-10-21', 202644230]);
  });
  test('balance-sheet preferred liquidation preference (thousands) summed per date', () => {
    const rows = [
      '10.00 % Series A Perpetual Strife Preferred Stock, $ 0.001 par value; 33,200 shares authorized , 11,948 shares issued and outstanding at September 30, 2025; redemption value and liquidation preference of $ 1,332,115 at September 30, 2025',
      'Variable Rate Series A Perpetual Stretch Preferred stock, $ 0.001 par value; 70,435 shares authorized , 28,011 shares issued and outstanding at September 30, 2025; redemption value and liquidation preference of $ 2,801,111 at September 30, 2025',
      '8.00 % Series A Perpetual Strike Preferred Stock, $ 0.001 par value; 269,800 shares authorized , 13,606 shares issued and outstanding at September 30, 2025; redemption value and liquidation preference of $ 1,360,587 at September 30, 2025',
      '10.00 % Series A Perpetual Stride Preferred Stock, $ 0.001 par value; 61,176 shares authorized , 12,322 shares issued and outstanding at September 30, 2025; redemption value and liquidation preference of $ 1,232,214 at September 30, 2025',
    ];
    const html = `<table>${rows.map(r => `<tr><td>${r}</td><td>1</td><td>0</td></tr>`).join('')}</table>`;
    assert.deepEqual(parseBalanceSheetPreferred(html).map(x => [day(x.t), x.usd]), [['2025-09-30', 6726027000]]);
  });
  test('periodEnd prefers "between X and Y" / "from X through Y"', () => {
    assert.equal(day(periodEnd('between February 26, 2024 and March 10, 2024, it bought; see Form 10-K for December 31, 2023')), '2024-03-10');
    assert.equal(day(periodEnd('from October 24, 2026 through October 30, 2026, Strive purchased 124 bitcoin')), '2026-10-30');
    assert.equal(day(periodEnd('As of March 10, 2024, held 205,000 bitcoins')), '2024-03-10');
  });
  test('table extraction drops currency/percent spacer cells', () => {
    assert.deepEqual(htmlToTables('<table><tr><td>$</td><td>1,000</td><td>%</td></tr></table>'), [[['1,000']]]);
  });
});

// ---------------------------------------------------------------- builder
const P = (date, extra) => ({ form: '8-K', date, p: { purchases: [], holdings: [], cash: [], strc: [], shares: [], sharesDelta: [], pref: [], prefShares: [], notes: [], url: `u:${date}`, ...extra } });
const cfg = { prefs: ['PRFA'], common: 'TEST' };
const sumBuys = deals => deals.filter(d => d.btc_amount > 0 && d.btc_price > 0).reduce((s, d) => s + (/sale|adjust/.test(d.deal_type + d.data_quality) && /sell|adjust/.test(d.direction + d.data_quality) ? -1 : 1) * d.btc_amount, 0);

describe('build — purchases always reconcile to reported holdings', () => {
  const parsed = [
    P('2024-01-08', { holdings: [{ t: D('2024-01-07'), btc: 1000, cost: 30e6 }], purchases: [{ t: D('2024-01-07'), btc: 1000, price: 30000 }], shares: [{ t: D('2024-01-07'), n: 1e6 }] }),
    // stated purchase 100 but holdings rose 150 → 50 derived from the cost change
    P('2024-02-05', { holdings: [{ t: D('2024-02-04'), btc: 1150, cost: 30e6 + 100 * 40000 + 50 * 42000 }], purchases: [{ t: D('2024-02-04'), btc: 100, price: 40000 }] }),
    // no stated purchase; holdings fall 20 → a sale
    P('2024-03-04', { holdings: [{ t: D('2024-03-03'), btc: 1130, cost: null }] }),
  ];
  const out = build('TEST', cfg, parsed, null, [], () => 50000);
  const buys = out.deals.filter(d => /btc_/.test(d.deal_type));
  test('Σ purchases − sales = latest holdings', () => {
    const net = buys.reduce((s, d) => s + (d.direction === 'sell' ? -1 : 1) * d.btc_amount, 0);
    assert.equal(net, 1130);
  });
  test('residual priced from the change in reported aggregate cost', () => {
    const r = buys.find(d => /derived/.test(d.data_quality));
    assert.equal(r.btc_amount, 50); assert.ok(Math.abs(r.btc_price - 42000) < 1e-6);
  });
  test('sale recorded at average cost', () => assert.equal(buys.find(d => d.direction === 'sell').btc_amount, 20));
  test('rows carry holdings, shares and roll purchases forward', () => {
    assert.deepEqual(out.rows.map(r => [r.snapshot_date, r.btc_holdings]), [['2024-01-07', 1000], ['2024-02-04', 1150], ['2024-03-03', 1130]]);
    assert.ok(out.rows.every(r => r.shares_outstanding === 1e6));
  });
});

describe('build — share counts, splits, ATM pro-rating', () => {
  test('pre-split counts are put on today\'s basis; post-split seeds are left alone', () => {
    const parsed = [P('2024-01-10', { holdings: [{ t: D('2024-01-01'), btc: 10 }] }), { form: '10-Q', date: '2024-05-01', p: { cover: { t: D('2024-04-20'), n: 1e6 } } }];
    const c = { ...cfg, seeds: { anchors: [{ field: 'shares', date: '2024-06-01', v: 12e6, postSplit: true }] } };
    const out = build('TEST', c, parsed, null, [{ t: D('2024-08-01'), ratio: 10 }]);
    const sh = Object.fromEntries(out.rows.map(r => [r.snapshot_date, r.shares_outstanding]));
    assert.equal(sh['2024-04-20'], 10e6); assert.equal(sh['2024-06-01'], 12e6);
  });
  test('a weekly ATM period straddling the anchor date is pro-rated by days', () => {
    const parsed = [
      { form: '10-Q', date: '2024-04-30', p: { cover: { t: D('2024-04-24'), n: 100e6 } } },
      P('2024-04-30', { holdings: [{ t: D('2024-04-28'), btc: 5 }], sharesDelta: [{ t: D('2024-04-28'), t0: D('2024-04-22'), n: 6e6 }] }),
    ];
    const out = build('TEST', cfg, parsed, null);
    // 6M shares over Apr 22–28; the cover (Apr 24) already includes the first 2 of 6 days → +4M
    assert.equal(out.rows.find(r => r.snapshot_date === '2024-04-28').shares_outstanding, 104e6);
  });
});

describe('build — claims anchors, reconciliation events, XBRL rounding', () => {
  const facts = { facts: { 'us-gaap': {
    LongTermDebt: { units: { USD: [{ end: '2024-03-31', val: 500e6, form: '10-Q', filed: '2024-04-30' }] } },
    CryptoAssetNumberOfUnits: { units: { Bitcoin: [{ end: '2024-03-31', val: 1000, form: '10-Q', filed: '2024-04-30' }, { end: '2024-09-30', val: 3000, form: '10-Q', filed: '2024-10-30' }] } },
  } } };
  const parsed = [
    P('2024-01-08', { holdings: [{ t: D('2024-01-07'), btc: 900 }], shares: [{ t: D('2024-01-07'), n: 1e6 }], notes: [{ t: D('2024-02-01'), usd: 300e6, name: '2030 Notes', series: 'A' }] }),
    P('2024-03-25', { holdings: [{ t: D('2024-03-24'), btc: 1012 }] }),
  ];
  const out = build('TEST', cfg, parsed, facts);
  test('XBRL unit count within 30 days of an 8-K figure is ignored; distant one is used', () => {
    assert.ok(!out.rows.some(r => r.snapshot_date === '2024-03-31' && r.btc_holdings === 1000));
    assert.equal(out.rows.find(r => r.snapshot_date === '2024-09-30').btc_holdings, 3000);
  });
  test('quarter-end debt anchor resets the rolled total and books the gap as a reconciled event', () => {
    assert.equal(out.rows.find(r => r.snapshot_date === '2024-02-01').debt_usd, 300e6);
    assert.equal(out.rows.find(r => r.snapshot_date === '2024-03-31').debt_usd, 500e6);
    const ev = out.deals.find(d => /reconciled/.test(d.data_quality));
    assert.equal(ev.claims_added_usd, 200e6); assert.equal(ev.event_date, '2024-03-31');
  });
});

describe('build — Strive seeds (filings the weekly parser cannot read)', () => {
  test('merger, notes exchange and Q1-2026 equity statement are applied exactly', () => {
    const out = build('ASST', ASST, [], null, [{ t: D('2026-02-06'), ratio: 0.05 }], () => 95000);
    const r = Object.fromEntries(out.rows.map(x => [x.snapshot_date, x]));
    assert.equal(r['2025-12-31'].shares_outstanding, 44713285);
    assert.equal(r['2026-01-16'].shares_outstanding, 44713285 + 16090786);
    assert.equal(r['2026-03-31'].shares_outstanding, 69158785);
    assert.equal(r['2025-12-31'].btc_holdings, 7627);
    assert.equal(r['2026-01-16'].btc_holdings, 7627 + 5048);
    assert.equal(r['2026-01-16'].debt_usd, 120.31e6);
    assert.equal(r['2026-01-27'].debt_usd, 30.31e6);
    assert.ok(Math.abs(r['2026-03-31'].debt_usd - 10e6) < 1);
    assert.equal(r['2026-10-23'].debt_usd, 0);
    assert.equal(r['2025-12-31'].preferred_usd, 201272900);
    // treasury starts at the 12 Sep 2025 merger/PIPE close (Q3-2025 10-Q), not at the first cover page (Nov 7)
    assert.equal(out.rows[0].snapshot_date, '2025-09-12');
    assert.equal(r['2025-09-12'].btc_holdings, 70); assert.equal(r['2025-09-22'].btc_holdings, 5886);
    assert.equal(r['2025-09-30'].shares_outstanding, Math.round(666853070 / 20));
    assert.equal(r['2025-11-09'].btc_holdings, 7525);
  });
  test('Jan 1 – Mar 17 2026 purchases price to the 10-K total (953 BTC at $81,092)', () => {
    const parsed = [P('2026-01-28', { holdings: [{ t: D('2026-01-28'), btc: 13131.82 }], purchases: [{ t: D('2026-01-12'), btc: 123, price: 91561 }] })];
    const out = build('ASST', ASST, parsed, null, [{ t: D('2026-02-06'), ratio: 0.05 }], () => 95000);
    const inWin = out.deals.filter(d => /btc_purchase/.test(d.deal_type) && d.event_date >= '2026-01-01' && d.event_date <= '2026-03-17');
    const btc = inWin.reduce((s, d) => s + d.btc_amount, 0), cost = inWin.reduce((s, d) => s + d.btc_amount * d.btc_price, 0);
    assert.ok(Math.abs(btc - 953) < 0.5, `btc ${btc}`);
    assert.ok(Math.abs(cost / btc - 81092) < 1, `avg ${cost / btc}`);
  });
});

describe('parse8K — Oct 2026 layouts', () => {
  const fx = n => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
  const day = t => new Date(t).toISOString().slice(0, 10);
  test('split per-period tables: purchases and holdings for each period', () => {
    const p = parse8K(fx('mstr-8k-2026-10-05.htm'), '2026-10-05', EDGAR_COMPANIES.MSTR);
    assert.deepEqual(p.purchases.map(x => [day(x.t), x.btc, x.price]), [['2026-10-04', 334, 85838.8]]);
    assert.deepEqual(p.holdings.map(x => [day(x.t), x.btc, x.cost]), [['2026-09-30', 847666, 63.95e9], ['2026-10-04', 848000, 63.97e9]]);
    assert.deepEqual(p.pref.map(x => [day(x.t), x.sec, x.usd]), [['2026-09-30', 'STRC', -103316800], ['2026-10-04', 'STRC', -74063400]]);
  });
  test('Exhibit 99.1 press release (the cover 8-K only incorporates it by reference)', () => {
    const p = parse8K(fx('mstr-ex99-2026-10-12.htm'), '2026-10-13', EDGAR_COMPANIES.MSTR);
    assert.deepEqual(p.holdings.map(x => [day(x.t), x.btc, x.cost]), [['2026-10-11', 848250, 64.0e9]]);
    assert.deepEqual(p.purchases.map(x => [day(x.t), x.btc, x.price]), [['2026-10-11', 250, 86194]]);
    assert.deepEqual(p.pref.map(x => [x.sec, x.usd, x.kind]), [['STRC', -193214500, 'repurchase']]);
    assert.equal(p.sharesDelta[0].n, 125183);
  });
});

test('parse8K: a year typo in a release ("as of January 16, 2025" filed Jan 2026) is corrected to the filing year', () => {
  const p = parse8K(fs.readFileSync(new URL('./fixtures/asst-ex99-2026-01-16.htm', import.meta.url), 'utf8'), '2026-01-16', EDGAR_COMPANIES.ASST);
  assert.ok(p.holdings.length > 0);
  for (const h of p.holdings) assert.equal(new Date(h.t).toISOString().slice(0, 10), '2026-01-16');
});

describe('EDGAR hardening edge cases', () => {
  test('decodes apostrophe and quote HTML entities cleanly', () => {
    const tbl = htmlToTables('<table><tr><td>Company&#39;s &apos;SATA&apos; &quot;Pref&quot;</td><td>100</td></tr></table>');
    assert.equal(tbl[0][0][0], 'Company’s ’SATA’ "Pref"');
  });
  test('parseXbrlInstance scales TemporaryEquitySharesOutstanding via prefLiquidationPerShareConcept', () => {
    const xml = `
      <xbrli:context id="c1"><xbrli:entity><xbrli:identifier>x</xbrli:identifier><xbrli:segment><xbrldi:explicitMember dimension="us-gaap:ClassOfStockAxis">asst:SeriesAPreferredMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity><xbrli:period><xbrli:instant>2026-03-31</xbrli:instant></xbrli:period></xbrli:context>
      <us-gaap:TemporaryEquitySharesOutstanding contextRef="c1">2012729</us-gaap:TemporaryEquitySharesOutstanding>
    `;
    const out = parseXbrlInstance(xml, { defaultPreferred: 'SATA', prefLiquidationPerShareConcept: { concept: 'TemporaryEquitySharesOutstanding', perShare: 100 } });
    assert.equal(out.balances.length, 1);
    assert.equal(out.balances[0].key, 'SATA');
    assert.equal(out.balances[0].v, 201272900);
  });
  test('build clamps negative cash_usd to zero', () => {
    const parsed = [P('2024-01-08', { holdings: [{ t: D('2024-01-07'), btc: 100 }], shares: [{ t: D('2024-01-07'), n: 1e6 }], cash: [{ t: D('2024-01-07'), usd: -500 }] })];
    const out = build('TEST', cfg, parsed, null);
    assert.equal(out.rows[0].cash_usd, 0);
  });
});
