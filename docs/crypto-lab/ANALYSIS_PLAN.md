# CRYPTO LAB 통합 계획 v2 — PRD(Market Intelligence Lab v1.0) × 기존 KOSPI LAB

> 작성 2026-12-18 · **코드 수정 없음(조사·계획만)** · 기준: `MARKET_INTELLIGENCE_LAB_PRD.md`(Downloads) + 사용자 결정 5개(12-18)
> 개발 브랜치 `feat/crypto-lab` = **origin/main `37e47ea`**(upstream 연결 없음 — 실수로 main에 push되지 않게)

---

## 0. 사용자 결정 반영 요약

| 결정 | 계획에 반영한 방식 |
|---|---|
| 1. 히트맵: 유료 없이 시작 | 실제 청산 기록(공개 피드) + Hyperliquid 추적 지갑 청산가 분포. **실제 / 모델 / 추적 지갑**을 서로 다른 데이터 유형·레이어로 분리. `LiquidationModelProvider` 어댑터만 만들어 두고 CoinGlass는 미연결(비활성 표시) |
| 2. V2: 체제·리스크 핵심 + 실험용 방향 점수 | 방향·수급 유형·변동성·자료 품질을 **별도 축**으로 판정. 방향 점수는 '실험' 라벨, 확률·신호로 표시하지 않음. V1은 무수정, **같은 스냅샷·같은 평가 창**으로 비교 |
| 3. 수집: GitHub Actions 5~15분 → 기존 DB | Actions가 Supabase(기존 프로젝트)에 새 `kl_mi_` 테이블로 적재. 연속성 못 지키면 `missing`, REST 백필 가능한 것만 복구. 수집기 출력은 `Sink` 인터페이스 → 나중에 WS 상시 서버로 교체 |
| 4. 브랜치: origin/main 기준 | `feat/crypto-lab`을 origin/main으로 재설정 완료. CHORE `1ebc26b`는 로컬 main에 보존(§1) |
| 5. PRD 재대조·중복 없이 | §2 표 — PRD 항목마다 재사용/개선/신규/보류 |
| 추가 기능 5개 | §3 |

---

## 1. CHORE 커밋 `1ebc26b` 검토 결과

- 내용: `AGENTS.md` 협업 규칙 5줄 · `docs/ai/`(TASK·SPEC·RESEARCH·DECISIONS·HANDOFF·PROJECT·design) 템플릿 · `.gitignore`에 `docs/ai/REVIEW.md`·`docs/ai/reviews/`. **문서만, 코드 변경 0.**
- 개발 브랜치와의 의존성: **코드 의존성 없음.** 다만 작업 규칙(작업 종료 시 HANDOFF 작성, TASK 범위)이 `docs/ai/`를 전제로 한다 → 운영상 의존성만 있음.
- 처리: 로컬 main에 그대로 보존(삭제·재작성 없음). **권장: CHORE를 먼저 main에 push**(승인 필요)한 뒤 `feat/crypto-lab`을 그 위로 fast-forward → 개발 중 HANDOFF·TASK를 같은 브랜치에서 갱신 가능. 승인 전에는 개발 문서를 `docs/crypto-lab/`에만 두고 `docs/ai/`는 main에서만 갱신.

---

## 2. PRD × 기존 기능 대조표

분류: **재사용**(그대로 연결) · **개선**(기존 확장) · **신규** · **보류**(제약·승인 대기)

### 2-1. 아키텍처 (PRD §2) — 기존 스택 존중

