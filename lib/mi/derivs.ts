/**
 * CRYPTO LAB 파생·호가 지표 — 순수 함수(테스트: tests/miDerivs.test.ts).
 *
 *  - OI 변화율(PRD §5.1) = (OI_now − OI_prev)/OI_prev × 100, **코인 수량(base) 기준**. notional(달러) 증가는
 *    가격만 올라도 생기므로 'OI 증가'로 읽지 않는다. OI 는 롱·숏을 함께 담아 단독으로 방향을 판정하지 않는다.
 *  - 펀딩: 정산 1회당 비율을 정산 간격으로 8시간 기준 환산(거래소 간 비교용). '현재(예정)'와 '확정'은 따로 저장.
 *  - 호가 imbalance = (bid_notional − ask_notional)/(합), 중간가 ±band% 안. 받은 호가 깊이가 band 끝에 못 미치면 partial.
 * 기존 lib/derivsMulti(거래소별 비교 화면)는 그대로 두고, 저장·판정용 계산만 여기서 한다.
 */
import type { DataStatus } from './contracts';

/** OI 변화율(%) — base 기준. 이전 값이 없거나 0 이하면 null */
export function oiChangePct(prev: number | null | undefined, now: number | null | undefined): number | null {
  if (prev == null || now == null || !(prev > 0) || !Number.isFinite(now)) return null;
  return ((now - prev) / prev) * 100;
}

/** notional 변화를 가격 효과와 수량 효과로 나눈다(로그 분해 근사 없이 단순 비교용) */
export function notionalSplit(prevBase: number, nowBase: number, prevPx: number, nowPx: number): { notionalPct: number; basePct: number; pricePct: number } | null {
  if (!(prevBase > 0) || !(prevPx > 0) || !(nowPx > 0) || !Number.isFinite(nowBase)) return null;
  const pn = prevBase * prevPx, nn = nowBase * nowPx;
  return { notionalPct: ((nn - pn) / pn) * 100, basePct: ((nowBase - prevBase) / prevBase) * 100, pricePct: ((nowPx - prevPx) / prevPx) * 100 };
}

/** 정산 1회당 펀딩비(소수) → 8시간 기준 %. 간격이 없거나 0이면 null */
export function fundingPer8hPct(rate: number | null | undefined, intervalHours: number | null | undefined): number | null {
  if (rate == null || intervalHours == null || !Number.isFinite(rate) || !(intervalHours > 0)) return null;
  return rate * (8 / intervalHours) * 100;
}

export type BookLevel = [price: number, size: number];

export interface BandResult {
  bandPct: number; bidNotional: number | null; askNotional: number | null; imbalance: number | null;
  bestBid: number | null; bestAsk: number | null; depthLevels: number; status: DataStatus; nullReason?: string;
}

/**
 * 중간가 ±bandPct% 안 호가 금액 합과 imbalance.
 * 받은 호가가 band 끝까지 닿지 않으면(스냅샷 깊이 부족) 값은 내되 partial — '이 범위 전체'가 아니라서.
 */
export function bandImbalance(bids: BookLevel[], asks: BookLevel[], bandPct: number): BandResult {
  const b = bids.filter(([p, s]) => p > 0 && s > 0).sort((x, y) => y[0] - x[0]);
  const a = asks.filter(([p, s]) => p > 0 && s > 0).sort((x, y) => x[0] - y[0]);
  const depthLevels = Math.min(b.length, a.length);
  if (!b.length || !a.length) return { bandPct, bidNotional: null, askNotional: null, imbalance: null, bestBid: b[0]?.[0] ?? null, bestAsk: a[0]?.[0] ?? null, depthLevels, status: 'missing', nullReason: 'empty book side' };
  const bestBid = b[0][0], bestAsk = a[0][0];
  if (bestBid >= bestAsk) return { bandPct, bidNotional: null, askNotional: null, imbalance: null, bestBid, bestAsk, depthLevels, status: 'missing', nullReason: 'crossed book' };
  const mid = (bestBid + bestAsk) / 2;
  const lo = mid * (1 - bandPct / 100), hi = mid * (1 + bandPct / 100);
  let bidN = 0, askN = 0;
  for (const [p, s] of b) if (p >= lo) bidN += p * s;
  for (const [p, s] of a) if (p <= hi) askN += p * s;
  const reached = b[b.length - 1][0] <= lo && a[a.length - 1][0] >= hi;
  const total = bidN + askN;
  return {
    bandPct, bidNotional: bidN, askNotional: askN, imbalance: total > 0 ? (bidN - askN) / total : null,
    bestBid, bestAsk, depthLevels, status: reached ? 'ok' : 'partial',
    ...(reached ? {} : { nullReason: `snapshot depth does not reach ±${bandPct}%` }),
  };
}

/** ETH/BTC 상대강도 — 같은 시각 두 가격으로 계산(시각 차가 maxSkewMs 넘으면 null) */
export function relativeStrength(ethUsdt: number | null, ethTs: number | null, btcUsdt: number | null, btcTs: number | null, maxSkewMs = 60_000): number | null {
  if (ethUsdt == null || btcUsdt == null || ethTs == null || btcTs == null) return null;
  if (!(ethUsdt > 0) || !(btcUsdt > 0) || Math.abs(ethTs - btcTs) > maxSkewMs) return null;
  return ethUsdt / btcUsdt;
}
