# Project Context — OSRS GE Flipper

**Location:** `C:\Users\Jez\Documents\GE Terminal\osrs-ge-flipper` (app root; `research/` sits beside it and holds competitor notes only)
**Stack:** Next.js 15 (App Router, TypeScript), React 19, Tailwind CSS v4, TradingView `lightweight-charts` v4 (`4.2.3`), `lucide-react`, Supabase (`@supabase/supabase-js`), `@google/genai` + Kilo AI Gateway over `fetch`.
**Startup reading order:** `AGENTS.md` (repo root) has the commands and hard rules. This file is background; trust code and `package.json` when they disagree.

## Hard Constraints & Economy Rules
1. **Jagex Compliance:** Display, tracking, and analysis **only**. Never automate clicks, place GE offers, or interact with the OSRS client.
2. **GE Sell Tax:** 2% on sells, **capped at 5,000,000 GP per item**, exempt under 50 GP/item — implemented in `src/lib/ge-math.ts` on top of `src/config/ge-tax-rules.ts` (`calculateGeTaxPerItem(sellPrice, itemId)`). Pass the item id or the 47 exempt items are wrong.
3. **Max Cash Overflow (> 2.147B GP):** GE offers can exceed 2.147B GP via Platinum tokens. Avoid 32-bit truncation in JS and use `BIGINT` (`int8`) for all GP/quantity columns in Supabase.
4. **OSRS Wiki API:** Always send a descriptive `User-Agent` header (`osrs-ge-flipper-personal/0.1 (personal flipping tracker)`) — set once in `src/lib/wiki-api.ts`; do not add unheadered fetches elsewhere.
5. **Windows PowerShell:** Use `npm.cmd` and `npx.cmd` instead of bare `npm`/`npx` if script execution policy blocks `.ps1` shims.
6. **No LLM math:** Gemini/Kilo calls only route and transport text (see `src/lib/ai/kiloRouter.ts`, `src/lib/ai-chat.ts`). Every price, tax, margin, ROI, band, and quantity comes from the TS engine and is re-verified server-side after any model response (`src/lib/ai-advisor.ts`, `src/app/api/strategist/route.ts`, `src/app/api/suggestions/enriched/route.ts`).

## Architecture Snapshot
- **UI:** `src/app/page.tsx` just renders `MarketTerminal`; `src/components/MarketTerminal.tsx` owns the entire shell — sidebar, scanner presets, watchlist, AI toggle, and the workspace tabs `market | arbitrage | flips | intel | alerts | settings` (`CleanTopNav` + individual panels render into it). The `intel` tab (`src/components/IntelWorkspace.tsx`) merges the old Evidence Bot and Flipbot Chat into one place: a deterministic plan deck, open-offer triage, and embedded Flipbot advisor (`chat`/`evidence` remain accepted aliases). Themes come from `src/lib/theme-config.ts` (`clean-dark`, `clean-light`, `obsidianAmber`, `cyberpunk`, `parchment`, `mint`, `nordic`, `forest`, `mono`).
- **Flip engine:** `src/lib/plan-engine.ts` is the single deterministic planner (`buildPlan`): exact per-item tax, queue-aware entry + bleed-below-high sell target, fill-probability and absorption caps (liquidity-bounded quantity), reward/risk and ROI gates, stale-quote and sanity-ROI filters, then a slot + cash + reserved-buffer allocation ranked by expected profit per hour. Served by `POST /api/plan/generate` (live Wiki prices, server-derived).
- **Public pages:** `/bot` (Gem brief) and `/login`; middleware (`src/lib/auth.ts`) treats `/`, `/bot`, `GET /api/market/**`, `GET /api/public/**` as public read-only.
- **Market data:** `GET /api/market` joins Wiki `/mapping`, `/latest`, `/1h`, `/24h`; `GET /api/market/[id]/timeseries` serves `5m/1h/6h/24h`.
- **Import/ingest paths:** `POST /api/import/flipping-utilities`, `POST /api/bookkeeping/mobile-trade`, `POST /api/trades` (RuneLite Exchange Logger), `POST /api/settings/sync`. All recompute through `src/lib/supabase-fifo.ts`.
- **AI paths:** `POST /api/ai/suggest` (flip advisor, rate-limited), `POST /api/ai/chat` (Flipbot), `POST /api/strategist`, `GET /api/ai/status`. All three calls go through `src/lib/ai/aiProviders.ts`, which honours the Settings > AI Provider preference (persisted as `app_settings` key `ai_provider_settings`, default `gemini`) and falls back to the other provider automatically (with a 60s circuit-breaker cooldown). `POST /api/ai/status` reports per-provider key/cool-down health; `PUT /api/settings/sync` accepts `preferredProvider`.
- **Flipbot learning:** the Next Suggestion "LEARN" button calls `POST /api/suggestions/enriched` with `action: 'refresh'`, which also recomputes the user's learned profile from their Supabase trade history (`buildLearnedProfile` in `src/lib/flipbot-memory.ts`) and persists it under `app_settings` key `flipbot_learning`. `POST /api/ai/chat` loads it (`loadFlipbotLearnedProfile`) and injects a learned-favorites/avoid block into the system prompt so advice reflects the user's own results. All figures come from the deterministic history aggregate — never the model. Stored alongside explicit `flipbot_memory` facts.
- **Evidence:** `POST /api/evidence/plan` shells out to a separate local Python repo via `EVIDENCE_FLIPPER_DIR` (`src/lib/evidence-bridge.ts`); no-ops when unset. When the local holder is present its "what to buy" picks are re-stamped by the TS engine (`mergeTsEnginePlan`) so tax, size, sell target and EV are always computed in TypeScript.

## Database
Migrations in `supabase/migrations/`, applied manually in the Supabase SQL editor. There is no migration CLI and all four are already applied:
- `0001_bookkeeping_schema.sql` — `raw_events` → `transactions` → `trade_matches`, all GP/quantity `BIGINT`, unique `external_event_id`, RLS.
- `0002_price_snapshots.sql` — `item_catalog` + `price_snapshots` for the hourly snapshot collector.
- `0003_atomic_fifo_and_hardening.sql` — advisory-lock atomic FIFO recompute + match-resolution RPCs, exact integer rounding that mirrors `bookkeeping-engine.ts` `scaleIntegerProportion()`, indexes, snapshot retention pruning. RPCs are service_role only.
- `0004_app_settings.sql` — `app_settings` JSONB key/value (auto-sync toggle + allowed accounts).

## Background automation
- `.github/workflows/collect-wiki-snapshots.yml` runs `npm run collect:snapshot` hourly at minute 5 (Node 24) and needs `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` Actions secrets.
- Local watchers `npm.cmd run watch` (`scripts/watch-flipping-utilities.mjs`) and `npm.cmd run watch:exchange` (`scripts/watch-runelite-exchange.mjs`) POST to the deployed app with `TRADES_INGEST_TOKEN`; their state lives in `.ge-terminal/` (gitignored).

## Next Session Handoff
1. Keep snapshots accumulating; then build the CPU-only scorer + 4h/24h win-rate grader over `price_snapshots` (no LLM numbers).
2. Remaining roadmap items live in `FEATURES.md` (e.g. custom item baskets, sector indexes).

