import type { MembersFilter, SortField } from './types.ts';
import {
  DEFAULT_NATURE_RUNE_PRICE,
  isTaxExempt,
  matchesFilterSpec,
  resolveAlchProfit,
  type FilterSpec,
  type ScreenerFamilyId,
} from './filter-engine.ts';
import type { MarketItem } from './types.ts';

export type WikiListId =
  | 'all'
  | 'starter_flips'
  | 'high_margin'
  | 'price_dip'
  | 'dumps_24h'
  | 'bulk_margin'
  | 'high_volume'
  | 'at_24h_lows'
  | 'spikes'
  | 'stable_flips'
  | 'f2p'
  | 'volume_spike'
  | 'oversold_dip'
  | 'momentum_recovery'
  | 'low_volatility'
  | 'volatile'
  | 'top_picks'
  | 'low_vol_margins'
  | 'fresh_movers'
  | 'at_24h_highs'
  | 'overnight'
  | 'high_alch'
  | 'tax_free'
  | 'watchlist';

export interface WikiListDef {
  id: WikiListId;
  label: string;
  description: string;
  defaultSortBy: SortField;
  defaultSortDir: 'desc' | 'asc';
  locked?: boolean;
  /** Screener family used to group the list in toolbars and pickers. */
  family: ScreenerFamilyId;
  /**
   * Declarative predicate. All presets except `all`/`watchlist` are expressed
   * as a `FilterSpec`, evaluated by the shared filter engine. `all` and
   * `watchlist` are handled directly (universe / starred set).
   */
  spec?: FilterSpec;
}

/**
 * Preset definitions. Every threshold below is a deliberate calibration against
 * live competitor capture (flipping.gg, FlipSmart, FlipHub, Gielinor Gains),
 * normalised to this terminal's post-tax math (2% / 5M cap / 50 GP exempt).
 *
 * - Starter: mirrors Gielinor Gains `isStarterValue` (profit, ROI, capital, fill).
 * - Profit: mirrors FlipSmart Potential Profit (`margin × min(limit, volume)`)
 *   and FlipHub `High Margin` (ROI ≥ 3% AND margin×limit ≥ 250K).
 * - Momentum: mirrors FlipHub `crashing/spiking` and Gielinor Gains Rebound
 *   (10–20% drop) windows.
 * - Liquidity: mirrors FlipSmart `High Volume` (1,000,000+/day) and 10-min
 *   freshness gates.
 */
