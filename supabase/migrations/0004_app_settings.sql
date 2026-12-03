-- Migration 0004: Persistent App Settings (Flipping Utilities Auto-Sync toggle & account filter)
CREATE TABLE IF NOT EXISTS public.app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

INSERT INTO public.app_settings (key, value)
VALUES (
  'flipping_utilities_sync',
  '{"autoSyncEnabled": true, "allowedAccounts": ["r umbl"]}'::jsonb
)
ON CONFLICT (key) DO NOTHING;
