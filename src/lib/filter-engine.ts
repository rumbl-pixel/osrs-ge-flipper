import { calculateGeTax } from '../config/ge-tax-rules.ts';
import { calculateFlipScoreBreakdown } from './ge-math.ts';
import type { MarketItem } from './types.ts';

/**
 * Shared, composable screener/filter engine for the OSRS GE terminal.
 *
 * Every named screener (Starter Flips, High Margin, Dips, ...) is expressed as a
 * declarative {@link FilterSpec}. The same spec language backs the interactive
 * filter bar, the cheap pre-screener and the "Next Suggestion" queue, so a single
 * predicate definition is the source of truth everywhere.
 *
 * Thresholds are calibrated against live competitor capture (flipping.gg,
 * FlipSmart, FlipHub OSRS, Gielinor Gains, 07.gg) and normalised onto the 2% GE
 * tax / 5,000,000 GP cap / 50 GP exemption model used app-wide.
 */

export const DEFAULT_NATURE_RUNE_PRICE = 100;

/** Coarse bucket used to group screeners in the UI. */
export type ScreenerFamilyId =
  | 'all'
  | 'starter'
  | 'profit'
  | 'momentum'
  | 'liquidity'
  | 'stability'
  | 'alchemy'
  | 'personal'
  | 'market';

export interface ScreenerFamily {
  id: ScreenerFamilyId;
  label: string;
  description: string;
}

export const SCREENER_FAMILIES: readonly ScreenerFamily[] = [
  {
    id: 'all',
    label: 'All',
    description: 'The full tradeable universe with live post-tax margins.',
  },
  {
    id: 'starter',
    label: 'Starter',
    description: 'Low-capital, high-confidence flips that respect the 4h buy limit.',
  },
  {
    id: 'profit',
    label: 'Profit',
    description: 'Ranked by raw GP margin, 4h capacity and volume-weighted profit.',
  },
  {
    id: 'momentum',
    label: 'Momentum',
    description: 'Dips, dumps, spikes and fresh movers reacting to recent price action.',
  },
  {
    id: 'liquidity',
    label: 'Liquidity',
    description: 'High-velocity items that fill fast and recycle capital quickly.',
  },
  {
    id: 'stability',
    label: 'Stability',
    description: 'Tight, predictable spreads for safe capital parking and overnight holds.',
  },
  {
    id: 'alchemy',
    label: 'Alchemy',
    description: 'High Alchemy and tax-exempt conversions.',
  },
  {
    id: 'personal',
    label: 'Personal',
    description: 'Your starred watchlist.',
  },
  {
    id: 'market',
    label: 'Market',
    description: 'Broad market scanners: most expensive, most traded, 24h extremes.',
  },
] as const;

// ---------------------------------------------------------------------------
// Filter spec
// ---------------------------------------------------------------------------

export type MembersMode = 'all' | 'members' | 'f2p';