export const WIKI_LIST_DEFS: readonly WikiListDef[] = [
  {
    id: 'all',
    label: 'Flip',
    description: 'All tradeable items',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
    locked: true,
    family: 'all',
  },
  {
    id: 'starter_flips',
    label: 'Starter Flips',
    description:
      'Low-capital, high-fill flips: ≥1% ROI, ≥25K 4h profit, ≤5M to buy, active 24h flow, fills within ~4h',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
    family: 'starter',
    // Gielinor Gains isStarterValue: profit ≥ 25k, capital ≤ 5M, roi ≥ 1%,
    // dailyVolume ≥ 200, fills ≤ 4h. Capital cap applied by the budget tier.
    spec: {
      minNetMargin: 1,
      minRoiPct: 1,
      maxBuyPrice: 5_000_000,
      minVolume24h: 200,
      minVolume1h: 10,
      minPotential4hProfit: 25_000,
    },
  },
  {
    id: 'high_margin',
    label: 'High Margin',
    description: 'Risky, high-profit flips — ≥50K net per unit on genuinely tradeable items',
    defaultSortBy: 'netMargin',
    defaultSortDir: 'desc',
    family: 'profit',
    spec: {
      minNetMargin: 50_000,
      minVolume24h: 20,
    },
  },
  {
    id: 'price_dip',
    label: 'Price Dip',
    description: 'Items trading ≥2% below their 24h average mid',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'asc',
    family: 'momentum',
    spec: {
      minNetMargin: 1,
      minVolume24h: 100,
      maxBuyVsAvgMid24h: 0.98,
    },
  },
  {
    id: 'dumps_24h',
    label: 'Dumps',
    description: 'Sharp 24h sell-offs worth catching (≥1K GP, ≥50 daily trades)',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'asc',
    family: 'momentum',
    spec: {
      maxChange24hPct: -3,
      minVolume24h: 50,
      minBuyPrice: 1000,
    },
  },
  {
    id: 'bulk_margin',
    label: 'Bulk Margin',
    description: 'High-volume commodities: best post-tax margin × 4h buy limit',
    defaultSortBy: 'potential4hProfit',
    defaultSortDir: 'desc',
    family: 'profit',
    spec: {
      minNetMargin: 1,
      minVolume1h: 500,
      minBuyLimit: 500,
      minPotential4hProfit: 50_000,
    },
  },
  {
    id: 'high_volume',
    label: 'High Volume',
    description: 'Safe, high-traffic items (≥1,000 units/1h) that fill fast',
    defaultSortBy: 'volume1h',
    defaultSortDir: 'desc',
    family: 'liquidity',
    spec: {
      minNetMargin: 1,
      minVolume1h: 1000,
    },
  },
  {
    id: 'at_24h_lows',
    label: 'ATL / Lows',
    description: 'Buy price ≥1.5% below the 24h average low — near the floor',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'asc',
    family: 'momentum',
    spec: {
      minNetMargin: 1,
      minVolume24h: 500,
      maxBuyVsAvgLow24h: 0.985,
    },
  },
  {
    id: 'spikes',
    label: 'Spikes',
    description: 'Items that have risen 5%+ in 24h on real volume',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'desc',
    family: 'momentum',
    spec: {
      minChange24hPct: 5,
      minVolume24h: 50,
      minBuyPrice: 500,
    },
  },
  {
    id: 'stable_flips',
    label: 'Stable Flips',
    description: 'Tight ±2.5% price band, steady flow, 0.5–6% ROI — safe margins',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
    family: 'stability',
    spec: {
      minNetMargin: 1,
      minVolume1h: 50,
      minVolume24h: 1000,
      maxAbsChange24hPct: 2.5,
      minRoiPct: 0.5,
      maxRoiPct: 6,
    },
  },
  {
    id: 'f2p',
    label: 'F2P',
    description: 'Free-to-play items only',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
    family: 'liquidity',
    spec: {
      members: 'f2p',
      minNetMargin: 1,
      minVolume24h: 100,
    },
  },
  {
    id: 'volume_spike',
    label: 'Volume Spike',
    description: '1h volume surging ≥2× the 24h hourly pace',
    defaultSortBy: 'volume1h',
    defaultSortDir: 'desc',
    family: 'momentum',
    spec: {
      minNetMargin: 1,
      minVolume1h: 50,
      minVolumeRatio: 2,
    },
  },
  {
    id: 'oversold_dip',
    label: 'Oversold Dip',
    description: 'Down 5%+ vs 24h and trading ≥3% under the average low',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'asc',
    family: 'momentum',
    spec: {
      minVolume24h: 100,
      maxChange24hPct: -5,
      maxBuyVsAvgLow24h: 0.97,
    },
  },
  {
    id: 'momentum_recovery',
    label: 'Momentum Recovery',
    description: 'Was dipped, now bouncing — dip with recent recovery',
    defaultSortBy: 'roiPct',
    defaultSortDir: 'desc',
    family: 'momentum',
    spec: {
      minNetMargin: 1,
      minVolume1h: 20,
      maxChange24hPct: -2,
      minSellVsAvgHigh24h: 1.01,
    },
  },
  {
    id: 'low_volatility',
    label: 'Low Volatility',
    description: 'High-confidence, tight ±1.5% band, proven score — predictable margins',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
    family: 'stability',
    spec: {
      minNetMargin: 1,
      minScore: 60,
      minVolume24h: 2000,
      maxAbsChange24hPct: 1.5,
      maxSpreadPct: 5,
    },
  },
  {
    id: 'volatile',
    label: 'Volatile',
    description: 'Thin items moving sharply — supply squeezes in progress',
    defaultSortBy: 'roiPct',
    defaultSortDir: 'desc',
    family: 'stability',
    spec: {
      minNetMargin: 1,
      minVolume24h: 20,
      maxVolume24h: 50_000,
      minChange24hPct: 6,
    },
  },
  {
    id: 'top_picks',
    label: 'Top Picks',
    description: 'Highest-scoring liquid flips balanced for margin, ROI and 4h profit',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
    family: 'starter',
    spec: {
      minNetMargin: 1,
      minScore: 55,
      minVolume1h: 10,
    },
  },
  {
    id: 'low_vol_margins',
    label: 'Low Vol Wide',
    description: 'Slower-moving high-value items with ≥25K post-tax spreads',
    defaultSortBy: 'netMargin',
    defaultSortDir: 'desc',
    family: 'profit',
    spec: {
      minNetMargin: 25_000,
      minVolume24h: 5,
      maxVolume24h: 100_000,
    },
  },
  {
    id: 'fresh_movers',
    label: 'Fresh Movers',
    description: 'Traded within the last 10 minutes with positive post-tax margin',
    defaultSortBy: 'roiPct',
    defaultSortDir: 'desc',
    family: 'liquidity',
    spec: {
      minNetMargin: 1,
      minVolume24h: 200,
      maxTradeAgeSeconds: 600,
    },
  },
  {
    id: 'at_24h_highs',
    label: 'At 24h Highs',
    description: 'Sell price ≥1.5% above the 24h average high — momentum peaks',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'desc',
    family: 'momentum',
    spec: {
      minNetMargin: 1,
      minVolume24h: 500,
      minSellVsAvgHigh24h: 1.015,
    },
  },
  {
    id: 'overnight',
    label: 'Overnight',
    description: 'Wider-spread items suited for 8–12h overnight holds',
    defaultSortBy: 'potential4hProfit',
    defaultSortDir: 'desc',
    family: 'stability',
    spec: {
      minNetMargin: 1,
      minVolume24h: 500,
      minRoiPct: 0.5,
      maxRoiPct: 15,
      minScore: 50,
    },
  },
  {
    id: 'high_alch',
    label: 'Alch Profit',
    description: 'Positive High Alchemy profit after the Nature rune cost',
    defaultSortBy: 'roiPct',
    defaultSortDir: 'desc',
    family: 'alchemy',
    spec: {
      requireAlchProfit: true,
      minVolume24h: 50,
    },
  },
  {
    id: 'tax_free',
    label: 'Tax-Free',
    description: 'Items exempt from the 2% GE tax (<50 GP or the 47 official exempt IDs)',
    defaultSortBy: 'volume1h',
    defaultSortDir: 'desc',
    family: 'alchemy',
    spec: {
      taxExemptOnly: true,
      minNetMargin: 1,
      minVolume24h: 1000,
    },
  },
  {
    id: 'watchlist',
    label: 'Watchlist',
    description: 'Your starred items',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
    family: 'personal',
    spec: {
      watchlistOnly: true,
    },
  },
] as const;

