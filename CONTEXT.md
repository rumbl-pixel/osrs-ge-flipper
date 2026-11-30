# Project Context — OSRS GE Flipper

**Location:** `C:\Users\Jez\.gemini\antigravity\scratch\osrs-ge-flipper`  
**Stack:** Next.js 15 (App Router, TypeScript), Tailwind CSS v4, TradingView `lightweight-charts` v4 (`4.2.3`), `lucide-react`

## Hard Constraints & Economy Rules
1. **Jagex Compliance:** Display, tracking, and analysis **only**. Never automate clicks, place GE offers, or interact with the OSRS client.
2. **GE Sell Tax:** 2% on sells, **capped at 5,000,000 GP per item**, exempt under 50 GP/item (`sellPrice < 50 ? 0 : Math.min(Math.floor(sellPrice * 0.02), 5_000_000)`).
3. **Max Cash Overflow (> 2.147B GP):** Since Sept 30, 2026, GE offers can exceed 2.147B GP via Platinum tokens. Avoid 32-bit integer truncation in JS and use `BIGINT` (`int8`) for all GP columns in Supabase.
4. **OSRS Wiki API:** Always send a descriptive `User-Agent` header (`osrs-ge-flipper-personal/0.1 (personal flipping tracker)`).
5. **Windows PowerShell:** Use `npm.cmd` and `npx.cmd` instead of bare `npm`/`npx` if script execution policy blocks `.ps1` shims.

## Session 1 Completed (Web UI First)
- Scaffolded Next.js App Router TypeScript project with dark-mode mobile/iPad-first terminal styling.
- Implemented OSRS GE economy math, 0–100 flip scoring, and `BIGINT`-safe GP formatters in `src/lib/ge-math.ts` + unit tests in `src/lib/ge-math.test.ts`.
- Built OSRS Wiki API proxy routes:
  - `GET /api/market` (`src/app/api/market/route.ts`) joining `/mapping`, `/latest`, `/1h`, and `/24h`.
  - `GET /api/market/[id]/timeseries` (`src/app/api/market/[id]/timeseries/route.ts`) for `5m`, `1h`, `6h`, and `24h` price/volume history.
- Built Web UI components (`src/components/`):
  - `MarketOverviewCards`: 24h Uptrends, 24h Downtrends/Dumps, and Top Scored Flips.
  - `MarketTerminal`: Live search, 7 scanner presets, collapsible multi-field filters, sortable desktop/iPad table + mobile cards, `localStorage` watchlist, and `My Flips` Session 2 placeholder.
  - `ItemDetailDrawer` + `ItemChart`: Slide-over detail drawer with 1-click copy for item name / buy / sell GP, 2% tax breakdown, 4h limit max profit, and TradingView `lightweight-charts` dual-line + volume chart.
- Added on-demand **Gemini AI Flip Advisor** (`Session 1B`):
  - Header `AI: ON/OFF` toggle (`localStorage`) + `AiAdvisorPanel` with cash stack presets, 5 timeframes (`active / 4h / 8h / 12h / overnight`), and risk profile (`safe / balanced / aggressive`).
  - `GET /api/ai/status` and `POST /api/ai/suggest` using `@google/genai` (`gemini-3.8-flash` via `interactions.create`, `store: false`, structured JSON schema) with 15-minute server cache and strict TypeScript re-verification of GE tax, 5M cap, cash stack, and 4h buy limits (`src/lib/ai-advisor.ts` + `src/lib/ai-advisor.test.ts`).
  - Requires `GEMINI_API_KEY` in `.env.local` (see `.env.example`).

## Session 2 / Task 1 Items 1–2 Completed (3-Table Schema + Tax Config + FIFO Engine)
- Verified `Flipping-Utilities/rl-plugin` (`v1.4.1`, commit `4a3ca1a`, BSD 2-Clause) cloned to `reference/flipping-utilities` (gitignored & excluded from `tsconfig.json`).
- **Task 1, Item 1:** Created approved 3-table Supabase migration [0001_bookkeeping_schema.sql](supabase/migrations/0001_bookkeeping_schema.sql) (`raw_events`, `transactions`, `trade_matches` with `BIGINT` GP/quantity columns, unique `external_event_id`, RLS, and Realtime) — applied and confirmed in Supabase.
- **Task 1, Item 2:**
  - Created decoupled GE tax rules config [ge-tax-rules.ts](src/config/ge-tax-rules.ts) covering all 3 OSRS tax eras (`pre_tax`, `era_1pct_2021`, `era_2pct_2025`), 5M/item cap, `<50` GP exemption, and all 47 exempt item IDs verified against OSRS Wiki `/mapping` and `Constants.java`. Wired `ge-math.ts` to use this config as the single source of truth.
  - Built deterministic FIFO matching & transaction engine [bookkeeping-engine.ts](src/lib/bookkeeping-engine.ts) + TDD test suite [bookkeeping-engine.test.ts](src/lib/bookkeeping-engine.test.ts) covering complete flips, partial fills, cancelled offers, unmatched sells (`needs_review`), duplicate imports, and multi-account isolation.
