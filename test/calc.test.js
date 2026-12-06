// Unit tests for every calculation in public/calc.js.
// Fixtures: CEBE Tracker's own published figures (companies.json, 2026-11-07), the CEBE glossary's worked examples,
// and the Strategy scenario table from the research PDF (CEBE framework baseline).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as C from '../public/calc.js';
import {
  cebe, claimsBTC, netFiatClaims, attribution, satsYield, perShareAccretion, growthMultiple, payback, mnavOf,
  powerLawFit, POWER_LAW_MODELS, days, GENESIS, PL_FIT_START, costBasisSeries, normalizeSplits, toSnapshots,
  deriveTreasury, project, wipeoutPrice, fmt, lastIndexAtOrBefore, at, atStrict, parseDay, DAY,
} from '../public/calc.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);
const feed = JSON.parse(fs.readFileSync(new URL('./fixtures/cebe-companies-2026-11-07.json', import.meta.url)));

describe('CEBE core vs CEBE Tracker published figures (all 13 companies, both bases)', () => {
  const rows = feed.companies.filter(c => !c.pending_fields?.length && c.btc_holdings && c.basic_shares && c.btc_price);
  test('fixture covers the full fleet', () => assert.ok(rows.length >= 12));
  for (const c of rows) {
    test(`${c.ticker} snapshot basis @ ${c.btc_price}`, () => {
      const k = cebe(c, c.btc_price, c.stock_price);
      near(k.cebeSats, c.cebe_sats, 1, 'cebe_sats');
      near(k.scp, c.senior_claims_pct, 0.006, 'senior_claims_pct');
      if (c.cebe_mnav != null) near(k.mnav, c.cebe_mnav, 0.0006, 'cebe_mnav');
      if (c.market_cap_usd != null) near(k.marketCap, c.market_cap_usd, 1, 'market_cap_usd');
    });
    test(`${c.ticker} live basis @ ${feed.btc_price_live}`, () => {
      const k = cebe(c, feed.btc_price_live, c.stock_price);
      near(k.cebeSats, c.cebe_sats_live, 1, 'cebe_sats_live');
      near(k.scp, c.senior_claims_pct_live, 0.006, 'senior_claims_pct_live');
      if (c.cebe_mnav_live != null) near(k.mnav, c.cebe_mnav_live, 0.0006, 'cebe_mnav_live');
      // CEBE converts non-USD quotes at a live FX rate the feed does not publish, so this check is exact only for USD listings
      // the feed derives it from the integer-rounded cebe_sats_live, so allow that half-sat of rounding
      if (c.sats_per_100_stock_live != null && c.stock_price_currency === 'USD') {
        near(Math.round((c.cebe_sats_live / c.stock_price) * 100), c.sats_per_100_stock_live, 1, 'definition: cebe_sats_live / price × 100');
        near(k.satsPer100, c.sats_per_100_stock_live, 1 + (k.satsPer100 * 0.5) / c.cebe_sats_live, 'sats_per_100_stock_live');
      }
    });
  }
  test('MSTR exact inputs → 155,376 sats, 22.54%', () => {
    const m = feed.companies.find(c => c.ticker === 'MSTR');
    assert.equal(netFiatClaims(m), 6753703000 + 13154801700 - 4922700000 - 0);
    const k = cebe(m, 78293.84);
    assert.equal(Math.round(k.cebeSats), 155376);
    assert.equal(+k.scp.toFixed(2), 22.54);
  });
});

describe('CEBE framework worked examples', () => {
  // Strategy baseline from the CEBE scenario table (research PDF p.4–5): 780,897 BTC, "$17.37B" net senior claims, "347.0M" basic shares.
  // The table's own rows pin the unrounded inputs: claims × price = $17.367B in every row, and (BTC − claims) ÷ sats = 346.70M shares.
  const base = { btc_holdings: 780897, shares_outstanding: 346.7e6, debt_usd: 17.367e9 };
  const table = [
    // price, claims BTC, senior claims % (uncapped, as printed), static CEBE sats
    [20000, 868350, 111.2, 0], [30000, 578900, 74.1, 58263], [50000, 347340, 44.5, 125052], [88348, 196575, 25.2, 168538],
    [100000, 173670, 22.2, 175145], [150000, 115780, 14.8, 191842], [200000, 86835, 11.1, 200191], [300000, 57890, 7.4, 208540],
    [500000, 34734, 4.4, 215219], [1000000, 17367, 2.2, 220228],
  ];
  for (const [P, claims, pct, sats] of table) {
    test(`scenario @ $${P}`, () => {
      const k = cebe(base, P);
      near(k.claimsRaw, claims, 1, 'claims BTC');
      near(k.scpUncapped, pct, 0.06, 'senior claims % (uncapped)');
      near(k.cebeSats, sats, 2, 'CEBE sats');
      assert.ok(k.scp <= 100 && k.scp >= 0);
    });
  }
  test('break-even of the baseline is ~$22,240', () => near(wipeoutPrice(17.367e9, 780897), 22240, 1));
  test('glossary: 10,000 BTC with 3,000 BTC of claims → 30% / equity owns 70%', () => {
    const k = cebe({ btc_holdings: 10000, shares_outstanding: 1e6, btc_claim_static: 3000 }, 50000);
    near(k.scp, 30, 1e-9); near(k.equityPct, 70, 1e-9);
  });
  test('glossary: amplification 1.67× at 40%, 2× at 50%', () => {
    // fiat-only issuer: Amplification reduces to 1 / (1 − Senior Claims %)
    near(cebe({ btc_holdings: 10, shares_outstanding: 1, debt_usd: 4 }, 1).amplification, 1 / 0.6, 1e-12);
    near(cebe({ btc_holdings: 10, shares_outstanding: 1, debt_usd: 5 }, 1).amplification, 2, 1e-12);
    // BTC-indexed claims are not amplified: (1 − indexed%) / (1 − senior%)
    near(cebe({ btc_holdings: 10, shares_outstanding: 1, btc_claim_static: 5 }, 1).amplification, 1, 1e-12);
  });
  test('PDF: 22.8% senior claims, no indexed claims → 1.295× amplification', () => {
    near(1 / (1 - 0.228), 1.295, 0.0005);
    near(cebe({ btc_holdings: 1000, shares_outstanding: 1, debt_usd: 228 * 100 }, 100).amplification, 1.2953, 0.0001);
  });
  test('glossary: accretion 10,000 × 40.6% = 4,060 sats; growth multiple 2 / 0.406 = 4.9×', () => {
    near(perShareAccretion(0.406, 10000), 4060, 1e-9);
    near(growthMultiple(2, 0.406), 4.926, 0.001);
    near(satsYield(10000, 14060), 0.406, 1e-12);
    assert.equal(satsYield(0, 10), null);
    near(payback(2, 0.1, 4), Math.log(2) / (4 * Math.log(1.1)), 1e-12);
  });
});

describe('CEBE construction rules', () => {
  test('cash in excess of fiat claims nets to zero claims (floor on the total)', () => {
    const k = cebe({ btc_holdings: 100, shares_outstanding: 10, debt_usd: 1e6, cash_usd: 5e6 }, 50000);
    assert.equal(k.claims, 0); assert.equal(k.cebeSats, k.bps); assert.equal(k.amplification, 1);
  });
  test('negative fiat term offsets BTC-indexed claims before the floor', () => {
    // K = −$1M → −20 BTC at $50k; indexed = 30 BTC → net 10 BTC
    const k = cebe({ btc_holdings: 100, shares_outstanding: 1, cash_usd: 1e6, btc_claim_static: 30 }, 50000);
    near(k.claims, 10, 1e-9);
    near(k.amplification, (1 - 0.30) / (1 - 0.10), 1e-12); // (1 − indexed%) / (1 − senior%)
  });
  test('claims above holdings cap at 100% and CEBE 0; amplification undefined', () => {
    const k = cebe({ btc_holdings: 100, shares_outstanding: 10, debt_usd: 1e7 }, 50000);
    assert.equal(k.scp, 100); assert.equal(k.cebeSats, 0); assert.equal(k.amplification, null);
    assert.ok(k.scpUncapped > 100);
    assert.equal(cebe({ btc_holdings: 100, shares_outstanding: 10, debt_usd: 1e7 }, 50000, 5).mnav, null);
  });
  test('STRC held nets like cash; preferred at liquidation preference adds', () => {
    const r = { debt_usd: 100, preferred_usd: 50, cash_usd: 30, strc_holdings_usd: 20 };
    assert.equal(netFiatClaims(r), 100);
  });
  test('filed_net uses the issuer figure in place of the four fiat terms', () => {
    assert.equal(netFiatClaims({ claims_basis: 'filed_net', net_claims_usd: 777, debt_usd: 1, preferred_usd: 1 }), 777);
  });
  test('rejects non-positive BTC price and empty balance sheets', () => {
    assert.throws(() => claimsBTC(1, 0, 0), RangeError);
    assert.equal(cebe({ btc_holdings: 0, shares_outstanding: 1 }, 1), null);
    assert.equal(cebe({ btc_holdings: 1, shares_outstanding: 0 }, 1), null);
  });
  test('mNAV identity: P = mNAV × CEBE × B', () => {
    const r = { btc_holdings: 849327, shares_outstanding: 423438373, debt_usd: 6753703000, preferred_usd: 13154801700, cash_usd: 4922700000 };
    const k = cebe(r, 78293.84, 128.93);
    near(k.mnav * (k.cebeSats / 1e8) * 78293.84, 128.93, 1e-9);
    near(mnavOf(128.93, k.navps), k.mnav, 1e-12);
    near(k.satsPer100, (k.cebeSats / 128.93) * 100, 1e-9);
  });
});

