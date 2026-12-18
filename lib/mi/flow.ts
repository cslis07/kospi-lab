/**
 * 체결 흐름(CVD) 계산 — 순수 함수(테스트: tests/miFlow.test.ts).
 *
 * PRD §5.1: signed quote delta = Σ side_i × size_i × price_i (side: 시장가 매수 주도 +1, 매도 주도 −1).
 *  - 현물·선물 CVD 는 따로 누적한다(여기선 상품 하나씩).
 *  - 정규화 imbalance = delta / total quote volume (total 0 이면 null).
 *  - 누락 구간은 0 으로 채우지 않는다: '빠짐없이 받은 구간(Covered)' 밖의 버킷은 만들지 않고(= missing),
 *    일부만 받은 버킷은 partial. 거래량 0 은 '받은 구간 안에 체결이 없음'이 확인된 때만 0.
 * 스모크(2026-12-18): Bitget 체결 수량 합계 = 1분봉 거래량(6/6) — docs/crypto-lab/SMOKE_TEST.md.
 */
import { MI_SCHEMA_VERSION, cmpId, type Covered, type DataStatus, type FlowBucket, type Trade } from './contracts';

export interface DeltaSum {
  buyQuote: number; sellQuote: number; deltaQuote: number; totalQuote: number;
  buyBase: number; sellBase: number; count: number;
}

export function sumDelta(trades: Trade[]): DeltaSum {
  let buyQuote = 0, sellQuote = 0, buyBase = 0, sellBase = 0;
  for (const t of trades) {
    const q = t.size * t.price;
    if (t.side === 'buy') { buyQuote += q; buyBase += t.size; } else { sellQuote += q; sellBase += t.size; }
  }
  return { buyQuote, sellQuote, deltaQuote: buyQuote - sellQuote, totalQuote: buyQuote + sellQuote, buyBase, sellBase, count: trades.length };
}

/** delta / total. total 이 0 이거나 값이 없으면 null */
export function imbalance(delta: number | null, total: number | null): number | null {
  if (delta == null || total == null || !(total > 0)) return null;
  return delta / total;
}

/** tradeId 중복 제거 + 시간순(같은 시각이면 ID 순) 정렬. 잘못된 숫자는 버린다 */
export function dedupeTrades(trades: Trade[]): Trade[] {
  const seen = new Set<string>();
  const out: Trade[] = [];
  for (const t of trades) {
    if (seen.has(t.tradeId)) continue;
    if (!(t.size > 0) || !(t.price > 0) || !Number.isFinite(t.ts)) continue;
    seen.add(t.tradeId);
    out.push(t);
  }
  return out.sort((a, b) => a.ts - b.ts || cmpId(a.tradeId, b.tradeId));
}

/** 겹치는 덮개 구간을 합친다 */
export function mergeCovered(cov: Covered[]): Covered[] {
  const s = cov.filter((c) => c.to > c.from).sort((a, b) => a.from - b.from);
  const out: Covered[] = [];
  for (const c of s) {
    const last = out[out.length - 1];
    if (last && c.from <= last.to) last.to = Math.max(last.to, c.to);
    else out.push({ ...c });
  }
  return out;
}

/** [from,to) 중 덮인 길이 비율과 덮이지 않은 빈틈 수(cov 는 mergeCovered 결과 — 정렬·비중첩) */
function coverageOf(from: number, to: number, cov: Covered[]): { ratio: number; holes: number } {
  let covered = 0, holes = 0, cursor = from;
  for (const c of cov) {
    const a = Math.max(from, c.from), b = Math.min(to, c.to);
    if (b <= a) continue;
    if (a > cursor) holes++;
    covered += b - a;
    cursor = b;
  }
  if (cursor < to) holes++;
  return { ratio: Math.min(1, covered / (to - from)), holes };
}

export interface BucketizeOpts { instrumentId: string; intervalSec: number; sourcePath: string }

/**
 * 체결을 고정 길이 버킷으로 집계. 덮개 구간과 겹치는 버킷만 만든다.
 * - 완전히 덮임 → ok(체결 0 이면 진짜 0)
 * - 일부만 덮임 → partial(합계는 받은 체결만, gapCount = 덮이지 않은 조각 수)
 * - 전혀 안 덮임 → 버킷 없음(저장·화면에서 missing)
 */