| PRD 제안 | 기존 | 결정 |
|---|---|---|
| Next.js App Router + TS + Tailwind | Next 16.2 · React 19 · Tailwind v4 | **재사용** |
| shadcn/ui, Lightweight Charts | 자체 UI(`components/ui`·fin-card) · Recharts(dynamic) | **재사용**(디자인 유지 규칙). 캔들 오버레이가 Recharts로 부족하면 Lightweight Charts(Apache-2.0, 출처 표기) 도입을 P3에서 별도 판단 |
| Zod | 없음 | **신규(소형)** — 수집 레코드·API 응답·LLM JSON 검증용. 의존성 1개 추가는 보고 후 |
| Python worker(asyncio WS, Docker) | TS 스크립트 + GitHub Actions(`guard`·`bnf-forward`·`etf-archive` 패턴) | **결정 3에 따라 TS + Actions**. 수집 로직을 `lib/mi/collect/*`(순수 함수 + 어댑터)로 → 나중에 같은 코드를 상시 Node WS 프로세스로 실행 |
| Supabase Postgres + Auth + RLS | Supabase(공용 프로젝트) `kl_sync`·가드 행만, 로그인 없음(게이트 쿠키) | **기존 DB에 `kl_mi_` 접두 테이블만 추가**(기존 테이블 무변경). Auth 도입 안 함 — RLS 켜고 anon 정책 없음, 쓰기는 Actions(service role), 읽기는 Vercel 서버 라우트 |
| 모노레포(apps/web, workers, packages/contracts) | 단일 앱 | **도입 안 함**(불필요한 구조 변경). `lib/mi/contracts.ts`로 타입 공유 |
| LLM adapter(Anthropic/OpenAI) | Gemini 단일(`lib/llmBriefing`, 10-01 결정) · `lib/anthropic.ts` | **개선** — 기존 Gemini 경로 재사용, 키 없으면 룰 보고서만(P5) |

### 2-2. 데이터 소스 (PRD §3)

| 데이터 | 기존 | 분류 | Actions 수집 가능성(미국 러너) |
|---|---|---|---|
| ETH/BTC 가격·OHLCV | Bitget 선물·현물 캔들(다수), `/api/candles` | **재사용** | ✅ Bitget은 기존 Actions(`bnf-forward`·`coin-track`)에서 동작 확인됨 |
| 체결(taker side) | 없음(집계 비율만) | **신규** | Bitget `fills-history` 보존 기간 **스모크 필요** |
| 선물 CVD | Bitget `mix/market/taker-buy-sell`(5m 집계, 비율로만 사용) | **개선** | 5m 구간 매수·매도량 → 델타·CVD. 과거 조회 범위 **스모크 필요** |
| 현물 CVD | Binance 현물 클라인 테이커(ETH, `coinPremium`) | **개선** | ⚠ Binance·Bybit는 미국 IP 차단 이력(`/api/whale` icn1 고정 사유) → Actions에서 불가 가능성 높음. Bitget 현물 대체 **스모크 필요** |
| OI | Bitget·Binance·Bybit·OKX·Hyperliquid(`derivsMulti`) | **재사용+개선** | Bitget ✅, OKX·Hyperliquid 스모크 |
| Funding | 같음(8h 환산 완료) | **재사용** | Bitget ✅ |
| 호가 | Bitget 50호가 스냅샷(`OrderbookPanel`) | **재사용(화면)** · 이력은 **보류** | 15분 스냅샷은 벽 지속시간·취소율을 못 잼(PRD는 1~5초) → WS 서버 단계로 |
| 실제 청산 | 브라우저 WS(Binance→Bybit, `WhaleLiquidationPanel`) | **개선** | 이력용: OKX 공개 청산 REST(최근분만) 스모크. 연속성 없으면 `missing`, 전 시장 합산 표시 금지 |
| 고래 | 온체인 이동·대량 체결(`whaleTracker`) | **신규(포지션)** | Hyperliquid `clearinghouseState`(알려진 주소만) 스모크 |
| 잠재 청산 히트맵 | 없음 | **보류(어댑터만)** | CoinGlass 미연결·비활성 |
| 옵션 | Deribit ETH 만기·맥스페인(`coinOptions`) | **개선** | BTC 추가, 행사가별 OI·PCR(OI·거래량)·명목가치. IV·스큐는 PRD대로 자료 일관성 확인 후 |
| ETF | SoSoValue 공식 API(키, Vercel) + `etf-data` 브랜치 누적 | **재사용** | PRD는 Farside 수동 또는 정식 API — 이미 정식 API 사용 중. 이용약관 표시 범위만 P0에서 재확인 |
| 경제 일정·지표 | 연준 공식 일정·`officialSchedule`·FRED·네이버 실시간·캘린더·`/event-lab` | **재사용** | FRED 지연 경고는 이미 반영(§9 PROJECT_STATUS) |
| 뉴스 | 해외 RSS·네이버·연준 RSS(`newsEvents` 사건화) | **재사용** | — |

