# CRYPTO LAB 데이터 사전 (P0 초안)

> PRD §4·§5·§9 기준. 저장은 UTC, 화면만 KST. 값이 없으면 `null` + `null_reason`(0으로 채우지 않음). 테이블은 기존 Supabase 프로젝트에 `kl_mi_` 접두로만 추가.

## 1. 공통 규칙
| 항목 | 규칙 |
|---|---|
| 시각 | `event_ts`(공급자 이벤트 시각, UTC) · `received_at`(수집 시각, UTC) · 버킷은 시작 시각(`bucket_ts`) 기준 `[ts, ts+interval)` |
| 출처 | `venue`(bitget·okx·deribit·hyperliquid…) · `market`(spot·perp·option) · `instrument`(공급자 원래 심볼) · `source_path`(엔드포인트 경로) |
| 품질 | `data_status`: `ok`(완전) · `partial`(일부 누락, coverage<1) · `missing`(없음) · `stale`(신선도 초과) · `disabled`(소스 꺼짐) |
| 버전 | `schema_version`(레코드 형식) · 계산 결과엔 `calc_version` |
| 단위 | `unit` 명시: `base`(코인 수량) · `quote_usdt` · `usd` · `contracts` · `pct` · `rate_per_interval`. **USDT ≠ USD** |
| 데모 | `is_demo` — 운영 테이블엔 항상 false. 픽스처는 테스트 폴더에만 |

## 2. 원천 필드 매핑

### Bitget 체결 → 흐름 버킷
| 원천 | 의미 | 매핑 |
|---|---|---|
| `tradeId` | 체결 ID(문자열, 증가) | 버킷의 `first_trade_id`·`last_trade_id`, 중복 제거 키 |
| `side` | `buy`/`sell` — **taker 방향으로 해석**(공식 문구 재확인 필요, SMOKE_TEST §4) | buy=+1, sell=−1 |
| `price` · `size` | 체결가 · 수량(base) | quote = size × price |
| `ts` | 체결 시각(ms) | 버킷 배정 |

### 기타
| 공급자 | 필드 | 의미·단위 |
|---|---|---|
| Bitget OI | `openInterestList[].size` | **코인 수량(base)**, 현재값만 |
| Bitget 펀딩 | `fundingRate` · `fundingRateInterval` · `nextUpdate` | 정산 1회당 비율 · 정산 간격(시간) · 다음 정산 시각 → '현재(예정)' / `history-fund-rate` = '확정' |
| OKX 청산 | `details[].bkPx` · `sz` · `side` · `posSide` · `ts` | 파산가 · 계약 수(→ 계약 크기로 base 환산 필요) · 청산 주문 방향 · 청산된 포지션 방향 |
| Deribit | `instrument_name`(예: `BTC-26DEC26-100000-C`) · `open_interest` · `mark_price` · `underlying_price` · `volume` | 만기·행사가·콜풋 파싱 · OI(옵션 계약 수=코인 1개 단위) · mark는 **기초자산 단위 가격**(인버스) |
| Hyperliquid | `position.coin` · `szi` · `entryPx` · `positionValue` · `liquidationPx` · `leverage` | 부호 있는 수량(+롱/−숏) · USD(USDC) 기준 · 청산가 없으면 null |

## 3. 지표 정의 (PRD §5 그대로, 테스트로 고정)
| metric_id | 정의 | 단위 | 테스트 픽스처 |
|---|---|---|---|
| `flow.delta_quote` | Σ side_i × size_i × price_i | quote_usdt | 매수 2 ETH×1000, 매도 1 ETH×1000 → **+1000** |
| `flow.total_quote` | Σ size_i × price_i | quote_usdt | → **3000** |
| `flow.imbalance` | delta / total (total=0이면 null) | 비율 −1~+1 | → **+1/3** |
| `flow.cvd_session` | 00:00 UTC부터 delta 누적 | quote_usdt | 누락 버킷이 있으면 그 이후 `partial` |
| `flow.delta_{5m,15m,1h,4h}` | 롤링 창 delta 합 | quote_usdt | 창 안 coverage<1이면 `partial` |
| `oi.change_pct_{w}` | (OI_now − OI_prev)/OI_prev × 100, **base 기준** | pct | 100→110 → **+10%**, notional 상승만으로 증가 판정 금지 |
| `funding.rate_8h` | rate × 8 / interval_h | pct | 거래소 간 비교용 |
| `book.imbalance_{0.25,0.5,1}` | (bid_notional − ask_notional)/(합), 중간가 ±band | 비율 | 15분 스냅샷 |
| `rel.ethbtc` | Bitget ETHBTC 현물 마지막 체결가 | BTC | 직접 페어 기준 |
| `opt.pcr_oi` · `opt.pcr_vol` | Put OI / Call OI · 거래량 기준 | 비율 | Call OI=0이면 null |
| `opt.max_pain` | 만기별, 후보 정산가마다 OI 가중 총 내재가치 최소 | 가격 | 100C OI1 + 110P OI1 → [100,110] 구간 동일 10 — **tie는 낮은 가격 선택 규칙 + 동률 구간 함께 표시** |
| `vol.dvol` | Deribit DVOL | 지수 | — |
| `liq.actual_{side}_{w}` | 관측된 실제 청산 합(공급자 범위) | quote_usdt | 범위 밖 합산 금지 |
| `liq.tracked_wallet_px` | 추적 지갑 liquidationPx 분포 | 가격 | 주소 수·합계 명시 |

## 4. 테이블 (마이그레이션 초안 `supabase/migrations/DRAFT-2026-12-market-intel.sql`)
`kl_mi_instruments` · `kl_mi_flow_buckets` · `kl_mi_oi_samples` · `kl_mi_funding_samples` · `kl_mi_orderbook_metrics` · `kl_mi_liq_events` · `kl_mi_liq_coverage`(이어 받기 연속성) · `kl_mi_liq_model_levels`(빈 테이블, 유료 어댑터용) · `kl_mi_whale_watchlist` · `kl_mi_whale_positions` · `kl_mi_option_snapshots` · `kl_mi_snapshots` · `kl_mi_levels` · `kl_mi_reports` · `kl_mi_scenario_evals` · `kl_mi_source_health` · `kl_mi_collect_runs`
- 만들지 않음: 원시 체결(집계만) · 캔들(Bitget에서 재조회) · 경제 일정(기존 코드) · 알림(P5).

## 5. 신선도 기준 (설정값, PRD §4 예시를 15분 수집에 맞춤)
| 데이터 | stale 기준 |
|---|---|
| 흐름 버킷·OI·펀딩·호가 | 마지막 버킷 끝이 **30분** 넘게 지남(15분 주기 × 2) |
| 옵션·DVOL | 60분 |
| 고래 포지션 | 30분 |
| 청산(OKX) | 이어 받기가 끊기면 그 구간 `missing` |
| ETF·거시 | 기존 화면 규칙(expected_next_update) 그대로 |
