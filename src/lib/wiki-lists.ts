import { calculateGeTax } from '../config/ge-tax-rules.ts';
import type { MarketItem, MembersFilter, SortField } from './types.ts';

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
}

export const WIKI_LIST_DEFS: readonly WikiListDef[] = [
  {
    id: 'all',
    label: 'Flip',
    description: 'All tradeable items',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
    locked: true,
  },
  {
    id: 'starter_flips',
    label: 'Starter Flips',
    description: '50k–500k items, 2–8% ROI, high daily volume',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
  },
  {
    id: 'high_margin',
    label: 'High Margin',
    description: 'Risky, high-profit flips',
    defaultSortBy: 'netMargin',
    defaultSortDir: 'desc',
  },
  {
    id: 'price_dip',
    label: 'Price Dip',
    description: 'Items trading below their 24h average',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'asc',
  },
  {
    id: 'dumps_24h',
    label: 'Dumps',
    description: 'Experimental bot dump detection',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'asc',
  },
  {
    id: 'bulk_margin',
    label: 'Bulk Margin',
    description: 'High-volume items traded constantly — best after-tax margin × buy limit',
    defaultSortBy: 'potential4hProfit',
    defaultSortDir: 'desc',
  },
  {
    id: 'high_volume',
    label: 'High Volume',
    description: 'Safe, high-traffic items',
    defaultSortBy: 'volume1h',
    defaultSortDir: 'desc',
  },
  {
    id: 'at_24h_lows',
    label: 'ATL / Lows',
    description: 'Items near their lowest recent price floor',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'asc',
  },
  {
    id: 'spikes',
    label: 'Spikes',
    description: 'Items that have risen 5%+ in 24h',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'desc',
  },
  {
    id: 'stable_flips',
    label: 'Stable Flips',
    description: 'Stable price, good volume — safe margins',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
  },
  {
    id: 'f2p',
    label: 'F2P',
    description: 'Free-to-play items only',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
  },
  {
    id: 'volume_spike',
    label: 'Volume Spike',
    description: 'Sudden activity surge — 2× expected hourly volume',
    defaultSortBy: 'volume1h',
    defaultSortDir: 'desc',
  },
  {
    id: 'oversold_dip',
    label: 'Oversold Dip',
    description: 'Down 5%+ vs 24h and trading below average low',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'asc',
  },
  {
    id: 'momentum_recovery',
    label: 'Momentum Recovery',
    description: 'Was dipped, now bouncing — dip with recent recovery',
    defaultSortBy: 'roiPct',
    defaultSortDir: 'desc',
  },
  {
    id: 'low_volatility',
    label: 'Low Volatility',
    description: 'High confidence, stable price — predictable margins',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
  },
  {
    id: 'volatile',
    label: 'Volatile',
    description: 'Supply squeezes in progress — thin items moving sharply',
    defaultSortBy: 'roiPct',
    defaultSortDir: 'desc',
  },
  {
    id: 'top_picks',
    label: 'Top Picks',
    description: 'Highest-scoring liquid flips balanced for margin, ROI, and 4h profit',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
  },
  {
    id: 'low_vol_margins',
    label: 'Low Vol Wide',
    description: 'Slower-moving high-value items with ≥25k GP post-tax spreads',
    defaultSortBy: 'netMargin',
    defaultSortDir: 'desc',
  },
  {
    id: 'fresh_movers',
    label: 'Fresh Movers',
    description: 'Traded within the last 10 minutes with positive post-tax margin',
    defaultSortBy: 'roiPct',
    defaultSortDir: 'desc',
  },
  {
    id: 'at_24h_highs',
    label: 'At 24h Highs',
    description: 'Liquid items trading ≥1.5% above their 24h average high',
    defaultSortBy: 'change24hPct',
    defaultSortDir: 'desc',
  },
  {
    id: 'overnight',
    label: 'Overnight',
    description: 'Wider-spread items suited for 8–12h overnight holds',
    defaultSortBy: 'potential4hProfit',
    defaultSortDir: 'desc',
  },
  {
    id: 'high_alch',
    label: 'Alch Profit',
    description: 'Positive High Alchemy profit after Nature rune cost',
    defaultSortBy: 'roiPct',
    defaultSortDir: 'desc',
  },
  {
    id: 'tax_free',
    label: 'Tax-Free',
    description: 'Items exempt from the 2% GE tax (<50 GP or 47 official exempt IDs)',
    defaultSortBy: 'volume1h',
    defaultSortDir: 'desc',
  },
  {
    id: 'watchlist',
    label: 'Watchlist',
    description: 'Your starred items',
    defaultSortBy: 'score',
    defaultSortDir: 'desc',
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

export const DEFAULT_NATURE_RUNE_PRICE = 100;

export function getWikiListDef(listId: WikiListId): WikiListDef {
  return WIKI_LIST_DEFS.find((def) => def.id === listId) ?? WIKI_LIST_DEFS[0];
}

export function isItemTaxExempt(item: Pick<MarketItem, 'id' | 'sellPrice'>): boolean {
  return calculateGeTax({
    side: 'sell',
    unitPrice: item.sellPrice,
    quantity: 1,
    itemId: item.id,
  }).isExempt;
}

export function calcAlchProfit(
  item: MarketItem,
  natureRunePrice = DEFAULT_NATURE_RUNE_PRICE
): number | null {
  if (item.highAlch === null) return null;
  return item.highAlch - item.buyPrice - natureRunePrice;
}

export function matchesWikiList(
  item: MarketItem,
  listId: WikiListId,
  watchlistSet: ReadonlySet<number>,
  natureRunePrice = DEFAULT_NATURE_RUNE_PRICE
): boolean {
  const avg24hMid =
    item.avgHigh24h !== null && item.avgLow24h !== null
      ? (item.avgHigh24h + item.avgLow24h) / 2
      : item.avgLow24h ?? item.avgHigh24h;
  const expectedHourlyVol = item.volume24h > 0 ? item.volume24h / 24 : 0;
  const spreadPct = item.buyPrice > 0 ? ((item.sellPrice - item.buyPrice) / item.buyPrice) * 100 : 0;

  switch (listId) {
    case 'all':
      return true;
    case 'starter_flips':
      return (
        item.buyPrice >= 50_000 &&
        item.buyPrice <= 500_000 &&
        item.netMargin > 0 &&
        item.roiPct >= 2 &&
        item.roiPct <= 8 &&
        item.volume24h >= 500
      );
    case 'high_margin':
      return item.netMargin >= 50_000 && item.volume24h >= 20;
    case 'price_dip':
      return (
        item.netMargin > 0 &&
        item.volume24h >= 100 &&
        avg24hMid !== null &&
        avg24hMid > 0 &&
        item.buyPrice <= avg24hMid * 0.98
      );
    case 'dumps_24h':
      return (
        item.change24hPct !== null &&
        item.change24hPct <= -3 &&
        item.volume24h >= 50 &&
        item.buyPrice >= 1000
      );
    case 'bulk_margin':
      return (
        item.netMargin > 0 &&
        item.volume1h >= 500 &&
        item.buyLimit !== null &&
        item.buyLimit >= 500 &&
        (item.potential4hProfit ?? 0) >= 50_000
      );
    case 'high_volume':
      return item.netMargin > 0 && item.volume1h >= 1000;
    case 'at_24h_lows':
      return (
        item.netMargin > 0 &&
        item.volume24h >= 500 &&
        item.avgLow24h !== null &&
        item.avgLow24h > 0 &&
        item.buyPrice <= item.avgLow24h * 0.985
      );
    case 'spikes':
      return (
        item.change24hPct !== null &&
        item.change24hPct >= 5 &&
        item.volume24h >= 50 &&
        item.buyPrice >= 500
      );
    case 'stable_flips':
      return (
        item.netMargin > 0 &&
        item.volume1h >= 50 &&
        item.volume24h >= 1_000 &&
        item.change24hPct !== null &&
        Math.abs(item.change24hPct) <= 2.5 &&
        item.roiPct >= 0.5 &&
        item.roiPct <= 6
      );
    case 'f2p':
      return !item.members && item.netMargin > 0 && item.volume24h >= 100;
    case 'volume_spike':
      return (
        item.netMargin > 0 &&
        item.volume1h >= 50 &&
        expectedHourlyVol >= 10 &&
        item.volume1h >= expectedHourlyVol * 2
      );
    case 'oversold_dip':
      return (
        item.volume24h >= 100 &&
        item.change24hPct !== null &&
        item.change24hPct <= -5 &&
        item.avgLow24h !== null &&
        item.avgLow24h > 0 &&
        item.buyPrice <= item.avgLow24h * 0.97
      );
    case 'momentum_recovery':
      return (
        item.netMargin > 0 &&
        item.volume1h >= 20 &&
        item.change24hPct !== null &&
        item.change24hPct <= -2 &&
        item.avgLow24h !== null &&
        item.avgLow24h > 0 &&
        item.sellPrice >= item.avgLow24h * 1.01
      );
    case 'low_volatility':
      return (
        item.netMargin > 0 &&
        item.score >= 60 &&
        item.volume24h >= 2_000 &&
        item.change24hPct !== null &&
        Math.abs(item.change24hPct) <= 1.5 &&
        spreadPct <= 5
      );
    case 'volatile':
      return (
        item.netMargin > 0 &&
        item.volume24h >= 20 &&
        item.volume24h < 50_000 &&
        ((item.change24hPct !== null && Math.abs(item.change24hPct) >= 6) || spreadPct >= 8)
      );
    case 'top_picks':
      return item.netMargin > 0 && item.score >= 55 && item.volume1h >= 10;
    case 'low_vol_margins':
      return item.netMargin >= 25_000 && item.volume24h >= 5 && item.volume24h < 100_000;
    case 'fresh_movers': {
      const nowSec = Math.floor(Date.now() / 1000);
      const latest = Math.max(item.highTime ?? 0, item.lowTime ?? 0);
      return (
        item.netMargin > 0 &&
        item.volume24h >= 200 &&
        latest > 0 &&
        nowSec - latest <= 600
      );
    }
    case 'at_24h_highs':
      return (
        item.netMargin > 0 &&
        item.volume24h >= 500 &&
        item.avgHigh24h !== null &&
        item.avgHigh24h > 0 &&
        item.sellPrice >= item.avgHigh24h * 1.015
      );
    case 'overnight':
      return (
        item.netMargin > 0 &&
        item.volume24h >= 500 &&
        item.roiPct >= 0.5 &&
        item.roiPct <= 15 &&
        item.score >= 50
      );
    case 'high_alch':
      return (calcAlchProfit(item, natureRunePrice) ?? 0) > 0 && item.volume24h >= 50;
    case 'tax_free':
      return isItemTaxExempt(item) && item.netMargin > 0 && item.volume24h >= 1000;
    case 'watchlist':
      return watchlistSet.has(item.id);
  }
}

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
    opts?.cashStackCap !== undefined && opts.cashStackCap !== null && opts.cashStackCap > 0
      ? opts.cashStackCap
      : null;
  const members: MembersFilter = opts?.members ?? 'all';
  const skippedIds = opts?.skippedIds;
  const ignoredIds = opts?.ignoredIds;
  const limit = opts?.limit ?? 25;

  if (limit <= 0) return [];

  const ranked: Array<{ entry: NextSuggestionItem; rank: number }> = [];

  for (const rawItem of items) {
    if (skippedIds?.has(rawItem.id) || ignoredIds?.has(rawItem.id)) continue;
    if (rawItem.buyPrice <= 0 || rawItem.sellPrice <= 0) continue;

    // Correct exact GE tax for any of the 47 exempt item IDs if snapshot taxed them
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
    if (item.volume1h < 5) continue;
    if (members === 'members' && !item.members) continue;
    if (members === 'f2p' && item.members) continue;
    if (cashStackCap !== null && item.buyPrice > cashStackCap) continue;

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