describe('Return attribution (CEBE spec v1, compression-first)', () => {
  const r0 = { btc_holdings: 1000, shares_outstanding: 100, debt_usd: 20e6 };
  const r1 = { btc_holdings: 1300, shares_outstanding: 110, debt_usd: 30e6 };
  const a = attribution(r0, 50000, r1, 80000, 20, 40);
  test('legs multiply to the CEBE change and the stock return', () => {
    near((1 + a.compression) * (1 + a.engine), 1 + a.cebeTotal, 1e-12);
    near((1 + a.btc) * (1 + a.compression) * (1 + a.engine) * (1 + a.rerate), 1 + a.stock, 1e-12);
    near(a.compressionSats + a.engineSats, a.totalSats, 1e-9);
  });
  test('re-rate equals the direct mNAV ratio', () => near(a.rerate, a.rerateDirect, 1e-12));
  test('compression = opening balance sheet re-marked; engine = closing vs opening at closing price', () => {
    near(1 + a.compression, cebe(r0, 80000).cebeSats / cebe(r0, 50000).cebeSats, 1e-12);
    near(1 + a.engine, cebe(r1, 80000).cebeSats / cebe(r0, 80000).cebeSats, 1e-12);
    assert.ok(a.compression > 0, 'rising BTC compresses fiat claims');
  });
  test('engine-first disclosure and interaction', () => {
    near((1 + a.engineFirst.engine) * (1 + a.engineFirst.compression), 1 + a.cebeTotal, 1e-12);
    near(a.interactionBp, 10000 * ((1 + a.engineFirst.engine) / (1 + a.engine) - 1), 1e-9);
  });
  test('flat compression when there are no fiat claims at either end', () => {
    const z = attribution({ btc_holdings: 10, shares_outstanding: 1 }, 100, { btc_holdings: 12, shares_outstanding: 1 }, 200);
    assert.equal(z.compression, 0); near(z.engine, 0.2, 1e-12);
  });
  test('undefined when CEBE is zero at an endpoint', () => {
    assert.equal(attribution({ btc_holdings: 10, shares_outstanding: 1, debt_usd: 1e9 }, 100, r1, 80000), null);
  });
});

describe('Power law', () => {
  // exact synthetic power law: log10 P = −17 + 5.8 log10(days)
  const rows = [];
  for (let t = PL_FIT_START; t < Date.UTC(2026, 0, 1); t += 7 * DAY) rows.push({ t, p: 10 ** (-17 + 5.8 * Math.log10(days(t))) });
  test('OLS recovers slope and intercept exactly; σ = 0', () => {
    const f = powerLawFit(rows, 'ols');
    near(f.b, 5.8, 1e-9); near(f.a, -17, 1e-8); near(f.sigma, 0, 1e-9);
  });
  test('sp2026 is the paper\'s published fit (Eq. 4): a = −16.509, β = 5.690, σ = 0.302 dex, whatever the data', () => {
    const f = powerLawFit(rows, 'sp2026');
    assert.equal(f.b, 5.69); assert.equal(f.a, -16.509); assert.equal(f.sigma, 0.302); assert.equal(f.paper.n, 5696);
    // t in days since the Genesis Block: fair value on 1 Jul 2025 (t = 6,023) and the paper's F1 floor (−3σ, "≈ $10,000 in 2025")
    const t = Date.UTC(2025, 6, 1); assert.equal(days(t), 6023);
    near(f.fair(t), 10 ** (-16.509 + 5.69 * Math.log10(6023)), 1e-6);
    assert.ok(f.band(t, -3) > 9000 && f.band(t, -3) < 14000, `${f.band(t, -3)}`);
    near(f.band(t, 2) / f.fair(t), 10 ** 0.604, 1e-9);
  });
  test('classic model constants', () => {
    const f = powerLawFit(rows, 'classic');
    assert.equal(f.b, 5.82); near(10 ** f.a, 1.0117e-17, 1e-30);
    assert.equal(POWER_LAW_MODELS.classic.beta, 5.82);
  });
  test('fair, z and bands are consistent', () => {
    const noisy = rows.map((d, i) => ({ t: d.t, p: d.p * (i % 2 ? 2 : 0.5) }));
    const f = powerLawFit(noisy, 'ols');
    near(f.sigma, Math.log10(2), 1e-6);
    const t = Date.UTC(2024, 5, 1);
    near(f.band(t, 1), f.fair(t) * 10 ** f.sigma, 1e-6 * f.fair(t));
    near(f.z(t, f.band(t, -2)), -2, 1e-9);
    near(days(GENESIS), 0, 0);
  });
  test('live points and pre-2010-08-18 prices are excluded from the fit', () => {
    const extra = [...rows, { t: Date.UTC(2010, 0, 1), p: 1e9 }, { t: Date.UTC(2026, 5, 1), p: 1e9, live: true }];
    near(powerLawFit(extra, 'ols').b, 5.8, 1e-9);
  });
  test('needs at least two points', () => assert.throws(() => powerLawFit([], 'ols')));
});

describe('Cost basis, splits, lookups', () => {
  test('average cost: buys accumulate, sales keep the average', () => {
    const s = costBasisSeries([{ t: 1, btc: 10, price: 100 }, { t: 2, btc: 10, price: 300 }, { t: 3, btc: -5, price: 999 }, { t: 4, btc: 5, price: 400 }]);
    assert.deepEqual(s.map(x => x.held), [10, 20, 15, 20]);
    assert.deepEqual(s.map(x => x.avg), [100, 200, 200, 250]);
  });
  test('10:1 forward split scales pre-split counts once', () => {
    const snaps = [{ t: 1, sh: 20e6 }, { t: 5, sh: 21e6 }, { t: 10, sh: 215e6 }];
    normalizeSplits(snaps, [{ t: 8, ratio: 10 }]);
    assert.deepEqual(snaps.map(s => s.sh), [200e6, 210e6, 215e6]);
    normalizeSplits(snaps, [{ t: 8, ratio: 10 }]); // already normalised → unchanged
    assert.deepEqual(snaps.map(s => s.sh), [200e6, 210e6, 215e6]);
  });
  test('1:20 reverse split', () => {
    const snaps = [{ t: 1, sh: 815e6 }, { t: 10, sh: 69e6 }];
    normalizeSplits(snaps, [{ t: 5, ratio: 0.05 }]);
    near(snaps[0].sh, 40.75e6, 1);
  });
  test('binary-search lookups', () => {
    const a = [{ t: 1 }, { t: 3 }, { t: 5 }];
    assert.equal(lastIndexAtOrBefore(a, 0), -1); assert.equal(lastIndexAtOrBefore(a, 3), 1); assert.equal(lastIndexAtOrBefore(a, 9), 2);
    assert.equal(atStrict(a, 0), null); assert.equal(at(a, 0).t, 1); assert.equal(at(a, 4).t, 3);
    assert.equal(parseDay('2026-11-02T12:00:00Z'), Date.UTC(2026, 10, 2));
  });
});

describe('deriveTreasury (daily series the charts draw)', () => {
  const d0 = Date.UTC(2026, 0, 1);
  const btc = Array.from({ length: 200 }, (_, i) => ({ t: d0 + i * DAY, p: 50000 + i * 100 }));
  const tr = {
    sources: { history: 'edgar' },
    company: { as_of: '2026-07-01', btc_holdings: 1500, basic_shares: 1.2e6, debt_usd: 20e6, preferred_usd: 10e6, cash_usd: 5e6, strc_holdings_usd: 0, btc_claim_static: 0 },
    history: [
      { snapshot_date: '2026-01-01', btc_holdings: 1000, shares_outstanding: 1e6, debt_usd: 10e6, preferred_usd: 0, cash_usd: 0 },
      { snapshot_date: '2026-03-31', btc_holdings: 1200, shares_outstanding: 1.1e6, debt_usd: 20e6, preferred_usd: 5e6, cash_usd: 1e6 },
      { snapshot_date: '2026-05-10', btc_holdings: 1300, shares_outstanding: 1.15e6, debt_usd: 20e6, preferred_usd: 5e6, cash_usd: 1e6, shares_pending: 'merger' },
    ],
    deals: [
      { deal_type: 'btc_purchase', event_date: '2026-02-10', btc_amount: 100, btc_price: 60000 },
      { deal_type: 'btc_purchase', event_date: '2026-03-31', btc_amount: 100, btc_price: 62000 },
      { deal_type: 'btc_purchase', event_date: '2026-04-15', btc_amount: 50, btc_price: 65000 },
      { deal_type: 'preferred_repurchase', event_date: '2026-04-20', claims_added_usd: 3e6, display_name: 'buyback' },
      { deal_type: 'debt_issuance', event_date: '2026-03-01', claims_added_usd: 10e6, claims_class: 'debt', display_name: 'notes' },
    ],
    costBasis: [],
  };
  const stock = { rows: btc.map(b => [b.t + 14.5 * 3600e3, b.p / 1000]), splits: [] };
  const D = deriveTreasury({ btc, tr, stock });
  test('appends the newer open-feed snapshot', () => assert.equal(D.snaps.at(-1).t, Date.UTC(2026, 6, 1)));
  test('every daily point equals cebe() of the governing snapshot with purchases rolled forward', () => {
    for (const d of D.daily) {
      if (d.pending) { assert.equal(d.cebe, null); continue; }
      const s = atStrict(D.snaps, d.t);
      const after = tr.deals.filter(x => x.btc_amount && parseDay(x.event_date) > s.t && parseDay(x.event_date) <= d.t).reduce((a, x) => a + x.btc_amount, 0);
      assert.equal(d.h, s.h + after);
      const k = cebe({ ...s.r, btc_holdings: d.h }, d.p, d.stock);
      near(d.cebe, k.cebeSats, 1e-9); near(d.scp, k.scp, 1e-12); near(d.navps, k.navps, 1e-9);
      if (d.stock) near(d.mnav, d.stock / d.navps, 1e-9);
      assert.ok(d.cebe <= d.bps + 1e-9 && d.scp >= 0 && d.scp <= 100);
    }
  });
  test('stock prices are matched on the UTC day', () => assert.equal(D.daily.find(d => d.t === Date.UTC(2026, 1, 1)).stock, btc[31].p / 1000));
  test('pending share counts blank CEBE but keep holdings', () => {
    const d = D.daily.find(d => d.t === Date.UTC(2026, 4, 20));
    assert.equal(d.cebe, null); assert.equal(d.h, 1300);
  });
  test('quarterly attribution uses the last snapshot of each quarter and skips pending rows', () => {
    assert.deepEqual(D.qEnds.map(s => new Date(s.t).toISOString().slice(0, 10)), ['2026-01-01', '2026-03-31', '2026-07-01']);
    const a = D.acc[0];
    near(a.att.cebe0, cebe(D.qEnds[0].r, a.B0).cebeSats, 1e-9);
    near(a.att.cebe1, cebe(D.qEnds[1].r, a.B1).cebeSats, 1e-9);
  });
  test('average cost from purchases; obligation signs', () => {
    near(D.avg.at(-1).avg, (100 * 60000 + 100 * 62000 + 50 * 65000) / 250, 1e-9);
    assert.equal(D.events.find(e => e.name === 'buyback').amt, -3e6);
    assert.equal(D.events.find(e => e.name === 'notes').cls, 'debt');
  });
  test('issuer-reported cost basis wins when provided', () => {
    const D2 = deriveTreasury({ btc, tr: { ...tr, costBasis: [{ date: '2026-03-01', btc: 1100, cost: 66e6 }] }, stock });
    assert.equal(D2.avg.at(-1).avg, 60000);
  });
});

