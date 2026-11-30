-- Task 1, Item 1: Bookkeeping Foundation Schema
-- Tables: raw_events -> transactions -> trade_matches
-- All GP and quantity columns use BIGINT (int8) for >2.147B GE offers.

-- Enums
CREATE TYPE public.event_source AS ENUM ('flipping_utilities', 'exchange_logger', 'mobile');
CREATE TYPE public.trade_side   AS ENUM ('buy', 'sell');
CREATE TYPE public.match_status AS ENUM ('matched', 'needs_review', 'confirmed', 'ignored');

-- 1. Untouched imported events (deduplicated by external_event_id)
CREATE TABLE public.raw_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  external_event_id TEXT NOT NULL UNIQUE,
  source            public.event_source NOT NULL,
  account_name      TEXT NOT NULL DEFAULT 'main' CHECK (length(trim(account_name)) > 0),
  source_version    TEXT,
  raw_payload       JSONB NOT NULL,
  imported_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX raw_events_source_account_idx
  ON public.raw_events (source, account_name, imported_at DESC);

-- 2. Cleaned buy & sell records (all GP & quantity columns are BIGINT)
CREATE TABLE public.transactions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_event_id    UUID NOT NULL UNIQUE REFERENCES public.raw_events(id) ON DELETE CASCADE,
  source          public.event_source NOT NULL,
  account_name    TEXT NOT NULL DEFAULT 'main' CHECK (length(trim(account_name)) > 0),
  side            public.trade_side NOT NULL,
  offer_state     TEXT,
  slot            SMALLINT CHECK (slot IS NULL OR slot BETWEEN 0 AND 7),
  item_id         INTEGER NOT NULL CHECK (item_id > 0),
  item_name       TEXT NOT NULL CHECK (length(trim(item_name)) > 0),
  quantity        BIGINT NOT NULL CHECK (quantity > 0),
  total_offer_qty BIGINT CHECK (total_offer_qty IS NULL OR total_offer_qty >= quantity),
  unit_price      BIGINT NOT NULL CHECK (unit_price >= 0),
  gross_total     BIGINT NOT NULL CHECK (gross_total >= 0),
  tax_total       BIGINT NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  net_total       BIGINT NOT NULL CHECK (net_total >= 0),
  remaining_qty   BIGINT NOT NULL CHECK (remaining_qty >= 0 AND remaining_qty <= quantity),
  occurred_at     TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT transactions_totals_consistent CHECK (
    (side = 'buy'  AND tax_total = 0 AND net_total = gross_total) OR
    (side = 'sell' AND net_total = gross_total - tax_total)
  )
);

CREATE INDEX transactions_fifo_open_idx
  ON public.transactions (account_name, item_id, side, occurred_at ASC, created_at ASC)
  WHERE remaining_qty > 0;

CREATE INDEX transactions_occurred_at_idx
  ON public.transactions (occurred_at DESC);

-- 3. FIFO buy-to-sell pairings & "Confirm / Fix" review queue
CREATE TABLE public.trade_matches (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_name        TEXT NOT NULL DEFAULT 'main' CHECK (length(trim(account_name)) > 0),
  item_id             INTEGER NOT NULL CHECK (item_id > 0),
  item_name           TEXT NOT NULL CHECK (length(trim(item_name)) > 0),
  buy_transaction_id  UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  sell_transaction_id UUID NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
  quantity            BIGINT NOT NULL CHECK (quantity > 0),
  buy_cost_total      BIGINT CHECK (buy_cost_total IS NULL OR buy_cost_total >= 0),
  sell_gross_total    BIGINT NOT NULL CHECK (sell_gross_total >= 0),
  tax_total           BIGINT NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  sell_net_total      BIGINT NOT NULL CHECK (sell_net_total >= 0),
  net_profit          BIGINT GENERATED ALWAYS AS (
    CASE WHEN buy_cost_total IS NOT NULL THEN sell_net_total - buy_cost_total ELSE NULL END
  ) STORED,
  status              public.match_status NOT NULL DEFAULT 'matched',
  review_reason       TEXT,
  opened_at           TIMESTAMPTZ,
  closed_at           TIMESTAMPTZ NOT NULL,
  resolved_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT trade_matches_sell_totals_consistent CHECK (
    sell_net_total = sell_gross_total - tax_total
  ),
  CONSTRAINT trade_matches_matched_requires_buy CHECK (
    status <> 'matched' OR (buy_transaction_id IS NOT NULL AND buy_cost_total IS NOT NULL)
  )
);

CREATE INDEX trade_matches_status_closed_idx ON public.trade_matches (status, closed_at DESC);
CREATE INDEX trade_matches_item_closed_idx   ON public.trade_matches (item_id, closed_at DESC);

-- Lock down direct anon access & enable Realtime
ALTER TABLE public.raw_events    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trade_matches ENABLE ROW LEVEL SECURITY;

ALTER PUBLICATION supabase_realtime
  ADD TABLE public.raw_events, public.transactions, public.trade_matches;
