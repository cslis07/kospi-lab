-- ⚠ DRAFT — 실행하지 말 것(사용자 승인 전). P0 초안 2026-12-18, 브랜치 feat/crypto-lab.
-- KOSPI LAB · CRYPTO LAB(Market Intelligence) 수집·분석 저장소.
--
-- ⚠ 이 Supabase 프로젝트는 다른 앱과 공용 → 접두사 kl_mi_ (기존 kl_sync·가드 행은 건드리지 않는다).
-- ⚠ 쓰기는 GitHub Actions(service_role), 읽기는 Vercel 서버 라우트(service_role). 브라우저 직접 접근 없음
--    → RLS 켜고 정책 없음(= anon/authenticated 전면 차단), kl_sync 와 같은 방식.
-- 시각은 전부 timestamptz(UTC). 값이 없으면 null + null_reason(0 으로 채우지 않음).

-- 1) 상품
create table if not exists public.kl_mi_instruments (
  id            text primary key,                 -- 예: bitget:perp:ETHUSDT
  venue         text not null,                    -- bitget | okx | deribit | hyperliquid
  market        text not null check (market in ('spot','perp','option')),
  symbol        text not null,                    -- 공급자 원래 심볼
  base          text not null,
  quote         text not null,                    -- USDT 와 USD 구분
  multiplier    numeric,                          -- 계약 크기(base 단위), 현물은 1
  settlement    text,                             -- linear | inverse
  enabled       boolean not null default true,
  unique (venue, market, symbol)
);

-- 2) 체결 흐름 5분 버킷(원시 체결은 저장하지 않음)
create table if not exists public.kl_mi_flow_buckets (
  instrument_id   text not null references public.kl_mi_instruments(id),
  interval_sec    int  not null default 300,
  bucket_ts       timestamptz not null,           -- [bucket_ts, bucket_ts+interval)
  buy_quote       numeric,                        -- Σ 매수 주도 size×price (USDT)
  sell_quote      numeric,
  delta_quote     numeric,                        -- buy − sell
  total_quote     numeric,
  buy_base        numeric,
  sell_base       numeric,
  trade_count     int,
  first_trade_id  text,
  last_trade_id   text,
  coverage        numeric check (coverage between 0 and 1),  -- 1 = 버킷 전체를 이어 받음
  gap_count       int not null default 0,
  data_status     text not null check (data_status in ('ok','partial','missing','stale','disabled')),
  null_reason     text,
  source_path     text not null,
  schema_version  int not null default 1,
  received_at     timestamptz not null default now(),
  primary key (instrument_id, interval_sec, bucket_ts)
);

-- 3) 샘플(OI·펀딩·호가) — 실행 시점 값, 과거 백필 불가 구간은 행 없음(보간 금지)
create table if not exists public.kl_mi_oi_samples (
  instrument_id  text not null references public.kl_mi_instruments(id),
  event_ts       timestamptz not null,
  oi_base        numeric,                         -- 코인 수량
  oi_contracts   numeric,
  notional_quote numeric,                         -- 참고용(가격 영향 포함)
  data_status    text not null,
  null_reason    text,
  source_path    text not null,
  received_at    timestamptz not null default now(),
  primary key (instrument_id, event_ts)
);

create table if not exists public.kl_mi_funding_samples (
  instrument_id   text not null references public.kl_mi_instruments(id),
  event_ts        timestamptz not null,
  kind            text not null check (kind in ('current','settled')),  -- 예정(현재) vs 확정
  rate            numeric,                        -- 정산 1회당
  interval_hours  numeric,
  next_funding_at timestamptz,
  data_status     text not null,
  source_path     text not null,
  received_at     timestamptz not null default now(),
  primary key (instrument_id, kind, event_ts)
);

create table if not exists public.kl_mi_orderbook_metrics (
  instrument_id  text not null references public.kl_mi_instruments(id),
  event_ts       timestamptz not null,
  band_pct       numeric not null,                -- 0.25 | 0.5 | 1
  bid_notional   numeric,
  ask_notional   numeric,
  imbalance      numeric,
  best_bid       numeric,
  best_ask       numeric,
  depth_levels   int,                             -- 받은 호가 단계 수(스냅샷 한계 표시)
  data_status    text not null,
  source_path    text not null,
  received_at    timestamptz not null default now(),
  primary key (instrument_id, event_ts, band_pct)
);

