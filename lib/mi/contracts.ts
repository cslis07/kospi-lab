/**
 * CRYPTO LAB(Market Intelligence) 공통 계약 — 수집 레코드·상태·출처 표기 형식.
 * 설계: docs/crypto-lab/DATA_DICTIONARY.md · ADR-001. 시각은 전부 UTC ms, KST 는 화면에서만.
 *
 * 원칙(PRD §4): 값이 없으면 null + nullReason. 0 은 '실제로 0 임이 확인된 경우'에만 쓴다.
 */

export const MI_SCHEMA_VERSION = 1;

/** ok=완전 · partial=일부 누락 · missing=없음 · stale=신선도 초과 · disabled=소스 꺼짐 */
export type DataStatus = 'ok' | 'partial' | 'missing' | 'stale' | 'disabled';
export type Venue = 'bitget' | 'okx' | 'deribit' | 'hyperliquid' | 'binance' | 'bybit';
export type Market = 'spot' | 'perp' | 'option';
/** 단위는 반드시 밝힌다 — USDT 와 USD 는 다르다 */
export type Unit = 'base' | 'quote_usdt' | 'usd' | 'contracts' | 'pct' | 'ratio' | 'rate_per_interval' | 'price';

export interface SourceRef { venue: Venue; path: string }

/** 화면·API 로 내보내는 값 하나 — 출처·시각·상태가 항상 같이 다닌다 */
export interface Sourced<T> {
  value: T | null;
  unit: Unit;
  /** 값이 가리키는 시각(UTC ms). 모르면 null */
  asOf: number | null;
  status: DataStatus;
  source: SourceRef;
  nullReason?: string;
}

export function sourced<T>(value: T | null, unit: Unit, asOf: number | null, source: SourceRef, status?: DataStatus, nullReason?: string): Sourced<T> {
  const st: DataStatus = status ?? (value == null ? 'missing' : 'ok');
  return value == null ? { value: null, unit, asOf, status: st === 'ok' ? 'missing' : st, source, nullReason: nullReason ?? 'no value' } : { value, unit, asOf, status: st, source };
}

/** 상품 식별자: venue:market:SYMBOL (예: bitget:perp:ETHUSDT) */
export function instrumentId(venue: Venue, market: Market, symbol: string): string {
  return `${venue}:${market}:${symbol.toUpperCase()}`;
}

/** 체결 1건(공급자 원본을 정규화). side = taker 방향(buy = 시장가 매수 주도) */
export interface Trade {
  tradeId: string;
  ts: number;
  price: number;
  size: number;
  side: 'buy' | 'sell';
}

/** 공급자가 '이 구간 체결은 빠짐없이 받았다'고 확인된 시간 범위 [from, to) */
export interface Covered { from: number; to: number }

/** 체결 흐름 버킷(저장 단위). 원시 체결은 저장하지 않는다 */
export interface FlowBucket {
  instrumentId: string;
  intervalSec: number;
  bucketTs: number;
  buyQuote: number | null;
  sellQuote: number | null;
  deltaQuote: number | null;
  totalQuote: number | null;
  buyBase: number | null;
  sellBase: number | null;
  tradeCount: number | null;
  firstTradeId: string | null;
  lastTradeId: string | null;
  /** 0~1 — 버킷 시간 중 '빠짐없이 받은' 비율 */
  coverage: number;
  gapCount: number;
  status: DataStatus;
  nullReason?: string;
  sourcePath: string;
  schemaVersion: number;
}

export interface OiSample { instrumentId: string; eventTs: number; oiBase: number | null; notionalQuote: number | null; status: DataStatus; nullReason?: string; sourcePath: string }
export interface FundingSample { instrumentId: string; eventTs: number; kind: 'current' | 'settled'; rate: number | null; intervalHours: number | null; nextFundingAt: number | null; status: DataStatus; sourcePath: string }
export interface OrderbookMetric {
  instrumentId: string; eventTs: number; bandPct: number;
  bidNotional: number | null; askNotional: number | null; imbalance: number | null;
  bestBid: number | null; bestAsk: number | null; depthLevels: number;
  status: DataStatus; nullReason?: string; sourcePath: string;
}

/** 큰 숫자 문자열 ID 비교(19자리 tradeId — Number 로 바꾸면 정밀도 손실). a<b 음수, 같으면 0 */
export function cmpId(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}