describe('Projector', () => {
  const a = { btcPrice: 100000, holdings: 849327, netClaimsUsd: 14985804700, shares: 423438373, mnav: 1.1 };
  test('static case equals cebe()', () => {
    const p = project(a), k = cebe({ btc_holdings: a.holdings, shares_outstanding: a.shares, debt_usd: a.netClaimsUsd }, a.btcPrice);
    near(p.cebeSats, k.cebeSats, 1e-9); near(p.impliedPrice, k.navps * 1.1, 1e-9); assert.equal(p.regime, 'Healthy');
  });
  test('assumptions compound over the horizon', () => {
    const p = project({ ...a, years: 2, annualDilutionPct: 10, annualBtcAdded: 1000, claimsGrowthPct: 5 });
    near(p.shares, a.shares * 1.21, 1e-3); near(p.holdings, a.holdings + 2000, 1e-9); near(p.K, a.netClaimsUsd * 1.1025, 1e-3);
  });
  test('regimes', () => {
    // without an SMA the stress price is the price itself, so stress = senior claims % and the bands apply directly
    for (const P of [20000, 50000, 120000, 300000]) { const r = project({ ...a, btcPrice: P }); near(r.stress, r.scp, 1e-9); assert.equal(r.regime, C.riskRegime(r.scp)); }
    assert.equal(project({ ...a, btcPrice: 20000 }).regime, 'Critical');
    assert.equal(project({ ...a, btcPrice: 300000 }).regime, 'Minimal');
    assert.equal(project({ ...a, mnav: null }).impliedPrice, null);
  });
});

describe('Formatting', () => {
  test('numbers', () => {
    assert.equal(fmt.usd(14985804700), '$14.99B'); assert.equal(fmt.usd(-2.5e6), '−$2.5M'); assert.equal(fmt.usd(null), '—');
    assert.equal(fmt.price(75572.4), '$75,572'); assert.equal(fmt.price(21.456), '$21.46'); assert.equal(fmt.price(0.1234), '$0.123');
    assert.equal(fmt.axUsd(1530000), '$1.53M'); assert.equal(fmt.axUsd(-2e9), '−$2B'); assert.equal(fmt.short(155376), '155K');
    assert.equal(fmt.btc(849327), '849,327 ₿'); assert.equal(fmt.btc(13.5), '13.50 ₿'); assert.equal(fmt.sats(155376.4), '155,376');
    assert.equal(fmt.pct(22.544), '22.5%'); assert.equal(fmt.spct(-1.25), '−1.3%'); assert.equal(fmt.x(1.106), '1.11×'); assert.equal(fmt.sig(-1.012), '−1.01σ');
  });
});

describe('trailing accumulation (projector default for BTC added / yr)', () => {
  const D0 = Date.UTC(2026, 0, 1), d = n => D0 + n * C.DAY;
  test('12-month window, sales netted, merger acquisitions excluded', () => {
    const buys = [{ t: d(-500), btc: 999 }, { t: d(-300), btc: 100 }, { t: d(-100), btc: 50, kind: 'btc_purchase' }, { t: d(-50), btc: -10, kind: 'btc_sale' }, { t: d(-20), btc: 5000, kind: 'btc_acquisition' }];
    const r = C.trailingAccumulation(buys, d(0));
    assert.equal(r.btc, 140); assert.equal(r.n, 3); assert.ok(Math.abs(r.btcPerYear - 140) < 1e-9);
  });
  test('young treasury is annualised over its own life, floored at 90 days', () => {
    const r = C.trailingAccumulation([{ t: d(-182.5), btc: 500 }, { t: d(-10), btc: 100 }], d(0));
    assert.ok(Math.abs(r.btcPerYear - 1200) < 1e-6);
    const r2 = C.trailingAccumulation([{ t: d(-10), btc: 100 }], d(0));
    assert.ok(Math.abs(r2.btcPerYear - (100 / 90) * 365) < 1e-6);
  });
  test('no purchases → 0', () => assert.equal(C.trailingAccumulation([], d(0)).btcPerYear, 0));
  test('trailing share growth compounds per year', () => {
    const snaps = [{ t: d(-365), sh: 100 }, { t: d(-100), sh: 110 }, { t: d(0), sh: 121 }];
    assert.ok(Math.abs(C.trailingGrowthPct(snaps, 'sh', d(0)) - 21) < 1e-9);
  });
  test('projector grows holdings linearly by BTC added', () => {
    const r = C.project({ btcPrice: 100000, holdings: 1000, netClaimsUsd: 0, shares: 1e6, years: 2.5, annualBtcAdded: 200 });
    assert.equal(r.holdings, 1500);
  });
});

describe('projector: net claims grow in proportion to holdings (default)', () => {
  const base = { btcPrice: 100000, holdings: 1000, netClaimsUsd: 20e6, shares: 1e6, years: 2, annualBtcAdded: 250 };
  test('claims scale with holdings, so claims per BTC is unchanged', () => {
    const r = C.project({ ...base, claimsMode: 'proportional' });
    assert.equal(r.holdings, 1500); assert.ok(Math.abs(r.K - 30e6) < 1e-6);
    assert.ok(Math.abs(r.K / r.holdings - base.netClaimsUsd / base.holdings) < 1e-9);
    assert.ok(Math.abs(r.scp - 20) < 1e-9, 'senior claims % unchanged at a fixed BTC price');
  });
  test('fixed-% mode compounds and ignores holdings', () => {
    const r = C.project({ ...base, claimsMode: 'pct', claimsGrowthPct: 10 });
    assert.ok(Math.abs(r.K - 20e6 * 1.21) < 1e-6);
  });
  test('no accumulation → proportional claims stay put; zero start holdings does not divide by zero', () => {
    assert.equal(C.project({ ...base, annualBtcAdded: 0, claimsMode: 'proportional' }).K, 20e6);
    assert.ok(Number.isFinite(C.project({ ...base, holdings: 0, claimsMode: 'proportional' }).K));
  });
});