-- 4) 청산: 실제 이벤트 / 모델 레벨 / 추적 지갑(=whale_positions.liquidation_px) — 서로 다른 테이블
create table if not exists public.kl_mi_liq_events (
  provider       text not null,                   -- okx
  instrument_id  text not null references public.kl_mi_instruments(id),
  event_key      text not null,                   -- 공급자 이벤트 식별(없으면 ts+px+sz 해시)
  event_ts       timestamptz not null,
  liquidated_side text,                           -- long | short (청산된 포지션 방향)
  px             numeric,
  size_base      numeric,
  notional_quote numeric,
  scope          text not null,                   -- 예: 'okx public feed, ETH-USDT swap'
  received_at    timestamptz not null default now(),
  primary key (provider, event_key)
);

create table if not exists public.kl_mi_liq_coverage (      -- 이어 받기 연속성 기록
  provider     text not null,
  instrument_id text not null references public.kl_mi_instruments(id),
  from_ts      timestamptz not null,
  to_ts        timestamptz not null,
  status       text not null check (status in ('ok','missing')),
  primary key (provider, instrument_id, from_ts)
);

create table if not exists public.kl_mi_liq_model_levels (  -- 유료 공급자용(현재 비어 있음)
  provider       text not null,
  symbol         text not null,
  as_of          timestamptz not null,
  level_px       numeric not null,
  intensity      numeric,
  intensity_unit text not null,                   -- 공급자 정의 그대로(달러 환산 금지)
  scope          text not null,
  primary key (provider, symbol, as_of, level_px)
);

-- 5) 고래(알려진 공개 주소만)
create table if not exists public.kl_mi_whale_watchlist (
  address  text primary key,
  venue    text not null default 'hyperliquid',
  label    text,
  enabled  boolean not null default true,
  added_at timestamptz not null default now()
);

create table if not exists public.kl_mi_whale_positions (
  address         text not null references public.kl_mi_whale_watchlist(address),
  coin            text not null,
  event_ts        timestamptz not null,
  signed_size     numeric,                        -- +롱 / −숏
  entry_px        numeric,
  liquidation_px  numeric,                        -- 공급자 제공값, 없으면 null
  position_value  numeric,                        -- USD(USDC)
  leverage        numeric,
  source_path     text not null,
  primary key (address, coin, event_ts)
);

-- 6) 옵션(만기·행사가 단위 스냅샷)
create table if not exists public.kl_mi_option_snapshots (
  venue           text not null default 'deribit',
  instrument_name text not null,
  event_ts        timestamptz not null,
  currency        text not null,
  expiry          timestamptz not null,
  strike          numeric not null,
  option_type     text not null check (option_type in ('call','put')),
  open_interest   numeric,
  volume          numeric,
  mark_price      numeric,                        -- 기초자산 단위(인버스) — 단위 주의
  mark_iv         numeric,
  underlying_price numeric,
  primary key (venue, instrument_name, event_ts)
);

-- 7) 분석 스냅샷·레벨·보고서·평가(불변)
create table if not exists public.kl_mi_snapshots (
  id              uuid primary key default gen_random_uuid(),
  symbol          text not null,                  -- ETHUSDT | BTCUSDT
  as_of           timestamptz not null,
  metrics         jsonb not null,                 -- {metric_id: {value, unit, as_of, status, source}}
  data_quality    jsonb not null,
  snapshot_hash   text not null,
  schema_version  int not null default 1,
  created_at      timestamptz not null default now(),
  unique (symbol, as_of)
);

create table if not exists public.kl_mi_levels (
  id            uuid primary key default gen_random_uuid(),
  snapshot_id   uuid not null references public.kl_mi_snapshots(id),
  price         numeric not null,
  level_type    text not null,                    -- support | resistance | vwap | prev_high …
  method        text not null,
  timeframe     text,
  source_refs   jsonb,
  confirmed_at  timestamptz not null              -- 최초 확인 시각(lookahead 방지)
);

