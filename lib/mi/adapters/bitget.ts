/**
 * Bitget 공개 REST 어댑터(키 없음) — 체결·OI·펀딩·호가. 테스트: tests/miBitget.test.ts(가짜 fetch).
 *
 * 체결 이어 받기(ADR-001 §3):
 *  - fills-history 는 최신→과거 순, idLessThan 으로 과거 페이지. 선물은 약 7일 전까지만 조회됨(스모크).
 *  - 구간을 15분 창으로 나눠 '오래된 창부터' 받는다. 창 하나를 끝까지(page < limit 또는 창 시작 이전 도달) 받으면 그 창은 덮개(Covered).
 *  - 페이지 상한에 걸리면 받은 가장 오래된 체결 시각 '이후'만 덮개로 인정(같은 ms 체결이 페이지 경계에서 잘릴 수 있음).
 *  - 요청 예산이 바닥나면 받던 창은 버리고 멈춘다. 다음 실행이 그 창 처음부터 이어 받는다(덮개 끝 = 다음 커서).
 */
import type { Covered, Trade, Market } from '../contracts';
import type { BookLevel } from '../derivs';

export const BITGET = 'https://api.bitget.com';
export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface BitgetCtx {
  fetch: FetchLike;
  /** 요청 사이 대기(ms) — 공개 한도(초당 약 10~20회) 아래로 */
  pauseMs?: number;
  /** 이번 실행 전체 요청 상한 — 남은 수를 공유한다 */
  budget: { left: number };
  sleep?: (ms: number) => Promise<void>;
}