/** Inclusive numeric bounds; `null` means unbounded on that side. */
export interface FilterSpec {
  /** Grouping family the screener belongs to. */
  family?: ScreenerFamilyId;
  /** Maximum capital (GP) allowed for a single buy price. */
  maxBuyPrice?: number | null;
  /** Minimum capital (GP) required for a single buy price. */
  minBuyPrice?: number | null;
  /** Minimum post-tax GP margin per unit. */
  minNetMargin?: number | null;
  /** Minimum post-tax ROI percentage. */
  minRoiPct?: number | null;
  /** Maximum post-tax ROI percentage (filters out illiquid spikes). */
  maxRoiPct?: number | null;
  /** Minimum price spread percentage (sell/buy - 1). */
  minSpreadPct?: number | null;
  /** Maximum price spread percentage. */
  maxSpreadPct?: number | null;
  /** Minimum 1h traded volume. */
  minVolume1h?: number | null;
  /** Minimum 24h traded volume. */
  minVolume24h?: number | null;
  /** Maximum 24h traded volume (crafting an illiquid / patient list). */
  maxVolume24h?: number | null;
  /** Minimum 1h volume as a multiplier of the 24h/24 expected hourly pace. */
  minVolumeRatio?: number | null;
  /** Minimum 4h buy-limit profit potential. */
  minPotential4hProfit?: number | null;
  /** Minimum 4h buy limit size. */
  minBuyLimit?: number | null;
  /** Minimum composite flip score (0-100). */
  minScore?: number | null;
  /** Maximum absolute 24h % change (stability). */
  maxAbsChange24hPct?: number | null;
  /** Minimum 24h % change (momentum up). */
  minChange24hPct?: number | null;
  /** Maximum 24h % change (dumps / down side). */
  maxChange24hPct?: number | null;
  /** Buy price as a fraction (0-1) of the 24h average mid. */
  maxBuyVsAvgMid24h?: number | null;
  /** Buy price as a fraction of the 24h average low. */
  maxBuyVsAvgLow24h?: number | null;
  /** Sell price as a fraction of the 24h average high. */
  minSellVsAvgHigh24h?: number | null;
  /** Require most-recent trade within this many seconds. */
  maxTradeAgeSeconds?: number | null;
  /** Members / free-to-play universe. */
  members?: MembersMode;
  /** Require positive High Alchemy profit per cast. */
  requireAlchProfit?: boolean;
  /** Minimum High Alchemy profit per 4h limit. */
  minAlchProfitPerLimit?: number | null;
  /** Restrict to GE tax-exempt items (<50 GP or the 47 exempt IDs). */
  taxExemptOnly?: boolean;
  /** Restrict to starred watchlist items. */
  watchlistOnly?: boolean;
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Null-propagating helper: an absent comparator means "no constraint". */
function gte(value: number | null | undefined, bound: number | null | undefined): boolean {
  if (!isFiniteNumber(bound)) return true;
  return isFiniteNumber(value) && value >= bound;
}

function lte(value: number | null | undefined, bound: number | null | undefined): boolean {
  if (!isFiniteNumber(bound)) return true;
  return isFiniteNumber(value) && value <= bound;
}

export interface FilterContext {
  /** Starred item IDs; used by `watchlistOnly`. */
  watchlist?: ReadonlySet<number>;
  /** Reference timestamp (unix seconds) for freshness checks. Defaults to now. */
  nowSec?: number;
  /** Reference Nature rune price for alchemy profit fallbacks. */
  natureRunePrice?: number;
}

/** Resolves a per-unit alch profit, preferring the precomputed field. */
export function resolveAlchProfit(item: MarketItem, natureRunePrice: number): number | null {
  if (isFiniteNumber(item.alchProfit)) return item.alchProfit;
  if (!isFiniteNumber(item.highAlch)) return null;
  return item.highAlch - item.buyPrice - natureRunePrice;
}

export function isTaxExempt(item: Pick<MarketItem, 'id' | 'sellPrice'>): boolean {
  return calculateGeTax({
    side: 'sell',
    unitPrice: item.sellPrice,
    quantity: 1,
    itemId: item.id,
  }).isExempt;
}

export function itemSpreadPct(item: Pick<MarketItem, 'buyPrice' | 'sellPrice'>): number {
  return item.buyPrice > 0 ? ((item.sellPrice - item.buyPrice) / item.buyPrice) * 100 : 0;
}

function expectedHourlyVolume(item: Pick<MarketItem, 'volume24h'>): number {
  return item.volume24h > 0 ? item.volume24h / 24 : 0;
}

function avgMid24h(item: MarketItem): number | null {
  return isFiniteNumber(item.avgHigh24h) && isFiniteNumber(item.avgLow24h)
    ? (item.avgHigh24h + item.avgLow24h) / 2
    : null;
}

/**
 * Evaluates a single {@link FilterSpec} against an item. All bounds are
 * inclusive; any unset bound is ignored.
 */
export function matchesFilterSpec(
  item: MarketItem,
  spec: FilterSpec,
  ctx: FilterContext = {}
): boolean {
  const watchlist = ctx.watchlist;
  const nowSec = ctx.nowSec ?? Math.floor(Date.now() / 1000);
  const natureRunePrice = ctx.natureRunePrice ?? DEFAULT_NATURE_RUNE_PRICE;

  if (spec.watchlistOnly && !watchlist?.has(item.id)) return false;

  if (spec.members === 'members' && !item.members) return false;
  if (spec.members === 'f2p' && item.members) return false;

  if (!gte(item.buyPrice, spec.minBuyPrice)) return false;
  if (!lte(item.buyPrice, spec.maxBuyPrice)) return false;
  if (!gte(item.netMargin, spec.minNetMargin)) return false;
  if (!gte(item.roiPct, spec.minRoiPct)) return false;
  if (!lte(item.roiPct, spec.maxRoiPct)) return false;

  if (isFiniteNumber(spec.minSpreadPct) || isFiniteNumber(spec.maxSpreadPct)) {
    const spread = itemSpreadPct(item);
    if (!gte(spread, spec.minSpreadPct)) return false;
    if (!lte(spread, spec.maxSpreadPct)) return false;
  }

  if (!gte(item.volume1h, spec.minVolume1h)) return false;
  if (!gte(item.volume24h, spec.minVolume24h)) return false;
  if (!lte(item.volume24h, spec.maxVolume24h)) return false;

  if (isFiniteNumber(spec.minVolumeRatio)) {
    const expected = expectedHourlyVolume(item);
    if (expected <= 0 || item.volume1h < expected * spec.minVolumeRatio) return false;
  }

  if (!gte(item.potential4hProfit, spec.minPotential4hProfit)) return false;
  if (!gte(item.buyLimit, spec.minBuyLimit)) return false;
  if (!gte(item.score, spec.minScore)) return false;

  if (isFiniteNumber(spec.maxAbsChange24hPct)) {
    if (!isFiniteNumber(item.change24hPct)) return false;
    if (Math.abs(item.change24hPct) > spec.maxAbsChange24hPct) return false;
  }
  if (!gte(item.change24hPct, spec.minChange24hPct)) return false;
  if (!lte(item.change24hPct, spec.maxChange24hPct)) return false;

  if (isFiniteNumber(spec.maxBuyVsAvgMid24h)) {
    const mid = avgMid24h(item);
    if (mid === null || mid <= 0 || item.buyPrice > mid * spec.maxBuyVsAvgMid24h) return false;
  }
  if (isFiniteNumber(spec.maxBuyVsAvgLow24h)) {
    const low = item.avgLow24h;
    if (!isFiniteNumber(low) || low <= 0 || item.buyPrice > low * spec.maxBuyVsAvgLow24h) {
      return false;
    }
  }
  if (isFiniteNumber(spec.minSellVsAvgHigh24h)) {
    const high = item.avgHigh24h;
    if (!isFiniteNumber(high) || high <= 0 || item.sellPrice < high * spec.minSellVsAvgHigh24h) {
      return false;
    }
  }

  if (isFiniteNumber(spec.maxTradeAgeSeconds)) {
    const latest = Math.max(item.highTime ?? 0, item.lowTime ?? 0);
    if (latest <= 0 || nowSec - latest > spec.maxTradeAgeSeconds) return false;
  }

  if (spec.taxExemptOnly && !isTaxExempt(item)) return false;

  if (spec.requireAlchProfit) {
    const alch = resolveAlchProfit(item, natureRunePrice);
    if (alch === null || alch <= 0) return false;
  }
  if (isFiniteNumber(spec.minAlchProfitPerLimit)) {
    const alch = resolveAlchProfit(item, natureRunePrice);
    const perLimit =
      alch !== null && isFiniteNumber(item.buyLimit) ? alch * item.buyLimit : null;
    if (perLimit === null || perLimit < spec.minAlchProfitPerLimit) return false;
  }

  return true;
}

/** Convenience: does this item match *any* of the given specs? */
export function matchesAnySpec(
  item: MarketItem,
  specs: readonly FilterSpec[],
  ctx: FilterContext = {}
): boolean {
  return specs.some((spec) => matchesFilterSpec(item, spec, ctx));
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

export type ScreenerSortKey =
  | 'score'
  | 'netMargin'
  | 'roiPct'
  | 'potential4hProfit'
  | 'volume1h'
  | 'volume24h'
  | 'change24hPct'
  | 'buyPrice'
  | 'alchProfit'
  | 'marginTimesVolume';

export interface SortOption {
  key: ScreenerSortKey;
  label: string;
  dir: 'desc' | 'asc';
}

/** Ordered sort options for the screener toolbar. */
export const SCREENER_SORT_OPTIONS: readonly SortOption[] = [
  { key: 'score', label: 'Score', dir: 'desc' },
  { key: 'netMargin', label: 'Margin', dir: 'desc' },
  { key: 'roiPct', label: 'ROI %', dir: 'desc' },
  { key: 'potential4hProfit', label: '4h Max', dir: 'desc' },
  { key: 'marginTimesVolume', label: 'M×V', dir: 'desc' },
  { key: 'volume1h', label: '1h Vol', dir: 'desc' },
  { key: 'volume24h', label: '24h Vol', dir: 'desc' },
  { key: 'change24hPct', label: '24h %', dir: 'desc' },
  { key: 'buyPrice', label: 'Buy Price', dir: 'desc' },
  { key: 'alchProfit', label: 'Alch Profit', dir: 'desc' },
] as const;

/** Returns a comparable numeric value for an item and sort key (or null). */
export function getSortValue(item: MarketItem, key: ScreenerSortKey): number | null {
  switch (key) {
    case 'netMargin':
      return item.netMargin;
    case 'roiPct':
      return item.roiPct;
    case 'potential4hProfit':
      return item.potential4hProfit;
    case 'volume1h':
      return item.volume1h;
    case 'volume24h':
      return item.volume24h;
    case 'change24hPct':
      return item.change24hPct;
    case 'buyPrice':
      return item.buyPrice;
    case 'alchProfit':
      return resolveAlchProfit(item, DEFAULT_NATURE_RUNE_PRICE);
    case 'marginTimesVolume':
      // Hourly flip potential: net margin × 1h volume (FlipSmart M×V).
      return item.netMargin * item.volume1h;
    case 'score':
    default:
      return item.score;
  }
}

/**
 * Stable-ish comparator for a given sort key + direction. Missing values always
 * sink to the bottom; ties fall back to 1h volume then item id for determinism.
 */
export function compareBySortKey(
  a: MarketItem,
  b: MarketItem,
  key: ScreenerSortKey,
  dir: 'desc' | 'asc'
): number {
  const dirMult = dir === 'asc' ? 1 : -1;
  const va = getSortValue(a, key);
  const vb = getSortValue(b, key);
  if (va === null && vb !== null) return 1;
  if (va !== null && vb === null) return -1;
  if (va !== null && vb !== null) {
    const diff = va - vb;
    if (diff !== 0) return diff * dirMult;
  }
  if (b.volume1h !== a.volume1h) return (b.volume1h - a.volume1h) * (dirMult === 1 ? -1 : 1);
  return a.id - b.id;
}

// ---------------------------------------------------------------------------
// Budget / risk model
// ---------------------------------------------------------------------------

export interface BudgetTier {
  id: string;
  label: string;
  /** Maximum GP to spend on a single item / own position. */
  cap: number | null;
  /** Human hint describing the intended playstyle at this stack size. */
  hint: string;
}

/**
 * Cash-stack budget bands synthesised from FlipSmart's 1M / 10M / 100M guide
 * tiers and FlipHub's "Under 1M / 1M–20M / 20M+" guidance. These are advisory
 * pre-screener caps; the free-form filter bar can set any value.
 */
export const BUDGET_TIERS: readonly BudgetTier[] = [
  { id: 'any', label: 'Any', cap: null, hint: 'No capital cap' },
  { id: '1m', label: '1M', cap: 1_000_000, hint: 'Velocity beats value — fill all 8 slots' },
  { id: '5m', label: '5M', cap: 5_000_000, hint: 'Starter band: cheap, high-fill items' },
  { id: '10m', label: '10M', cap: 10_000_000, hint: 'Blend velocity with mid-value gear' },
  { id: '25m', label: '25M', cap: 25_000_000, hint: 'Diversify across unrelated flips' },
  { id: '50m', label: '50M', cap: 50_000_000, hint: 'Higher-value items, tolerate slower fills' },
  { id: '100m', label: '100M', cap: 100_000_000, hint: 'Capital efficiency up the price ladder' },
  { id: '250m', label: '250M', cap: 250_000_000, hint: 'Fewer, larger flips with a cash buffer' },
] as const;

export type RiskProfileId = 'safe' | 'balanced' | 'aggressive';

/**
 * Risk profiles map onto the FlipSmart "liquidity / volatility / margin
 * stability" dimensions plus a minimum return floor. Used to tighten/loosen the
 * Next Suggestion queue and the Starter Flips screener.
 */
export interface RiskProfile {
  id: RiskProfileId;
  label: string;
  minScore: number;
  minVolume24h: number;
  maxAbsChange24hPct: number;
  minRoiPct: number;
}

export const RISK_PROFILES: readonly RiskProfile[] = [
  {
    id: 'safe',
    label: 'Safe',
    minScore: 62,
    minVolume24h: 2_000,
    maxAbsChange24hPct: 3,
    minRoiPct: 1,
  },
  {
    id: 'balanced',
    label: 'Balanced',
    minScore: 50,
    minVolume24h: 500,
    maxAbsChange24hPct: 6,
    minRoiPct: 0.5,
  },
  {
    id: 'aggressive',
    label: 'Aggressive',
    minScore: 40,
    minVolume24h: 50,
    maxAbsChange24hPct: 15,
    minRoiPct: 0.25,
  },
] as const;

export function getRiskProfile(id: RiskProfileId): RiskProfile {
  return RISK_PROFILES.find((p) => p.id === id) ?? RISK_PROFILES[1];
}

/** Builds a spec fragment that enforces a risk profile's gates. */
export function riskProfileSpec(profile: RiskProfile): FilterSpec {
  return {
    minScore: profile.minScore,
    minVolume24h: profile.minVolume24h,
    maxAbsChange24hPct: profile.maxAbsChange24hPct,
    minRoiPct: profile.minRoiPct,
  };
}

// ---------------------------------------------------------------------------
// Composite score breakdown exposure
// ---------------------------------------------------------------------------

export interface ScoreBreakdownSummary {
  liquidity: number;
  roi: number;
  capacity: number;
  total: number;
}

/** Reuses the canonical scorer so screeners never diverge from the score column. */
export function scoreBreakdown(item: MarketItem): ScoreBreakdownSummary {
  const b = calculateFlipScoreBreakdown({
    netMargin: item.netMargin,
    roiPct: item.roiPct,
    volume1h: item.volume1h,
    volume24h: item.volume24h,
    buyLimit: item.buyLimit,
    buyPrice: item.buyPrice,
  });
  return {
    liquidity: b.liquidityScore,
    roi: b.roiScore,
    capacity: b.profitScore,
    total: b.score,
  };
}
