-- Step 5 Prep: Historical OSRS Wiki Market Snapshots (CPU-only data collection)
-- Separates static item_catalog from compact price_snapshots to stay well within Supabase 500 MB free tier.
-- All GP columns use BIGINT (int8) for >2.147B Platinum-token offers.

CREATE TABLE IF NOT EXISTS public.item_catalog (
  item_id    INTEGER PRIMARY KEY CHECK (item_id > 0),
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  members    BOOLEAN NOT NULL DEFAULT false,
  buy_limit  INTEGER,
  high_alch  BIGINT,
  icon       TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.price_snapshots (
  captured_at      TIMESTAMPTZ NOT NULL,
  item_id          INTEGER NOT NULL REFERENCES public.item_catalog(item_id) ON DELETE CASCADE,
  latest_high      BIGINT,
  latest_low       BIGINT,
  latest_high_time BIGINT,
  latest_low_time  BIGINT,
  avg_high_5m      BIGINT,
  avg_low_5m       BIGINT,
  vol_high_5m      INTEGER NOT NULL DEFAULT 0,
  vol_low_5m       INTEGER NOT NULL DEFAULT 0,
  avg_high_1h      BIGINT,
  avg_low_1h       BIGINT,
  vol_high_1h      INTEGER NOT NULL DEFAULT 0,
  vol_low_1h       INTEGER NOT NULL DEFAULT 0,

  PRIMARY KEY (captured_at, item_id)
);

CREATE INDEX IF NOT EXISTS price_snapshots_item_time_idx
  ON public.price_snapshots (item_id, captured_at DESC);

ALTER TABLE public.item_catalog    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_snapshots ENABLE ROW LEVEL SECURITY;