describe('200-week SMA and the amplification policy', () => {
  const day = C.DAY;
  test('sma200w is the mean of the last 1,400 daily closes', () => {
    const rows = Array.from({ length: 1500 }, (_, i) => ({ t: i * day, p: i + 1 }));
    const s = C.sma200w(rows);
    assert.equal(s[0].t, 1399 * day); assert.equal(s[0].v, (1 + 1400) / 2);
    assert.equal(s.at(-1).v, (101 + 1500) / 2);
  });
  test('ampTarget: L0 at/below the SMA, L0 × SMA ÷ P above it (claims sized at the SMA value of the bitcoin)', () => {
    const pol = { atSma: 60 };
    assert.equal(C.ampTarget(50, 100, pol), 0.60); assert.equal(C.ampTarget(100, 100, pol), 0.60);
    assert.ok(Math.abs(C.ampTarget(200, 100, pol) - 0.30) < 1e-12);
    assert.ok(Math.abs(C.ampTarget(300, 100, pol) - 0.20) < 1e-12);
    // claims ÷ (BTC × SMA) is constant above the SMA
    for (const P of [150, 250, 900]) assert.ok(Math.abs(C.ampTarget(P, 100, pol) * P / 100 - 0.60) < 1e-12);
  });
  const base = { holdings: 1000, shares: 1e6, netClaimsUsd: 0, startPrice: 100000, sma0: 100000, mnav: 1.5, years: 0 };
  test('re-levering to the target at a fixed price leaves CEBE/share unchanged', () => {
    const r = C.project({ ...base, claimsMode: 'policy', btcPrice: 100000, policy: { atSma: 25 } });
    assert.ok(Math.abs(r.scp - 25) < 1e-6); assert.ok(Math.abs(r.cebeSats - 1000 / 1e6 * 1e8) < 1e-6);
    assert.ok(r.holdings > 1000);
  });
  test('constant target on a rising price: CEBE grows ≈ (P1/P0)^(L/(1−L)) (continuous re-levering)', () => {
    const L = 0.25, r = C.project({ ...base, sma0: 1e9, claimsMode: 'policy', btcPrice: 200000, policy: { atSma: 25 } });
    const want = 1000 * 2 ** (L / (1 - L)) / 1e6 * 1e8;
    assert.ok(Math.abs(r.cebeSats / want - 1) < 0.01, `${r.cebeSats} vs ${want}`);
  });
  test('claims are never retired: far above the SMA the target falls but claims stay', () => {
    const r = C.project({ ...base, netClaimsUsd: 30e6, claimsMode: 'policy', btcPrice: 400000, policy: { atSma: 10 } });
    assert.ok(r.K >= 30e6);
  });
  test('common is issued for planned buying only above 1× mNAV (unless allowed)', () => {
    const p = { claimsMode: 'policy', btcPrice: 100000, years: 1, btcPerYear: 100, policy: { atSma: 0 } };
    const above = C.project({ ...base, ...p, mnav: 1.5 }), below = C.project({ ...base, ...p, mnav: 0.9 });
    assert.ok(Math.abs(above.holdings - 1100) < 1e-6); assert.ok(above.shares > 1e6);
    assert.ok(Math.abs(above.path.equityUsd - 100 * 100000) < 1e-3);
    assert.equal(below.holdings, 1000); assert.equal(below.shares, 1e6);
    assert.ok(C.project({ ...base, ...p, mnav: 0.9, issueBelowNav: true }).holdings > 1000);
  });
  test('build-up playbook: straight rise from today to the goal over the ramp, then a plateau', () => {
    const b = { from: 13, goal: 30, years: 1 };
    assert.equal(C.buildTarget(b, 0), 0.13); assert.ok(Math.abs(C.buildTarget(b, 0.5) - 0.215) < 1e-12);
    assert.equal(C.buildTarget(b, 1), 0.30); assert.equal(C.buildTarget(b, 5), 0.30);
    assert.equal(C.ampTarget(1e6, 1e4, { build: b }, 3), 0.30, 'not cut back however far BTC is above the SMA');
  });
  test('build-up playbook: amplification never falls as BTC rises, and reaches the goal once the ramp is over', () => {
    const k0 = 0.13 * 1000 * 100000, pol = { build: { from: 13, goal: 30, years: 1 } };
    const at0 = C.project({ ...base, netClaimsUsd: k0, claimsMode: 'policy', btcPrice: 300000, years: 0, policy: pol });
    assert.ok(Math.abs(at0.scp - 13) < 0.01, `price-only move holds today's level: ${at0.scp}`);
    const at2 = C.project({ ...base, netClaimsUsd: k0, claimsMode: 'policy', btcPrice: 300000, years: 2, policy: pol });
    assert.ok(Math.abs(at2.scp - 30) < 0.01, `${at2.scp}`);
  });
  test('bitcoin-denominated claims count toward the amplification target (no credit while they already meet it)', () => {
    const pol = { build: { from: 25, goal: 25, years: 1 } };
    const r = C.project({ ...base, btcIndexedClaims: 250, claimsMode: 'policy', btcPrice: 100000, years: 0, policy: pol });
    assert.equal(r.K, 0); assert.ok(Math.abs(r.scp - 25) < 1e-9);
    const r2 = C.project({ ...base, btcIndexedClaims: 100, claimsMode: 'policy', btcPrice: 100000, years: 0, policy: pol });
    assert.ok(Math.abs(r2.scp - 25) < 1e-6 && r2.K > 0, `${r2.scp} ${r2.K}`);
  });
  test('raising takes time: with no time to run, the playbook issues nothing and only re-marks today\'s balance sheet', () => {
    const r = C.project({ ...base, netClaimsUsd: 10e6, claimsMode: 'policy', btcPrice: 300000, years: 0, creditCapPerYr: 0.5, policy: { atSma: 60 } });
    assert.equal(r.path.creditUsd, 0); assert.equal(r.K, 10e6); assert.equal(r.holdings, 1000);
    assert.ok(r.path.creditCapped, 'the target was out of reach');
  });
  test('credit raised per year never exceeds the cap × BTC NAV', () => {
    const r = C.project({ ...base, claimsMode: 'policy', btcPrice: 100000, years: 1, creditCapPerYr: 0.1, policy: { atSma: 60 } });
    assert.ok(r.path.creditUsd <= 0.1 * r.holdings * 100000 + 1, `${r.path.creditUsd}`);
    assert.ok(r.scp < 60 && r.scp > 5, `${r.scp}`);
    const free = C.project({ ...base, claimsMode: 'policy', btcPrice: 100000, years: 1, policy: { atSma: 60 } });
    assert.ok(Math.abs(free.scp - 60) < 1e-6, 'uncapped: straight to the target');
  });
  test('bitcoin-denominated claims lower NAV/share, so common sold for planned buying issues more shares', () => {
    const p = { ...base, claimsMode: 'policy', btcPrice: 100000, years: 1, btcPerYear: 100, mnav: 2, policy: { atSma: 0 } };
    const plain = C.project(p), withX = C.project({ ...p, btcIndexedClaims: 300 });
    // NAV/share at the start: 1000 ₿ vs 700 ₿ per 1M shares → 100 ₿ of buying needs ≈ 1/0.7 as many new shares
    const d0 = plain.shares - 1e6, d1 = withX.shares - 1e6;
    assert.ok(Math.abs(d1 / d0 - 1000 / 700) < 0.02, `${d1 / d0}`);
  });
  test('coupons and dividends: paid with common above 1× mNAV, out of cash (net claims rise) below it', () => {
    const p = { ...base, netClaimsUsd: 20e6, grossClaimsUsd: 20e6, claimsMode: 'policy', btcPrice: 100000, years: 2, costPct: 10, policy: { atSma: 0 } };
    const above = C.project({ ...p, mnav: 1.5 }), below = C.project({ ...p, mnav: 0.9 });
    assert.ok(Math.abs(above.path.costUsd - 4e6) < 1e-3); assert.equal(above.K, 20e6); assert.ok(above.shares > 1e6); assert.equal(above.holdings, 1000);
    assert.ok(Math.abs(below.K - 24e6) < 1e-3); assert.equal(below.shares, 1e6);
    assert.ok(above.cebeSats < C.project({ ...p, costPct: 0, mnav: 1.5 }).cebeSats, 'carrying cost lowers CEBE/share');
  });
  test('build-up from above the goal: no credit until amplification falls below the path, never retired', () => {
    const k0 = 0.4 * 1000 * 100000, pol = { build: { from: 40, goal: 30, years: 1 } };
    const r = C.project({ ...base, netClaimsUsd: k0, claimsMode: 'policy', btcPrice: 100000, years: 2, policy: pol });
    assert.equal(r.path.creditUsd, 0); assert.ok(Math.abs(r.scp - 40) < 1e-9, 'claims stay; no forced deleveraging');
  });
  // instrument ledger: H = 1000 ₿, 1M shares, BTC $100K → NAV/share $100K·(1000 − K/P)/1e6
  const led = { ...base, claimsMode: 'policy', btcPrice: 100000, policy: { atSma: 0 } };
  test('ledger: each instrument pays its own rate; new credit pays newRate and its coupons grow with it', () => {
    const inst = [{ key: 'A', usd: 10e6, rate: 10 }, { key: 'B', usd: 10e6, rate: 0 }];
    const r = C.project({ ...led, netClaimsUsd: 20e6, grossClaimsUsd: 20e6, instruments: inst, years: 1, mnav: 1.5 });
    assert.ok(Math.abs(r.path.costUsd - 1e6) < 1, `${r.path.costUsd}`);
    const g = C.project({ ...led, netClaimsUsd: 20e6, grossClaimsUsd: 20e6, instruments: inst, years: 1, mnav: 1.5, newRate: 15, policy: { atSma: 30 } });
    assert.ok(g.path.creditUsd > 0 && g.path.costUsd > 1e6 + 0.15 * g.path.creditUsd * 0.4, 'new credit adds its own coupons');
  });
  test('ledger: in-the-money notes convert at maturity (claim → shares); out-of-the-money notes are repaid', () => {
    const note = conv => [{ key: 'N', usd: 10e6, rate: 0, conv, matT: 0.5 }];
    // NAV/share ≈ $90 (K = $10M), mNAV 1.5 → share price ≈ $135
    const itm = C.project({ ...led, netClaimsUsd: 10e6, instruments: note(100), years: 1, mnav: 1.5 });
    assert.equal(itm.path.convertedUsd, 10e6); near(itm.path.convertedShares, 1e5, 1e-6); assert.ok(Math.abs(itm.K) < 1e-6);
    const otm = C.project({ ...led, netClaimsUsd: 10e6, instruments: note(500), years: 1, mnav: 1.5 });
    assert.equal(otm.path.convertedUsd, 0); assert.equal(otm.path.repaidUsd, 10e6); assert.equal(otm.path.repaidFromEquity, 10e6);
    assert.ok(Math.abs(otm.K) < 1e-6 && otm.shares > 1e6, 'repaid by selling common above NAV');
    const btc = C.project({ ...led, netClaimsUsd: 10e6, instruments: note(500), years: 1, mnav: 0.8 });
    assert.equal(btc.path.repaidFromBtc, 10e6); near(btc.holdings, 1000 - 100, 1e-6); assert.equal(btc.shares, 1e6);
  });
  test('ledger: holders put back out-of-the-money notes; repayment is refinanced up to the amplification target', () => {
    const inst = [{ key: 'N', usd: 10e6, rate: 0, conv: 500, putT: 0.25, matT: 5 }];
    const r = C.project({ ...led, netClaimsUsd: 10e6, instruments: inst, years: 1, mnav: 1.5, policy: { atSma: 10 } });
    assert.equal(r.path.events[0].action, 'put'); assert.equal(r.path.refinancedUsd, 10e6, 'amplification 10% = target → rolled');
    const inTheMoney = C.project({ ...led, netClaimsUsd: 10e6, instruments: [{ ...inst[0], conv: 100 }], years: 1, mnav: 1.5 });
    assert.ok(!inTheMoney.path.events.some(e => e.action === 'put'), 'no put when the share price is above the conversion price');
  });
  test('ledger: after the call date, notes convert once the share price reaches trigger × conversion price', () => {
    const inst = [{ key: 'N', usd: 10e6, rate: 0, conv: 100, callT: 0.5, trigger: 1.3, matT: 10 }];
    const r = C.project({ ...led, netClaimsUsd: 10e6, instruments: inst, years: 1, mnav: 1.5 }); // price ≈ $135 ≥ $130
    assert.equal(r.path.events[0].action, 'convert'); assert.ok(r.path.events[0].t >= 0.5 - 1e-9);
    const below = C.project({ ...led, netClaimsUsd: 10e6, instruments: [{ ...inst[0], trigger: 1.6 }], years: 1, mnav: 1.5 });
    assert.equal(below.path.events.length, 0, '$135 < 160% of $100: not called');
  });
  test('ledger property check (600 random balance sheets): claims and bitcoin are conserved, nothing goes negative', () => {
    let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let it = 0; it < 600; it++) {
      const P0 = 30000 + rnd() * 120000, H = 100 + rnd() * 1e5, S = 1e6 + rnd() * 1e9, K0 = (rnd() - 0.2) * 0.9 * H * P0, X = rnd() < 0.3 ? rnd() * 0.2 * H : 0;
      const inst = Array.from({ length: Math.floor(rnd() * 5) }, (_, j) => ({ key: 'I' + j, usd: Math.max(0, K0) * rnd() * 0.4, rate: rnd() * 15,
        conv: rnd() < 0.6 ? (H * P0 / S) * (0.3 + rnd() * 4) : null, matT: rnd() < 0.6 ? rnd() * 6 : null, putT: rnd() < 0.4 ? rnd() * 4 : null, callT: rnd() < 0.5 ? rnd() * 3 : null }));
      const a = { holdings: H, shares: S, netClaimsUsd: K0, grossClaimsUsd: Math.max(0, K0) * 1.1, btcIndexedClaims: X, instruments: inst, startPrice: P0,
        btcPrice: P0 * Math.exp((rnd() - 0.35) * 3), years: rnd() < 0.2 ? 0 : rnd() * 8, sma0: P0, smaH: P0 * (0.5 + rnd() * 3), mnav: 0.5 + rnd() * 2.5,
        btcPerYear: rnd() * H * 0.5, costPct: rnd() * 12, newRate: rnd() * 14, creditCapPerYr: [Infinity, 0.25, 0.5][it % 3], issueBelowNav: rnd() < 0.2, claimsMode: 'policy',
        policy: rnd() < 0.5 ? { atSma: rnd() * 70 } : { build: { from: rnd() * 40, goal: rnd() * 50, years: rnd() * 3 } } };
      const r = C.project(a); if (!r) continue; const p = r.path;
      const Kexp = K0 + p.creditUsd + p.costFromCash - p.convertedUsd - (p.repaidUsd - p.refinancedUsd);
      assert.ok(Math.abs(r.K - Kexp) <= 1e-6 * Math.max(1, H * P0), `K ${it}`);
      if (p.repaidFromBtc === 0) assert.ok(Math.abs(r.holdings - (H + p.boughtCredit + p.boughtEquity)) <= 1e-6 * H, `H ${it}`);
      assert.ok(r.holdings >= 0 && r.shares >= S - 1e-6 && Number.isFinite(r.cebeSats), `bounds ${it}`);
      if (a.years === 0) assert.ok(p.equityUsd === 0 && p.costUsd === 0 && (p.creditUsd === 0 || !Number.isFinite(a.creditCapPerYr)), `no time ${it}`);
    }
  });
  test('equity issued above NAV is accretive to CEBE/share', () => {
    const r = C.project({ ...base, claimsMode: 'policy', btcPrice: 100000, years: 1, btcPerYear: 500, mnav: 2, policy: { atSma: 0 } });
    assert.ok(r.cebeSats > 1000 / 1e6 * 1e8);
  });
});

