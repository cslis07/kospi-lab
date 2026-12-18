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

## P1 무료 MVP 수집 — 2026-12-18 진행
- [x] `lib/mi/contracts.ts` — 레코드·`Sourced<T>`·data_status·19자리 tradeId 문자열 비교(zod 는 아직 안 넣음 — 외부 응답 검증은 어댑터 파서에서)
- [x] `lib/mi/flow.ts` — signed delta·imbalance·5분 버킷·덮개(coverage)·중복 제거·롤링 창·세션 CVD, PRD §14 픽스처(`tests/miFlow` 12건)
- [x] `lib/mi/derivs.ts` — OI 변화율(base)·notional 분해·펀딩 8h 환산·호가 band imbalance·ETH/BTC(`tests/miDerivs` 6건)
- [x] `lib/mi/adapters/bitget.ts` — 체결 15분 창 페이지 넘김(idLessThan)·예산·OI·펀딩·호가(정밀도 지정)
- [x] `lib/mi/sink.ts` — `MemorySink`·`SupabaseSink`(PostgREST upsert, `kl_mi_*`), `lib/mi/collect.ts` — 1회 실행(`tests/miCollect` 11건, 가짜 서버)
- [x] `scripts/miCollect.mts` 로컬 실측(MemorySink, `--verify`) — **5분 버킷 거래량 = Bitget 5분봉 거래량, 30분 24/24 · 4시간 56/56 오차 0%**
- [x] 전체 `npx tsc` 0 · `npm test` 838 ✓ · eslint 0
- [ ] 🔒 마이그레이션 실행 → `MI_SINK=supabase` 첫 실행 · 🔒 `mi-collect.yml`(15분) 추가·활성화 · 🔒 미국 러너 스모크
- [ ] OKX 실제 청산 이어 받기(`kl_mi_liq_events`·`kl_mi_liq_coverage`) · Deribit 옵션 스냅샷 · Hyperliquid 추적 지갑(주소 목록 사용자 확정)

### 실측으로 바뀐 것
- 실행 순서: **샘플(호가·OI·펀딩) 먼저, 체결은 나중** — 4시간 백필 실측에서 선물 한 상품이 예산을 다 써 나머지가 굶음 → 샘플 선행 + 상품별 균등 예산
- 예산이 창 중간에 바닥나면 그 창은 버리고 다음 실행이 처음부터(앞부분 영구 유실 버그 수정)
- 호가 정밀도는 심볼별: ETH 선물 scale1(±0.25·0.5%)+scale2(±1%), BTC 선물 scale2. 현물 공개 호가는 ±0.14~0.5% 정도만 내려와 넓은 band 는 `partial`(정상)
- OI notional = 같은 실행 선물 호가 중간가 × base OI
- 평상시 15분 1회 요청 ≈ 45건(BTC 선물 체결이 가장 많음), 기본 예산 400 → 밀린 구간을 약 8배 속도로 따라잡음

## 기록
- main 쪽 `docs/ai/HANDOFF.md` 12-18 수정분은 브랜치 전환 때 stash(`stash@{0}`: "main: HANDOFF 12-18")로 보관 — main으로 돌아가면 `git stash pop`.
- 이 브랜치엔 `.gitignore`의 `docs/ai/REVIEW.md` 규칙이 없어(CHORE 미포함) `docs/ai/REVIEW.md`가 untracked로 보임 — **커밋 금지**.