export const DEFAULT_PINNED_SCREENERS: readonly WikiListId[] = [
  'all',
  'starter_flips',
  'high_margin',
  'price_dip',
  'dumps_24h',
  'bulk_margin',
  'high_volume',
] as const;

export const DEFAULT_NATURE_RUNE_PRICE_VALUE = DEFAULT_NATURE_RUNE_PRICE;

export function getWikiListDef(listId: WikiListId): WikiListDef {
  return WIKI_LIST_DEFS.find((def) => def.id === listId) ?? WIKI_LIST_DEFS[0];
}

/** Returns every screener belonging to a family, preserving declaration order. */
export function getWikiListsByFamily(family: ScreenerFamilyId): WikiListDef[] {
  return WIKI_LIST_DEFS.filter((def) => def.family === family);
}

export function isItemTaxExempt(item: Pick<MarketItem, 'id' | 'sellPrice'>): boolean {
  return isTaxExempt(item);
}

/**
 * Net High Alchemy profit per cast. Prefers the precomputed `item.alchProfit`
 * (which uses the live Nature rune cost basis) and falls back to raw math.
 */
export function calcAlchProfit(
  item: MarketItem,
  natureRunePrice = DEFAULT_NATURE_RUNE_PRICE
): number | null {
  return resolveAlchProfit(item, natureRunePrice);
}

/**
 * Primary screener predicate. `all` and `watchlist` are handled directly; every
 * other preset defers to the shared {@link matchesFilterSpec} engine.
 */
export function matchesWikiList(
  item: MarketItem,
  listId: WikiListId,
  watchlistSet: ReadonlySet<number>,
  natureRunePrice = DEFAULT_NATURE_RUNE_PRICE
): boolean {
  if (listId === 'all') return true;
  if (listId === 'watchlist') return watchlistSet.has(item.id);

  const def = getWikiListDef(listId);
  if (!def.spec) return true;
  return matchesFilterSpec(item, def.spec, { watchlist: watchlistSet, natureRunePrice });
}

// ---------------------------------------------------------------------------
// Next Suggestion queue
// ---------------------------------------------------------------------------

export interface NextSuggestionItem {
  item: MarketItem;
  recommendedQty: number;
  capitalRequired: number;
  estProfit: number;
  roiPct: number;
  tag: string;
}

export interface BuildNextSuggestionsOptions {
  cashStackCap?: number | null;
  members?: MembersFilter;
  skippedIds?: ReadonlySet<number>;
  ignoredIds?: ReadonlySet<number>;
  limit?: number;
  /**
   * Optional extra predicate applied before ranking (e.g. a risk profile or a
   * user filter). Keeps the queue and the screener agreeing on eligibility.
   */
  spec?: FilterSpec | null;
  /** Minimum post-tax ROI floor; Gielinor Gains rejects return ≤ 1%. */
  minRoiPct?: number | null;
  /** Minimum 1h volume required for a suggestion to fill (thin items skipped). */
  minVolume1h?: number | null;
}

