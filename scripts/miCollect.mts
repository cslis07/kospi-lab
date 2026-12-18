/**
 * CRYPTO LAB 수집 1회 실행 — Bitget 공개 REST(키 없음) → 5분 흐름 버킷·OI·펀딩·호가.
 *
 *   npx tsx scripts/miCollect.mts                 # MemorySink(DB 안 씀), 결과 요약만 출력
 *   npx tsx scripts/miCollect.mts --verify        # + 버킷 거래량을 Bitget 5분봉 거래량과 대조
 *   MI_SINK=supabase npx tsx scripts/miCollect.mts  # 운영(Actions). kl_mi_ 테이블이 있어야 함 — 마이그레이션 승인 전엔 쓰지 말 것
 *
 * 옵션(env): MI_SYMBOLS=ETHUSDT,BTCUSDT · MI_LOOKBACK_MIN=60 · MI_BUDGET=400 · MI_RUNNER=github-actions
 * 비밀값은 출력하지 않는다(존재 여부만). 주문·출금 코드 없음.
 */
import { MemorySink, SupabaseSink, type Sink } from '../lib/mi/sink';
import { runCollect, DEFAULT_CONFIG, type CollectConfig } from '../lib/mi/collect';
import type { FetchLike } from '../lib/mi/adapters/bitget';

const env = process.env;
const verify = process.argv.includes('--verify');
const cfg: CollectConfig = {
  ...DEFAULT_CONFIG,
  symbols: (env.MI_SYMBOLS ?? 'ETHUSDT,BTCUSDT').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  firstLookbackMs: Number(env.MI_LOOKBACK_MIN ?? 60) * 60_000,
  runner: env.MI_RUNNER ?? (env.GITHUB_ACTIONS ? 'github-actions' : 'local'),
};

let sink: Sink;
if (env.MI_SINK === 'supabase') {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) { console.error('MI_SINK=supabase 인데 SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY 가 없음'); process.exit(2); }
  sink = new SupabaseSink(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
} else {
  sink = new MemorySink();
}

const fetchImpl: FetchLike = (url, init) => fetch(url, { ...init, cache: 'no-store' });
const BUDGET = Number(env.MI_BUDGET ?? 400);
const ctx = { fetch: fetchImpl, pauseMs: 120, budget: { left: BUDGET } };
const now = Date.now();
const t0 = performance.now();
const s = await runCollect(sink, ctx, cfg, now);
const sec = ((performance.now() - t0) / 1000).toFixed(1);

const kst = (ms: number | null) => (ms == null ? '-' : new Date(ms + 9 * 3600_000).toISOString().slice(5, 16).replace('T', ' '));
console.log(`[miCollect] sink=${sink.name} runner=${cfg.runner} ${sec}s · 요청 ${BUDGET - s.budgetLeft}/${BUDGET} · ok=${s.ok}`);
for (const f of s.flow) {
  console.log(`  ${f.instrumentId.padEnd(22)} ${kst(f.from)}~${kst(f.to)} KST · 버킷 ${f.buckets}(ok ${f.ok}/partial ${f.partial}) · 체결 ${f.trades} · 요청 ${f.requests} · ${f.stoppedBy}${f.backfillGapMs ? ` · 백필한계 밖 ${(f.backfillGapMs / 3600_000).toFixed(1)}h missing` : ''}${f.error ? ` · ${f.error}` : ''}`);
}
for (const [k, v] of Object.entries(s.samples)) if (v !== 'ok') console.log(`  ! ${k}: ${v}`);
console.log(`  샘플 ${Object.values(s.samples).filter((v) => v === 'ok').length}/${Object.keys(s.samples).length} ok`);

if (sink instanceof MemorySink) {
  for (const b of [...sink.book.values()]) console.log(`  호가 ${b.instrumentId} ±${b.bandPct}% imbalance ${b.imbalance?.toFixed(3) ?? 'N/A'} · ${b.status}${b.nullReason ? ` (${b.nullReason})` : ''}`);
  for (const o of sink.oi.values()) console.log(`  OI ${o.instrumentId} ${o.oiBase?.toLocaleString('en-US') ?? 'N/A'} base · ${o.status}`);
  for (const f of sink.funding.values()) if (f.kind === 'current') console.log(`  펀딩(현재 예정) ${f.instrumentId} ${f.rate != null ? (f.rate * 100).toFixed(4) + '%' : 'N/A'} / ${f.intervalHours ?? '?'}h`);
}

// ── 대조: 버킷 거래량(buy+sell base) vs Bitget 5분봉 거래량 ──
if (verify && sink instanceof MemorySink) {
  let worst = 0, n = 0;
  for (const sym of cfg.symbols) for (const m of cfg.markets) {
    const id = `bitget:${m}:${sym}`;
    const bs = [...sink.flow.values()].filter((b) => b.instrumentId === id).sort((a, b) => a.bucketTs - b.bucketTs);
    if (!bs.length) continue;
    const from = bs[0].bucketTs, to = bs[bs.length - 1].bucketTs + 300_000;
    // endTime 은 배타적으로 동작하는 경우가 있어 한 봉 더 넓혀 요청
    const u = m === 'perp'
      ? `https://api.bitget.com/api/v2/mix/market/candles?symbol=${sym}&productType=USDT-FUTURES&granularity=5m&startTime=${from - 300_000}&endTime=${to + 300_000}&limit=100`
      : `https://api.bitget.com/api/v2/spot/market/candles?symbol=${sym}&granularity=5min&startTime=${from - 300_000}&endTime=${to + 300_000}&limit=100`;
    const j = (await (await fetch(u, { cache: 'no-store' })).json()) as { code: string; data: string[][] };
    const vol = new Map((j.data ?? []).map((r) => [Number(r[0]), Number(r[5])]));
    const rows: string[] = [];
    let compared = 0;
    for (const b of bs) {
      const cv = vol.get(b.bucketTs);
      const mine = (b.buyBase ?? 0) + (b.sellBase ?? 0);
      if (cv == null || !(cv > 0)) continue;
      compared++;
      const ratio = mine / cv;
      worst = Math.max(worst, Math.abs(ratio - 1));
      n++;
      if (Math.abs(ratio - 1) > 1e-6) rows.push(`${kst(b.bucketTs)} 체결 ${mine.toFixed(4)} vs 봉 ${cv} (${ratio.toFixed(6)})`);
    }
    console.log(`  [대조] ${id} 버킷 ${bs.length}개 · 봉과 비교 ${compared} · 일치 ${compared - rows.length}${bs.length - compared ? ` · 봉 없음 ${bs.length - compared}` : ''}${rows.length ? ` · 불일치 ${rows.length}: ${rows.slice(0, 3).join(' | ')}` : ''}`);
  }
  console.log(`  [대조] 총 ${n}개 버킷, 최대 오차 ${(worst * 100).toFixed(6)}%`);
}

process.exit(s.ok ? 0 : 1);
