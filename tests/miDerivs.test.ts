/**
 * CRYPTO LAB 파생·호가(lib/mi/derivs) — PRD §14 OI 픽스처·notional 오인·펀딩 환산·호가 band·상대강도.
 * 실행: npm test
 */
import assert from 'node:assert/strict';
import { oiChangePct, notionalSplit, fundingPer8hPct, bandImbalance, relativeStrength } from '../lib/mi/derivs';

let passed = 0;
function ok(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}`); throw e; }
}
const near = (a: number | null | undefined, b: number, eps = 1e-9) => assert.ok(a != null && Math.abs(a - b) < eps, `${a} ≈ ${b}`);

ok('PRD §14 — OI 100→110 base ETH = +10%', () => {
  near(oiChangePct(100, 110), 10);
  assert.equal(oiChangePct(0, 110), null); assert.equal(oiChangePct(null, 110), null); assert.equal(oiChangePct(100, null), null);
});

ok('PRD §14 — notional 상승이 base OI 증가가 아님(가격만 10% 올라도 notional +10%, base 0%)', () => {
  const s = notionalSplit(100, 100, 1000, 1100)!;
  near(s.notionalPct, 10); near(s.basePct, 0); near(s.pricePct, 10);
  assert.equal(notionalSplit(0, 1, 1, 1), null);
});

ok('펀딩 8시간 환산 — 8h 0.01% = 0.01%, 1h 0.00125% = 0.01%, 4h 0.01% = 0.02%', () => {
  near(fundingPer8hPct(0.0001, 8), 0.01); near(fundingPer8hPct(0.0000125, 1), 0.01); near(fundingPer8hPct(0.0001, 4), 0.02);
  assert.equal(fundingPer8hPct(0.0001, 0), null); assert.equal(fundingPer8hPct(null, 8), null);
});

ok('호가 ±1% — band 안 금액만, imbalance 부호, 깊이가 band 끝까지 닿으면 ok', () => {
  const bids: [number, number][] = [[99.9, 10], [99.5, 10], [98.5, 100]];
  const asks: [number, number][] = [[100.1, 5], [100.5, 5], [101.5, 100]];
  const r = bandImbalance(bids, asks, 1); // mid 100, 99~101
  near(r.bidNotional, 99.9 * 10 + 99.5 * 10); near(r.askNotional, 100.1 * 5 + 100.5 * 5);
  assert.ok(r.imbalance! > 0); assert.equal(r.status, 'ok'); assert.equal(r.bestBid, 99.9); assert.equal(r.bestAsk, 100.1);
});

ok('호가 — 스냅샷 깊이가 band 끝에 못 미치면 partial, 한쪽 비면 missing, 교차 호가는 missing', () => {
  const r = bandImbalance([[99.9, 1]], [[100.1, 1]], 1);
  assert.equal(r.status, 'partial'); assert.ok(r.nullReason);
  assert.equal(bandImbalance([], [[100, 1]], 1).status, 'missing');
  assert.equal(bandImbalance([[101, 1]], [[100, 1]], 1).status, 'missing');
});

ok('ETH/BTC 상대강도 — 시각 차 60초 넘으면 null', () => {
  near(relativeStrength(2000, 0, 50000, 30_000), 0.04);
  assert.equal(relativeStrength(2000, 0, 50000, 120_000), null);
  assert.equal(relativeStrength(null, 0, 50000, 0), null);
});

console.log(`miDerivs: ${passed}건 통과`);
