# P0 공개 API 스모크 테스트 결과

> 실행 2026-12-18 10:04~10:10 KST · **이 Mac(한국 IP)에서만 실행** · 키 없음·읽기 전용 · 스크립트 `.tmpcheck/smoke{,2,3}.mjs`(커밋 안 함)
> ⚠ **GitHub Actions(미국 러너)에서의 결과는 아직 없음** — 미국 IP 차단 여부는 워크플로를 실제로 돌려야 확인된다(아래 §4, 승인 필요).

## 1. 핵심 결론
1. **CVD는 Bitget 체결 내역으로 정확히 만들 수 있다.** 확정 1분봉 3개씩(현물·선물 ETHUSDT)에서 `fills-history` 체결 수량 합계 = 캔들 거래량, **비율 1.0000(6/6)**. 체결마다 `side`(buy/sell)·`price`·`size`·`tradeId`가 있어 PRD §5.1 signed quote delta를 그대로 계산 가능.
2. **Bitget `taker-buy-sell`(5m 집계)은 CVD 원천으로 쓰지 않는다.** 같은 5분 구간에서 매수+매도 55.3 vs 캔들 거래량 3,445 ETH — 전체 거래량이 아니다(정의 미확인). 기존 코인 분석은 이 값을 '비율'로만 써 왔다 → 기존 화면은 그대로 두고 새 CVD는 체결 기준.
3. **백필 범위**: Bitget 선물 체결 약 **7일**(−8일 요청 시 400 "Start time is greater than end time"), 현물 체결 **8일 이상**(−8일 정상). Actions가 몇 시간~며칠 멈춰도 7일 안이면 정확히 복구 가능, 그 이상은 `missing`.
4. **실제 청산(OKX 공개)은 최근분만** — 1회 100건(약 45분), `after` 페이지 넘김으로 과거 조회 가능하나 보존 범위는 공급자 기준 미확인. 15분마다 이어 받으면 연속성 유지, 놓친 구간은 `partial/missing`. **OKX 한 거래소의 청산일 뿐 전체 시장이 아님**을 표시해야 함.
5. **Hyperliquid 공개 포지션 가능** — `clearinghouseState(user)`가 코인·방향(szi 부호)·진입가·포지션 가치·레버리지·**liquidationPx** 제공. 단, 알려진 주소를 넣어야 함(자동 발견 없음 — PRD §4와 일치). 감시 주소 목록은 사용자 결정 필요.
6. **옵션(Deribit)·DVOL 무키 정상** — BTC 옵션 1,058종목(행사가·만기·OI·mark·IV 계열), ETH DVOL 1시간봉 7일.

## 2. 엔드포인트별 결과

