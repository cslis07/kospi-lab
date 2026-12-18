/**
 * 저장 경계(ADR-001 §7) — 수집·계산 코드는 이 인터페이스만 안다.
 *  - MemorySink: 테스트·로컬 실측(DB 안 씀)
 *  - SupabaseSink: 운영(GitHub Actions, service_role). 테이블은 supabase/migrations/DRAFT-2026-12-market-intel.sql(승인 후 실행)
 *  - 나중의 WebSocket 상시 수집기도 같은 Sink 를 쓰면 저장 형식이 바뀌지 않는다.
 * 쓰기는 전부 upsert(같은 키 재실행해도 중복 없음) — Actions 재시도·겹침에 안전.
 */
import type { FlowBucket, FundingSample, OiSample, OrderbookMetric, Venue, Market } from './contracts';

export interface InstrumentRow { id: string; venue: Venue; market: Market; symbol: string; base: string; quote: string; multiplier: number | null; settlement: 'linear' | 'inverse' | null }
export interface HealthRow { provider: string; feed: string; lastEventAt: number | null; lastSuccessAt: number | null; state: 'ok' | 'degraded' | 'down' | 'disabled'; gapCount: number; errorCode: string | null }
export interface RunRow { startedAt: number; finishedAt: number; runner: string; ok: boolean; summary: unknown }

export interface Sink {
  readonly name: string;
  ensureInstruments(rows: InstrumentRow[]): Promise<void>;
  /** 이어 받기 시작점: 저장된 마지막 흐름 버킷의 끝(bucketTs + interval). 없으면 null */
  getFlowCursor(instrumentId: string, intervalSec: number): Promise<number | null>;
  upsertFlowBuckets(rows: FlowBucket[]): Promise<void>;
  upsertOi(rows: OiSample[]): Promise<void>;
  upsertFunding(rows: FundingSample[]): Promise<void>;
  upsertOrderbook(rows: OrderbookMetric[]): Promise<void>;
  upsertHealth(rows: HealthRow[]): Promise<void>;
  recordRun(row: RunRow): Promise<void>;
}

const keyOf = {
  flow: (r: FlowBucket) => `${r.instrumentId}|${r.intervalSec}|${r.bucketTs}`,
  oi: (r: OiSample) => `${r.instrumentId}|${r.eventTs}`,
  funding: (r: FundingSample) => `${r.instrumentId}|${r.kind}|${r.eventTs}`,
  book: (r: OrderbookMetric) => `${r.instrumentId}|${r.eventTs}|${r.bandPct}`,
  health: (r: HealthRow) => `${r.provider}|${r.feed}`,
};

export class MemorySink implements Sink {
  readonly name = 'memory';
  instruments = new Map<string, InstrumentRow>();
  flow = new Map<string, FlowBucket>();
  oi = new Map<string, OiSample>();
  funding = new Map<string, FundingSample>();
  book = new Map<string, OrderbookMetric>();
  health = new Map<string, HealthRow>();
  runs: RunRow[] = [];
  async ensureInstruments(rows: InstrumentRow[]) { for (const r of rows) this.instruments.set(r.id, r); }
  async getFlowCursor(id: string, intervalSec: number) {
    let max: number | null = null;
    for (const b of this.flow.values()) if (b.instrumentId === id && b.intervalSec === intervalSec) max = Math.max(max ?? 0, b.bucketTs + intervalSec * 1000);
    return max;
  }
  async upsertFlowBuckets(rows: FlowBucket[]) { for (const r of rows) this.flow.set(keyOf.flow(r), r); }
  async upsertOi(rows: OiSample[]) { for (const r of rows) this.oi.set(keyOf.oi(r), r); }
  async upsertFunding(rows: FundingSample[]) { for (const r of rows) this.funding.set(keyOf.funding(r), r); }
  async upsertOrderbook(rows: OrderbookMetric[]) { for (const r of rows) this.book.set(keyOf.book(r), r); }
  async upsertHealth(rows: HealthRow[]) { for (const r of rows) this.health.set(keyOf.health(r), r); }
  async recordRun(row: RunRow) { this.runs.push(row); }
}

// ── Supabase(PostgREST) ──────────────────────────────────────────

const iso = (ms: number | null | undefined) => (ms == null ? null : new Date(ms).toISOString());

export class SupabaseSink implements Sink {
  readonly name = 'supabase';
  constructor(private url: string, private key: string, private fetchImpl: typeof fetch = fetch) {}

