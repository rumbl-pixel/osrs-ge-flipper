# OSRS GE Flipper — Consolidated Feature Matrix

Distilled from PocketGE, FlipSmart, and FlipHub into a clean, single-user Next.js + Supabase terminal.

## Active / Planned Phases

| Feature | Source Inspiration | Status | Target Phase | Notes |
| :--- | :--- | :--- | :--- | :--- |
| Live Market Watch + quick-copy item/price | FlipHub / PocketGE | **Built** | Session 1 | Wiki `/latest` + `/1h` + `/24h` polling, zero filler categories |
| Market Uptrends / Downtrends / Top Picks (GP & %) | FlipSmart | **Built** | Session 1 | Top 5 gainers, drops, and scored picks on main dashboard |
| Multi-scanner suite (High Vol, Low Vol, Overnight, 24h Dumps, Tax-Free) | PocketGE / FlipSmart | **Built** | Session 1 | Instant preset pills + collapsible numeric/membership filters |
| 0–100 Flip Quality Score (*Thin / Solid / Strong / Prime*) | PocketGE | **Built** | Session 1 | Weighted on liquidity, realistic ROI%, and 4h buy-limit capacity |
| Interactive Price + Volume Charts (`5m / 1h / 6h / 24h`) | FlipSmart / PocketGE | **Built** | Session 1 | TradingView `lightweight-charts` v4 inside responsive drawer |
| Personal Watchlist | FlipSmart / PocketGE | **Built (Local)** | Session 1 → 3 | Persisted in `localStorage` now; sync to Supabase later |
| Multi-account GE history (`raw_events` -> `transactions` -> `trade_matches`, `BIGINT`) | FlipSmart | **Built (Auto-Sync)** | Task 1 Items 1–3 + Watcher | `0001_bookkeeping_schema.sql` applied; GE tax config, FIFO engine, and `npm.cmd run watch` auto-syncer built |
| FIFO pairing + "Confirm / Resolve" queue + Live P&L + Slot-hour metrics | PocketGE / FlipSmart | **Built (Confirm UI + Ledger)** | Task 1 Items 2–4 | `ConfirmMatchesPanel` + `MyFlipsView` (link open buy, manual buy price, ignore, P&L per flip); Realtime/slot-hours later |
| Mobile/iPad "Quick Log" trade form | Custom | **Built** | Task 1 Item 5 | Touch-friendly Buy/Sell form (`source = 'mobile'`) with item search, live tax preview, and cross-source FIFO |
| 5-Timeframe Advice Engine (`active / 4h / 8h / 12h / overnight`) + "Flips to Revisit" | PocketGE / FlipHub | **Built (AI Beta + Snapshot Prep)** | Session 1B → 5 | On-demand Gemini 3.8 Flash toggle (`AI: ON/OFF`); hourly `price_snapshots` collector (`0002_price_snapshots.sql` + GitHub Actions) ready for 4h/24h grading & CPU-only scorer |
| Custom Item Baskets & Market Flux Sector Indexes | FlipSmart | **Planned** | Session 6 | Shareable read-only JSON/link lists without multi-user auth |

## Parked for Later (Out of Scope Now)
- **Custom RuneLite Java Plugin:** Deferred to avoid dev-mode RuneLite launches & Java boilerplate; desktop sync uses Exchange Logger (`JSON`) + a slim `/hud` PWA pop-out window later.
- **4-Hourly AI Economic Commentary:** Deferred until 2–4 weeks of real trade history exist in Supabase.