### 2-3. 수집·품질 (PRD §4)
| 요구 | 기존 | 분류 |
|---|---|---|
| 레코드 공통 필드(event_ts, received_at, venue, market, unit, status, schema_version, is_demo, nullable) | `SourceStatus`·`StaleNotice`(화면 단위) | **신규** `lib/mi/contracts.ts` |
| 누락 null(reason), 0 대체 금지 | 앱 원칙(갱신 실패 표시) | **개선** — 레코드 수준으로 |
| 1분 버킷 coverage·gap_count | 없음 | **신규** — 단 Actions 단계는 **5분 버킷**(Bitget taker 5m 단위), 1분은 WS 단계 |
| WS 재연결·시퀀스·백필 | 브라우저 WS만 | **보류**(WS 서버 단계), 어댑터 인터페이스만 |

### 2-4. 지표 (PRD §5)
| 요구 | 기존 | 분류 |
|---|---|---|
| Signed quote delta·CVD·정규화 imbalance(현물/선물 분리) | 없음(비율만) | **신규** `lib/mi/flow.ts` — PRD §14 픽스처(+1000, 3000, +1/3) 그대로 테스트 |
| OI 변화율(base 기준, notional 분리) | 수량 기준 4분면(`derivsMulti`) | **재사용+개선** — PRD §14 OI 픽스처 |
| Funding 정산 시각·현재/확정 구분 | 8h 환산·연환산 | **개선** |
| 호가 imbalance ±0.25/0.5/1% | 50호가 스냅샷 | **개선(현재값만)** |
| ETH/BTC 상대강도 | 없음 | **신규** |
| EMA20/50/200·RSI·MACD·ATR·VWAP·거래량 | `coinAnalysis` 다중 시간대 지표 | **재사용** — 확정봉/진행봉 구분만 점검 |
| 지지·저항(pivot·전일/주 고저·VWAP·옵션 OI) + 최초 확인 시각(lookahead 방지) | `zones`(터치 강도), SMC | **개선** — `confirmed_at` 추가가 핵심 |
| 옵션 PCR·맥스페인(PRD 예제 tie 규칙) | 맥스페인 있음 | **개선** — PRD §14 예제로 tie 규칙 테스트 |
| 청산 3레이어 분리 | 실시간 청산만 | **신규** |

### 2-5. 엔진·시나리오·검증 (PRD §6·7·11)
| 요구 | 기존 | 분류 |
|---|---|---|
| 룰 기반 상태(현물 주도·숏커버·선물 주도·롱 청산·신규 숏·혼조·변동성 확대·데이터 부족) | V1 룰엔진(방향 점수) · 의사결정 엔진(실험, 그룹 가중) · ETH 체제(4레이어) | **신규 V2**(`lib/mi/engineV2/`) — V1·의사결정 엔진 무수정 |
| 방향/수급/변동성/품질 분리 등급 + 근거·반대 근거 | 의사결정 엔진의 근거 목록 | **신규**(의사결정 엔진 구조 참고만) |
| 그룹별 기여도·실험 가중치(설정 파일) | 의사결정 엔진(검증 전 임시값) | **신규** — 확률 표시 금지 |
| 3 시나리오(조건 객체·Level ID·무효화·만료) | `coinScenario`(가격 2개) | **신규** — 구조화 조건(연산자/metric_id/threshold/window/bar_close) |
| 불변 기록·+1h/+4h/+24h 평가·not_triggered·ambiguous·ungradable | 엔진 사전 기록(localStorage, 72h) · `paperJudge`(같은 봉 손절 우선) | **신규** `kl_mi_reports`·`kl_mi_scenario_evals` — **PRD 규칙(같은 봉 = ambiguous)** 적용, `paperJudge`는 무수정 |
| 기준선 비교·walk-forward | `measure-backtest-bias`·대조군 관행·`regimeEdge` | **재사용(방법론)** |
| 성능 화면(분모 명시) | `/paper` 통계 화면 | **개선**(구성 차용) |
| AI 보고서(JSON 스키마·재시도 1회·룰 폴백) | Gemini 브리핑(`verifyAi` 숫자 대조) | **개선** — `verifyAi` 방식 재사용 |