describe('RSI (Wilder)', () => {
  const day = C.DAY;
  test('only gains → 100; flat → 50; equal alternating moves → 50', () => {
    const up = Array.from({ length: 30 }, (_, i) => ({ t: i * day, p: 100 + i }));
    assert.equal(C.rsi(up, 14, false).at(-1).v, 100);
    assert.equal(C.rsi(up.map(r => ({ ...r, p: 5 })), 14, false).at(-1).v, 50);
    const alt = Array.from({ length: 15 }, (_, i) => ({ t: i * day, p: i % 2 ? 101 : 100 }));
    assert.ok(Math.abs(C.rsi(alt, 14, false)[0].v - 50) < 1e-9);
  });
  test('textbook value (Wilder 14 on a known series)', () => {
    // classic StockCharts example (closes rounded to cents): gains 3.34/14, losses 1.40/14 → RS 2.386 → RSI 70.46
    // (their published 70.53 uses the unrounded closes)
    const c = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
    const r = C.rsi(c.map((p, i) => ({ t: i * day, p })), 14, false);
    assert.ok(Math.abs(r[0].v - (100 - 100 / (1 + 3.34 / 1.40))) < 1e-9, String(r[0].v));
  });
  test('weekly mode keeps one close per Monday–Sunday week (the last)', () => {
    const rows = Array.from({ length: 7 * 20 }, (_, i) => ({ t: Date.UTC(2024, 0, 1) + i * day, p: 100 + i }));
    const r = C.rsi(rows, 14, true);
    assert.equal(r.length, 20 - 14);
    assert.equal(new Date(r[0].t).getUTCDay(), 0); // a Sunday close
  });
});

describe('mNAV growing with √(distance) above the 200-week SMA', () => {
  const path = { start: 1.2, cap: 2, p0: 100 };
  test('held at today\'s mNAV at/below today\'s price, ∝ √(P ÷ p0) above it, capped', () => {
    assert.equal(C.mnavExpand(50, path), 1.2); assert.equal(C.mnavExpand(100, path), 1.2);
    assert.ok(Math.abs(C.mnavExpand(200, path) - 1.2 * Math.SQRT2) < 1e-12);
    assert.equal(C.mnavExpand(400, path), 2); assert.equal(C.mnavExpand(4000, path), 2);
    assert.equal(C.mnavExpand(400, { start: 2.5, cap: 2, p0: 100 }), 2.5, 'never below today\'s mNAV');
  });
  test('with a ceiling price, mNAV rises as a constant power of BTC\'s move and lands on the ceiling there', () => {
    const p = { start: 1.2, cap: 3, p0: 75000, pCap: 200000 }, k = Math.log(3 / 1.2) / Math.log(200000 / 75000);
    assert.equal(C.mnavExpand(75000, p), 1.2);
    assert.ok(Math.abs(C.mnavExpand(120000, p) - 1.2 * (120000 / 75000) ** k) < 1e-12);
    assert.ok(Math.abs(C.mnavExpand(200000, p) - 3) < 1e-12); assert.equal(C.mnavExpand(500000, p), 3);
    // equal % moves in BTC give equal % moves in mNAV
    const r1 = C.mnavExpand(100000, p) / C.mnavExpand(80000, p), r2 = C.mnavExpand(150000, p) / C.mnavExpand(120000, p);
    assert.ok(Math.abs(r1 - r2) < 1e-12);
    assert.equal(C.mnavExpand(300000, { ...p, p0: 250000 }), 3, 'BTC already past the ceiling price → ceiling');
    assert.equal(C.mnavExpand(150000, { ...p, start: 3.5 }), 3.5, 'never below today\'s mNAV');
  });
  test('projection prices the share at the end price\'s mNAV and issues common at the path mNAV', () => {
    const base = { holdings: 1000, shares: 1e6, netClaimsUsd: 0, startPrice: 100000, sma0: 100000, smaH: 100000, years: 1, claimsMode: 'policy',
      btcPerYear: 100, policy: { atSma: 0 }, mnavPath: { start: 1.2, cap: 2, p0: 100000 } };
    const r = C.project({ ...base, btcPrice: 400000 });
    assert.equal(r.mnavUsed, 2); assert.ok(Math.abs(r.impliedPrice - r.navps * 2) < 1e-9);
    assert.ok(r.shares > 1e6 && r.cebeSats > 1000 / 1e6 * 1e8, 'issuance above NAV is accretive');
    assert.equal(C.project({ ...base, btcPrice: 100000, years: 0 }).mnavUsed, 1.2);
    assert.equal(C.project({ ...base, claimsMode: 'pct', btcPrice: 400000 }).mnavUsed, 2, 'simple models use the same mNAV path');
  });
});

