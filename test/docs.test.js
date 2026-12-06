// PDF-disclosure parsers (Capital B press releases, Metaplanet TSE notices) on real extracted texts (no network, no PDFs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCapitalB, parseMetaplanet, buildDocs, DOC_COMPANIES, DocSync, parseEnDate, creditFacility, pdfText } from '../docs.js';

const FX = JSON.parse(fs.readFileSync(new URL('./fixtures/docs-texts.json', import.meta.url)));
const t = d => Date.parse(d + 'T00:00:00Z');
const cb = name => FX.capitalb.find(x => x.url.includes(name));
const mp = (date, title) => FX.metaplanet.find(x => x.date === date && x.title.startsWith(title));

describe('Capital B press releases', () => {
  const sep = cb('20260928'), f = parseCapitalB(sep.text, t(sep.date));
  test('acquisition table: every purchase since Nov 2024 with its € cost and running total', () => {
    assert.equal(f.trades.length, 34);
    assert.deepEqual(f.trades[0], { t: t('2026-09-28'), btc: 13, price: { ccy: 'EUR', v: 74364 } });
    assert.deepEqual(f.trades.at(-1), { t: t('2024-11-05'), btc: 15, price: { ccy: 'EUR', v: 63729 } });
    assert.equal(f.holdings[0].btc, 3538);
  });
  test('KPI tables: issued common shares (post-split release as printed)', () => {
    assert.ok(f.shares.some(s => s.t === t('2026-09-28') && s.n === 38467809));
    assert.ok(f.shares.some(s => s.t === t('2026-03-09') && s.n === 22826963));
  });
  test('pre-split releases are divided by the 1-for-10 reverse split (8 Sep 2026)', () => {
    const aug = cb('20260817'), g = parseCapitalB(aug.text, t(aug.date));
    const r = g.shares.find(s => s.t === t('2026-08-17'));
    assert.equal(r.n, 33030674);
  });
  test('OCA table: bitcoin owed per bond line (821 ₿ in total)', () => {
    assert.deepEqual(f.inst.map(i => [i.key, i.set]), [['OCA B-02', 544], ['OCA A-03', 62], ['OCA B-03', 48], ['OCA A-04', 52], ['OCA B-04', 53], ['OCA A-05', 62]]);
  });
  test('timeline reproduces CEBE Tracker’s snapshot (3,538 ₿, 38,467,809 shares, 779.95 ₿ claim)', () => {
    const cfg = DOC_COMPANIES.ALCPB, seed = cfg.seeds();
    const docs = [{ ...sep, t: t(sep.date), f }, { id: 'seed', t: seed.t, f: seed }];
    const out = buildDocs('ALCPB', cfg, docs, () => 1.16, () => 77000, [{ t: t('2026-09-28'), cashUsd: 6399829.63, debtUsd: 9590443.54 }]);
    const last = out.rows.at(-1);
    assert.equal(last.snapshot_date, '2026-09-28'); assert.equal(last.btc_holdings, 3538); assert.equal(last.shares_outstanding, 38467809);
    assert.equal(last.btc_claim_static, 779.95); assert.equal(last.debt_usd, 9590444); assert.equal(last.cash_usd, 6399830);
    // the seeded ledger lands on the company's own table: 821 ₿ after the last B-01 conversion (Aug 2026)
    const before = out.rows.filter(r => r.snapshot_date < '2026-08-28').at(-1);
    assert.ok(Math.abs(before.btc_claim_static / 0.95 - 821) < 1.5, `${before.btc_claim_static / 0.95}`);
    assert.equal(out.deals.filter(d => d.deal_type === 'btc_purchase').length, 34);
  });
});