### 2-6. UI (PRD §8) — `/crypto-lab` 허브(탭)
| PRD 화면 | 기존 | 분류 |
|---|---|---|
| 1 종합 대시보드 | `/coin-analysis` 상단·`/eth` | **개선** — 허브 첫 탭, 기존 화면은 링크로 유지 |
| 2 자금 흐름 | `MultiExchangeDerivs` | **개선+신규**(CVD) |
| 3 청산·호가 | `WhaleLiquidationPanel`·`OrderbookPanel` | **개선+신규** |
| 4 고래 | 온체인 피드 | **신규** |
| 5 옵션 | `/eth` 옵션 레이어 | **개선** |
| 6 경제지표 | `/calendar`·`NextReleases`·`PastReleases`·`/event-lab` | **재사용** |
| 7 분석 이력·사후검증 | `EngineEvidence`·`/paper` | **신규** |
| 8 설정·상태 | `SourceStatus`·가드 상태 | **신규**(`kl_mi_source_health`) |
| DEMO 배너 | 없음 | **신규** — 픽스처는 테스트에서만, 화면 DEMO 모드는 만들지 않음(실데이터 없으면 N/A) |
| 다크 네이비/차콜 | Obsidian Finance × Soft 3D(라이트·다크) | **재사용**(디자인 임의 변경 금지 규칙) |

### 2-7. 알림 (PRD §12)
- 기존: 텔레그램 봇·가드·지표 알림. **P5 선택**, 기본 꺼짐. Vercel 크론 추가 없음(Actions에서 발송).

---

## 3. 추가 기능 5개

| 기능 | 기존 | 계획 |
|---|---|---|
| 변동성 체제 감지 | `regimeEdge`(추세×변동성)·`crashPrecursor`(압축)·`crashWarning` | **개선** — V2의 변동성 축(ATR 백분위·실현변동성·DVOL)으로 통합, 기존 계기판은 유지 |
| 급등·급락 원인 **후보** 분석 | 10-24 급락 해부(수작업 연구)·`crashPrecursor` | **신규** — 큰 움직임 구간마다 현물/선물 CVD·OI Δ·청산·펀딩·발표 일정·뉴스를 같은 창에서 나란히. **'원인'이 아니라 '동시에 관측된 후보'**로 표기(PRD §7 원인 단정 금지) |
| 경제지표 전후 시장 변화 | `/event-lab`(1분봉 이벤트 스터디)·`releaseReaction` | **개선** — 가격에 더해 CVD·OI·청산을 `kl_mi_` 이력이 쌓인 구간부터 추가. 이력 없는 과거는 N/A |
| 현물·선물 CVD 비교 | 없음 | **신규** — 같은 창·정규화 imbalance 나란히, 절대값 비교로 단정 금지 |
| 분석 시나리오 사후 검증 | 엔진 사전 기록(로컬) | **신규** — `kl_mi_scenario_evals`(서버, 불변) |

---

## 4. 데이터 수집 설계 (결정 3)