describe('claims risk vs the 200-week SMA', () => {
  test('stress = claims % re-marked halfway (geometric) back to the SMA, at most −50%; bands 15 / 40 / 65', () => {
    // Strive-like: $1.56B net claims, 43,124 BTC, BTC $75.7K, SMA $67.6K → ≈ 50.7% → Elevated (not Critical)
    const a = C.claimsRisk({ K: 1.5629e9, holdings: 43124, price: 75740, sma: 67597 });
    assert.ok(Math.abs(a.atPrice - Math.sqrt(75740 * 67597)) < 1e-9);
    assert.ok(Math.abs(a.stress - 1.5629e9 / a.atPrice / 43124 * 100) < 1e-9); assert.equal(a.regime, 'Elevated');
    // the same 40% amplification: Elevated 2× above the SMA, Critical 4× above it
    assert.equal(C.claimsRisk({ K: 0.4 * 100 * 200, holdings: 100, price: 200, sma: 100 }).regime, 'Elevated');
    assert.equal(C.claimsRisk({ K: 0.4 * 100 * 400, holdings: 100, price: 400, sma: 100 }).regime, 'Critical');
    // claims BTC has far outgrown read as safe: fixed claims, price 40× the SMA
    assert.equal(C.claimsRisk({ K: 0.5 * 100 * 100, holdings: 100, price: 4000, sma: 100 }).regime, 'Minimal');
    // at or below the SMA the current price is the stress price
    assert.equal(C.claimsRisk({ K: 10 * 50, holdings: 100, price: 50, sma: 100 }).stress, 10);
    assert.equal(C.claimsRisk({ K: 100, holdings: 1, price: 1000, sma: 10 }).atPrice, 500, 'drop capped at 50%');
    assert.deepEqual([10, 38, 50, 70].map(C.riskRegime), ['Minimal', 'Healthy', 'Elevated', 'Critical']);
  });
  test('ASST projection: regime improves (not worsens) as the scenario price moves far right', () => {
    const base = { holdings: 43124, shares: 127331109, netClaimsUsd: 1.5629e9, startPrice: 75740, sma0: 67597, smaH: 67597, years: 0, mnav: 1.6,
      claimsMode: 'policy', btcPerYear: 0, policy: { atSma: 60 } };
    const R = ['Minimal', 'Healthy', 'Elevated', 'Critical'];
    const check = b => { const seq = [75740, 150000, 300000, 1e6, 3e6].map(P => R.indexOf(C.project({ ...b, btcPrice: P }).regime));
      for (let i = 1; i < seq.length; i++) assert.ok(seq[i] <= seq[i - 1], `regime worsened: ${seq}`); return seq; };
    assert.equal(check(base).at(-1), 0);
    assert.equal(check(base)[0], 2, 'Strive near its SMA is Elevated');
    // Strategy-like
    const m = check({ ...base, holdings: 849327, shares: 423438373, netClaimsUsd: 14.9858e9, policy: { atSma: 26 } });
    assert.equal(m[0], 1, 'Strategy near its SMA is Healthy');
  });
});

test('powerLawFit with a pinned β fits only the intercept (OLS) and keeps σ as the RMS residual', () => {
  const rows = Array.from({ length: 400 }, (_, i) => { const t = C.GENESIS + (3000 + i) * C.DAY; return { t, p: 10 ** (-10 + 4 * Math.log10(C.days(t))) * (i % 2 ? 1.1 : 1 / 1.1) }; });
  const f = C.powerLawFit(rows, 'ols', rows[0].t, { beta: 4 });
  assert.equal(f.b, 4); assert.ok(Math.abs(f.a + 10) < 1e-3); assert.ok(Math.abs(f.sigma - Math.log10(1.1)) < 1e-6);
});

test('sma200w partial mode: expanding mean before 200 weeks exist, flagged; full window identical', () => {
  const rows = Array.from({ length: 1500 }, (_, i) => ({ t: i * C.DAY, p: i + 1 }));
  const full = C.sma200w(rows), part = C.sma200w(rows, 1400, { partial: true });
  const first = part[0]; assert.equal(first.partial, true); assert.equal(first.t, 140 * C.DAY); assert.equal(first.v, (1 + 141) / 2);
  assert.deepEqual(part.filter(d => !d.partial).map(d => [d.t, d.v]), full.map(d => [d.t, d.v]));
});

test('EV mNAV = (market cap + net claims) ÷ gross BTC NAV; stays finite where CEBE mNAV explodes', () => {
  // Strategy, Sep 2022: 129,699 BTC at $20,123, $2.3464B net claims, 113.009M shares at $20.634
  const k = C.cebe({ btc_holdings: 129699, shares_outstanding: 113009060, debt_usd: 2.4158e9, cash_usd: 69.4e6 }, 20123, 20.634);
  assert.ok(Math.abs(k.mnav - 8.85) < 0.01, `CEBE mNAV ${k.mnav}`);
  const ev = (20.634 * 113009060 + 2.3464e9) / (129699 * 20123);
  assert.ok(Math.abs(k.mnavEv - ev) < 1e-9); assert.ok(k.mnavEv > 1.7 && k.mnavEv < 1.8);
  // no claims → EV mNAV equals CEBE mNAV
  const z = C.cebe({ btc_holdings: 100, shares_outstanding: 1e6, debt_usd: 0 }, 50000, 7.5);
  assert.ok(Math.abs(z.mnavEv - z.mnav) < 1e-12);
});

describe('Hardening edge cases', () => {
  test('powerLawFit rejects identical dates in OLS and handles zero sigma without NaN in z()', () => {
    const t = Date.UTC(2024, 0, 1);
    assert.throws(() => powerLawFit([{ t, p: 50000 }, { t, p: 51000 }], 'ols'), /distinct dates/);
    const exact = [
      { t: Date.UTC(2020, 0, 1), p: 10 ** (-17 + 5.8 * Math.log10(days(Date.UTC(2020, 0, 1)))) },
      { t: Date.UTC(2024, 0, 1), p: 10 ** (-17 + 5.8 * Math.log10(days(Date.UTC(2024, 0, 1)))) },
    ];
    const f = powerLawFit(exact, 'ols');
    assert.equal(f.sigma, 0);
    assert.equal(f.z(exact[0].t, exact[0].p), 0);
  });
  test('costBasisSeries clamps overselling to zero instead of negative holdings/cost', () => {
    const s = costBasisSeries([{ t: 1, btc: 10, price: 100 }, { t: 2, btc: -15, price: 200 }]);
    assert.deepEqual(s.at(-1), { t: 2, held: 0, cost: 0, avg: 0 });
  });
  test('deriveTreasury qEnds keeps earlier non-pending snapshot when quarter ends with a pending snapshot', () => {
    const d0 = Date.UTC(2026, 0, 1);
    const btc = [{ t: d0, p: 50000 }, { t: Date.UTC(2026, 2, 15), p: 60000 }, { t: Date.UTC(2026, 2, 31), p: 65000 }];
    const tr = {
      sources: { history: 'edgar' },
      history: [
        { snapshot_date: '2026-01-01', btc_holdings: 100, shares_outstanding: 1000 },
        { snapshot_date: '2026-03-15', btc_holdings: 120, shares_outstanding: 1000 },
        { snapshot_date: '2026-03-31', btc_holdings: 130, shares_outstanding: 1000, shares_pending: 'pending' },
      ],
      deals: [],
    };
    const D = deriveTreasury({ btc, tr, stock: { rows: [] } });
    assert.deepEqual(D.qEnds.map(s => new Date(s.t).toISOString().slice(0, 10)), ['2026-01-01', '2026-03-15']);
  });
  test('ampTarget zero SMA, mnavExpand non-positive start, extreme negative project inputs, negative fmt.price', () => {
    assert.equal(C.ampTarget(100000, 0, { atSma: 40 }), 0.4);
    assert.equal(C.mnavExpand(200, { start: 0, cap: 2, p0: 100 }), 0);
    const p = project({ btcPrice: 100000, holdings: 100, netClaimsUsd: 1e6, shares: 1e6, years: 1.5, annualDilutionPct: -150, claimsGrowthPct: -150, claimsMode: 'pct', mnav: 1 });
    assert.ok(Number.isFinite(p.shares) && p.shares > 0 && Number.isFinite(p.K) && p.K >= 0);
    assert.equal(fmt.price(-12.345), '−$12.35');
    assert.equal(fmt.price(-1234), '−$1,234');
  });
});