describe('Metaplanet timely disclosures', () => {
  test('purchase notice: trade in yen, total holdings, KPI share table (pre-split × 10)', () => {
    const n = mp('2025-03-05', 'Notice of Additional Purchase'), f = parseMetaplanet(n.text, t(n.date));
    assert.equal(f.trades.length, 1); assert.equal(f.trades[0].price.ccy, 'JPY');
    assert.equal(f.holdings[0].btc, 2888);
    assert.ok(f.shares.some(s => s.t === t('2024-12-31') && s.n === 362683340));
  });
  test('quarterly net purchase statement: holdings as of quarter end', () => {
    const n = mp('2026-10-05', 'Notice of Additional Purchase'), f = parseMetaplanet(n.text, t(n.date));
    assert.deepEqual(f.holdings, [{ t: t('2026-09-30'), btc: 44000 }]);
  });
  test('monthly exercise report: issued shares less treasury shares', () => {
    const n = mp('2026-11-02', 'Notice Regarding Monthly Exercise'), f = parseMetaplanet(n.text, t(n.date));
    assert.deepEqual(f.shares, [{ t: t('2026-10-31'), n: 1364282624 - 96474427, excl: true }]);
  });
  test('credit facility totals: "drawn a total of USD 230 million" and "approximately US$649.5 million"', () => {
    const a = parseMetaplanet(mp('2025-11-25', 'Notice Regarding Execution of Loan').text, t('2025-11-25'));
    assert.equal(a.inst[0].set, 230e6);
    const b = parseMetaplanet(mp('2026-10-13', 'Notice Regarding Issuance of Zero Coupon').text, t('2026-10-13'));
    assert.equal(b.inst[0].set, 649.5e6);
  });
  test('buyback under the Oct 2026 programme → treasury shares', () => {
    const f = parseMetaplanet(mp('2026-11-02', 'Notice Regarding the Status of Share Repurchases').text, t('2026-11-02'));
    assert.deepEqual(f.treasury, [{ t: t('2026-11-02'), n: 96447400 }]);
  });
  test('seeded bond / loan / preferred ledger nets to the Nov 2026 balance sheet (≈ CEBE Tracker)', () => {
    const cfg = DOC_COMPANIES['3350'], seed = cfg.seeds();
    const docs = FX.metaplanet.map(x => ({ ...x, t: t(x.date), f: parseMetaplanet(x.text, t(x.date)) }));
    docs.push({ id: 'seed', t: seed.t, f: seed });
    const out = buildDocs('3350', cfg, docs, (ccy) => (ccy === 'JPY' ? 0.0064 : null), () => 77000, [{ t: t('2026-11-02'), cashUsd: 194721909.91, shares: 1267808197 }]);
    const r = out.rows.at(-1);
    assert.equal(r.snapshot_date, '2026-11-02'); assert.equal(r.shares_outstanding, 1267808197);
    assert.ok(Math.abs(r.debt_usd / 1e6 - (649.5 + 52e9 * 0.0064 / 1e6 + 0.2e9 * 0.0064 / 1e6)) < 1, `debt ${r.debt_usd}`);
    assert.equal(r.preferred_usd, Math.round(23610000 * 1000 * 0.0064));
    const bonds = out.instruments.filter(i => /^BOND-/.test(i.key));
    assert.equal(bonds.length, 19); assert.ok(bonds.every(b => b.points.at(-1).v === 0), 'every EVO bridge bond is redeemed');
  });
});