```
GitHub Actions mi-collect.yml (15분, 동시 실행 방지)
  └ scripts/miCollect.mts
      ├ adapters/bitget.ts   candles·taker 5m·OI·funding·orderbook 현재값
      ├ adapters/okx.ts      청산 최근분(스모크 통과 시)
      ├ adapters/hyperliquid.ts  watchlist 포지션·청산가
      ├ adapters/deribit.ts  옵션 요약
      ├ lib/mi/flow.ts·oi.ts·levels.ts (순수 계산)
      ├ lib/mi/engineV2 + V1(coinAnalysis 판정을 오프라인 호출 — coinBacktest 방식)
      └ Sink(SupabaseSink) → mi_* 테이블  ← 나중에 WsCollector가 같은 Sink 사용
```
- **간격 15분 권장**: GitHub 예약 실행은 수~수십 분 지각이 흔함(가드 '확인 지연' 경험). 5분은 겹침·누락만 늘림. 각 실행이 직전 마지막 버킷부터 **REST 백필**해 빈칸을 메우고, 메울 수 없으면 `gap`으로 남김.
- **연속성 규칙**: 캔들·taker 5m·OI 히스토리처럼 REST로 과거 조회 가능한 것만 백필. 체결 단위 CVD·청산 이벤트처럼 최근 N건만 주는 피드는 범위를 넘으면 `missing(reason)`.
- **Vercel CPU**: V1 비교를 위해 배포된 `/api/coin-analysis`를 15분마다 부르면 월 CPU 4h 한도를 크게 먹는다 → **V1·V2 모두 Actions 안에서 계산**. Vercel은 `kl_mi_` 읽기 라우트만(CDN 캐시).
- **Actions 비용**: public 저장소라 표준 러너 무료. ⚠ **public 저장소의 예약 워크플로는 60일간 저장소 활동이 없으면 자동 비활성화**됨 → 상태 화면에 '마지막 성공' 표시.
- **저장량**: 2심볼 × 현물/선물 × 5분 = 하루 약 1,150행 + 스냅샷 2×96 — 수 MB/월 수준. 원시 체결 저장 안 함. Supabase 공용 프로젝트(무료 한도 500MB, 다른 앱과 공유) 실측은 P0.

## 5. DB 스키마 (PRD §9 → 기존 DB에 `kl_mi_` 접두, 기존 테이블 무변경)

| PRD 테이블 | 계획 | 비고 |
|---|---|---|
| instruments | `kl_mi_instruments` | venue·market·multiplier·settlement |
| candles | **만들지 않음** | Bitget REST로 언제든 재조회(기존 방식) |
| flow_buckets | `kl_mi_flow_buckets` | 5m, delta·cvd·total·coverage·gap |
| oi_samples · funding_samples | `kl_mi_oi_samples` · `kl_mi_funding_samples` | |
| orderbook_metrics | `kl_mi_orderbook_metrics`(15분 스냅샷, '스냅샷' 명시) | 벽 지속시간은 WS 단계 |
| liquidation_events | `kl_mi_liq_events` | provider·scope·coverage |
| liquidation_model_levels | `kl_mi_liq_model_levels`(테이블만, 비어 있음) | CoinGlass 어댑터용 |
| whale_watchlist / positions | `kl_mi_whale_watchlist` / `kl_mi_whale_positions` | 알려진 주소만, user_id 없음(1인) |
| option_snapshots | `kl_mi_option_snapshots` | |
| macro_events | **만들지 않음** | 기존 일정 코드 재사용, 평가 때 참조 시각만 기록 |
| metric_snapshots · price_levels | `kl_mi_snapshots` · `kl_mi_levels` | snapshot hash |
| analysis_reports | `kl_mi_reports` | 불변(UPDATE 금지 트리거) |
| scenario_evaluations | `kl_mi_scenario_evals` | |
| data_source_health | `kl_mi_source_health` | |
| event_trades · alerts | **보류** | WS 단계 / 알림 단계 |
- RLS 켜고 anon·authenticated 정책 없음(= service role만). 마이그레이션 파일 1개 `supabase/migrations/2026-12-xx-market-intel.sql` — **실행은 사용자 승인 후 SQL Editor**.