create table if not exists public.kl_mi_reports (
  id                uuid primary key default gen_random_uuid(),
  snapshot_id       uuid not null references public.kl_mi_snapshots(id),
  engine            text not null check (engine in ('v1','v2','baseline_ranging','baseline_trend')),
  generated_at      timestamptz not null,
  horizon           text not null,                -- 1h | 4h | 24h
  structured_report jsonb not null,               -- 방향(실험)·체제·시나리오·근거·반대 근거
  rule_version      text not null,
  model_version     text,                         -- LLM 미사용이면 null
  report_hash       text not null,
  created_at        timestamptz not null default now()
);

create table if not exists public.kl_mi_scenario_evals (
  report_id         uuid not null references public.kl_mi_reports(id),
  scenario_kind     text not null check (scenario_kind in ('bullish','ranging','bearish','direction')),
  evaluation_window text not null,                -- +1h | +4h | +24h
  triggered_at      timestamptz,
  outcome           text not null check (outcome in ('hit','miss','not_triggered','ambiguous','ungradable')),
  max_favorable     numeric,
  max_adverse       numeric,
  observed_metrics  jsonb,
  evaluated_at      timestamptz not null default now(),
  evaluator_version text not null,
  primary key (report_id, scenario_kind, evaluation_window)
);

-- 8) 운영 상태
create table if not exists public.kl_mi_source_health (
  provider        text not null,
  feed            text not null,
  last_event_at   timestamptz,
  last_success_at timestamptz,
  state           text not null,                  -- ok | degraded | down | disabled
  gap_count       int not null default 0,
  error_code      text,
  updated_at      timestamptz not null default now(),
  primary key (provider, feed)
);

create table if not exists public.kl_mi_collect_runs (
  id           uuid primary key default gen_random_uuid(),
  started_at   timestamptz not null,
  finished_at  timestamptz,
  runner       text not null,                     -- github-actions | local | ws-worker
  ok           boolean,
  summary      jsonb
);

-- 불변 기록: 보고서·스냅샷은 UPDATE/DELETE 금지(사후 수정 방지, PRD §11)
create or replace function public.kl_mi_forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception 'kl_mi: % is append-only', tg_table_name;
end $$;

drop trigger if exists kl_mi_reports_immutable on public.kl_mi_reports;
create trigger kl_mi_reports_immutable before update or delete on public.kl_mi_reports
  for each row execute function public.kl_mi_forbid_change();
drop trigger if exists kl_mi_snapshots_immutable on public.kl_mi_snapshots;
create trigger kl_mi_snapshots_immutable before update or delete on public.kl_mi_snapshots
  for each row execute function public.kl_mi_forbid_change();
drop trigger if exists kl_mi_levels_immutable on public.kl_mi_levels;
create trigger kl_mi_levels_immutable before update or delete on public.kl_mi_levels
  for each row execute function public.kl_mi_forbid_change();

-- 조회 인덱스
create index if not exists kl_mi_flow_ts_idx on public.kl_mi_flow_buckets (bucket_ts desc);
create index if not exists kl_mi_liq_ts_idx on public.kl_mi_liq_events (instrument_id, event_ts desc);
create index if not exists kl_mi_reports_snap_idx on public.kl_mi_reports (snapshot_id);
create index if not exists kl_mi_snapshots_sym_idx on public.kl_mi_snapshots (symbol, as_of desc);

-- RLS: 켜두고 정책 없음 = service_role 외 전면 차단
alter table public.kl_mi_instruments       enable row level security;
alter table public.kl_mi_flow_buckets      enable row level security;
alter table public.kl_mi_oi_samples        enable row level security;
alter table public.kl_mi_funding_samples   enable row level security;
alter table public.kl_mi_orderbook_metrics enable row level security;
alter table public.kl_mi_liq_events        enable row level security;
alter table public.kl_mi_liq_coverage      enable row level security;
alter table public.kl_mi_liq_model_levels  enable row level security;
alter table public.kl_mi_whale_watchlist   enable row level security;
alter table public.kl_mi_whale_positions   enable row level security;
alter table public.kl_mi_option_snapshots  enable row level security;
alter table public.kl_mi_snapshots         enable row level security;
alter table public.kl_mi_levels            enable row level security;
alter table public.kl_mi_reports           enable row level security;
alter table public.kl_mi_scenario_evals    enable row level security;
alter table public.kl_mi_source_health     enable row level security;
alter table public.kl_mi_collect_runs      enable row level security;
