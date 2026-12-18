/**
 * 1회 수집 실행(GitHub Actions 15분 주기 · 로컬 실측 공용). 테스트: tests/miCollect.test.ts(가짜 fetch + MemorySink).
 *
 * 순서(상품마다 독립 — 하나가 실패해도 나머지는 계속):
 *  1) 샘플 먼저(실행 시점 값 — 복구 불가): 호가 band(선물·현물), 선물 OI(notional = 같은 실행 선물 중간가)·현재/확정 펀딩.
 *  2) 체결: 커서 = 저장된 마지막 흐름 버킷 끝(없으면 firstLookback 전부터). 백필 한계(선물 약 7일) 밖은 gap(missing) —
 *     0 으로 채우지 않는다. 닫힌 버킷 끝(now − settle 내림)까지 15분 창으로 받아 5분 버킷 upsert. 예산은 상품별 균등 몫.
 *  5) 소스 상태(kl_mi_source_health)와 실행 기록(kl_mi_collect_runs).
 * 자동매매·주문 코드 없음 — 읽기 전용 공개 엔드포인트만.
 */
import { instrumentId, MI_SCHEMA_VERSION, type FlowBucket, type FundingSample, type OiSample, type OrderbookMetric } from './contracts';
import { bucketize } from './flow';
import { bandImbalance } from './derivs';
import { fetchFillsRange, fetchOpenInterest, fetchCurrentFunding, fetchSettledFunding, fetchDepth, fillsPath, type BitgetCtx } from './adapters/bitget';
import type { HealthRow, InstrumentRow, Sink } from './sink';

type Mkt = 'spot' | 'perp';
export interface DepthStep { precision?: string; bands: number[] }

export function depthPlanFor(cfg: CollectConfig, symbol: string, market: Mkt): DepthStep[] {
  return cfg.depthPlan[symbol]?.[market] ?? cfg.depthPlan['*']?.[market] ?? [];
}

export interface CollectConfig {
  symbols: string[];
  markets: Mkt[];
  intervalSec: number;
  /** 첫 실행(커서 없음) 때 거슬러 받을 길이 */
  firstLookbackMs: number;
  /** 체결 백필 한계(이보다 오래된 구간은 받지 않고 missing) */
  maxBackfillMs: number;
  /** 아직 체결이 들어올 수 있는 최근 구간 — 이만큼 지난 버킷만 닫힌 것으로 본다 */
  settleMs: number;
  bands: number[];
  /** 호가 정밀도 계획 — 심볼별(없으면 '*'). 정밀도마다 받는 band 목록 */
  depthPlan: Record<string, Partial<Record<Mkt, DepthStep[]>>>;
  runner: string;
}

export const DEFAULT_CONFIG: CollectConfig = {
  symbols: ['ETHUSDT', 'BTCUSDT'],
  markets: ['perp', 'spot'],
  intervalSec: 300,
  firstLookbackMs: 60 * 60_000,
  maxBackfillMs: 6.5 * 86_400_000,
  settleMs: 10_000,
  bands: [0.25, 0.5, 1],
  // 2026-12-18 실측 도달 범위: ETH 선물 scale1 ±0.7%·scale2 ±7% / BTC 선물 scale1 ±0.22%·scale2 ±2.2%
  // 현물 공개 호가는 어느 정밀도든 ±0.14~0.5% 정도만 → 넓은 band 는 partial 로 남는 게 정상
  depthPlan: {
    ETHUSDT: { perp: [{ precision: 'scale1', bands: [0.25, 0.5] }, { precision: 'scale2', bands: [1] }] },
    BTCUSDT: { perp: [{ precision: 'scale2', bands: [0.25, 0.5, 1] }] },
    '*': { perp: [{ precision: 'scale2', bands: [0.25, 0.5, 1] }], spot: [{ precision: 'step0', bands: [0.25, 0.5, 1] }] },
  },
  runner: 'local',
};

export function instrumentRows(cfg: CollectConfig): InstrumentRow[] {
  const out: InstrumentRow[] = [];
  for (const s of cfg.symbols) for (const m of cfg.markets) {
    out.push({ id: instrumentId('bitget', m, s), venue: 'bitget', market: m, symbol: s, base: s.replace(/USDT$/, ''), quote: 'USDT', multiplier: 1, settlement: m === 'perp' ? 'linear' : null });
  }
  return out;
}