describe('helpers and sync', () => {
  test('English dates', () => { assert.equal(parseEnDate('September 28, 2026'), t('2026-09-28')); assert.equal(parseEnDate('Sept. 8, 2026'), t('2026-09-08')); });
  test('DocSync: lists, extracts once, caches; long ids get a hashed file name', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-test-'));
    const sep = cb('20260928');
    let extracted = 0;
    const cfg = { ...DOC_COMPANIES.ALCPB, list: async () => [{ id: 'x'.repeat(200), date: sep.date, title: 't', url: 'https://example.test/a.pdf' }] };
    DOC_COMPANIES.TEST = cfg;
    const s = new DocSync({ cacheDir: dir, minGapMs: 0, fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }), extract: async () => { extracted++; return sep.text; } });
    const d = await s.sync('TEST', { fxAt: () => 1.16, priceAt: () => 77000 });
    assert.equal(s.progress('TEST').error, null); assert.ok(d.rows.length > 10);
    await s.sync('TEST', { fxAt: () => 1.16, priceAt: () => 77000 });
    assert.equal(extracted, 1, 'second sync reads the cache');
    delete DOC_COMPANIES.TEST; fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('review fixes', () => {
  const cfg = { source: 'test', instrumentNames: {}, btcClaimFactor: 1 };
  const doc = (d, f) => ({ id: d, url: `u-${d}`, t: t(d), f: { t: t(d), trades: [], holdings: [], shares: [], inst: [], cash: [], ...f } });
  test('a bond line missing from a later outstanding-bond table is set to 0 on that date', () => {
    const docs = [
      doc('2026-01-01', { trades: [{ t: t('2026-01-01'), btc: 100, price: { ccy: 'USD', v: 1 } }], shares: [{ t: t('2026-01-01'), n: 1000 }],
        inst: [{ key: 'OCA X', cls: 'btc', unit: 'BTC', t: t('2026-01-01'), add: 10, kind: 'issue' }, { key: 'OCA Y', cls: 'btc', unit: 'BTC', t: t('2026-01-01'), add: 5, kind: 'issue' }] }),
      doc('2026-02-01', { inst: [{ key: 'OCA Y', cls: 'btc', unit: 'BTC', t: t('2026-02-01'), set: 5, kind: 'anchor' }], instComplete: { unit: 'BTC', keys: ['OCA Y'] } }),
    ];
    const out = buildDocs('T', cfg, docs, () => 1, () => 1);
    assert.equal(out.rows.find(r => r.snapshot_date === '2026-01-01').btc_claim_static, 15);
    assert.equal(out.rows.at(-1).btc_claim_static, 5);
    assert.equal(out.instruments.find(i => i.key === 'OCA X').events.at(-1).kind, 'retire');
  });
  test('credit facility: every outstanding-total phrasing, USD and yen repayments, planned uses ignored', () => {
    const set = s => creditFacility(s, 0)[0]?.set;
    assert.equal(set('the Company has drawn a total of USD 230 million under the Credit Facility'), 230e6);
    assert.equal(set('a facility under which approximately US$649.5 million is outstanding'), 649.5e6);
    assert.equal(set('The outstanding balance under the Credit Facility is US$400 million.'), 400e6);
    assert.equal(set('US$1.2 billion remains outstanding under the Facility'), 1.2e9);
    assert.deepEqual(creditFacility('Metaplanet has repaid US$50 million of borrowings under the Credit Facility.', 0).map(e => e.add), [-50e6]);
    assert.deepEqual(creditFacility('The Company has repaid ¥10 billion of borrowings under the Credit Facility.', 0).map(e => e.addIn), [{ ccy: 'JPY', v: -10e9 }]);
    assert.deepEqual(creditFacility('Proceeds are expected to be applied to the repayment of borrowings under the Credit Facility.', 0), []);
  });
  test('credit facility: a balance quoted "as of" an earlier date is dated there; a notice’s own running total beats repeated boilerplate', () => {
    const q = creditFacility('a maximum facility amount of US$800 million (the “Credit Facility”), under which approximately US$649.5 million was outstanding as of September 30, 2026.', t('2026-10-13'));
    assert.deepEqual(q.map(e => [e.t, e.set]), [[t('2026-09-30'), 649.5e6]]);
    const today = creditFacility('with an upper limit of USD 500 million, with approximately USD 280 million drawn as of today.', t('2026-03-16'));
    assert.deepEqual(today.map(e => [e.t, e.set]), [[t('2026-03-16'), 280e6]]);
    const both = creditFacility('Including this borrowing, we have currently drawn down $355 million. … a credit facility with a maximum limit of USD 500 million, under which approximately USD 280 million has been drawn to date.', t('2026-01-30'));
    assert.deepEqual(both.map(e => e.set), [355e6]);
  });
  test('Metaplanet credit facility path matches its notices (Jan 2026 $355M, Mar $280M, Sep 30 $649.5M)', () => {
    const cfg = DOC_COMPANIES['3350'], seed = cfg.seeds();
    const docs = FX.metaplanet.map(x => ({ ...x, t: t(x.date), f: parseMetaplanet(x.text, t(x.date)) })).concat({ id: 'seed', t: seed.t, f: seed });
    const out = buildDocs('3350', cfg, docs, ccy => (ccy === 'JPY' ? 0.0064 : null), () => 77000, []);
    const cf = out.instruments.find(i => i.key === 'CREDIT-FACILITY'), at = d => cf.points.filter(p => p.date <= d).at(-1)?.v;
    assert.equal(at('2026-01-30'), 355e6); assert.equal(at('2026-09-30'), 649.5e6);
  });
  test('a yen repayment is converted at that day’s rate and lowers the balance', () => {
    const docs = [doc('2026-01-01', { trades: [{ t: t('2026-01-01'), btc: 1, price: { ccy: 'USD', v: 1 } }], shares: [{ t: t('2026-01-01'), n: 1 }],
      inst: [{ key: 'CREDIT-FACILITY', cls: 'debt', unit: 'USD', t: t('2026-01-01'), set: 100e6, kind: 'anchor' }, ...creditFacility('has repaid ¥1 billion of borrowings under the Credit Facility', t('2026-02-01'))] })];
    assert.equal(buildDocs('T', cfg, docs, () => 0.0065, () => 1).rows.at(-1).debt_usd, 100e6 - 6.5e6);
  });
  test('a missing exchange rate fails the build instead of writing non-numeric balances', () => {
    const cfgM = DOC_COMPANIES['3350'], seed = cfgM.seeds();
    const docs = FX.metaplanet.map(x => ({ ...x, t: t(x.date), f: parseMetaplanet(x.text, t(x.date)) })).concat({ id: 'seed', t: seed.t, f: seed });
    assert.throws(() => buildDocs('3350', cfgM, docs, () => null, () => 77000, []), /exchange rate/);
  });
  test('DocSync: no exchange rate → error and nothing fetched; an unreadable PDF is listed by title', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-test-')); let fetched = 0;
    const sep = cb('20260928');
    DOC_COMPANIES.TEST2 = { ...DOC_COMPANIES.ALCPB, list: async () => [{ id: 'good', date: sep.date, title: 'good', url: 'https://e.test/good.pdf' }, { id: 'bad', date: sep.date, title: 'Broken release', url: 'https://e.test/bad.pdf' }] };
    const s = new DocSync({ cacheDir: dir, minGapMs: 0, fetchImpl: async u => { fetched++; return { ok: true, arrayBuffer: async () => new TextEncoder().encode(String(u)).buffer }; },
      extract: async b => { if (/bad/.test(Buffer.from(b).toString())) throw new Error('Invalid PDF structure'); return sep.text; } });
    await s.sync('TEST2', { fxAt: () => null, priceAt: () => 77000 });
    assert.match(s.progress('TEST2').error, /exchange rate/); assert.equal(fetched, 0);
    await s.sync('TEST2', { fxAt: () => 1.16, priceAt: () => 77000 });
    const p = s.progress('TEST2');
    assert.equal(p.error, null); assert.equal(p.errors, 1); assert.deepEqual(p.failed.map(x => x.title), ['Broken release']);
    delete DOC_COMPANIES.TEST2; fs.rmSync(dir, { recursive: true, force: true });
  });
  test('pdfText extracts a real Metaplanet notice in the worker thread, without the pdf.js hint in the logs', async () => {
    const seen = []; const { log, warn } = console; console.log = (...a) => seen.push(a.join(' ')); console.warn = console.log;
    try {
      const txt = await pdfText(fs.readFileSync(new URL('./fixtures/metaplanet-notice.pdf', import.meta.url)));
      assert.match(txt, /Notice Regarding Loan and Bitcoin Purchase/);
    } finally { console.log = log; console.warn = warn; }
    assert.ok(!seen.some(l => /legacy/.test(l)), seen.join('\n'));
  });
});