  private headers(extra?: Record<string, string>) {
    return { apikey: this.key, Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', ...extra };
  }
  private async upsert(table: string, onConflict: string, rows: unknown[]) {
    if (!rows.length) return;
    for (let i = 0; i < rows.length; i += 500) {
      const r = await this.fetchImpl(`${this.url}/rest/v1/${table}?on_conflict=${onConflict}`, {
        method: 'POST', headers: this.headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify(rows.slice(i, i + 500)), signal: AbortSignal.timeout(15_000),
      });
      // 응답 본문엔 키가 없지만 그래도 길이만 남긴다(로그 노출 최소화)
      if (!r.ok) throw new Error(`supabase ${table} upsert ${r.status} (${(await r.text()).slice(0, 160)})`);
    }
  }

  async ensureInstruments(rows: InstrumentRow[]) {
    await this.upsert('kl_mi_instruments', 'id', rows.map((r) => ({ id: r.id, venue: r.venue, market: r.market, symbol: r.symbol, base: r.base, quote: r.quote, multiplier: r.multiplier, settlement: r.settlement })));
  }
  async getFlowCursor(id: string, intervalSec: number) {
    const q = `${this.url}/rest/v1/kl_mi_flow_buckets?instrument_id=eq.${encodeURIComponent(id)}&interval_sec=eq.${intervalSec}&select=bucket_ts&order=bucket_ts.desc&limit=1`;
    const r = await this.fetchImpl(q, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`supabase cursor ${r.status}`);
    const rows = (await r.json()) as { bucket_ts: string }[];
    return rows[0] ? Date.parse(rows[0].bucket_ts) + intervalSec * 1000 : null;
  }
  async upsertFlowBuckets(rows: FlowBucket[]) {
    await this.upsert('kl_mi_flow_buckets', 'instrument_id,interval_sec,bucket_ts', rows.map((b) => ({
      instrument_id: b.instrumentId, interval_sec: b.intervalSec, bucket_ts: iso(b.bucketTs),
      buy_quote: b.buyQuote, sell_quote: b.sellQuote, delta_quote: b.deltaQuote, total_quote: b.totalQuote,
      buy_base: b.buyBase, sell_base: b.sellBase, trade_count: b.tradeCount, first_trade_id: b.firstTradeId, last_trade_id: b.lastTradeId,
      coverage: b.coverage, gap_count: b.gapCount, data_status: b.status, null_reason: b.nullReason ?? null, source_path: b.sourcePath, schema_version: b.schemaVersion,
    })));
  }
  async upsertOi(rows: OiSample[]) {
    await this.upsert('kl_mi_oi_samples', 'instrument_id,event_ts', rows.map((o) => ({
      instrument_id: o.instrumentId, event_ts: iso(o.eventTs), oi_base: o.oiBase, notional_quote: o.notionalQuote, data_status: o.status, null_reason: o.nullReason ?? null, source_path: o.sourcePath,
    })));
  }
  async upsertFunding(rows: FundingSample[]) {
    await this.upsert('kl_mi_funding_samples', 'instrument_id,kind,event_ts', rows.map((f) => ({
      instrument_id: f.instrumentId, event_ts: iso(f.eventTs), kind: f.kind, rate: f.rate, interval_hours: f.intervalHours, next_funding_at: iso(f.nextFundingAt), data_status: f.status, source_path: f.sourcePath,
    })));
  }
  async upsertOrderbook(rows: OrderbookMetric[]) {
    await this.upsert('kl_mi_orderbook_metrics', 'instrument_id,event_ts,band_pct', rows.map((m) => ({
      instrument_id: m.instrumentId, event_ts: iso(m.eventTs), band_pct: m.bandPct, bid_notional: m.bidNotional, ask_notional: m.askNotional, imbalance: m.imbalance,
      best_bid: m.bestBid, best_ask: m.bestAsk, depth_levels: m.depthLevels, data_status: m.status, source_path: m.sourcePath,
    })));
  }
  async upsertHealth(rows: HealthRow[]) {
    await this.upsert('kl_mi_source_health', 'provider,feed', rows.map((h) => ({
      provider: h.provider, feed: h.feed, last_event_at: iso(h.lastEventAt), last_success_at: iso(h.lastSuccessAt), state: h.state, gap_count: h.gapCount, error_code: h.errorCode, updated_at: new Date().toISOString(),
    })));
  }
  async recordRun(row: RunRow) {
    const r = await this.fetchImpl(`${this.url}/rest/v1/kl_mi_collect_runs`, {
      method: 'POST', headers: this.headers({ Prefer: 'return=minimal' }),
      body: JSON.stringify([{ started_at: iso(row.startedAt), finished_at: iso(row.finishedAt), runner: row.runner, ok: row.ok, summary: row.summary }]), signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`supabase run ${r.status}`);
  }
}