export interface FlowRunSummary {
  instrumentId: string; from: number | null; to: number; buckets: number; ok: number; partial: number;
  trades: number; requests: number; stoppedBy: string; backfillGapMs: number; nextCursor: number | null; error?: string;
}
export interface CollectSummary { startedAt: number; finishedAt: number; flow: FlowRunSummary[]; samples: Record<string, string>; ok: boolean; budgetLeft: number }

export async function runCollect(sink: Sink, ctx: BitgetCtx, cfg: CollectConfig, now: number): Promise<CollectSummary> {
  const startedAt = now;
  const ms = cfg.intervalSec * 1000;
  const to = Math.floor((now - cfg.settleMs) / ms) * ms;
  const floor = Math.ceil((now - cfg.maxBackfillMs) / ms) * ms;
  const flow: FlowRunSummary[] = [];
  const samples: Record<string, string> = {};
  const health: HealthRow[] = [];
  const midPx = new Map<string, number>();
  let ok = true;

  await sink.ensureInstruments(instrumentRows(cfg));

  // 1) 샘플 먼저 — 실행 시점 값이라 나중에 복구할 수 없다(체결은 다음 실행이 백필 가능). 예산을 체결보다 먼저 쓴다.
  const sample = async (key: string, feed: string, fn: () => Promise<void>) => {
    try { await fn(); samples[key] = 'ok'; health.push({ provider: 'bitget', feed, lastEventAt: now, lastSuccessAt: now, state: 'ok', gapCount: 0, errorCode: null }); }
    catch (e) { ok = false; samples[key] = `error: ${(e as Error).message.slice(0, 160)}`; health.push({ provider: 'bitget', feed, lastEventAt: null, lastSuccessAt: null, state: 'down', gapCount: 1, errorCode: (e as Error).message.slice(0, 120) }); }
  };

  for (const symbol of cfg.symbols) {
    for (const market of cfg.markets) {
      const id = instrumentId('bitget', market, symbol);
      for (const plan of depthPlanFor(cfg, symbol, market)) {
        await sample(`book:${market}:${symbol}:${plan.precision ?? 'raw'}`, `book:${market}:${symbol}`, async () => {
          const d = await fetchDepth(ctx, market, symbol, plan.precision);
          if (market === 'perp' && d.bids[0] && d.asks[0]) midPx.set(id, (Math.max(...d.bids.map((x) => x[0])) + Math.min(...d.asks.map((x) => x[0]))) / 2);
          const rows: OrderbookMetric[] = plan.bands.map((band) => {
            const r = bandImbalance(d.bids, d.asks, band);
            return { instrumentId: id, eventTs: d.ts, bandPct: band, bidNotional: r.bidNotional, askNotional: r.askNotional, imbalance: r.imbalance, bestBid: r.bestBid, bestAsk: r.bestAsk, depthLevels: r.depthLevels, status: r.status, ...(r.nullReason ? { nullReason: r.nullReason } : {}), sourcePath: d.path };
          });
          await sink.upsertOrderbook(rows);
        });
      }
    }
    if (cfg.markets.includes('perp')) {
      const id = instrumentId('bitget', 'perp', symbol);
      await sample(`oi:${symbol}`, `oi:perp:${symbol}`, async () => {
        const o = await fetchOpenInterest(ctx, symbol);
        const px = midPx.get(id) ?? null; // 같은 실행의 선물 호가 중간가
        const row: OiSample = {
          instrumentId: id, eventTs: o.ts, oiBase: o.oiBase,
          notionalQuote: o.oiBase != null && px != null ? o.oiBase * px : null,
          status: o.oiBase == null ? 'missing' : 'ok', ...(o.oiBase == null ? { nullReason: 'symbol not in openInterestList' } : px == null ? { nullReason: 'notional: no perp mid price this run' } : {}),
          sourcePath: '/api/v2/mix/market/open-interest',
        };
        await sink.upsertOi([row]);
      });
      await sample(`funding:${symbol}`, `funding:perp:${symbol}`, async () => {
        const c = await fetchCurrentFunding(ctx, symbol);
        const settled = await fetchSettledFunding(ctx, symbol, 3);
        const rows: FundingSample[] = [
          { instrumentId: id, eventTs: now, kind: 'current', rate: c.rate, intervalHours: c.intervalHours, nextFundingAt: c.nextFundingAt, status: c.rate == null ? 'missing' : 'ok', sourcePath: '/api/v2/mix/market/current-fund-rate' },
          ...settled.map((s): FundingSample => ({ instrumentId: id, eventTs: s.ts, kind: 'settled', rate: s.rate, intervalHours: c.intervalHours, nextFundingAt: null, status: 'ok', sourcePath: '/api/v2/mix/market/history-fund-rate' })),
        ];
        await sink.upsertFunding(rows);
      });
    }
  }


  // 2) 체결 흐름 — 남은 예산을 상품 수로 나눠 한 상품(백필이 긴 선물)이 다 쓰지 않게. 안 쓴 몫은 다음 상품으로 넘어간다.
  const pairs = cfg.symbols.flatMap((symbol) => cfg.markets.map((market) => ({ symbol, market })));
  let remaining = pairs.length;
  for (const { symbol, market } of pairs) {
    const id = instrumentId('bitget', market, symbol);
    const feed = `fills:${market}:${symbol}`;
    const share = Math.floor(ctx.budget.left / remaining--);
    const sub: BitgetCtx = { ...ctx, budget: { left: share } };
    try {
      const cursor = await sink.getFlowCursor(id, cfg.intervalSec);
      let from = cursor ?? to - cfg.firstLookbackMs;
      const backfillGapMs = from < floor ? floor - from : 0;
      if (from < floor) from = floor;
      if (from >= to) {
        flow.push({ instrumentId: id, from, to, buckets: 0, ok: 0, partial: 0, trades: 0, requests: 0, stoppedBy: 'up-to-date', backfillGapMs, nextCursor: cursor });
        health.push({ provider: 'bitget', feed, lastEventAt: null, lastSuccessAt: now, state: 'ok', gapCount: 0, errorCode: null });
        continue;
      }
      const r = await fetchFillsRange(sub, market, symbol, from, to);
      ctx.budget.left -= share - sub.budget.left;
      const buckets: FlowBucket[] = bucketize(r.trades, r.covered, { instrumentId: id, intervalSec: cfg.intervalSec, sourcePath: fillsPath(market) });
      await sink.upsertFlowBuckets(buckets);
      const last = r.trades.reduce((m, t) => (t.ts > (m?.ts ?? -1) ? t : m), null as null | (typeof r.trades)[number]);
      const partial = buckets.filter((b) => b.status !== 'ok').length;
      flow.push({
        instrumentId: id, from, to, buckets: buckets.length, ok: buckets.length - partial, partial, trades: r.trades.length,
        requests: r.requests, stoppedBy: r.stoppedBy, backfillGapMs, nextCursor: r.nextCursor, ...(r.error ? { error: r.error } : {}),
      });
      const clean = r.stoppedBy === 'done' && partial === 0 && backfillGapMs === 0;
      health.push({
        provider: 'bitget', feed, lastEventAt: last?.ts ?? null, lastSuccessAt: buckets.length ? now : null,
        state: clean ? 'ok' : buckets.length || r.stoppedBy === 'budget' ? 'degraded' : 'down',
        gapCount: partial + (backfillGapMs > 0 ? 1 : 0) + (r.stoppedBy === 'done' ? 0 : 1),
        errorCode: r.error ? r.error.slice(0, 120) : r.stoppedBy === 'budget' ? 'BUDGET' : null,
      });
      if (r.stoppedBy === 'error') ok = false;
    } catch (e) {
      ok = false;
      flow.push({ instrumentId: id, from: null, to, buckets: 0, ok: 0, partial: 0, trades: 0, requests: 0, stoppedBy: 'error', backfillGapMs: 0, nextCursor: null, error: (e as Error).message.slice(0, 200) });
      health.push({ provider: 'bitget', feed, lastEventAt: null, lastSuccessAt: null, state: 'down', gapCount: 1, errorCode: (e as Error).message.slice(0, 120) });
    }
  }

  // 5) 상태·실행 기록(같은 feed 가 여러 번이면 마지막 — 호가는 정밀도별로 두 번 기록될 수 있음, 하나라도 down 이면 down)
  const merged = new Map<string, HealthRow>();
  for (const h of health) {
    const k = `${h.provider}|${h.feed}`;
    const prev = merged.get(k);
    merged.set(k, prev && prev.state === 'down' ? prev : h);
  }
  const finishedAt = Math.max(now, Date.now());
  const summary: CollectSummary = { startedAt, finishedAt, flow, samples, ok, budgetLeft: ctx.budget.left };
  try { await sink.upsertHealth([...merged.values()]); } catch (e) { summary.ok = false; samples['health'] = `error: ${(e as Error).message.slice(0, 160)}`; }
  try { await sink.recordRun({ startedAt, finishedAt, runner: cfg.runner, ok: summary.ok, summary: { flow, samples, schemaVersion: MI_SCHEMA_VERSION } }); } catch (e) { summary.ok = false; samples['run'] = `error: ${(e as Error).message.slice(0, 160)}`; }
  return summary;
}
