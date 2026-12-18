/**
 * CRYPTO LAB 체결 흐름(lib/mi/flow) — PRD §14 픽스처·버킷 덮개·중복·누락·롤링 창·세션 CVD.
 * 실행: npm test
 */
import assert from 'node:assert/strict';
import { sumDelta, imbalance, dedupeTrades, bucketize, windowSum, cvdSeries, mergeCovered, utcDayStart } from '../lib/mi/flow';
import { cmpId, instrumentId, sourced, type Trade } from '../lib/mi/contracts';

let passed = 0;
function ok(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}`); throw e; }
}
const near = (a: number | null | undefined, b: number, eps = 1e-9) => assert.ok(a != null && Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const T0 = Date.UTC(2026, 11, 18, 0, 0, 0);
const M = 60_000;
const tr = (id: string, ts: number, side: 'buy' | 'sell', size: number, price = 1000): Trade => ({ tradeId: id, ts, side, size, price });
const OPT = { instrumentId: 'bitget:perp:ETHUSDT', intervalSec: 300, sourcePath: '/api/v2/mix/market/fills-history' };

ok('PRD §14 — 매수 2 ETH×1000, 매도 1 ETH×1000 → delta +1000 · 총 3000 · 정규화 +1/3', () => {
  const s = sumDelta([tr('1', T0, 'buy', 2), tr('2', T0 + 1, 'sell', 1)]);
  near(s.deltaQuote, 1000); near(s.totalQuote, 3000); near(imbalance(s.deltaQuote, s.totalQuote), 1 / 3);
  near(s.buyBase, 2); near(s.sellBase, 1); assert.equal(s.count, 2);
});

ok('단위 — quote 는 체결별 가격을 곱한다(평균가 아님)', () => {
  const s = sumDelta([tr('1', T0, 'buy', 1, 1000), tr('2', T0, 'buy', 1, 2000)]);
  near(s.buyQuote, 3000); near(s.buyBase, 2);
});

ok('imbalance — 거래량 0·null 이면 null(0 으로 만들지 않음)', () => {
  assert.equal(imbalance(0, 0), null); assert.equal(imbalance(null, 10), null); assert.equal(imbalance(5, null), null);
});

ok('중복 이벤트 — 같은 tradeId 는 한 번만, 시간순 정렬, 0·음수 수량 제외', () => {
  const d = dedupeTrades([tr('3', T0 + 2, 'buy', 1), tr('1', T0, 'sell', 1), tr('3', T0 + 2, 'buy', 1), tr('2', T0 + 1, 'buy', 0)]);
  assert.deepEqual(d.map((t) => t.tradeId), ['1', '3']);
});

ok('19자리 tradeId 비교는 문자열로(정밀도 손실 없음)', () => {
  assert.ok(cmpId('1517625142667886606', '1517625142667886604') > 0);
  assert.ok(cmpId('999', '1000') < 0);
  assert.equal(cmpId('42', '42'), 0);
});

ok('버킷 — 완전히 받은 5분 구간은 ok, 체결 없는 구간은 진짜 0(ok)', () => {
  const trades = [tr('1', T0 + 1 * M, 'buy', 2), tr('2', T0 + 2 * M, 'sell', 1)];
  const bs = bucketize(trades, [{ from: T0, to: T0 + 10 * M }], OPT);
  assert.equal(bs.length, 2);
  assert.equal(bs[0].status, 'ok'); near(bs[0].deltaQuote, 1000); assert.equal(bs[0].tradeCount, 2);
  assert.equal(bs[0].firstTradeId, '1'); assert.equal(bs[0].lastTradeId, '2');
  assert.equal(bs[1].status, 'ok'); near(bs[1].totalQuote, 0); assert.equal(bs[1].tradeCount, 0); assert.equal(bs[1].firstTradeId, null);
});

ok('버킷 — 덮개 밖 구간은 버킷을 만들지 않음(missing), 일부만 받으면 partial + 빈틈 수', () => {
  const trades = [tr('1', T0 + 1 * M, 'buy', 1), tr('2', T0 + 7 * M, 'buy', 1), tr('3', T0 + 16 * M, 'buy', 1)];
  // 0~3분, 6~10분 받음 / 10~15분 못 받음 / 15~20분 받음
  const bs = bucketize(trades, [{ from: T0, to: T0 + 3 * M }, { from: T0 + 6 * M, to: T0 + 10 * M }, { from: T0 + 15 * M, to: T0 + 20 * M }], OPT);
  assert.deepEqual(bs.map((b) => (b.bucketTs - T0) / M), [0, 5, 15]);
  assert.equal(bs[0].status, 'partial'); near(bs[0].coverage, 3 / 5); assert.equal(bs[0].gapCount, 1);
  assert.equal(bs[1].status, 'partial'); near(bs[1].coverage, 4 / 5); assert.equal(bs[1].gapCount, 1);
  assert.equal(bs[2].status, 'ok'); assert.equal(bs[2].gapCount, 0);
});

ok('버킷 — 덮개 밖 체결은 합계에서 제외(연속성 보장 못 함)', () => {
  const trades = [tr('1', T0 + 1 * M, 'buy', 1), tr('2', T0 + 4 * M, 'buy', 5)];
  const bs = bucketize(trades, [{ from: T0, to: T0 + 2 * M }], OPT);
  assert.equal(bs.length, 1); near(bs[0].buyBase, 1); assert.equal(bs[0].status, 'partial');
});

ok('버킷 — 겹치는 덮개는 합쳐서 계산', () => {
  assert.deepEqual(mergeCovered([{ from: 5, to: 10 }, { from: 0, to: 6 }, { from: 12, to: 14 }]), [{ from: 0, to: 10 }, { from: 12, to: 14 }]);
  const bs = bucketize([], [{ from: T0, to: T0 + 3 * M }, { from: T0 + 2 * M, to: T0 + 5 * M }], OPT);
  assert.equal(bs[0].status, 'ok');
});

ok('롤링 창 — 버킷 다 있으면 ok, 하나 빠지면 partial(받은 값만 합), 없으면 missing·null', () => {
  const trades = [tr('1', T0 + 1 * M, 'buy', 1), tr('2', T0 + 6 * M, 'sell', 3), tr('3', T0 + 11 * M, 'buy', 1)];
  const all = bucketize(trades, [{ from: T0, to: T0 + 15 * M }], OPT);
  const w = windowSum(all, T0 + 15 * M, 15 * M);
  assert.equal(w.status, 'ok'); near(w.deltaQuote, -1000); near(w.totalQuote, 5000); near(w.imbalance, -0.2); assert.equal(w.buckets, 3);
  const holed = all.filter((b) => b.bucketTs !== T0 + 5 * M);
  const w2 = windowSum(holed, T0 + 15 * M, 15 * M);
  assert.equal(w2.status, 'partial'); near(w2.coverage, 2 / 3); near(w2.deltaQuote, 2000);
  const w3 = windowSum(all, T0 + 60 * M, 15 * M);
  assert.equal(w3.status, 'missing'); assert.equal(w3.deltaQuote, null);
});

ok('세션 CVD — 누적, 빈 버킷 이후는 partial', () => {
  const trades = [tr('1', T0 + 1 * M, 'buy', 1), tr('2', T0 + 6 * M, 'buy', 2), tr('3', T0 + 16 * M, 'sell', 1)];
  const bs = bucketize(trades, [{ from: T0, to: T0 + 10 * M }, { from: T0 + 15 * M, to: T0 + 20 * M }], OPT);
  const s = cvdSeries(bs, T0);
  assert.deepEqual(s.map((p) => p.cvd), [1000, 3000, 2000]);
  assert.deepEqual(s.map((p) => p.status), ['ok', 'ok', 'partial']);
  const s2 = cvdSeries(bs.slice(1), T0); // 세션 첫 버킷 없음 → 처음부터 partial
  assert.equal(s2[0].status, 'partial');
  assert.equal(utcDayStart(T0 + 5 * 3600_000), T0);
});

ok('계약 — 상품 ID·값 없음은 missing+사유(0 대체 금지)', () => {
  assert.equal(instrumentId('bitget', 'perp', 'ethusdt'), 'bitget:perp:ETHUSDT');
  const v = sourced<number>(null, 'quote_usdt', T0, { venue: 'bitget', path: '/x' });
  assert.equal(v.status, 'missing'); assert.equal(v.value, null); assert.ok(v.nullReason);
  const ok2 = sourced(0, 'quote_usdt', T0, { venue: 'bitget', path: '/x' });
  assert.equal(ok2.status, 'ok'); assert.equal(ok2.value, 0);
});

console.log(`miFlow: ${passed}건 통과`);