- **Task 1, Item 3:**
  - Built Flipping Utilities JSON parser [flipping-utilities-parser.ts](src/lib/flipping-utilities-parser.ts) + TDD test suite [flipping-utilities-parser.test.ts](src/lib/flipping-utilities-parser.test.ts) pinned to `v1.4.1` (`4a3ca1a`, `AccountData` v1, verified field names `uuid`, `b`, `id`, `cQIT`, `tQIT`, `p`, `t`, `s`, `st`).
  - Built `POST /api/import/flipping-utilities` (`src/app/api/import/flipping-utilities/route.ts`) writing idempotently to `raw_events` -> `transactions` -> `trade_matches` and added the upload UI (`src/components/FlippingUtilitiesImporter.tsx`) to the `My Flips` tab.
- **Task 1, Item 4:**
  - Built pure match resolution planner [match-resolution.ts](src/lib/match-resolution.ts) + TDD tests [match-resolution.test.ts](src/lib/match-resolution.test.ts) (`manual_buy_price`, `link_buy` with exact GP conservation on partial splits, `ignore`).
  - Built `GET /api/bookkeeping/matches` and `POST /api/bookkeeping/matches/[id]/resolve`, plus [ConfirmMatchesPanel.tsx](src/components/ConfirmMatchesPanel.tsx) and [MyFlipsView.tsx](src/components/MyFlipsView.tsx) (4-card P&L summary, Confirm/Fix queue, Profit-per-Flip table, account filter).
- **Task 1, Item 5 (Task 1 Complete):**
  - Built pure mobile quick-log parser [mobile-trade.ts](src/lib/mobile-trade.ts) + TDD tests [mobile-trade.test.ts](src/lib/mobile-trade.test.ts) (`source = 'mobile'`, double-tap `clientRequestId` dedup, cross-source FIFO pairing).
  - Extracted shared FIFO DB recomputer [supabase-fifo.ts](src/lib/supabase-fifo.ts) used by both `POST /api/import/flipping-utilities` and `POST /api/bookkeeping/mobile-trade`.
  - Built touch-friendly [MobileQuickLogForm.tsx](src/components/MobileQuickLogForm.tsx) with live item search, 1-tap live price fill, and live 2% GE tax preview inside [MyFlipsView.tsx](src/components/MyFlipsView.tsx).
- **Auto-Watcher & Live Refresh:**
  - Added zero-dependency Flipping Utilities folder watcher [watch-flipping-utilities.mjs](scripts/watch-flipping-utilities.mjs) (`npm.cmd run watch`) with 2s debounce, SHA-256 change detection, and 15s fallback rescan.
  - Added quiet 10s auto-refresh (`Live 10s / Paused`) in [MyFlipsView.tsx](src/components/MyFlipsView.tsx) and tucked manual upload into a collapsible backup panel.
- **Step 5 Prep (CPU-Only Historical Snapshot Collector):**
  - Added [0002_price_snapshots.sql](supabase/migrations/0002_price_snapshots.sql) (`item_catalog` + `price_snapshots` with `BIGINT` GP columns, RLS, and `(item_id, captured_at DESC)` index).
  - Built pure snapshot builder [price-snapshot.ts](src/lib/price-snapshot.ts) + TDD tests [price-snapshot.test.ts](src/lib/price-snapshot.test.ts), standalone collector [collect-wiki-snapshot.mjs](scripts/collect-wiki-snapshot.mjs) (`npm.cmd run collect:snapshot`), and hourly GitHub Actions workflow [collect-wiki-snapshots.yml](.github/workflows/collect-wiki-snapshots.yml).

## Next Session Handoff
1. Run [0002_price_snapshots.sql](supabase/migrations/0002_price_snapshots.sql) in Supabase SQL Editor and test `npm.cmd run collect:snapshot`.
2. Push repo to GitHub with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` Actions Secrets so hourly collection runs off your gaming PC.
3. Optional next: wire free local Ollama Qwen into the AI button, or let snapshots accumulate for 2–4 weeks before building the CPU-only LightGBM/XGBoost scorer + 4h/24h win-rate grader.