describe('Docs hardening edge cases', () => {
  test('parseEnDate rejects 1–2 letter non-month words and invalid days', () => {
    assert.ok(Number.isNaN(parseEnDate('in 12, 2026')));
    assert.ok(Number.isNaN(parseEnDate('on 5, 2026')));
    assert.ok(Number.isNaN(parseEnDate('September 45, 2026')));
  });
  test('buildDocs skips entries with non-finite timestamps without throwing', () => {
    const cfg = { source: 'test', instrumentNames: {}, btcClaimFactor: 1 };
    const docs = [
      { id: 'bad-doc', url: 'u0', t: NaN, f: { trades: [], holdings: [], shares: [], inst: [], cash: [] } },
      { id: 'd1', url: 'u1', t: t('2026-01-01'), f: {
        trades: [{ t: NaN, btc: 99, price: { ccy: 'USD', v: 1 } }, { t: t('2026-01-01'), btc: 10, price: { ccy: 'USD', v: 50000 } }],
        holdings: [{ t: NaN, btc: 999 }],
        shares: [{ t: NaN, n: 1 }, { t: t('2026-01-01'), n: 1000 }],
        inst: [{ key: 'A', cls: 'debt', unit: 'USD', t: NaN, add: 1 }],
        cash: [{ t: NaN, v: 5, ccy: 'USD' }],
      } },
    ];
    const out = buildDocs('T', cfg, docs, () => 1, () => 50000);
    assert.equal(out.rows.length, 1);
    assert.equal(out.rows[0].btc_holdings, 10);
  });
});