## 6. V2 엔진 설계 (결정 2)
- 입력: `kl_mi_snapshots`(지표 값 + metric_id + 시각 + 품질). 출력: `{ direction(실험), flowType: spot_led|futures_led|mixed|unknown, regime: short_covering|long_liquidation|new_shorts|spot_demand|futures_led_rally|mixed|vol_expansion|insufficient_data, volatility, quality, evidence[], counter_evidence[], scenarios[3] }`.
- 판정 문턱: 히스토리 충분하면 z-score/백분위, 부족하면 **미판정**(PRD §6). 가중치는 `lib/mi/engineV2/config.ts`(실험값, 변경은 버전 올림).
- 시나리오: 상승·횡보·하락 각각 조건 객체·Level ID·무효화(확정봉 기준)·만료(1h/4h/24h). 가격 후보는 '다음 관측 레벨'이지 목표가가 아님.
- **V1 vs V2 비교** — `docs/crypto-lab/V2_PREREG.md`를 **결과 보기 전 커밋**: 같은 스냅샷 시각·같은 평가 창(+1h/+4h/+24h)·기준선(항상 횡보·직전 추세·V1)·지표(방향 적중, 시나리오 달성, not_triggered/ambiguous/ungradable 비율, 분모 명시). 과거 구간 백테스트(walk-forward, 비용·lookahead 검사) + 선행 기록 둘 다. 결과가 기준선과 같으면 '우위 없음'을 그대로 공시.

## 7. 복기 연결 (요청 5)
- `/journal` 매매(코인·진입 시각)에 **진입 직전 `kl_mi_snapshots`의 체제·시나리오** 읽기 전용 표시('진입 당시 시장 상태').
- 모의 선행테스트는 종료(12-18) — 연결 대상은 `kl_mi_scenario_evals`와 기존 엔진 기록(`EngineEvidence`). `paperJudge`·`paper-trades.json` 무수정.

---

## 8. 변경 파일 목록 (예정)

**신규**: `lib/mi/{contracts,flow,oi,funding,orderbook,levels,options,liquidations,whales,volatility,causeCandidates}.ts` · `lib/mi/adapters/{bitget,okx,hyperliquid,deribit,coinglass(비활성)}.ts` · `lib/mi/sink/{supabase,memory}.ts` · `lib/mi/engineV2/{index,regime,scenarios,config}.ts` · `lib/mi/eval/{evaluate,baselines}.ts` · `scripts/{miCollect,miEvaluate,miBacktestV1V2}.mts` · `.github/workflows/mi-collect.yml` · `supabase/migrations/2026-12-xx-market-intel.sql` · `app/crypto-lab/{page,layout}.tsx`(+탭) · `app/api/mi/{summary,flow,derivatives,orderbook,liquidations,options,whales,history,health}/route.ts` · `components/crypto-lab/*` · `tests/mi*.test.ts` + `tests/fixtures/mi/*` · `docs/crypto-lab/{DATA_DICTIONARY,SMOKE_TEST,V2_PREREG,ADR-001-collection}.md`

**수정(최소)**: `lib/menu.ts`(메뉴 1줄) · `app/coin-analysis/page.tsx`·`app/eth/page.tsx`(허브 링크만) · `app/journal/page.tsx`(진입 당시 시장 상태 칸) · `package.json`(test 체인·zod) · `sitemap.ts` · `tests/gate.test.ts`(새 라우트 검사 목록) · `.github/workflows/`에 새 파일 추가만

