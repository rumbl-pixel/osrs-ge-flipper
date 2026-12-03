import { calculateGeTax } from '../config/ge-tax-rules.ts';
import type { MarketItem, MembersFilter, SortField } from './types.ts';

export type WikiListId =
  | 'top_picks'
  | 'high_volume'
  | 'low_vol_margins'
  | 'fresh_movers'
  | 'at_24h_lows'
  | 'at_24h_highs'
  | 'high_margin'
  | 'overnight'
  | 'dumps_24h'
  | 'high_alch'
  | 'f2p'
  | 'tax_free'
  | 'all'
  | 'watchlist';

export interface WikiListDef {
  id: WikiListId;
  label: string;
  defaultSortBy: SortField;
  defaultSortDir: 'desc' | 'asc';
}

export const WIKI_LIST_DEFS: readonly WikiListDef[] = [
  { id: 'top_picks', label: 'Top Picks', defaultSortBy: 'score', defaultSortDir: 'desc' },
  { id: 'high_volume', label: 'High Vol', defaultSortBy: 'volume1h', defaultSortDir: 'desc' },
  { id: 'low_vol_margins', label: 'Low Vol Wide', defaultSortBy: 'netMargin', defaultSortDir: 'desc' },
  { id: 'fresh_movers', label: 'Fresh Movers', defaultSortBy: 'roiPct', defaultSortDir: 'desc' },
  { id: 'at_24h_lows', label: 'At 24h Lows', defaultSortBy: 'change24hPct', defaultSortDir: 'asc' },
  { id: 'at_24h_highs', label: 'At 24h Highs', defaultSortBy: 'change24hPct', defaultSortDir: 'desc' },
  { id: 'high_margin', label: 'High Margin', defaultSortBy: 'netMargin', defaultSortDir: 'desc' },
  { id: 'overnight', label: 'Overnight', defaultSortBy: 'potential4hProfit', defaultSortDir: 'desc' },
  { id: 'dumps_24h', label: '24h Dumps', defaultSortBy: 'change24hPct', defaultSortDir: 'asc' },
  { id: 'high_alch', label: 'Alch Profit', defaultSortBy: 'roiPct', defaultSortDir: 'desc' },
  { id: 'f2p', label: 'F2P', defaultSortBy: 'score', defaultSortDir: 'desc' },
  { id: 'tax_free', label: 'Tax-Free', defaultSortBy: 'volume1h', defaultSortDir: 'desc' },
  { id: 'all', label: 'All Wiki', defaultSortBy: 'score', defaultSortDir: 'desc' },
  { id: 'watchlist', label: 'Watchlist', defaultSortBy: 'score', defaultSortDir: 'desc' },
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
  switch (listId) {
    case 'top_picks':
      return item.netMargin > 0 && item.score >= 55 && item.volume1h >= 10;
    case 'high_volume':
      return item.netMargin > 0 && item.volume1h >= 1000;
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
    case 'at_24h_lows':
      return (
        item.netMargin > 0 &&
        item.volume24h >= 500 &&
        item.avgLow24h !== null &&
        item.avgLow24h > 0 &&
        item.buyPrice <= item.avgLow24h * 0.985
      );
    case 'at_24h_highs':
      return (
        item.netMargin > 0 &&
        item.volume24h >= 500 &&
        item.avgHigh24h !== null &&
        item.avgHigh24h > 0 &&
        item.sellPrice >= item.avgHigh24h * 1.015
      );
    case 'high_margin':
      return item.netMargin >= 50_000 && item.volume24h >= 20;
    case 'overnight':
      return (
        item.netMargin > 0 &&
        item.volume24h >= 500 &&
        item.roiPct >= 0.5 &&
        item.roiPct <= 15 &&
        item.score >= 50
      );
    case 'dumps_24h':
      return (
        item.change24hPct !== null &&
        item.change24hPct <= -3 &&
        item.volume24h >= 50 &&
        item.buyPrice >= 1000
      );
    case 'high_alch':
      return (calcAlchProfit(item, natureRunePrice) ?? 0) > 0 && item.volume24h >= 50;
    case 'f2p':
      return !item.members && item.netMargin > 0 && item.volume24h >= 100;
    case 'tax_free':
      return isItemTaxExempt(item) && item.netMargin > 0 && item.volume24h >= 1000;
    case 'watchlist':
      return watchlistSet.has(item.id);
    case 'all':
      return true;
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