export class BitgetError extends Error {
  constructor(public path: string, public code: string, msg: string) { super(`bitget ${path}: ${code} ${msg}`); }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function call<T>(ctx: BitgetCtx, path: string): Promise<T> {
  if (ctx.budget.left <= 0) throw new BitgetError(path, 'BUDGET', 'request budget exhausted');
  ctx.budget.left--;
  const r = await ctx.fetch(`${BITGET}${path}`, { signal: AbortSignal.timeout(10_000) });
  const j = (await r.json().catch(() => null)) as { code?: string; msg?: string; data?: unknown } | null;
  if (!r.ok || !j || j.code !== '00000') throw new BitgetError(path, String(j?.code ?? r.status), String(j?.msg ?? 'http error'));
  if (ctx.pauseMs) await (ctx.sleep ?? defaultSleep)(ctx.pauseMs);
  return j.data as T;
}

export function fillsPath(market: Exclude<Market, 'option'>): string {
  return market === 'perp' ? '/api/v2/mix/market/fills-history' : '/api/v2/spot/market/fills-history';
}

interface RawFill { tradeId: string; price: string | number; size: string | number; side: string; ts: string | number }

/** 원본 → Trade. side 는 대소문자 무관(Bitget 은 "Buy"/"Sell"), 알 수 없는 값은 버린다 */
export function parseFill(r: RawFill): Trade | null {
  const side = String(r.side).toLowerCase();
  if (side !== 'buy' && side !== 'sell') return null;
  const t: Trade = { tradeId: String(r.tradeId), ts: Number(r.ts), price: Number(r.price), size: Number(r.size), side };
  return Number.isFinite(t.ts) && t.price > 0 && t.size > 0 ? t : null;
}

export interface FillsWindowResult { trades: Trade[]; covered: Covered | null; pages: number; capped: boolean }

/** 창 [from,to) 체결을 끝까지 받는다(페이지 상한 maxPages) */
export async function fetchFillsWindow(ctx: BitgetCtx, market: Exclude<Market, 'option'>, symbol: string, from: number, to: number, maxPages = 40): Promise<FillsWindowResult> {
  const LIMIT = 1000;
  const base = `${fillsPath(market)}?symbol=${symbol}${market === 'perp' ? '&productType=USDT-FUTURES' : ''}&limit=${LIMIT}&startTime=${from}&endTime=${to - 1}`;
  const out: Trade[] = [];
  let idLessThan: string | null = null;
  let pages = 0;
  for (;;) {
    const page: RawFill[] = await call<RawFill[]>(ctx, idLessThan ? `${base}&idLessThan=${idLessThan}` : base);
    pages++;
    const rows = (Array.isArray(page) ? page : []).map(parseFill).filter((t): t is Trade => t != null);
    for (const t of rows) if (t.ts >= from && t.ts < to) out.push(t);
    const oldest = rows.reduce<Trade | null>((m, t) => (m == null || t.ts < m.ts || (t.ts === m.ts && cmpLen(t.tradeId, m.tradeId) < 0) ? t : m), null);
    const done = (Array.isArray(page) ? page.length : 0) < LIMIT || oldest == null || oldest.ts < from;
    if (done) return { trades: out, covered: { from, to }, pages, capped: false };
    // 예산이 창 중간에 바닥남 → 이 창은 버리고(덮개 없음) 다음 실행이 창 처음부터 다시 받는다
    if (ctx.budget.left <= 0) throw new BitgetError(base, 'BUDGET', 'request budget exhausted mid-window');
    if (pages >= maxPages) {
      // 체결이 너무 많아 상한에 걸림 → oldest.ts 가 찍힌 ms 이후만 확실(그 앞은 영구 partial)
      return { trades: out.filter((t) => t.ts > oldest.ts), covered: oldest.ts + 1 < to ? { from: oldest.ts + 1, to } : null, pages, capped: true };
    }
    idLessThan = oldest.tradeId;
  }
}

function cmpLen(a: string, b: string): number { return a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0; }

export interface FillsRangeResult {
  trades: Trade[]; covered: Covered[];
  /** 끝까지 받은 마지막 시각 — 다음 실행 커서. 하나도 못 받았으면 from */
  nextCursor: number;
  windows: number; cappedWindows: number; requests: number;
  stoppedBy: 'done' | 'budget' | 'error';
  error?: string;
}

/** [from,to) 를 windowMs 창으로 잘라 오래된 창부터 받는다. 예산·오류 시 거기서 멈춤 */
export async function fetchFillsRange(ctx: BitgetCtx, market: Exclude<Market, 'option'>, symbol: string, from: number, to: number, windowMs = 15 * 60_000): Promise<FillsRangeResult> {
  const trades: Trade[] = [];
  const covered: Covered[] = [];
  let cursor = from, windows = 0, cappedWindows = 0;
  const start = ctx.budget.left;
  while (cursor < to) {
    const wEnd = Math.min(to, cursor + windowMs);
    if (ctx.budget.left <= 0) return { trades, covered, nextCursor: cursor, windows, cappedWindows, requests: start - ctx.budget.left, stoppedBy: 'budget' };
    try {
      const r = await fetchFillsWindow(ctx, market, symbol, cursor, wEnd);
      trades.push(...r.trades);
      if (r.covered) covered.push(r.covered);
      windows++;
      if (r.capped) cappedWindows++;
    } catch (e) {
      const budget = e instanceof BitgetError && e.code === 'BUDGET';
      return { trades, covered, nextCursor: cursor, windows, cappedWindows, requests: start - ctx.budget.left, stoppedBy: budget ? 'budget' : 'error', ...(budget ? {} : { error: (e as Error).message }) };
    }
    cursor = wEnd;
  }
  return { trades, covered, nextCursor: cursor, windows, cappedWindows, requests: start - ctx.budget.left, stoppedBy: 'done' };
}

// ── 샘플(실행 시점 값) ──────────────────────────────────────────────

export async function fetchOpenInterest(ctx: BitgetCtx, symbol: string): Promise<{ oiBase: number | null; ts: number }> {
  const d = await call<{ openInterestList?: { symbol: string; size: string }[]; ts?: string }>(ctx, `/api/v2/mix/market/open-interest?symbol=${symbol}&productType=USDT-FUTURES`);
  const row = d?.openInterestList?.find((x) => x.symbol === symbol);
  const v = row ? Number(row.size) : NaN;
  return { oiBase: Number.isFinite(v) ? v : null, ts: Number(d?.ts) || Date.now() };
}

export async function fetchCurrentFunding(ctx: BitgetCtx, symbol: string): Promise<{ rate: number | null; intervalHours: number | null; nextFundingAt: number | null }> {
  const d = await call<{ symbol: string; fundingRate: string; fundingRateInterval?: string; nextUpdate?: string }[]>(ctx, `/api/v2/mix/market/current-fund-rate?symbol=${symbol}&productType=USDT-FUTURES`);
  const row = (d ?? []).find((x) => x.symbol === symbol);
  const num = (s: string | undefined) => (s == null || s === '' || !Number.isFinite(Number(s)) ? null : Number(s));
  return { rate: num(row?.fundingRate), intervalHours: num(row?.fundingRateInterval), nextFundingAt: num(row?.nextUpdate) };
}

export async function fetchSettledFunding(ctx: BitgetCtx, symbol: string, pageSize = 20): Promise<{ rate: number; ts: number }[]> {
  const d = await call<{ fundingRate: string; fundingTime: string }[]>(ctx, `/api/v2/mix/market/history-fund-rate?symbol=${symbol}&productType=USDT-FUTURES&pageSize=${pageSize}`);
  return (d ?? []).map((x) => ({ rate: Number(x.fundingRate), ts: Number(x.fundingTime) })).filter((x) => Number.isFinite(x.rate) && x.ts > 0);
}

/**
 * 호가 경로. 원 단위 호가는 깊이가 얕다(선물 100단계 ≈ ±0.08%) → 묶음 정밀도를 band 별로 고른다(2026-12-18 실측):
 *  선물 scale1(0.1) ≈ ±0.7% · scale2(1) ≈ ±7% / 현물은 공개 호가가 ±0.35~0.5% 정도만 내려와 1% band 는 partial.
 */
export function depthPath(market: Exclude<Market, 'option'>, symbol: string, precision?: string): string {
  return market === 'perp'
    ? `/api/v2/mix/market/merge-depth?symbol=${symbol}&productType=USDT-FUTURES&limit=max${precision ? `&precision=${precision}` : ''}`
    : `/api/v2/spot/market/orderbook?symbol=${symbol}&type=${precision ?? 'step0'}&limit=150`;
}

export async function fetchDepth(ctx: BitgetCtx, market: Exclude<Market, 'option'>, symbol: string, precision?: string): Promise<{ bids: BookLevel[]; asks: BookLevel[]; ts: number; path: string }> {
  const path = depthPath(market, symbol, precision);
  const d = await call<{ bids?: (string | number)[][]; asks?: (string | number)[][]; ts?: string | number }>(ctx, path);
  const lv = (xs: (string | number)[][] | undefined): BookLevel[] => (xs ?? []).map((x) => [Number(x[0]), Number(x[1])] as BookLevel).filter(([p, s]) => p > 0 && s > 0);
  return { bids: lv(d?.bids), asks: lv(d?.asks), ts: Number(d?.ts) || Date.now(), path: path.split('?')[0] + (precision ? `#${precision}` : '') };
}