describe('bitcoin cycle, whales, and halving helpers', () => {
  test('cyclePhaseOf identifies all 4 cycle phases and midterm years', () => {
    const p0 = C.cyclePhaseOf(2024);
    assert.equal(p0.phase, 0);
    assert.equal(p0.isMidterm, false);
    const p1 = C.cyclePhaseOf(2025);
    assert.equal(p1.phase, 1);
    assert.equal(p1.isMidterm, false);
    const p3 = C.cyclePhaseOf(2023);
    assert.equal(p3.phase, 3);
    assert.equal(p3.isMidterm, false);

    for (const yr of [2014, 2018, 2022, 2026]) {
      const m = C.cyclePhaseOf(yr);
      assert.equal(m.phase, 2);
      assert.equal(m.isMidterm, true);
    }
  });

  test('cycleSeasonality computes cohort filtering, log-return bands, and monthly breakdown', () => {
    const rows = [];
    for (const yr of [2014, 2015, 2018, 2022, 2026]) {
      const base = yr === 2014 ? 800 : yr === 2015 ? 300 : yr === 2018 ? 14000 : yr === 2022 ? 47000 : 95000;
      const daysInYr = yr === 2026 ? 120 : 365;
      for (let d = 0; d < daysInYr; d++) {
        const drift = yr === 2015 ? 1 + d * 0.001 : 1 + Math.sin(d / 45) * 0.15 - d * 0.0005;
        rows.push({ t: Date.UTC(yr, 0, 1 + d), p: Math.max(10, base * drift) });
      }
    }

    const phaseRes = C.cycleSeasonality(rows, { targetYear: 2026, filter: 'phase', excludeTarget: true });
    assert.equal(phaseRes.targetYear, 2026);
    assert.equal(phaseRes.phaseInfo.isMidterm, true);
    assert.deepEqual(phaseRes.cohortYears.slice().sort(), [2014, 2018, 2022]);
    assert.equal(phaseRes.days.length, 365);
    assert.equal(phaseRes.months.length, 12);
    for (const d of phaseRes.days) {
      if (d.m2Pct != null) assert.ok(d.m2Pct > -100, 'log-return lower 2-sigma band must stay above -100%');
      if (d.p2Pct != null && d.m2Pct != null) assert.ok(d.p2Pct >= d.m2Pct);
    }

    const midRes = C.cycleSeasonality(rows, { targetYear: 2026, filter: 'midterm', excludeTarget: false });
    assert.ok(midRes.cohortYears.includes(2026));
    assert.ok(!midRes.cohortYears.includes(2015));

    const allRes = C.cycleSeasonality(rows, { targetYear: 2026, filter: 'all', excludeTarget: true });
    assert.ok(allRes.cohortYears.includes(2015));
    assert.ok(!allRes.cohortYears.includes(2026));
  });

  test('aggregateWhales computes daily deltas, spikes, and Mon-Sun weekly rollups', () => {
    // 2026-10-19 is a Monday; build 21 consecutive days (3 Mon-Sun weeks)
    const start = Date.UTC(2026, 9, 19);
    const raw = [];
    for (let i = 0; i < 21; i++) {
      const isSpike = i === 20;
      raw.push({
        t: start + i * DAY,
        volUsd: isSpike ? 5e10 : 1e9 + i * 1e7,
        volBtc: isSpike ? 500000 : 10000 + i * 50,
        meanUsd: isSpike ? 2e6 : 50000,
        medUsd: 1000,
        txCount: 300000,
        whaleSupply: 8000000 + i * 100,
        whaleCount: 2000,
        exInUsd: 5e8,
        exOutUsd: 4e8,
      });
    }

    const daily = C.aggregateWhales(raw, 'day');
    assert.equal(daily.length, 21);
    assert.equal(daily[1].whaleDeltaBtc, 100);
    assert.equal(daily[20].spike, true);
    assert.ok(daily[20].zUsd >= 1.5);

    const weekly = C.aggregateWhales(raw, 'week');
    assert.equal(weekly.length, 3);
    assert.equal(weekly[0].days, 7);
    const expectedW0Usd = raw.slice(0, 7).reduce((s, r) => s + r.volUsd, 0);
    assert.ok(Math.abs(weekly[0].volUsd - expectedW0Usd) < 1e-6);
    assert.ok(Math.abs(weekly[0].whaleDeltaBtc - 600) < 1e-6);
  });

  test('halvingSchedule models subsidy halvings and asymptotic 21M supply', () => {
    const sched = C.halvingSchedule(12);
    assert.equal(sched.length, 12);
    assert.equal(sched[0].era, 0);
    assert.equal(sched[0].subsidyBtc, 50);
    assert.equal(sched[4].era, 4);
    assert.equal(sched[4].subsidyBtc, 3.125);
    for (let i = 0; i < sched.length; i++) {
      assert.ok(sched[i].cumulativeBtc < 21_000_000);
      if (i > 0) assert.ok(sched[i].cumulativeBtc > sched[i - 1].cumulativeBtc);
    }
  });

  test('approxBtcSupply interpolates circulating supply across halving milestones', () => {
    assert.equal(C.approxBtcSupply(Date.UTC(2009, 0, 3)), 0);
    assert.ok(Math.abs(C.approxBtcSupply(Date.UTC(2012, 10, 28)) - 10_500_000) < 1);
    assert.ok(Math.abs(C.approxBtcSupply(Date.UTC(2020, 4, 11)) - 18_375_000) < 1);
    assert.ok(Math.abs(C.approxBtcSupply(Date.UTC(2024, 3, 20)) - 19_687_500) < 1);
    assert.ok(C.approxBtcSupply(Date.UTC(2150, 0, 1)) <= 21_000_000);
  });

  test('aggregateWhales normalizes cross-cycle volume against market cap (% MCap)', () => {
    const raw = [];
    // 2022 bear market: 14 days starting Monday 2022-06-20 ($350B MCap, $7B daily = 2.0% MCap)
    const start22 = Date.UTC(2022, 5, 20);
    for (let i = 0; i < 14; i++) {
      raw.push({
        t: start22 + i * DAY,
        volUsd: 7e9,
        volBtc: 350000,
        mcapUsd: 350e9,
        supplyBtc: 19_000_000,
        meanUsd: 35_000, // 0.1 ppm of $350B
        whaleSupply: 7_600_000 + i * 190,
      });
    }
    // 2026 cycle: 14 days starting Monday 2026-10-19 ($1.75T MCap, 5x higher USD)
    // Last day spikes to 5.0% MCap ($87.5B)
    const start26 = Date.UTC(2026, 9, 19);
    for (let i = 0; i < 14; i++) {
      const spike = i === 13;
      raw.push({
        t: start26 + i * DAY,
        volUsd: spike ? 87.5e9 : 35e9,
        volBtc: spike ? 1_000_000 : 400_000,
        mcapUsd: 1.75e12,
        supplyBtc: 20_000_000,
        meanUsd: 175_000, // also 0.1 ppm of $1.75T
        whaleSupply: 8_000_000 + i * 200,
      });
    }

    const daily = C.aggregateWhales(raw, 'day');
    assert.ok(Math.abs(daily[0].volPctMcap - 2.0) < 1e-9);
    assert.ok(Math.abs(daily[14].volPctMcap - 2.0) < 1e-9, '5x USD volume at 5x MCap yields identical % MCap');
    assert.ok(Math.abs(daily[0].meanPpmMcap - daily[14].meanPpmMcap) < 1e-9);
    assert.ok(Math.abs(daily[1].whaleDeltaPct - 0.001) < 1e-9);
    assert.ok(Math.abs(daily[0].histMedPctMcap - 2.0) < 1e-9);

    const lastD = daily.at(-1);
    assert.ok(Math.abs(lastD.volPctMcap - 5.0) < 1e-9);
    assert.ok(lastD.relMcap > 2.0);
    assert.ok(lastD.zNorm >= 1.5);
    assert.equal(lastD.spike, true);
    assert.equal(lastD.pctRank, 100);

    const weekly = C.aggregateWhales(raw, 'week');
    assert.equal(weekly.length, 4);
    assert.ok(Math.abs(weekly[0].volPctMcap - 14.0) < 1e-9);
    assert.ok(Math.abs(weekly[2].volPctMcap - 14.0) < 1e-9);
    assert.ok(Math.abs(weekly[3].volPctMcap - 17.0) < 1e-9);
  });

  test('weeklyOhlc aggregates daily points into Mon-Sun candles', () => {
    const mon = Date.UTC(2026, 9, 19);
    const days10 = [100, 120, 90, 110, 105, 115, 130, 140, 125, 135].map((p, i) => ({ t: mon + i * DAY, p }));
    const w = C.weeklyOhlc(days10);
    assert.equal(w.length, 2);
    assert.equal(w[0].o, 100);
    assert.equal(w[0].h, 130);
    assert.equal(w[0].l, 90);
    assert.equal(w[0].c, 130);
    assert.equal(w[1].o, 140);
    assert.equal(w[1].h, 140);
    assert.equal(w[1].l, 125);
    assert.equal(w[1].c, 135);
  });

  test('dssBressert computes bounded double smoothed stochastic and detects zones', () => {
    const start = Date.UTC(2024, 0, 1);
    // Flat series -> stays at midpoint 50
    const flat = Array.from({ length: 40 }, (_, i) => ({ t: start + i * 7 * DAY, o: 50000, h: 50000, l: 50000, c: 50000 }));
    const dFlat = C.dssBressert(flat);
    assert.ok(dFlat.length > 0);
    for (const pt of dFlat) {
      assert.equal(pt.dss, 50);
      assert.equal(pt.trigger, 50);
      assert.equal(pt.zone, 'neutral');
    }

    // Downswing then sustained rally -> overbought (>= 80)
    const up = Array.from({ length: 45 }, (_, i) => {
      const c = i < 20 ? 50000 - i * 400 : 42000 + (i - 19) ** 1.35 * 900;
      return { t: start + i * 7 * DAY, o: c - 200, h: c + 300, l: c - 400, c };
    });
    const dUp = C.dssBressert(up);
    assert.ok(dUp.length > 0);
    for (const pt of dUp) assert.ok(pt.dss >= 0 && pt.dss <= 100 && Number.isFinite(pt.trigger));
    assert.ok(dUp.at(-1).dss >= 80, `expected overbought >= 80, got ${dUp.at(-1).dss}`);
    assert.equal(dUp.at(-1).zone, 'overbought');

    // Upswing then sustained selloff -> oversold (<= 20)
    const down = Array.from({ length: 45 }, (_, i) => {
      const c = i < 20 ? 40000 + i * 400 : 48000 - (i - 19) ** 1.35 * 650;
      return { t: start + i * 7 * DAY, o: c + 200, h: c + 400, l: c - 300, c: Math.max(1000, c) };
    });
    const dDown = C.dssBressert(down);
    assert.ok(dDown.at(-1).dss <= 20, `expected oversold <= 20, got ${dDown.at(-1).dss}`);
    assert.equal(dDown.at(-1).zone, 'oversold');
  });

  test('bollingerBands computes mid, upper, lower, bandwidth, and %B', () => {
    const flat = new Array(25).fill(100);
    const bFlat = C.bollingerBands(flat, 20, 2);
    assert.equal(bFlat[18].mid, null);
    assert.equal(bFlat[19].mid, 100);
    assert.equal(bFlat[19].upper, 100);
    assert.equal(bFlat[19].lower, 100);
    assert.equal(bFlat[19].pctB, 0.5);

    const rising = [...new Array(19).fill(100), 120];
    const bRise = C.bollingerBands(rising, 20, 2);
    assert.ok(bRise[19].upper > bRise[19].mid && bRise[19].mid > bRise[19].lower);
    assert.ok(bRise[19].bwPct > 0);
    assert.ok(bRise[19].pctB > 0.5);
  });

  test('detectDivergences identifies regular and hidden bullish/bearish divergences', () => {
    const start = Date.UTC(2024, 0, 1);
    const bars = Array.from({ length: 42 }, (_, i) => ({
      t: start + i * 7 * DAY,
      o: 50000, h: 51000, l: 49000, c: 50000,
    }));
    const osc = new Array(42).fill(50);

    // Pivot lows: 4 (38k, osc 20) -> 10 (35k, osc 30) [reg_bull] -> 16 (42k, osc 22) [hid_bull]
    bars[4].l = 38000; osc[4] = 20;
    bars[10].l = 35000; osc[10] = 30;
    bars[16].l = 42000; osc[16] = 22;

    // Pivot highs: 23 (62k, osc 78) -> 29 (66k, osc 68) [reg_bear] -> 35 (60k, osc 75) [hid_bear]
    bars[23].h = 62000; osc[23] = 78;
    bars[29].h = 66000; osc[29] = 68;
    bars[35].h = 60000; osc[35] = 75;

    const divs = C.detectDivergences(bars, osc);
    const types = divs.map(d => d.type);
    assert.deepEqual(types, ['reg_bull', 'hid_bull', 'reg_bear', 'hid_bear']);
    assert.equal(divs[1].label, 'Hidden Bull');
    assert.equal(divs[1].bullish, true);
    assert.equal(divs[1].hidden, true);
  });

  test('computeWeeklyTa stitches spot + perp history and aligns all weekly indicators', () => {
    const start = Date.UTC(2020, 0, 6);
    const spotRows = [];
    for (let i = 0; i < 220; i++) {
      const p = 10000 + i * 250 + Math.sin(i / 4) * 2500;
      spotRows.push({ t: start + i * 7 * DAY, p });
    }
    const perpRows = [];
    for (let i = 200; i < 220; i++) {
      const tStart = start + i * 7 * DAY;
      const c = 60000 + (i - 200) * 600 + Math.sin(i / 2) * 1800;
      perpRows.push({ tStart, t: tStart + 6 * DAY, o: c - 400, h: c + 700, l: c - 700, c, v: 95000, qv: 6.2e9 });
    }

    const ta = C.computeWeeklyTa(spotRows, perpRows);
    assert.equal(ta.hasPerp, true);
    assert.equal(ta.bars.length, 220);
    const last = ta.bars.at(-1);
    assert.ok(Number.isFinite(last.sma50) && last.sma50 > 0);
    assert.ok(Number.isFinite(last.sma200) && last.sma200 > 0);
    assert.ok(last.bbUpper > last.bbMid && last.bbMid > last.bbLower);
    assert.ok(Number.isFinite(last.rsi) && last.rsi >= 0 && last.rsi <= 100);
    assert.ok(Number.isFinite(last.dss) && last.dss >= 0 && last.dss <= 100);
    assert.ok(last.volVal > 0 && last.volMa20 > 0);
    assert.ok(Array.isArray(ta.rsiDivs));
    assert.ok(Array.isArray(ta.dssDivs));
  });

  test('audit regression fixes: intraday split dayKey, net-cash L=0 playbook, wipeout project, trailingGrowthPct, seasonality & whales', () => {
    // 1. Intraday split timestamp on the same UTC date as a post-split snapshot still scales earlier snapshots
    const d0 = Date.UTC(2024, 5, 30), spDay = Date.UTC(2024, 7, 8);
    const snaps = [{ t: d0, sh: 18e6 }, { t: spDay, sh: 180e6 }, { t: Date.UTC(2024, 8, 30), sh: 200e6 }];
    normalizeSplits(snaps, [{ t: spDay + 13.5 * 3600e3, ratio: 10 }]);
    assert.equal(snaps[0].sh, 180e6);

    // 2. cebe net-cash excess with X > 0 has amplification === 1
    const netCash = C.cebe({ btc_holdings: 100, shares_outstanding: 1e6, cash_usd: 2e6, btc_claim_static: 30 }, 50000);
    assert.equal(netCash.scp, 0);
    assert.equal(netCash.amplification, 1);

    // 3. policyPath net-cash with L = 0% never books phantom credit/interest; full BTC sale returns wipeout instead of null
    const noDebt = C.project({ holdings: 1000, shares: 1e6, netClaimsUsd: -50e6, grossClaimsUsd: 0, startPrice: 100000, btcPrice: 100000, sma0: 60000, smaH: 60000, years: 1, mnav: 1.5, claimsMode: 'policy', policy: { atSma: 0 }, newRate: 10 });
    assert.equal(noDebt.path.creditUsd, 0);
    assert.equal(noDebt.path.costUsd, 0);

    const wipe = C.project({ holdings: 100, shares: 1e6, netClaimsUsd: 10e6, grossClaimsUsd: 10e6, instruments: [{ key: 'N', usd: 10e6, rate: 0, conv: 500, matT: 0.5 }], startPrice: 50000, btcPrice: 50000, sma0: 40000, smaH: 40000, years: 1, mnav: 0.8, claimsMode: 'policy', policy: { atSma: 0 } });
    assert.ok(wipe && wipe.holdings === 0 && wipe.impliedPrice === 0 && wipe.scp === 100);

    // 4. trailingGrowthPct annualizes over actual elapsed snapshot span
    const g = C.trailingGrowthPct([{ t: Date.UTC(2025, 8, 30), sh: 100 }, { t: Date.UTC(2026, 5, 30), sh: 115 }], 'sh', Date.UTC(2026, 9, 15), 365, 90);
    const expectedG = ((115 / 100) ** (365 / 273) - 1) * 100;
    near(g, expectedG, 1e-6);

    // 5. cycleSeasonality: empty filter falls back to target phase, non-consecutive years do not carry Dec close across multi-year gap, leap year skips Feb 29 alignment
    const gapRows = [];
    for (const yr of [2016, 2020, 2024]) {
      for (let d = 0; d < 366; d++) gapRows.push({ t: Date.UTC(yr, 0, 1 + d), p: yr === 2016 ? 500 : yr === 2020 ? 10000 : 50000 });
    }
    const cs = C.cycleSeasonality(gapRows, { targetYear: 2024, filter: '' });
    assert.equal(cs.months[0].meanPct, 0);
    assert.deepEqual(cs.cohortYears, [2016, 2020]);

    // 6. computeWeeklyTa stitches Sun-ending spot week right before Mon-start perpW[0] without deleting the week
    const startMon = Date.UTC(2022, 0, 3);
    const dSpot = Array.from({ length: 21 * 7 }, (_, i) => ({ t: startMon + i * DAY, p: 40000 + i * 20 }));
    const perpStart = startMon + 11 * 7 * DAY;
    const pPerp = Array.from({ length: 10 }, (_, i) => ({ tStart: perpStart + i * 7 * DAY, t: perpStart + i * 7 * DAY + 6 * DAY, o: 42000, h: 43000, l: 41000, c: 42500, v: 5000, qv: 2e8 }));
    const ta2 = C.computeWeeklyTa(dSpot, pPerp);
    assert.equal(ta2.bars.length, 21);

    // 7. aggregateWhales excludes partial current week from pctRank baseline & does not diff whaleSupply across multi-day gaps
    const wh = [
      { t: Date.UTC(2026, 9, 19), volUsd: 2e9, mcapUsd: 100e9, whaleSupply: 8e6 },
      ...Array.from({ length: 6 }, (_, i) => ({ t: Date.UTC(2026, 9, 20 + i), volUsd: 2e9, mcapUsd: 100e9, whaleSupply: 8e6 + (i + 1) * 100 })),
      { t: Date.UTC(2026, 9, 26), volUsd: 1e8, mcapUsd: 100e9, whaleSupply: 9e6 }, // partial 1-day week
    ];
    const whW = C.aggregateWhales(wh, 'week');
    assert.equal(whW[1].partial, true);
    assert.equal(whW[0].pctRank, 50); // single non-partial week in rank pool -> 50th percentile
  });
});
