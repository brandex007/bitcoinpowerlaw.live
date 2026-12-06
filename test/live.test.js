// Live-data audit (opt-in: `npm run test:live`). Pulls/uses the real SEC EDGAR, CEBE, BTC and Yahoo data and checks
// that the assembled timelines are internally consistent and agree with CEBE Tracker and the filings.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

const LIVE = process.env.RUN_LIVE === '1';
const S = LIVE ? await import('../server.js') : null;
const C = await import('../public/calc.js');
const data = {};

describe('live data audit', { skip: !LIVE && 'set RUN_LIVE=1 (npm run test:live)' }, () => {
  before(async () => {
    await S.edgarLoop();
    const feed = await S.companies();
    const btc = (await S.btc()).rows.map(([t, p]) => ({ t, p }));
    for (const t of S.TICKERS) {
      const tr = await S.treasury(t), stock = await S.stock(t);
      data[t] = { tr, stock, feed, btc, D: C.deriveTreasury({ btc, tr, stock }), company: tr.company };
    }
  }, { timeout: 600000 });

  for (const t of ['MSTR', 'ASST', 'SWC', '3350', 'ALCPB']) {
    test(`${t}: history comes from its filings (SEC EDGAR / UK RNS / PDF disclosures) or the licensed feed`, () => assert.ok([{ SWC: 'rns', 3350: 'docs', ALCPB: 'docs' }[t] || 'edgar', 'licensed'].includes(data[t].tr.sources.history)));

    test(`${t}: Σ purchases between consecutive holdings figures equals the change in holdings`, () => {
      const { tr } = data[t];
      const buys = tr.deals.filter(d => d.btc_amount > 0 && d.btc_price > 0);
      let prevH = 0, prevT = '0000';
      for (const r of tr.history) {
        if (Math.abs(r.btc_holdings - prevH) < 1e-9) continue;
        const s = buys.filter(b => b.event_date > prevT && b.event_date <= r.snapshot_date).reduce((a, b) => a + (b.direction === 'sell' ? -1 : 1) * b.btc_amount, 0);
        assert.ok(Math.abs(s - (r.btc_holdings - prevH)) <= 1, `${prevT} → ${r.snapshot_date}: purchases ${s} vs Δholdings ${r.btc_holdings - prevH}`);
        prevH = r.btc_holdings; prevT = r.snapshot_date;
      }
    });

    test(`${t}: latest filing-built row agrees with CEBE Tracker's verified snapshot`, () => {
      const { tr, company: c } = data[t];
      const last = [...tr.history].filter(r => r.snapshot_date <= c.as_of).pop();
      assert.ok(Math.abs(last.btc_holdings - c.btc_holdings) <= 1, `holdings ${last.btc_holdings} vs ${c.btc_holdings}`);
      assert.ok(Math.abs(last.shares_outstanding / c.basic_shares - 1) < 0.005, `shares ${last.shares_outstanding} vs ${c.basic_shares}`);
      const K = C.netFiatClaims(last), Kc = C.netFiatClaims(c);
      assert.ok(Math.abs(K - Kc) / Kc < 0.05, `net claims ${K} vs ${Kc}`);
      const mine = C.cebe(last, c.btc_price).cebeSats;
      assert.ok(Math.abs(mine / c.cebe_sats - 1) < 0.02, `CEBE ${mine} vs ${c.cebe_sats}`);
    });

    test(`${t}: daily series is well-formed`, () => {
      for (const d of data[t].D.daily) {
        assert.ok(d.h > 0 && d.p > 0);
        if (d.cebe == null) continue;
        assert.ok(Number.isFinite(d.cebe) && d.cebe >= 0 && d.cebe <= d.bps + 1e-6, `CEBE ${d.cebe} > BPS ${d.bps} on ${new Date(d.t).toISOString()}`);
        assert.ok(d.scp >= 0 && d.scp <= 100);
        if (d.mnav != null) assert.ok(d.mnav > 0 && Number.isFinite(d.mnav));
      }
    });

    test(`${t}: every snapshot row is non-negative and finite`, () => {
      for (const r of data[t].tr.history) for (const k of ['btc_holdings', 'shares_outstanding', 'debt_usd', 'preferred_usd', 'cash_usd', 'strc_holdings_usd'])
        assert.ok(Number.isFinite(r[k]) && r[k] >= 0, `${r.snapshot_date} ${k}=${r[k]}`);
    });

    test(`${t}: quarterly attribution identities hold`, () => {
      for (const a of data[t].D.acc) {
        if (!a.att) continue;
        assert.ok(Math.abs((1 + a.att.compression) * (1 + a.att.engine) - (1 + a.att.cebeTotal)) < 1e-9);
        if (a.att.stock != null) assert.ok(Math.abs((1 + a.att.btc) * (1 + a.att.compression) * (1 + a.att.engine) * (1 + a.att.rerate) - (1 + a.att.stock)) < 1e-9);
      }
    });
  }

  test('MSTR: average cost equals the latest 8-K aggregate (and the 1 Nov 2026 one: $64.08B / 849,327 BTC)', () => {
    const all = data.MSTR.tr.costBasis, cb = all.at(-1);
    assert.ok(all.some(x => x.date === '2026-11-01' && x.btc === 849327 && x.cost === 64.08e9));
    assert.ok(cb.btc >= 849327 && cb.date >= '2026-11-01');
    assert.ok(Math.abs(data.MSTR.D.avg.at(-1).avg - cb.cost / cb.btc) < 1e-6);
  });
  test('MSTR: quarter-end figures match the 10-Q/10-K', () => {
    const at = d => data.MSTR.tr.history.filter(r => r.snapshot_date <= d).pop();
    assert.equal(at('2025-09-30').preferred_usd > 6.5e9, true, 'Q3-2025 balance sheet preferred $6.726B');
    assert.ok(Math.abs(at('2026-09-30').debt_usd / 1e6 - 6754) < 2, 'Q3-2026 debt principal per instrument ≈ $6,754M (CEBE 6,753.7M)');
  });
  test('ASST: filing facts (10-K FY2025, 10-Q Q1 2026)', () => {
    const r = Object.fromEntries(data.ASST.tr.history.map(x => [x.snapshot_date, x]));
    assert.equal(r['2025-12-31'].btc_holdings, 7627); assert.equal(r['2025-12-31'].shares_outstanding, 44713285);
    assert.equal(r['2026-03-31'].btc_holdings, 13628); assert.equal(r['2026-03-31'].shares_outstanding, 69158785);
    assert.equal(r['2026-03-31'].preferred_usd, 437319400);
    const first = data.ASST.tr.history[0];
    assert.ok(first.snapshot_date <= '2025-09-22', `treasury history starts at the Sep 2025 merger/PIPE, not ${first.snapshot_date}`);
    assert.equal(r['2025-09-30'].shares_outstanding, Math.round(666853070 / 20), 'Q3-2025 10-Q: 448,817,597 A + 218,035,473 B (pre-split)');
    assert.equal(r['2025-11-09'].btc_holdings, 7525, '8-K 2025-11-11: ~7,525 BTC');
  });
  test('SWC: RNS totals — first disclosure 2.30 ₿, Smarter Convert repaid by selling 177.89 ₿, 2,850 ₿ on 23 Oct 2026', () => {
    const h = data.SWC.tr.history, at = d => h.filter(r => r.snapshot_date <= d).pop();
    assert.equal(h[0].btc_holdings, 2.3);
    assert.equal(at('2026-06-30').btc_claim_static, 177.8909127);
    assert.equal(at('2026-07-23').btc_claim_static, 0);
    assert.ok(Math.abs(at('2026-07-23').btc_holdings - 2700) < 0.5);
    assert.ok(Math.abs(at('2026-10-23').btc_holdings - 2850) < 0.5);
    assert.equal(at('2026-10-12').shares_outstanding, 378240705);
  });
  test('ALCPB: acquisitions table, split-adjusted shares and the OCA ledger meet the Sep 2026 release', () => {
    const h = data.ALCPB.tr.history, at = d => h.filter(r => r.snapshot_date <= d).pop();
    assert.equal(h[0].snapshot_date, '2024-11-05'); assert.equal(h[0].btc_holdings, 15);
    assert.equal(at('2026-09-28').btc_holdings, 3538); assert.equal(at('2026-09-28').shares_outstanding, 38467809);
    assert.equal(at('2026-09-28').btc_claim_static, 779.95);
  });
  test('3350 (Metaplanet): purchases from Apr 2024, 44,000 ₿ at Q3 2026, every EVO bridge bond redeemed', () => {
    const h = data['3350'].tr.history, at = d => h.filter(r => r.snapshot_date <= d).pop();
    assert.ok(h[0].snapshot_date <= '2024-07-01');
    assert.equal(Math.round(at('2026-10-05').btc_holdings), 44000);
    assert.ok(data['3350'].tr.instrumentsTimeline.filter(i => /^BOND-/.test(i.key)).every(i => i.points.at(-1).v === 0));
  });
});