export function bucketize(trades: Trade[], covered: Covered[], o: BucketizeOpts): FlowBucket[] {
  const ms = o.intervalSec * 1000;
  const cov = mergeCovered(covered);
  if (!cov.length) return [];
  const start = Math.floor(cov[0].from / ms) * ms;
  const end = cov[cov.length - 1].to;
  const clean = dedupeTrades(trades);
  const out: FlowBucket[] = [];
  let i = 0;
  for (let b = start; b < end; b += ms) {
    const { ratio, holes } = coverageOf(b, b + ms, cov);
    // 이 버킷의 체결(덮개 밖 체결은 연속성을 보장할 수 없어 제외)
    const inB: Trade[] = [];
    while (i < clean.length && clean[i].ts < b) i++;
    let j = i;
    while (j < clean.length && clean[j].ts < b + ms) {
      const t = clean[j];
      if (cov.some((c) => t.ts >= c.from && t.ts < c.to)) inB.push(t);
      j++;
    }
    if (ratio <= 0) continue;
    const s = sumDelta(inB);
    const full = ratio >= 1;
    const status: DataStatus = full ? 'ok' : 'partial';
    const gaps = full ? 0 : holes;
    out.push({
      instrumentId: o.instrumentId, intervalSec: o.intervalSec, bucketTs: b,
      buyQuote: s.buyQuote, sellQuote: s.sellQuote, deltaQuote: s.deltaQuote, totalQuote: s.totalQuote,
      buyBase: s.buyBase, sellBase: s.sellBase, tradeCount: s.count,
      firstTradeId: inB[0]?.tradeId ?? null, lastTradeId: inB[inB.length - 1]?.tradeId ?? null,
      coverage: ratio, gapCount: gaps, status,
      ...(full ? {} : { nullReason: `covered ${(ratio * 100).toFixed(0)}% of bucket` }),
      sourcePath: o.sourcePath, schemaVersion: MI_SCHEMA_VERSION,
    });
  }
  return out;
}

export interface WindowSum {
  deltaQuote: number | null; totalQuote: number | null; imbalance: number | null;
  /** 창 안 버킷 시간 중 받은 비율 */
  coverage: number; status: DataStatus; buckets: number;
}

/**
 * 롤링 창 [end−windowMs, end) 합계. 버킷이 하나도 없으면 null(missing), 빠진 버킷·partial 이 있으면 partial.
 * 합계는 받은 값만 더한다 — 그래서 partial 일 때 값은 '최소한 이만큼'이지 전체가 아니다(화면에 경고).
 */
export function windowSum(buckets: FlowBucket[], end: number, windowMs: number): WindowSum {
  const from = end - windowMs;
  const inW = buckets.filter((b) => b.bucketTs >= from && b.bucketTs + b.intervalSec * 1000 <= end);
  if (!inW.length) return { deltaQuote: null, totalQuote: null, imbalance: null, coverage: 0, status: 'missing', buckets: 0 };
  const ms = inW[0].intervalSec * 1000;
  const expected = Math.round(windowMs / ms);
  const covered = inW.reduce((a, b) => a + b.coverage, 0);
  const delta = inW.reduce((a, b) => a + (b.deltaQuote ?? 0), 0);
  const total = inW.reduce((a, b) => a + (b.totalQuote ?? 0), 0);
  const coverage = Math.min(1, covered / expected);
  return { deltaQuote: delta, totalQuote: total, imbalance: imbalance(delta, total), coverage, status: coverage >= 1 ? 'ok' : 'partial', buckets: inW.length };
}

export interface CvdPoint { ts: number; cvd: number; status: DataStatus }

/**
 * 세션(기본 00:00 UTC) 누적 CVD. 빈 버킷(누락)을 만나면 그 뒤 점은 전부 partial — 누적값이 이어지지 않으므로.
 */
export function cvdSeries(buckets: FlowBucket[], sessionStart: number): CvdPoint[] {
  const bs = buckets.filter((b) => b.bucketTs >= sessionStart).sort((a, b) => a.bucketTs - b.bucketTs);
  const out: CvdPoint[] = [];
  let cvd = 0, broken = false, expect = sessionStart;
  for (const b of bs) {
    const ms = b.intervalSec * 1000;
    if (b.bucketTs !== expect || b.status !== 'ok') broken = true;
    cvd += b.deltaQuote ?? 0;
    out.push({ ts: b.bucketTs + ms, cvd, status: broken ? 'partial' : 'ok' });
    expect = b.bucketTs + ms;
  }
  return out;
}

/** UTC 자정(세션 시작) */
export function utcDayStart(ts: number): number {
  return Math.floor(ts / 86_400_000) * 86_400_000;
}
