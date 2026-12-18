# ADR-001 — 데이터 수집·저장 방식 (P0)

- 상태: 제안(사용자 승인 대기 항목 포함) · 날짜 2026-12-18
- 관련: PRD §2·§4·§9, 사용자 결정 3(Actions 5~15분 → 기존 DB, 연속성 못 지키면 누락 표시, 나중에 WS 서버)

## 결정
1. **수집 실행 = GitHub Actions 15분 주기**(`mi-collect.yml`, `concurrency`로 겹침 방지, `workflow_dispatch` 수동 실행 포함). Vercel 함수·크론은 쓰지 않는다(Hobby Active CPU 월 4h).
2. **수집 코드 = TypeScript**(`scripts/miCollect.mts` + `lib/mi/*`), 기존 `guard.mts`·`bnf-forward`와 같은 실행 방식(`npx tsx`). PRD의 Python worker는 도입하지 않는다(기존 스택 존중, PRD §2 "변경 시 ADR에 사유 기록" — 이 문서가 그 기록).
3. **CVD = Bitget 체결(`fills-history`)을 5분 버킷으로 집계**. 원시 체결은 저장하지 않는다. 각 실행은 마지막 저장 버킷의 `last_trade_id` 이후부터 이어 받고(최대 7일 백필), 7일을 넘은 공백·API 실패 구간은 `missing`.
   - 이유: 스모크에서 체결 합계 = 캔들 거래량(6/6). `taker-buy-sell` 집계는 거래량과 불일치.
4. **OI·펀딩·호가 = 실행 시점 샘플**(Bitget). 과거 백필 불가 → 빠진 시각은 빈칸(`missing`), 보간하지 않는다. OKX OI 5m(48h 백필 가능)은 교차 확인용 보조.
5. **실제 청산 = OKX 공개 청산 이어 받기**(`after` 페이지). 이전 실행의 마지막 시각과 겹치는지로 연속성 판단, 못 겹치면 그 사이 `missing`. 화면에 "OKX ETH·BTC 무기한, 공개 피드 범위"를 항상 표시.
6. **저장 = 기존 Supabase 프로젝트, `kl_mi_` 접두 새 테이블만**. RLS 켜고 정책 없음(service role만 읽기·쓰기). 쓰기는 Actions 시크릿(이미 있는 `SUPABASE_URL`·`SUPABASE_SERVICE_ROLE_KEY`), 읽기는 Vercel 서버 라우트. `kl_sync`·가드 행 무변경.
7. **출력 경계 = `Sink` 인터페이스**(`upsertFlowBuckets`·`insertSamples`·`recordRun`…). 구현은 `SupabaseSink`(운영)·`MemorySink`(테스트). 나중에 WS 상시 수집기가 같은 Sink·같은 계산 함수를 쓰면 저장 형식이 바뀌지 않는다.
8. **청산 모델 = `LiquidationModelProvider` 어댑터**. 기본 구현 `DisabledProvider`(항상 `disabled`), CoinGlass는 승인·구독 확인 뒤 구현. 모델 강도는 달러 금액으로 바꾸거나 실제 청산과 합산하지 않는다.

## 대안과 기각 이유
| 대안 | 기각 이유 |
|---|---|
| Vercel 크론/함수로 수집 | Hobby CPU 한도, 사이트 주기적 깨우기 금지 규칙 |
| 5분 주기 Actions | 예약 실행 지각이 흔해 겹침·누락만 늘고, 15분 + 체결 백필이면 CVD는 정확히 복구 가능 |
| git 데이터 브랜치(json)에 저장 | 기존 방식이지만 사용자 결정 3(기존 DB) + 시계열 조회·불변 기록(PRD §11)에 DB가 맞음 |
| Bitget `taker-buy-sell` 집계로 CVD | 거래량과 불일치(55 vs 3,445 ETH) |
| Binance·Bybit 클라인 테이커 | 미국 러너 차단 가능성(스모크 대기). 통과하면 교차 검증용 보조로만 |

## 결과·위험
- 15분마다 실행되므로 '실시간'이 아니다 → 화면 배지는 '15분 집계'로 표시, live 배지는 WS 단계에서만.
- public 저장소 예약 워크플로는 60일 무활동 시 자동 비활성화 → 상태 탭에 마지막 성공 표시.
- 공용 Supabase 용량: 5분 버킷 × 2심볼 × 2시장 ≈ 하루 1,150행 + 샘플·스냅샷 — 첫 1주 실측 후 보존 기간(PRD §4: 1분 집계 90일) 확정.

## 승인 필요
- 마이그레이션 SQL 실행(Supabase SQL Editor) · `mi-collect.yml` 활성화 · 스모크용 브랜치 push(미국 러너 확인).
