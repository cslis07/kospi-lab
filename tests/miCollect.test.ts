/**
 * CRYPTO LAB 수집(lib/mi/adapters/bitget · sink · collect) — 가짜 Bitget 서버로 페이지 넘김·이어 받기·백필 한계·오류·예산·Supabase 매핑.
 * 네트워크·DB 안 씀. 실행: npm test
 */
import assert from 'node:assert/strict';
import { parseFill, fetchFillsWindow, fetchFillsRange, type BitgetCtx, type FetchLike } from '../lib/mi/adapters/bitget';
import { MemorySink, SupabaseSink } from '../lib/mi/sink';
import { runCollect, DEFAULT_CONFIG, type CollectConfig } from '../lib/mi/collect';
import type { FlowBucket } from '../lib/mi/contracts';

let passed = 0;
async function ok(name: string, fn: () => Promise<void> | void) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}`); throw e; }
}
const M = 60_000;
const NOW = Date.UTC(2026, 11, 18, 3, 0, 20); // 03:00:20 UTC

// ── 가짜 Bitget: step ms 마다 체결 1건(k 번째: ts = k*step, id = 1e18+k, k%3==0 매도) ──
function fakeBitget(opts: { step?: number; fail?: (path: string) => boolean; calls?: string[] } = {}): FetchLike {
  const step = opts.step ?? 1000;
  const BASE = BigInt('1000000000000000000');
  return async (url: string) => {
    const u = new URL(url);
    opts.calls?.push(u.pathname + u.search);
    const json = (data: unknown, code = '00000') => ({ ok: true, status: 200, json: async () => ({ code, msg: code === '00000' ? 'success' : 'bad', data }) });
    if (opts.fail?.(u.pathname + u.search)) return json(null, '40001');
    const q = (k: string) => u.searchParams.get(k);
    if (u.pathname.endsWith('/fills-history')) {
      const limit = Number(q('limit') ?? 100);
      const start = Number(q('startTime')), end = Number(q('endTime'));
      let kHi = Math.floor(end / step);
      if (q('idLessThan')) kHi = Math.min(kHi, Number(BigInt(q('idLessThan')!) - BASE) - 1);
      const kLo = Math.ceil(start / step);
      const rows = [];
      for (let k = kHi; k >= kLo && rows.length < limit; k--) {
        rows.push({ tradeId: String(BASE + BigInt(k)), price: String(1000 + (k % 10)), size: '0.1', side: k % 3 === 0 ? 'Sell' : 'Buy', ts: String(k * step), symbol: q('symbol') });
      }
      return json(rows);
    }
    if (u.pathname.endsWith('/open-interest')) return json({ openInterestList: [{ symbol: q('symbol'), size: '728872.69' }], ts: String(NOW) });
    if (u.pathname.endsWith('/current-fund-rate')) return json([{ symbol: q('symbol'), fundingRate: '0.000073', fundingRateInterval: '8', nextUpdate: '1797580800000' }]);
    if (u.pathname.endsWith('/history-fund-rate')) return json([{ symbol: q('symbol'), fundingRate: '0.000076', fundingTime: '1797552000000' }]);
    if (u.pathname.endsWith('/merge-depth') || u.pathname.endsWith('/orderbook')) {
      const bids = [], asks = [];
      for (let i = 0; i < 100; i++) { bids.push([String(999.9 - i * 0.2), '1']); asks.push([String(1000.1 + i * 0.2), '1']); }
      return json({ bids, asks, ts: String(NOW) });
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}
const ctxOf = (fetch: FetchLike, left = 10_000): BitgetCtx => ({ fetch, budget: { left } });
/** 기대값: [from,to) 체결 수 */
const expectCount = (from: number, to: number, step = 1000) => Math.ceil(to / step) - Math.ceil(from / step);
const cfgOf = (p: Partial<CollectConfig> = {}): CollectConfig => ({ ...DEFAULT_CONFIG, symbols: ['ETHUSDT'], runner: 'test', ...p });

async function main() {
  await ok('parseFill — Bitget "Buy"/"Sell" 대소문자 무관, 이상값 버림', () => {
    assert.equal(parseFill({ tradeId: '1', price: '1', size: '1', side: 'Buy', ts: '5' })!.side, 'buy');
    assert.equal(parseFill({ tradeId: '1', price: '1', size: '1', side: 'SELL', ts: '5' })!.side, 'sell');
    assert.equal(parseFill({ tradeId: '1', price: '1', size: '1', side: 'x', ts: '5' }), null);
    assert.equal(parseFill({ tradeId: '1', price: '0', size: '1', side: 'buy', ts: '5' }), null);
  });

  await ok('창 받기 — 1000건 넘으면 idLessThan 으로 페이지 넘김, 빠짐·중복 없음', async () => {
    const from = NOW - 20 * M - (NOW % M), to = from + 15 * M; // 0.5초마다 → 1800건
    const r = await fetchFillsWindow(ctxOf(fakeBitget({ step: 500 })), 'perp', 'ETHUSDT', from, to);
    assert.equal(r.trades.length, expectCount(from, to, 500));
    assert.equal(new Set(r.trades.map((t) => t.tradeId)).size, r.trades.length);
    assert.deepEqual(r.covered, { from, to }); assert.equal(r.capped, false); assert.equal(r.pages, 2);
  });

  await ok('창 받기 — 페이지 상한에 걸리면 받은 가장 오래된 체결 이후만 덮개', async () => {
    const from = 0, to = 15 * M;
    const r = await fetchFillsWindow(ctxOf(fakeBitget({ step: 500 })), 'perp', 'ETHUSDT', from, to, 1);
    assert.equal(r.capped, true);
    const oldest = Math.min(...r.trades.map((t) => t.ts));
    assert.equal(r.covered!.from, oldest - 500 + 1); // 페이지 마지막(가장 오래된) 체결 ms 다음부터
    assert.ok(r.trades.every((t) => t.ts >= r.covered!.from));
  });

  await ok('구간 받기 — 예산 바닥나면 멈추고 nextCursor 는 끝까지 받은 창 끝', async () => {
    const ctx = ctxOf(fakeBitget({ step: 500 }), 3); // 창당 2쪽 → 1창 + 다음 창 1쪽에서 예산 소진
    const r = await fetchFillsRange(ctx, 'perp', 'ETHUSDT', 0, 60 * M);
    assert.equal(r.nextCursor, 15 * M);
    assert.ok(r.stoppedBy === 'budget');
    assert.ok(r.covered[0].from === 0 && r.covered[0].to === 15 * M);
  });

  await ok('수집 1회차 — 첫 실행 60분, 5분 버킷 12개 전부 ok · 체결 수·delta 정확', async () => {
    const sink = new MemorySink();
    const s = await runCollect(sink, ctxOf(fakeBitget()), cfgOf({ markets: ['perp'] }), NOW);
    const f = s.flow[0];
    assert.equal(f.buckets, 12); assert.equal(f.partial, 0); assert.equal(f.stoppedBy, 'done');
    const to = Math.floor((NOW - 10_000) / (5 * M)) * 5 * M;
    assert.equal(f.trades, expectCount(to - 60 * M, to));
    const bs = [...sink.flow.values()];
    assert.equal(bs.reduce((a, b) => a + (b.tradeCount ?? 0), 0), f.trades);
    assert.ok(bs.every((b) => b.status === 'ok' && b.coverage === 1));
    // 상태·실행 기록
    assert.equal(sink.health.get('bitget|fills:perp:ETHUSDT')!.state, 'ok');
    assert.equal(sink.runs.length, 1); assert.equal(s.ok, true);
    assert.equal(sink.oi.size, 1); assert.equal([...sink.oi.values()][0].oiBase, 728872.69);
    assert.ok([...sink.funding.values()].some((x) => x.kind === 'settled'));
    assert.equal(sink.book.size, 3);
  });

  await ok('수집 2회차 — 커서부터 이어 받아 빈틈·중복 없음, 같은 시각 재실행은 up-to-date', async () => {
    const sink = new MemorySink();
    const fetch = fakeBitget();
    await runCollect(sink, ctxOf(fetch), cfgOf({ markets: ['perp'] }), NOW);
    const s2 = await runCollect(sink, ctxOf(fetch), cfgOf({ markets: ['perp'] }), NOW + 15 * M);
    assert.equal(s2.flow[0].buckets, 3);
    const bs = [...sink.flow.values()].sort((a, b) => a.bucketTs - b.bucketTs);
    assert.equal(bs.length, 15);
    for (let i = 1; i < bs.length; i++) assert.equal(bs[i].bucketTs - bs[i - 1].bucketTs, 5 * M);
    const s3 = await runCollect(sink, ctxOf(fetch), cfgOf({ markets: ['perp'] }), NOW + 15 * M);
    assert.equal(s3.flow[0].stoppedBy, 'up-to-date');
  });

  await ok('백필 한계 — 커서가 7일보다 오래되면 한계까지만 받고 gap 기록·degraded', async () => {
    const sink = new MemorySink();
    const old: FlowBucket = { instrumentId: 'bitget:perp:ETHUSDT', intervalSec: 300, bucketTs: NOW - 10 * 86_400_000 - ((NOW - 10 * 86_400_000) % 300_000), buyQuote: 0, sellQuote: 0, deltaQuote: 0, totalQuote: 0, buyBase: 0, sellBase: 0, tradeCount: 0, firstTradeId: null, lastTradeId: null, coverage: 1, gapCount: 0, status: 'ok', sourcePath: 'x', schemaVersion: 1 };
    await sink.upsertFlowBuckets([old]);
    const s = await runCollect(sink, ctxOf(fakeBitget({ step: 60_000 })), cfgOf({ markets: ['perp'], maxBackfillMs: 2 * 3600_000 }), NOW);
    assert.ok(s.flow[0].backfillGapMs > 0);
    assert.equal(s.flow[0].from, Math.ceil((NOW - 2 * 3600_000) / 300_000) * 300_000);
    assert.equal(sink.health.get('bitget|fills:perp:ETHUSDT')!.state, 'degraded');
  });

  await ok('오류 격리 — 현물 체결 실패해도 선물·샘플은 저장, 실행 ok=false', async () => {
    const sink = new MemorySink();
    const s = await runCollect(sink, ctxOf(fakeBitget({ fail: (p) => p.startsWith('/api/v2/spot/market/fills-history') })), cfgOf(), NOW);
    const spot = s.flow.find((f) => f.instrumentId === 'bitget:spot:ETHUSDT')!;
    const perp = s.flow.find((f) => f.instrumentId === 'bitget:perp:ETHUSDT')!;
    assert.equal(spot.stoppedBy, 'error'); assert.equal(spot.buckets, 0);
    assert.equal(perp.buckets, 12);
    assert.equal(s.ok, false);
    assert.equal(sink.health.get('bitget|fills:spot:ETHUSDT')!.state, 'down');
    assert.ok(sink.book.size > 0);
  });

  await ok('예산 소진 → 다음 실행이 이어 받아 결국 빈틈 없이 완성', async () => {
    const sink = new MemorySink();
    const fetch = fakeBitget({ step: 500 }); // 15분 창 = 2쪽
    const cfg = cfgOf({ markets: ['perp'] });
    const s1 = await runCollect(sink, ctxOf(fetch, 8), cfg, NOW); // 샘플 5(호가 2·OI 1·펀딩 2) + 체결 3
    assert.equal(s1.flow[0].stoppedBy, 'budget');
    const n1 = sink.flow.size;
    assert.ok(n1 > 0 && n1 < 12);
    await runCollect(sink, ctxOf(fetch, 10_000), cfg, NOW);
    const bs = [...sink.flow.values()].sort((a, b) => a.bucketTs - b.bucketTs);
    assert.equal(bs.length, 12);
    assert.ok(bs.every((b) => b.status === 'ok'));
  });

  await ok('예산 균등 분배 — 한 상품 백필이 다른 상품·샘플을 굶기지 않음', async () => {
    const sink = new MemorySink();
    const s = await runCollect(sink, ctxOf(fakeBitget({ step: 500 }), 40), cfgOf({ symbols: ['ETHUSDT', 'BTCUSDT'], firstLookbackMs: 4 * 3600_000 }), NOW);
    assert.ok(Object.values(s.samples).every((v) => v === 'ok'));
    assert.ok(s.flow.every((f) => f.buckets > 0), JSON.stringify(s.flow.map((f) => f.buckets)));
    const reqs = s.flow.map((f) => f.requests);
    assert.ok(Math.max(...reqs) - Math.min(...reqs) <= 2, String(reqs));
    // OI notional = 같은 실행 선물 호가 중간가(가짜 호가 999.9/1000.1 → 1000)
    const oi = sink.oi.get(`bitget:perp:ETHUSDT|${NOW}`)!;
    assert.ok(Math.abs(oi.notionalQuote! - 728872.69 * 1000) < 1e-3);
  });

  await ok('SupabaseSink — kl_mi_ 테이블·on_conflict·snake_case 매핑, 실패 시 예외', async () => {
    const calls: { url: string; body: unknown; headers: Record<string, string> }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null, headers: (init?.headers ?? {}) as Record<string, string> });
      if (url.includes('order=bucket_ts.desc')) return new Response(JSON.stringify([{ bucket_ts: '2026-12-18T00:05:00+00:00' }]), { status: 200 });
      if (url.includes('kl_mi_oi_samples')) return new Response('relation does not exist', { status: 404 });
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    const sb = new SupabaseSink('https://x.supabase.co', 'svc', fake);
    assert.equal(await sb.getFlowCursor('bitget:perp:ETHUSDT', 300), Date.UTC(2026, 11, 18, 0, 10));
    await sb.upsertFlowBuckets([{ instrumentId: 'bitget:perp:ETHUSDT', intervalSec: 300, bucketTs: Date.UTC(2026, 11, 18), buyQuote: 1, sellQuote: 2, deltaQuote: -1, totalQuote: 3, buyBase: 1, sellBase: 1, tradeCount: 2, firstTradeId: '1', lastTradeId: '2', coverage: 1, gapCount: 0, status: 'ok', sourcePath: '/p', schemaVersion: 1 }]);
    const up = calls[calls.length - 1];
    assert.ok(up.url.endsWith('/rest/v1/kl_mi_flow_buckets?on_conflict=instrument_id,interval_sec,bucket_ts'));
    const row = (up.body as Record<string, unknown>[])[0];
    assert.equal(row.bucket_ts, '2026-12-18T00:00:00.000Z'); assert.equal(row.delta_quote, -1); assert.equal(row.data_status, 'ok');
    assert.ok(String(up.headers.Prefer).includes('merge-duplicates'));
    await assert.rejects(sb.upsertOi([{ instrumentId: 'x', eventTs: 0, oiBase: 1, notionalQuote: null, status: 'ok', sourcePath: '/p' }]), /kl_mi_oi_samples upsert 404/);
  });

  console.log(`miCollect: ${passed}건 통과`);
}

main().catch((e) => { console.error(e); process.exit(1); });