**무수정**: `lib/coinAnalysis.ts`·`lib/intel/*`·`lib/coinSignalModes.ts`·`lib/paperJudge.ts`·`data/*`·주식 전체·`kl_sync`·가드 테이블·`vercel.json`·`middleware.ts`(공개 시장 데이터만 다루면)

## 9. 단계별 계획

| 단계 | 내용 | 완료 조건 | 승인 |
|---|---|---|---|
| **P0 설계·검증** | `npm ci`·Next 16 문서 · 데이터 사전 · **스모크 테스트**(미국 러너에서 Bitget fills/taker 범위, OKX 청산, Hyperliquid, Deribit, Binance 차단 여부 — 30분 연속은 로컬) · ADR(수집·DB) · 마이그레이션 초안 · TASK.md | 소스별 사용 가능/불가 표, 불가 소스 disabled 확정 | — |
| **P1 무료 MVP 수집** | 계약·순수 계산(CVD·OI·펀딩·호가·ETH/BTC) + PRD §14 픽스처 테스트 · Bitget 어댑터 · Sink · `miCollect` 로컬 실행 | 테스트 통과, 로컬 수집 1시간 실측 | **마이그레이션 실행**, **mi-collect.yml 켜기** |
| **P2 화면** | `/crypto-lab` 종합·자금 흐름·설정/상태 탭, 출처·as-of·N/A 배지, 1440/390/320px | 넘침 0·콘솔 0, 주식 화면 회귀 0 | — |
| **P3 파생 심층** | 청산 3레이어(실제·추적 지갑·모델 비활성) · Hyperliquid watchlist · 옵션 PCR·맥스페인(BTC 추가) · 경제지표 전후 확장 · 급등락 후보 | 각 카드 실데이터 대조 1회 | 감시 주소 목록 |
| **P4 V2·검증** | `V2_PREREG.md` 커밋 → V2 · 시나리오 · 평가기(+1h/+4h/+24h) · V1 오프라인 판정 · 과거 백테스트(walk-forward) · 이력/성능 탭 · 복기 연결 | 사전 등록 이후 결과 공시, 사후 수정 불가 테스트 | 사전 등록 내용 |
| **P5 AI·알림(선택)** | Gemini JSON 보고서(스키마·재시도·룰 폴백·숫자 대조) · 텔레그램 알림(기본 꺼짐) | AI 키 없이 룰 보고서 정상 | 알림 켜기 |
| **P6 통합** | 전체 tsc·test·build·헤드리스(`/api/sync` 차단) · 리뷰 → main 병합·push | 회귀 0 | **병합·push·배포** |
| (이후) | WS 상시 수집 서버 · CoinGlass | — | **유료·호스팅 비용** |

## 10. 위험과 대응
1. **미국 러너 지역 차단** — Binance·Bybit는 Actions에서 막힐 가능성 높음 → Bitget 중심, 막힌 소스는 disabled(우회 수집 금지, PRD §3).
2. **Bitget 현물 테이커 데이터 부재 가능성** — 현물 CVD를 체결 조회로만 만들 수 있으면 15분 간격으로는 누락이 생김 → coverage로 표시, 필요 시 WS 단계로.
3. **예약 실행 지각·60일 자동 비활성화** — 상태 탭에 마지막 성공 시각, 지연 시 데이터 부족 판정.
4. **측정 결론** — 미시 데이터(호가·청산·OI)는 11월 연구에서 표본 밖 48~52%였다. V2는 이 결과를 뒤집는다는 전제 없이 사전 등록·기준선 비교로 판단.
5. **공용 Supabase** — 다른 앱(리듬로그 크론)과 같은 프로젝트. `kl_mi_` 접두·별도 마이그레이션으로 격리, 용량 실측.

## 11. 남은 작은 결정 (기본값으로 진행 가능)
- 수집 간격 **15분**(기본) — 10분 원하면 변경.
- **zod** 의존성 추가(기본: 추가).
- CHORE `1ebc26b` push 여부 — 기본: 개발 시작 전 승인 받아 먼저 push.
