# CRYPTO LAB 개발 체크리스트

> 브랜치 `feat/crypto-lab`(origin/main `37e47ea` 기준, upstream 없음). 계획 [ANALYSIS_PLAN.md](ANALYSIS_PLAN.md) · 수집 결정 [ADR-001](ADR-001-collection.md) · [데이터 사전](DATA_DICTIONARY.md) · [스모크 결과](SMOKE_TEST.md)

## P0 설계·검증 — 2026-12-18
- [x] `npm ci` · 기준선 `npx tsc --noEmit` exit 0 · `npm test` exit 0(✓ 809)
- [x] Next 16 문서 확인 — Cache Components 미사용 → 라우트 캐시는 기존 `lib/cdn.ts withCdn()` 헤더 방식
- [x] 공개 API 스모크(한국 IP) — Bitget·OKX·Deribit·Hyperliquid·Binance·Bybit 응답·스키마·범위
- [x] **Bitget 체결 합계 = 캔들 거래량(6/6)** → CVD 원천 확정 · `taker-buy-sell`은 원천 제외
- [x] 데이터 사전 · ADR-001 · 마이그레이션 초안 `supabase/migrations/DRAFT-2026-12-market-intel.sql`(**미실행**, `kl_mi_` 접두 — 공용 프로젝트 규칙)
- [ ] 🔒 미국 러너 스모크(브랜치 push + `workflow_dispatch` 1회) — 승인 필요
- [ ] Bitget 체결 `side` = taker 방향 공식 문구 확인
- [ ] 마이그레이션 SQL 문법 검증(로컬 Postgres 없음 — Supabase에서 실행 전 검토)
- [ ] 맥스페인 동률 규칙 확정(초안: 낮은 가격 + 동률 구간 표시)

## P1 무료 MVP 수집 (다음)
- [ ] `lib/mi/contracts.ts`(레코드·`Sourced<T>`·data_status) + zod 추가 여부 보고
- [ ] `lib/mi/flow.ts`(signed delta·imbalance·버킷·coverage·중복 제거) + PRD §14 픽스처 테스트
- [ ] `lib/mi/oi.ts`·`funding.ts`·`orderbook.ts` + OI 100→110 픽스처
- [ ] `lib/mi/adapters/bitget.ts`(체결 페이지 넘김·백필 7일 한도·rate limit) · `sink/{memory,supabase}.ts`
- [ ] `scripts/miCollect.mts` 로컬 실행(MemorySink) → 30분 연속 실측
- [ ] 🔒 마이그레이션 실행 · 🔒 `mi-collect.yml` 활성화

## 기록
- main 쪽 `docs/ai/HANDOFF.md` 12-18 수정분은 브랜치 전환 때 stash(`stash@{0}`: "main: HANDOFF 12-18")로 보관 — main으로 돌아가면 `git stash pop`.
- 이 브랜치엔 `.gitignore`의 `docs/ai/REVIEW.md` 규칙이 없어(CHORE 미포함) `docs/ai/REVIEW.md`가 untracked로 보임 — **커밋 금지**.