function buildSuggestionTag(item: MarketItem): string {
  if (item.score >= 80) {
    return `PRIME · ${item.score}`;
  }
  if (item.change24hPct !== null && item.change24hPct <= -3) {
    return `24H DIP ${item.change24hPct.toFixed(1)}%`;
  }
  if (isItemTaxExempt(item)) {
    return 'TAX FREE';
  }
  if (item.volume1h >= 1000) {
    return 'HIGH VOL';
  }
  if (item.netMargin >= 50_000) {
    return 'HIGH MARGIN';
  }
  if (!item.members) {
    return 'F2P';
  }
  return `SCORE ${item.score}`;
}

function scoreSuggestion(item: MarketItem, estProfit: number): number {
  const profitBoost = Math.min(35, Math.log10(Math.max(1, estProfit)) * 5);
  const liquidityBoost = Math.min(15, Math.log10(Math.max(1, item.volume1h)) * 4);
  return item.score * 1.4 + profitBoost + liquidityBoost;
}

export function buildNextSuggestions(
  items: readonly MarketItem[],
  opts?: BuildNextSuggestionsOptions
): NextSuggestionItem[] {
  const cashStackCap =
    opts?.cashStackCap !== undefined && opts?.cashStackCap !== null && opts.cashStackCap > 0
      ? opts.cashStackCap
      : null;
  const members: MembersFilter = opts?.members ?? 'all';
  const skippedIds = opts?.skippedIds;
  const ignoredIds = opts?.ignoredIds;
  const limit = opts?.limit ?? 25;
  const extraSpec = opts?.spec ?? null;
  const minRoiPct = opts?.minRoiPct ?? null;
  const minVolume1h = opts?.minVolume1h ?? 5;

  if (limit <= 0) return [];

  const ranked: Array<{ entry: NextSuggestionItem; rank: number }> = [];

  for (const rawItem of items) {
    if (skippedIds?.has(rawItem.id) || ignoredIds?.has(rawItem.id)) continue;
    if (rawItem.buyPrice <= 0 || rawItem.sellPrice <= 0) continue;

    // Correct exact GE tax for any of the 47 exempt item IDs if the snapshot taxed them.
    let item = rawItem;
    if (rawItem.tax > 0 && isItemTaxExempt(rawItem)) {
      const exactMargin = rawItem.sellPrice - rawItem.buyPrice;
      const exactRoi = rawItem.buyPrice > 0 ? (exactMargin / rawItem.buyPrice) * 100 : 0;
      item = {
        ...rawItem,
        tax: 0,
        netMargin: exactMargin,
        roiPct: exactRoi,
        potential4hProfit:
          rawItem.buyLimit && rawItem.buyLimit > 0 ? exactMargin * rawItem.buyLimit : null,
      };
    }

    if (item.netMargin <= 0) continue;
    if (item.volume1h < minVolume1h) continue;
    if (minRoiPct !== null && item.roiPct < minRoiPct) continue;
    if (members === 'members' && !item.members) continue;
    if (members === 'f2p' && item.members) continue;
    if (cashStackCap !== null && item.buyPrice > cashStackCap) continue;
    if (extraSpec && !matchesFilterSpec(item, extraSpec)) continue;

    const baseLimit = item.buyLimit && item.buyLimit > 0 ? item.buyLimit : 100;
    const capQty = cashStackCap !== null ? Math.floor(cashStackCap / item.buyPrice) : baseLimit;
    const recommendedQty = Math.max(1, Math.min(baseLimit, capQty));
    const capitalRequired = item.buyPrice * recommendedQty;
    const estProfit = item.netMargin * recommendedQty;

    const entry: NextSuggestionItem = {
      item,
      recommendedQty,
      capitalRequired,
      estProfit,
      roiPct: item.roiPct,
      tag: buildSuggestionTag(item),
    };

    ranked.push({
      entry,
      rank: scoreSuggestion(item, estProfit),
    });
  }

  ranked.sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank;
    if (b.entry.item.score !== a.entry.item.score) {
      return b.entry.item.score - a.entry.item.score;
    }
    if (b.entry.estProfit !== a.entry.estProfit) {
      return b.entry.estProfit - a.entry.estProfit;
    }
    if (b.entry.item.volume1h !== a.entry.item.volume1h) {
      return b.entry.item.volume1h - a.entry.item.volume1h;
    }
    return a.entry.item.id - b.entry.item.id;
  });

  return ranked.slice(0, limit).map((r) => r.entry);
}