| 소스 | 엔드포인트 | 결과 | 스키마/범위 | 용도 |
|---|---|---|---|---|
| Bitget 현물 캔들 | `/api/v2/spot/market/candles` 1min | ✅ 153ms | 8열(ts,o,h,l,c,baseVol,quoteVol,usdtVol) | 가격·검증 |
| Bitget 선물 캔들 | `/api/v2/mix/market/candles` 1m | ✅ | 7열(ts,o,h,l,c,baseVol,quoteVol) | 가격·검증 |
| Bitget 선물 taker 5m | `/api/v2/mix/market/taker-buy-sell` | ✅ 단 **30행(2.5h) 고정**, start/end 무시 | sellVolume,buyVolume,ts — **거래량과 불일치** | ❌ CVD 원천 아님 |
| Bitget 현물 체결 | `/api/v2/spot/market/fills-history` (startTime+endTime+idLessThan) | ✅ −8일까지 | tradeId,side,price,size,ts | ✅ 현물 CVD |
| Bitget 선물 체결 | `/api/v2/mix/market/fills-history` | ✅ −6일 / ❌ −8일 | tradeId,price,size,side,ts | ✅ 선물 CVD |
| Bitget OI | `/api/v2/mix/market/open-interest` | ✅ 현재값만 | openInterestList[{symbol,size(코인 수량)}],ts | 15분 샘플(과거 백필 불가) |
| Bitget 펀딩 | `current-fund-rate` / `history-fund-rate` | ✅ | fundingRate·fundingRateInterval·nextUpdate / 확정분 100건(약 1개월) | 현재·확정 분리 |
| Bitget 호가 | 선물 `merge-depth` · 현물 `orderbook` | ✅ | bids·asks·ts | 15분 스냅샷(벽 지속시간 불가) |
| Bitget ETHBTC | 현물 `tickers?symbol=ETHBTC` | ✅ | lastPr·24h 고저·거래량 | 직접 페어 상대강도 |
| OKX 청산 | `/api/v5/public/liquidation-orders` SWAP ETH | ✅ 100건≈45분 | bkPx,bkLoss,posSide,side,sz,ts | 실제 청산(OKX 범위) |
| OKX 현물 taker 5m | `rubik/stat/taker-volume` SPOT | ✅ 576행=48h, begin/end 범위 지정 시 "Illegal time range" | [ts,sell,buy] | 교차 검증용(보조) |
| OKX 선물 taker 5m | 같음 CONTRACTS | ✅ 72행=6h | [ts,sell,buy] 단위 USD 추정(미확인) | 보조 |
| OKX OI 5m | `rubik/stat/contracts/open-interest-volume` | ✅ 48h | [ts,oi,vol] | OI 히스토리 백필(OKX 범위) |
| Deribit 옵션 | `get_book_summary_by_currency` BTC option | ✅ 341ms, 1,058종목 | instrument_name,open_interest,mark_price,volume,underlying_price… | PCR·맥스페인·행사가별 OI |
| Deribit DVOL | `get_volatility_index_data` ETH 1h | ✅ 7일 169행 | [ts,o,h,l,c] | 변동성 체제 |
| Hyperliquid | `info` metaAndAssetCtxs / vaultDetails / clearinghouseState | ✅ | position{coin,szi,entryPx,positionValue,leverage,liquidationPx,…} | 고래 포지션·추적 지갑 청산가 |
| Binance 현물·선물 클라인 | `api/v3/klines` · `fapi/v1/klines` | ✅(한국 IP) | 12열(테이커 매수량 포함) | **미국 러너 불확실** — 보조 |
| Bybit 클라인 | `v5/market/kline` | ✅(한국 IP) | 7열 | **미국 러너 불확실** — 보조 |

## 3. 수집량 추정 (설계 입력)
- ETH 선물 체결: 바쁜 1분 1,100~1,250건 → 15분당 약 5천~1만 5천 건 → `fills-history` 1,000건/호출 기준 **실행당 5~20회**(BTC는 더 많을 수 있음 — 미측정). 현물은 1분 150~400건.
- 원시 체결은 저장하지 않고 **5분 버킷으로 집계해 저장**(PRD §4 짧은 TTL 원칙과 일치). 체결 ID 범위(첫·끝 tradeId)와 건수를 버킷에 함께 저장해 중복·누락 검사.

## 4. 남은 스모크 (승인 필요)
- **미국 러너 접근성**: `workflow_dispatch` 전용 스모크 워크플로를 `feat/crypto-lab` 브랜치에 넣고 수동 실행 1회 → Bitget·OKX·Deribit·Hyperliquid·Binance·Bybit 상태 코드만 기록. 브랜치 push가 필요(main 아님, 운영 배포 없음 — Vercel 미리보기 빌드는 생길 수 있음).
- **30분 연속 수집**(PRD §14 live 배지 조건): P1 수집기 완성 뒤 로컬에서.
- Bitget 체결 `side`가 **taker 방향**인지 공식 문서 문구로 재확인(합계 일치는 확인됐으나 부호 정의는 문서 근거 필요).
