import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { calculateGeTax } from '../config/ge-tax-rules.ts';
import {
  buildWikiSnapshotRows,
  type WikiAggregateMap,
  type WikiLatestMap,
  type WikiMappingItem,
} from './price-snapshot.ts';
import type {
  MarketItem,
  MembersFilter,
  TimeseriesPoint,
  TimeseriesTimestep,
} from './types.ts';
import { fetchItemTimeseries, fetchMarketSnapshot } from './wiki-api.ts';

const WIKI_API_BASE = 'https://prices.runescape.wiki/api/v1/osrs';
const WIKI_USER_AGENT = 'osrs-ge-flipper-personal/0.1 (suggestion learning engine)';

const TIMESERIES_1H_TTL_MS = 5 * 60 * 1000;
const TIMESERIES_6H_TTL_MS = 15 * 60 * 1000;
const ENRICHED_RESPONSE_TTL_MS = 2 * 60 * 1000;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_BAYESIAN_PRIOR_STRENGTH = 4;
const DEFAULT_BAYESIAN_PRIOR_WIN_RATE = 0.55;

export type SignalTag =
  | 'DIP_VS_7D'
  | 'DIP_VS_24H'
  | 'OVEREXTENDED_SPIKE'
  | 'BUY_PRESSURE'
  | 'SELL_PRESSURE_RISK'
  | 'STABLE_SPREAD'
  | 'UNSTABLE_SPREAD'
  | 'VOL_SURGE'
  | 'HIGH_VOLATILITY_RISK'
  | 'PROVEN_WINNER'
  | 'REPEAT_LOSER'
  | 'SNAPSHOT_VERIFIED'
  | 'TAX_EXEMPT';

export interface ExactFlipEconomics {
  taxPerItem: number;
  netMargin: number;
  roiPct: number;
  isTaxExempt: boolean;
}

export interface TimeseriesMetrics {
  candles1h: number;
  candles6h: number;
  avgMid24h: number | null;
  volatility24hPct: number | null;
  meanReversionZ24h: number | null;
  avgMid7d: number | null;
  volatility7dPct: number | null;
  meanReversionZ7d: number | null;
  pctVs7dAvg: number | null;
  spreadStabilityPct: number | null;
  positiveSpreadCandles: number;
  totalSpreadCandles: number;
  medianSpreadGp: number | null;
  buyPressurePct: number | null;
  volumeAccelRatio: number | null;
}

export type CapitalTierId = 'micro_velocity' | 'mid_pvm' | 'high_ticket';

export interface CapitalTierInfo {
  id: CapitalTierId;
  label: string;
  liquidGp: number | null;
  slotAllocationPct: number;
  maxSlotCapitalGp: number | null;
  focus: string;
}

export const MICRO_TIER_MAX_GP = 25_000_000;
export const MID_TIER_MAX_GP = 250_000_000;
export const STALE_FILL_MULTIPLIER = 1.5;
export const DEFAULT_MEDIAN_FILL_MINUTES = 60;

export function readLiveLiquidGpFromGeState(overrideRepoDir?: string): number | null {
  try {
    const repoDir =
      overrideRepoDir?.trim() ||
      process.env.EVIDENCE_FLIPPER_DIR?.trim() ||
      path.resolve(process.cwd(), '..', 'evidence-based-osrs-flipper');
    const statePath = path.join(repoDir, 'state', 'ge_state.json');
    if (!existsSync(statePath)) return null;
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
    for (const key of ['liquid_gp', 'cash_gp', 'cash'] as const) {
      const val = raw[key];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        return Math.floor(val);
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function classifyCapitalTier(liquidGp: number | null): CapitalTierInfo {
  if (liquidGp === null || !Number.isFinite(liquidGp) || liquidGp <= 0) {
    return {
      id: 'mid_pvm',
      label: '25M–250M Mid-Tier PvM Supplies & Gear',
      liquidGp: null,
      slotAllocationPct: 0.4,
      maxSlotCapitalGp: null,
      focus: 'Mid-tier PvM supplies, potions, and barrows/zenyte-tier gear',
    };
  }
  const gp = Math.floor(liquidGp);
  if (gp < MICRO_TIER_MAX_GP) {
    const pct = 0.35;
    return {
      id: 'micro_velocity',
      label: '< 25M High-Velocity Bulk Consumables',
      liquidGp: gp,
      slotAllocationPct: pct,
      maxSlotCapitalGp: Math.max(1, Math.floor(gp * pct)),
      focus: 'High-velocity bulk consumables (fast 4-hour limit churn)',
    };
  }
  if (gp <= MID_TIER_MAX_GP) {
    const pct = 0.4;
    return {
      id: 'mid_pvm',
      label: '25M–250M Mid-Tier PvM Supplies & Gear',
      liquidGp: gp,
      slotAllocationPct: pct,
      maxSlotCapitalGp: Math.max(1, Math.floor(gp * pct)),
      focus: 'Mid-tier PvM supplies, potions, and barrows/zenyte-tier gear',
    };
  }
  const pct = 0.6;
  return {
    id: 'high_ticket',
    label: '> 250M High-Ticket Raids/Nex Gear (5M Tax Cap)',
    liquidGp: gp,
    slotAllocationPct: pct,
    maxSlotCapitalGp: Math.max(1, Math.floor(gp * pct)),
    focus: 'High-ticket raids/nex gear leveraging the 5,000,000 GP flat tax cap',
  };
}

export function isOfferStale(
  elapsedMinutes: number,
  medianFillMinutes: number | null
): boolean {
  if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < 0) return false;
  const baseline =
    medianFillMinutes !== null && Number.isFinite(medianFillMinutes) && medianFillMinutes > 0
      ? medianFillMinutes
      : DEFAULT_MEDIAN_FILL_MINUTES;
  return elapsedMinutes > baseline * STALE_FILL_MULTIPLIER;
}

export function estimateExpectedFillMinutes(
  item: MarketItem,
  personalHistory: PersonalItemStats | null,
  recommendedQty: number
): { minutes: number; source: 'supabase_median' | 'volume_fallback' } {
  if (
    personalHistory &&
    personalHistory.medianFillMinutes !== undefined &&
    personalHistory.medianFillMinutes !== null &&
    (personalHistory.fillDurationSampleCount ?? 0) >= 2
  ) {
    return {
      minutes: Math.max(1, Number(personalHistory.medianFillMinutes.toFixed(1))),
      source: 'supabase_median',
    };
  }

  // Deterministic volume-based fallback when Supabase trade_matches history is sparse
  const qty = Math.max(1, recommendedQty);
  const vol1h = Math.max(0, item.volume1h || 0);
  let fallbackMinutes: number;
  if (vol1h > 0) {
    const hourlyCapture = Math.max(1, vol1h * 0.15);
    const roundTripHours = clamp((2 * qty) / hourlyCapture, 0.25, 12);
    fallbackMinutes = roundTripHours * 60;
  } else {
    fallbackMinutes = 240;
  }

  if (
    personalHistory &&
    personalHistory.medianFillMinutes !== undefined &&
    personalHistory.medianFillMinutes !== null
  ) {
    fallbackMinutes = (personalHistory.medianFillMinutes + fallbackMinutes) / 2;
  }

  return {
    minutes: Math.max(1, Number(fallbackMinutes.toFixed(1))),
    source: 'volume_fallback',
  };
}

export interface TradeMatchLearningRow {
  item_id: number;
  item_name?: string | null;
  quantity?: number | string | null;
  buy_cost_total: number | string | null;
  sell_net_total?: number | string | null;
  net_profit: number | string | null;
  status: string;
  opened_at?: string | null;
  closed_at?: string | null;
}

export interface PersonalItemStats {
  itemId: number;
  itemName: string;
  flipCount: number;
  winCount: number;
  lossCount: number;
  breakevenCount: number;
  rawWinRatePct: number;
  bayesianWinRatePct: number;
  totalRealizedProfit: number;
  avgProfitPerFlip: number;
  avgRoiPct: number;
  medianFillMinutes?: number | null;
  fillDurationSampleCount?: number;
  lastFlippedAt: string | null;
  affinityScoreDelta: number;
}

export interface PersonalLearningProfile {
  totalMatchesAnalyzed: number;
  uniqueItemsFlipped: number;
  globalWinRatePct: number | null;
  totalRealizedProfit: number;
  avgRoiPct: number | null;
  byItemId: Record<number, PersonalItemStats>;
}

export interface PriceSnapshotLearningRow {
  captured_at: string;
  item_id: number;
  latest_high: number | string | null;
  latest_low: number | string | null;
  avg_high_5m?: number | string | null;
  avg_low_5m?: number | string | null;
  avg_high_1h?: number | string | null;
  avg_low_1h?: number | string | null;
}

export interface SnapshotMetrics {
  snapshotCount: number;
  avgMidSnapshot: number | null;
  priceVsSnapshotBaselinePct: number | null;
  positiveMarginRatePct: number | null;
  latestCapturedAt: string | null;
}

export interface EnrichedSuggestion {
  item: MarketItem;
  recommendedQty: number;
  capitalRequired: number;
  estProfit: number;
  roiPct: number;
  taxPerItem: number;
  isTaxExempt: boolean;
  predictedBuy: number;
  predictedSell: number;
  predictedNetMargin: number;
  predictedRoiPct: number;
  expectedFillMinutes: number;
  expectedFillHours: number;
  fillDurationSource: 'supabase_median' | 'volume_fallback';
  gpPerSlotHour: number;
  capitalTier: CapitalTierId;
  predictiveScore: number;
  confidence: 'High' | 'Medium' | 'Speculative';
  primaryTag: string;
  signalTags: SignalTag[];
  signalReasons: string[];
  timeseries: TimeseriesMetrics | null;
  personalHistory: PersonalItemStats | null;
  snapshotMetrics: SnapshotMetrics | null;
}

export interface LearningTelemetry {
  wikiCandles1hAnalyzed: number;
  wikiCandles6hAnalyzed: number;
  wikiItemsEnriched: number;
  personalMatchesAnalyzed: number;
  personalUniqueItems: number;
  personalGlobalWinRatePct: number | null;
  priceSnapshotsUsed: number;
  priceSnapshotsTableAvailable: boolean;
  supabaseConfigured: boolean;
  capitalTier?: CapitalTierInfo;
  cacheStatus: 'HIT' | 'MISS' | 'REFRESHED';
  generatedAt: string;
}

export interface EnrichedSuggestionsResponse {
  suggestions: EnrichedSuggestion[];
  telemetry: LearningTelemetry;
  personalSummary: {
    totalMatches: number;
    uniqueItems: number;
    globalWinRatePct: number | null;
    totalRealizedProfit: number;
  };
}

export interface EnrichedSuggestionsOptions {
  cashStack?: number | null;
  members?: MembersFilter;
  limit?: number;
  refresh?: boolean;
  maxWikiEnrichItems?: number;
}

export interface CaptureSnapshotResult {
  status: 'captured' | 'skipped';
  reason?: string;
  capturedAtIso?: string;
  catalogRows: number;
  snapshotRows: number;
}

export interface SuggestionLearningDeps {
  fetchMarketSnapshot?: typeof fetchMarketSnapshot;
  fetchItemTimeseries?: (
    itemId: number,
    timestep: TimeseriesTimestep
  ) => Promise<TimeseriesPoint[]>;
  supabase?: SupabaseClient | null;
  nowMs?: () => number;
}

// In-memory TTL caches to keep Wiki API calls respectful and fast
const timeseriesCache = new Map<
  string,
  { expiresAt: number; points: TimeseriesPoint[] }
>();

const enrichedResponseCache = new Map<
  string,
  { expiresAt: number; response: EnrichedSuggestionsResponse }
>();

const MAX_TIMESERIES_CACHE_ENTRIES = 400;
const MAX_ENRICHED_CACHE_ENTRIES = 48;

function pruneMapCache<V extends { expiresAt: number }>(
  cache: Map<string, V>,
  now: number,
  maxEntries: number
): void {
  for (const [key, entry] of cache.entries()) {
    if (entry.expiresAt <= now) {
      cache.delete(key);
    }
  }
  while (cache.size >= maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function clearSuggestionLearningCaches(): void {
  timeseriesCache.clear();
  enrichedResponseCache.clear();
}

function getSupabaseAdminClient(): SupabaseClient | null {
  const url =
    process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function toFiniteNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function computeMeanAndStd(values: readonly number[]): { mean: number; std: number } | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / values.length;
  if (values.length === 1) return { mean, std: 0 };
  let sqDiff = 0;
  for (const v of values) {
    const d = v - mean;
    sqDiff += d * d;
  }
  return { mean, std: Math.sqrt(sqDiff / values.length) };
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Exact OSRS GE flip economics using `calculateGeTax` (2% floor, 5M cap,
 * <50 GP exempt, and all 47 explicitly exempt item IDs).
 */
export function computeExactFlipEconomics(
  itemId: number,
  buyPrice: number,
  sellPrice: number
): ExactFlipEconomics {
  if (
    !Number.isFinite(buyPrice) ||
    !Number.isFinite(sellPrice) ||
    buyPrice <= 0 ||
    sellPrice <= 0
  ) {
    return { taxPerItem: 0, netMargin: 0, roiPct: 0, isTaxExempt: false };
  }

  const taxInfo = calculateGeTax({
    side: 'sell',
    unitPrice: Math.round(sellPrice),
    quantity: 1,
    itemId,
  });

  const netMargin = Math.round(sellPrice) - taxInfo.taxPerItem - Math.round(buyPrice);
  const roiPct = buyPrice > 0 ? (netMargin / buyPrice) * 100 : 0;

  return {
    taxPerItem: taxInfo.taxPerItem,
    netMargin,
    roiPct,
    isTaxExempt: taxInfo.isExempt,
  };
}

/**
 * Normalizes a MarketItem's tax, netMargin, roiPct, and potential4hProfit
 * against exact item-ID-aware GE tax rules (including all 47 exempt IDs).
 */
export function normalizeMarketItemTax(item: MarketItem): MarketItem {
  const econ = computeExactFlipEconomics(item.id, item.buyPrice, item.sellPrice);
  const potential4hProfit =
    item.buyLimit !== null && item.buyLimit > 0 ? econ.netMargin * item.buyLimit : null;

  if (
    econ.taxPerItem === item.tax &&
    econ.netMargin === item.netMargin &&
    Math.abs(econ.roiPct - item.roiPct) < 1e-6
  ) {
    return item;
  }

  return {
    ...item,
    tax: econ.taxPerItem,
    netMargin: econ.netMargin,
    roiPct: econ.roiPct,
    potential4hProfit,
  };
}

function extractMidpoints(points: readonly TimeseriesPoint[]): number[] {
  const mids: number[] = [];
  for (const pt of points) {
    const h = pt.avgHighPrice;
    const l = pt.avgLowPrice;
    if (h !== null && h > 0 && l !== null && l > 0) {
      mids.push((h + l) / 2);
    } else if (h !== null && h > 0) {
      mids.push(h);
    } else if (l !== null && l > 0) {
      mids.push(l);
    }
  }
  return mids;
}

/**
 * Computes multi-timeframe volatility, mean-reversion z-scores, spread stability,
 * buy/sell volume imbalance, and volume acceleration from Wiki 1h and 6h candles.
 */
export function analyzeTimeseries(
  itemId: number,
  currentBuy: number,
  currentSell: number,
  series1h: readonly TimeseriesPoint[],
  series6h: readonly TimeseriesPoint[]
): TimeseriesMetrics {
  const sorted1h = [...series1h].sort((a, b) => a.timestamp - b.timestamp);
  const sorted6h = [...series6h].sort((a, b) => a.timestamp - b.timestamp);

  const recent24h = sorted1h.slice(-24);
  const recent7d6h = sorted6h.slice(-28);
  const recent7dFallback = sorted1h.slice(-168);

  const mids24h = extractMidpoints(recent24h.length > 0 ? recent24h : sorted6h.slice(-4));
  const mids7d = extractMidpoints(recent7d6h.length >= 4 ? recent7d6h : recent7dFallback);

  const stats24h = computeMeanAndStd(mids24h);
  const stats7d = computeMeanAndStd(mids7d);

  const avgMid24h = stats24h ? Math.round(stats24h.mean) : null;
  const volatility24hPct =
    stats24h && stats24h.mean > 0 ? (stats24h.std / stats24h.mean) * 100 : null;
  const meanReversionZ24h =
    stats24h && stats24h.mean > 0 && currentBuy > 0
      ? clamp(
          (currentBuy - stats24h.mean) / Math.max(stats24h.std, stats24h.mean * 0.005),
          -4,
          4
        )
      : null;

  const avgMid7d = stats7d ? Math.round(stats7d.mean) : null;
  const volatility7dPct =
    stats7d && stats7d.mean > 0 ? (stats7d.std / stats7d.mean) * 100 : null;
  const meanReversionZ7d =
    stats7d && stats7d.mean > 0 && currentBuy > 0
      ? clamp(
          (currentBuy - stats7d.mean) / Math.max(stats7d.std, stats7d.mean * 0.0075),
          -4,
          4
        )
      : null;
  const pctVs7dAvg =
    stats7d && stats7d.mean > 0 && currentBuy > 0
      ? ((currentBuy - stats7d.mean) / stats7d.mean) * 100
      : null;

  // Spread stability across recent candles (prefer 1h last 24, fallback to 6h last 16)
  const spreadSource = recent24h.length >= 4 ? recent24h : sorted6h.slice(-16);
  const positiveMargins: number[] = [];
  let totalSpreadCandles = 0;

  for (const pt of spreadSource) {
    if (
      pt.avgHighPrice !== null &&
      pt.avgHighPrice > 0 &&
      pt.avgLowPrice !== null &&
      pt.avgLowPrice > 0
    ) {
      totalSpreadCandles += 1;
      const econ = computeExactFlipEconomics(itemId, pt.avgLowPrice, pt.avgHighPrice);
      if (econ.netMargin > 0) {
        positiveMargins.push(econ.netMargin);
      }
    }
  }

  let spreadStabilityPct: number | null = null;
  const medianSpreadGp = computeMedian(positiveMargins);
  if (totalSpreadCandles > 0) {
    const posRatio = positiveMargins.length / totalSpreadCandles;
    let consistencyFactor = 1;
    if (positiveMargins.length >= 3) {
      const spreadStats = computeMeanAndStd(positiveMargins);
      if (spreadStats && spreadStats.mean > 0) {
        const cv = spreadStats.std / spreadStats.mean;
        consistencyFactor = clamp(1 - cv * 0.25, 0.55, 1);
      }
    }
    // Check if live spread aligns reasonably with historical median positive spread
    const currentMargin = computeExactFlipEconomics(itemId, currentBuy, currentSell).netMargin;
    let liveRealismFactor = 1;
    if (medianSpreadGp !== null && medianSpreadGp > 0 && currentMargin > medianSpreadGp * 4) {
      liveRealismFactor = 0.82; // unusually wide transient live spread
    }
    spreadStabilityPct = Math.round(
      clamp(posRatio * 100 * consistencyFactor * liveRealismFactor, 0, 100)
    );
  }

  // Buy/Sell volume imbalance over last 6h (highPriceVolume = insta-buy demand)
  const pressureSource = recent24h.length > 0 ? recent24h.slice(-6) : sorted6h.slice(-2);
  let highVol = 0;
  let lowVol = 0;
  for (const pt of pressureSource) {
    highVol += Math.max(0, pt.highPriceVolume || 0);
    lowVol += Math.max(0, pt.lowPriceVolume || 0);
  }
  const totalPressureVol = highVol + lowVol;
  const buyPressurePct =
    totalPressureVol > 0 ? Number(((highVol / totalPressureVol) * 100).toFixed(1)) : null;

  // Volume acceleration: recent 3h hourly run-rate vs 24h hourly run-rate
  let volumeAccelRatio: number | null = null;
  if (recent24h.length >= 4) {
    const total24hVol = recent24h.reduce(
      (acc, pt) => acc + Math.max(0, pt.highPriceVolume || 0) + Math.max(0, pt.lowPriceVolume || 0),
      0
    );
    const avgHourly24h = total24hVol / recent24h.length;
    const recentSlice = recent24h.slice(-3);
    const recentHourly =
      recentSlice.reduce(
        (acc, pt) =>
          acc + Math.max(0, pt.highPriceVolume || 0) + Math.max(0, pt.lowPriceVolume || 0),
        0
      ) / recentSlice.length;

    if (avgHourly24h > 0) {
      volumeAccelRatio = Number(clamp(recentHourly / avgHourly24h, 0, 10).toFixed(2));
    }
  }

  return {
    candles1h: sorted1h.length,
    candles6h: sorted6h.length,
    avgMid24h,
    volatility24hPct:
      volatility24hPct !== null ? Number(volatility24hPct.toFixed(2)) : null,
    meanReversionZ24h:
      meanReversionZ24h !== null ? Number(meanReversionZ24h.toFixed(2)) : null,
    avgMid7d,
    volatility7dPct:
      volatility7dPct !== null ? Number(volatility7dPct.toFixed(2)) : null,
    meanReversionZ7d:
      meanReversionZ7d !== null ? Number(meanReversionZ7d.toFixed(2)) : null,
    pctVs7dAvg: pctVs7dAvg !== null ? Number(pctVs7dAvg.toFixed(2)) : null,
    spreadStabilityPct,
    positiveSpreadCandles: positiveMargins.length,
    totalSpreadCandles,
    medianSpreadGp: medianSpreadGp !== null ? Math.round(medianSpreadGp) : null,
    buyPressurePct,
    volumeAccelRatio,
  };
}

/**
 * Aggregates completed Supabase `trade_matches` rows into per-item personal flip
 * performance with Bayesian win-rate smoothing so 1 lucky flip never overfits.
 */
export function aggregatePersonalFlipHistory(
  rows: readonly TradeMatchLearningRow[],
  priorStrength = DEFAULT_BAYESIAN_PRIOR_STRENGTH
): PersonalLearningProfile {
  const completed = rows.filter((row) => {
    if (row.status !== 'matched' && row.status !== 'confirmed') return false;
    const buyCost = toFiniteNumber(row.buy_cost_total);
    const netProfit = toFiniteNumber(row.net_profit);
    return (
      Number.isInteger(row.item_id) &&
      row.item_id > 0 &&
      buyCost !== null &&
      buyCost > 0 &&
      netProfit !== null
    );
  });

  if (completed.length === 0) {
    return {
      totalMatchesAnalyzed: 0,
      uniqueItemsFlipped: 0,
      globalWinRatePct: null,
      totalRealizedProfit: 0,
      avgRoiPct: null,
      byItemId: {},
    };
  }

  let globalWins = 0;
  let globalProfit = 0;
  let globalBuyCost = 0;

  interface Bucket {
    itemId: number;
    itemName: string;
    flipCount: number;
    winCount: number;
    lossCount: number;
    breakevenCount: number;
    totalProfit: number;
    totalBuyCost: number;
    fillDurationsMin: number[];
    lastFlippedAt: string | null;
  }

  const buckets = new Map<number, Bucket>();

  for (const row of completed) {
    const buyCost = toFiniteNumber(row.buy_cost_total) ?? 0;
    const profit = toFiniteNumber(row.net_profit) ?? 0;

    globalProfit += profit;
    globalBuyCost += buyCost;
    if (profit > 0) globalWins += 1;

    let bucket = buckets.get(row.item_id);
    if (!bucket) {
      bucket = {
        itemId: row.item_id,
        itemName: row.item_name?.trim() || `Item #${row.item_id}`,
        flipCount: 0,
        winCount: 0,
        lossCount: 0,
        breakevenCount: 0,
        totalProfit: 0,
        totalBuyCost: 0,
        fillDurationsMin: [],
        lastFlippedAt: null,
      };
      buckets.set(row.item_id, bucket);
    }

    bucket.flipCount += 1;
    if (profit > 0) bucket.winCount += 1;
    else if (profit < 0) bucket.lossCount += 1;
    else bucket.breakevenCount += 1;

    bucket.totalProfit += profit;
    bucket.totalBuyCost += buyCost;

    if (row.opened_at && row.closed_at) {
      const openedMs = Date.parse(row.opened_at);
      const closedMs = Date.parse(row.closed_at);
      if (Number.isFinite(openedMs) && Number.isFinite(closedMs) && closedMs >= openedMs) {
        bucket.fillDurationsMin.push(Math.max(1, (closedMs - openedMs) / 60_000));
      }
    }

    if (row.closed_at && (!bucket.lastFlippedAt || row.closed_at > bucket.lastFlippedAt)) {
      bucket.lastFlippedAt = row.closed_at;
    }
  }

  const rawGlobalWinRate = globalWins / completed.length;
  const priorMean =
    completed.length >= 5
      ? clamp(rawGlobalWinRate, 0.45, 0.7)
      : DEFAULT_BAYESIAN_PRIOR_WIN_RATE;

  const byItemId: Record<number, PersonalItemStats> = {};

  for (const bucket of buckets.values()) {
    const rawWinRate = bucket.winCount / bucket.flipCount;
    const bayesianWinRate =
      (bucket.winCount + priorStrength * priorMean) / (bucket.flipCount + priorStrength);
    const avgRoiPct =
      bucket.totalBuyCost > 0 ? (bucket.totalProfit / bucket.totalBuyCost) * 100 : 0;

    // Confidence scales smoothly from 0.25 (1 flip) -> 0.625 (5 flips) -> 0.8 (12 flips)
    const sampleWeight = bucket.flipCount / (bucket.flipCount + 3);
    const winDelta = (bayesianWinRate - priorMean) * 38;
    const roiDelta = clamp(avgRoiPct, -8, 8) * 0.65 * sampleWeight;
    const repeatLoserPenalty =
      bucket.lossCount >= 2 && bucket.totalProfit < 0
        ? -Math.min(7, bucket.lossCount * 2.5)
        : 0;

    const affinityScoreDelta = Number(
      clamp(winDelta + roiDelta + repeatLoserPenalty, -18, 15).toFixed(2)
    );

    const medianFillRaw = computeMedian(bucket.fillDurationsMin);

    byItemId[bucket.itemId] = {
      itemId: bucket.itemId,
      itemName: bucket.itemName,
      flipCount: bucket.flipCount,
      winCount: bucket.winCount,
      lossCount: bucket.lossCount,
      breakevenCount: bucket.breakevenCount,
      rawWinRatePct: Number((rawWinRate * 100).toFixed(1)),
      bayesianWinRatePct: Number((bayesianWinRate * 100).toFixed(1)),
      totalRealizedProfit: Math.round(bucket.totalProfit),
      avgProfitPerFlip: Math.round(bucket.totalProfit / bucket.flipCount),
      avgRoiPct: Number(avgRoiPct.toFixed(2)),
      medianFillMinutes: medianFillRaw !== null ? Number(medianFillRaw.toFixed(1)) : null,
      fillDurationSampleCount: bucket.fillDurationsMin.length,
      lastFlippedAt: bucket.lastFlippedAt,
      affinityScoreDelta,
    };
  }

  return {
    totalMatchesAnalyzed: completed.length,
    uniqueItemsFlipped: buckets.size,
    globalWinRatePct: Number((rawGlobalWinRate * 100).toFixed(1)),
    totalRealizedProfit: Math.round(globalProfit),
    avgRoiPct:
      globalBuyCost > 0 ? Number(((globalProfit / globalBuyCost) * 100).toFixed(2)) : null,
    byItemId,
  };
}

/**
 * Analyzes historical Supabase `price_snapshots` rows for a single item
 * to measure baseline price deviation and margin persistence.
 */
export function analyzePriceSnapshots(
  itemId: number,
  currentBuy: number,
  rows: readonly PriceSnapshotLearningRow[]
): SnapshotMetrics | null {
  if (rows.length === 0) return null;

  const mids: number[] = [];
  let spreadCount = 0;
  let positiveMarginCount = 0;
  let latestCapturedAt: string | null = null;

  for (const row of rows) {
    if (row.captured_at && (!latestCapturedAt || row.captured_at > latestCapturedAt)) {
      latestCapturedAt = row.captured_at;
    }

    const high =
      toFiniteNumber(row.avg_high_1h) ??
      toFiniteNumber(row.avg_high_5m) ??
      toFiniteNumber(row.latest_high);
    const low =
      toFiniteNumber(row.avg_low_1h) ??
      toFiniteNumber(row.avg_low_5m) ??
      toFiniteNumber(row.latest_low);

    if (high !== null && high > 0 && low !== null && low > 0) {
      mids.push((high + low) / 2);
      spreadCount += 1;
      if (computeExactFlipEconomics(itemId, low, high).netMargin > 0) {
        positiveMarginCount += 1;
      }
    }
  }

  const stats = computeMeanAndStd(mids);
  const avgMidSnapshot = stats ? Math.round(stats.mean) : null;
  const priceVsSnapshotBaselinePct =
    stats && stats.mean > 0 && currentBuy > 0
      ? Number((((currentBuy - stats.mean) / stats.mean) * 100).toFixed(2))
      : null;
  const positiveMarginRatePct =
    spreadCount > 0 ? Number(((positiveMarginCount / spreadCount) * 100).toFixed(1)) : null;

  return {
    snapshotCount: rows.length,
    avgMidSnapshot,
    priceVsSnapshotBaselinePct,
    positiveMarginRatePct,
    latestCapturedAt,
  };
}

export interface ScoreEnrichedCandidateInput {
  item: MarketItem;
  cashStack: number | null;
  timeseries: TimeseriesMetrics | null;
  personalHistory: PersonalItemStats | null;
  snapshotMetrics: SnapshotMetrics | null;
}

/**
 * Produces a deterministic predictive flip score (0-100), realistic predicted buy/sell
 * targets, signal tags, and concise reasons combining live Wiki data, multi-timeframe
 * timeseries, Supabase price snapshots, and personal flip win-rate history.
 */
export function scoreEnrichedCandidate(
  input: ScoreEnrichedCandidateInput
): EnrichedSuggestion {
  const item = normalizeMarketItemTax(input.item);
  const econ = computeExactFlipEconomics(item.id, item.buyPrice, item.sellPrice);
  const ts = input.timeseries;
  const personal = input.personalHistory;
  const snap = input.snapshotMetrics;

  // Predicted targets remain anchored tightly to executable live Wiki spreads
  let predictedBuy = item.buyPrice;
  let predictedSell = item.sellPrice;

  if (ts && econ.netMargin >= 10) {
    // Under strong buy pressure, nudge buy offer +1 GP to win queue priority without killing spread
    if (ts.buyPressurePct !== null && ts.buyPressurePct >= 62 && item.buyPrice >= 100) {
      const candidateBuy = item.buyPrice + 1;
      if (computeExactFlipEconomics(item.id, candidateBuy, predictedSell).netMargin > 0) {
        predictedBuy = candidateBuy;
      }
    }
    // If live spread is stretched far wider than historical median, trim sell target slightly for realistic fill
    if (
      ts.medianSpreadGp !== null &&
      ts.medianSpreadGp > 0 &&
      econ.netMargin > ts.medianSpreadGp * 2.5
    ) {
      const trimmedSell = Math.max(
        predictedBuy + Math.ceil(ts.medianSpreadGp * 1.35) + econ.taxPerItem,
        Math.round((item.sellPrice + predictedBuy + ts.medianSpreadGp) / 2)
      );
      if (
        trimmedSell < item.sellPrice &&
        computeExactFlipEconomics(item.id, predictedBuy, trimmedSell).netMargin > 0
      ) {
        predictedSell = trimmedSell;
      }
    }
  }

  const predEcon = computeExactFlipEconomics(item.id, predictedBuy, predictedSell);
  if (predEcon.netMargin <= 0) {
    predictedBuy = item.buyPrice;
    predictedSell = item.sellPrice;
  }
  const finalPredEcon = computeExactFlipEconomics(item.id, predictedBuy, predictedSell);

  const tierInfo = classifyCapitalTier(input.cashStack);
  const slotCapitalCap = tierInfo.maxSlotCapitalGp ?? input.cashStack;

  const baseLimit = item.buyLimit && item.buyLimit > 0 ? item.buyLimit : 100;
  const cashCapQty =
    slotCapitalCap !== null && slotCapitalCap > 0
      ? Math.floor(slotCapitalCap / predictedBuy)
      : baseLimit;
  const liqCapQty = item.volume1h > 0 ? Math.max(1, Math.floor(item.volume1h * 4 * 0.15)) : baseLimit;
  const recommendedQty = Math.max(1, Math.min(baseLimit, cashCapQty, liqCapQty));
  const capitalRequired = Number(BigInt(Math.round(predictedBuy)) * BigInt(recommendedQty));
  const estProfit = Number(BigInt(Math.round(finalPredEcon.netMargin)) * BigInt(recommendedQty));

  const fillEst = estimateExpectedFillMinutes(item, personal, recommendedQty);
  const expectedFillMinutes = fillEst.minutes;
  const expectedFillHours = Number(Math.max(1 / 60, expectedFillMinutes / 60).toFixed(4));
  const gpPerSlotHour = Math.round(estProfit / expectedFillHours);

  // Predictive score composition (0..100)
  let score = item.score * 0.56;

  // Profitability & liquidity baseline boost (0..12)
  const profitBoost = Math.min(7, Math.log10(Math.max(1, estProfit)) * 1.15);
  const liqBoost = Math.min(5, Math.log10(Math.max(1, item.volume1h)) * 1.4);
  score += profitBoost + liqBoost;

  const signalTags: SignalTag[] = [];
  const signalReasons: string[] = [];

  if (econ.isTaxExempt) {
    signalTags.push('TAX_EXEMPT');
    score += 2.5;
  }

  if (ts) {
    // 1. Mean-reversion z-score (prefer 7d, fallback to 24h)
    const z7 = ts.meanReversionZ7d;
    const z24 = ts.meanReversionZ24h;
    if (z7 !== null) {
      if (z7 <= -0.8 && z7 >= -2.8) {
        const dipBonus = clamp((-z7 - 0.5) * 4.5, 2, 10);
        score += dipBonus;
        signalTags.push('DIP_VS_7D');
        const pctLabel =
          ts.pctVs7dAvg !== null ? `${ts.pctVs7dAvg.toFixed(1)}% vs 7d` : `z=${z7.toFixed(1)}`;
        signalReasons.push(`7d dip (${pctLabel})`);
      } else if (z7 < -2.8) {
        score += 2; // possible falling knife, stay conservative
        signalTags.push('DIP_VS_7D');
        signalReasons.push(`Deep 7d drop (z=${z7.toFixed(1)})`);
      } else if (z7 >= 1.5) {
        const spikePenalty = clamp((z7 - 1.2) * 4.2, 3, 10);
        score -= spikePenalty;
        signalTags.push('OVEREXTENDED_SPIKE');
        signalReasons.push(`Extended above 7d avg (z=+${z7.toFixed(1)})`);
      }
    } else if (z24 !== null) {
      if (z24 <= -0.8 && z24 >= -2.8) {
        score += clamp((-z24 - 0.5) * 3.5, 2, 7);
        signalTags.push('DIP_VS_24H');
        signalReasons.push(`24h dip (z=${z24.toFixed(1)})`);
      } else if (z24 >= 1.6) {
        score -= clamp((z24 - 1.2) * 3.5, 2, 8);
        signalTags.push('OVEREXTENDED_SPIKE');
      }
    }

    // 2. Spread stability
    if (ts.spreadStabilityPct !== null) {
      if (ts.spreadStabilityPct >= 75) {
        score += clamp((ts.spreadStabilityPct - 70) * 0.32, 3, 10);
        signalTags.push('STABLE_SPREAD');
        signalReasons.push(`${ts.spreadStabilityPct}% spread stability`);
      } else if (ts.spreadStabilityPct >= 55) {
        score += 2;
      } else if (ts.spreadStabilityPct < 40) {
        score -= clamp((45 - ts.spreadStabilityPct) * 0.22, 3, 8);
        signalTags.push('UNSTABLE_SPREAD');
      }
    }

    // 3. Buy/sell volume imbalance
    if (ts.buyPressurePct !== null) {
      if (ts.buyPressurePct >= 58) {
        score += clamp((ts.buyPressurePct - 55) * 0.35, 2, 7);
        signalTags.push('BUY_PRESSURE');
        signalReasons.push(`Buy pressure ${Math.round(ts.buyPressurePct)}%`);
      } else if (ts.buyPressurePct <= 35) {
        score -= clamp((38 - ts.buyPressurePct) * 0.25, 2, 6);
        signalTags.push('SELL_PRESSURE_RISK');
      }
    }

    // 4. Volume acceleration
    if (ts.volumeAccelRatio !== null && ts.volumeAccelRatio >= 1.4) {
      score += clamp((ts.volumeAccelRatio - 1.2) * 3.5, 2, 5);
      signalTags.push('VOL_SURGE');
      signalReasons.push(`${ts.volumeAccelRatio.toFixed(1)}x 1h vol surge`);
    }

    // 5. Volatility risk
    const maxVol = Math.max(ts.volatility24hPct ?? 0, ts.volatility7dPct ?? 0);
    if (maxVol >= 12) {
      score -= clamp((maxVol - 10) * 0.75, 3, 10);
      signalTags.push('HIGH_VOLATILITY_RISK');
    } else if (maxVol > 0 && maxVol <= 5) {
      score += 3;
    }
  } else if (item.change24hPct !== null && item.change24hPct <= -3) {
    score += 4;
    signalTags.push('DIP_VS_24H');
    signalReasons.push(`24h dip ${item.change24hPct.toFixed(1)}%`);
  }

  // Historical Supabase price snapshots confirmation
  if (snap && snap.snapshotCount >= 3) {
    if (snap.positiveMarginRatePct !== null && snap.positiveMarginRatePct >= 75) {
      score += 3;
      signalTags.push('SNAPSHOT_VERIFIED');
    }
    if (snap.priceVsSnapshotBaselinePct !== null && snap.priceVsSnapshotBaselinePct <= -2) {
      score += 1.5;
    }
  }

  // Personal flip history learning (Bayesian-smoothed)
  if (personal && personal.flipCount > 0) {
    score += personal.affinityScoreDelta;
    if (
      personal.flipCount >= 2 &&
      personal.bayesianWinRatePct >= 60 &&
      personal.totalRealizedProfit > 0
    ) {
      signalTags.push('PROVEN_WINNER');
      signalReasons.push(
        `Your record: ${personal.winCount}W/${personal.lossCount}L (${personal.bayesianWinRatePct.toFixed(0)}% adj)`
      );
    } else if (
      personal.flipCount >= 2 &&
      (personal.bayesianWinRatePct <= 45 || personal.totalRealizedProfit < 0)
    ) {
      signalTags.push('REPEAT_LOSER');
      signalReasons.push(
        `Past loss drag: ${personal.winCount}W/${personal.lossCount}L`
      );
    }
  }

  const predictiveScore = Math.round(clamp(score, 0, 100));

  const hasRiskPenalty =
    signalTags.includes('HIGH_VOLATILITY_RISK') ||
    signalTags.includes('REPEAT_LOSER') ||
    signalTags.includes('OVEREXTENDED_SPIKE') ||
    signalTags.includes('UNSTABLE_SPREAD');

  let confidence: 'High' | 'Medium' | 'Speculative' = 'Speculative';
  if (predictiveScore >= 72 && !hasRiskPenalty) {
    confidence = 'High';
  } else if (predictiveScore >= 50) {
    confidence = 'Medium';
  }

  const primaryTag = buildPrimaryTag(predictiveScore, signalTags, item);

  if (signalReasons.length === 0) {
    signalReasons.push(
      `Score ${item.score} (${item.tier}), ${item.volume1h} 1h vol, ${finalPredEcon.roiPct.toFixed(2)}% net ROI`
    );
  }

  return {
    item,
    recommendedQty,
    capitalRequired,
    estProfit,
    roiPct: finalPredEcon.roiPct,
    taxPerItem: finalPredEcon.taxPerItem,
    isTaxExempt: finalPredEcon.isTaxExempt,
    predictedBuy,
    predictedSell,
    predictedNetMargin: finalPredEcon.netMargin,
    predictedRoiPct: finalPredEcon.roiPct,
    expectedFillMinutes,
    expectedFillHours,
    fillDurationSource: fillEst.source,
    gpPerSlotHour,
    capitalTier: tierInfo.id,
    predictiveScore,
    confidence,
    primaryTag,
    signalTags,
    signalReasons: signalReasons.slice(0, 3),
    timeseries: ts,
    personalHistory: personal,
    snapshotMetrics: snap,
  };
}

function buildPrimaryTag(
  predictiveScore: number,
  tags: readonly SignalTag[],
  item: MarketItem
): string {
  if (tags.includes('PROVEN_WINNER')) return `PROVEN · ${predictiveScore}`;
  if (tags.includes('DIP_VS_7D')) return `7D DIP · ${predictiveScore}`;
  if (tags.includes('BUY_PRESSURE')) return `BUY FLOW · ${predictiveScore}`;
  if (tags.includes('STABLE_SPREAD')) return `STABLE · ${predictiveScore}`;
  if (tags.includes('TAX_EXEMPT')) return `TAX FREE · ${predictiveScore}`;
  if (tags.includes('HIGH_VOLATILITY_RISK')) return `VOLATILE · ${predictiveScore}`;
  if (predictiveScore >= 80) return `PRIME · ${predictiveScore}`;
  return `SCORE ${predictiveScore} · ${item.tier.toUpperCase()}`;
}

async function fetchTimeseriesWithCache(
  itemId: number,
  timestep: TimeseriesTimestep,
  fetcher: (id: number, ts: TimeseriesTimestep) => Promise<TimeseriesPoint[]>,
  nowMs: () => number,
  bypassCache: boolean
): Promise<TimeseriesPoint[]> {
  const key = `${itemId}:${timestep}`;
  const now = nowMs();

  if (!bypassCache) {
    const cached = timeseriesCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.points;
    }
  }

  try {
    const points = await fetcher(itemId, timestep);
    const ttl = timestep === '6h' ? TIMESERIES_6H_TTL_MS : TIMESERIES_1H_TTL_MS;
    pruneMapCache(timeseriesCache, now, MAX_TIMESERIES_CACHE_ENTRIES);
    timeseriesCache.set(key, { expiresAt: now + ttl, points });
    return points;
  } catch {
    const stale = timeseriesCache.get(key);
    return stale ? stale.points : [];
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]);
    }
  }

  const poolSize = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: poolSize }, () => next()));
  return results;
}

const LEARNING_PAGE_SIZE = 1000;
const LEARNING_MAX_PAGES = 5; // up to 5,000 rows, paginated past PostgREST's 1,000-row cap
const SNAPSHOT_WIKI_TIMEOUT_MS = 12_000;

export async function loadPersonalFlipHistoryFromSupabase(
  supabase: SupabaseClient | null
): Promise<PersonalLearningProfile> {
  if (!supabase) {
    return aggregatePersonalFlipHistory([]);
  }

  try {
    const allRows: TradeMatchLearningRow[] = [];
    for (let page = 0; page < LEARNING_MAX_PAGES; page += 1) {
      const from = page * LEARNING_PAGE_SIZE;
      const to = from + LEARNING_PAGE_SIZE - 1;
      const { data, error } = await supabase
        .from('trade_matches')
        .select(
          'id, item_id, item_name, quantity, buy_cost_total, sell_net_total, net_profit, status, opened_at, closed_at'
        )
        .in('status', ['matched', 'confirmed'])
        .order('closed_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to);

      if (error || !Array.isArray(data)) {
        if (allRows.length === 0) {
          return aggregatePersonalFlipHistory([]);
        }
        break;
      }

      const batch = data as TradeMatchLearningRow[];
      allRows.push(...batch);
      if (batch.length < LEARNING_PAGE_SIZE) {
        break;
      }
    }

    return aggregatePersonalFlipHistory(allRows);
  } catch {
    return aggregatePersonalFlipHistory([]);
  }
}

export async function loadPriceSnapshotsFromSupabase(
  supabase: SupabaseClient | null,
  itemIds: readonly number[]
): Promise<{
  rowsByItem: Map<number, PriceSnapshotLearningRow[]>;
  totalRows: number;
  tableAvailable: boolean;
}> {
  const rowsByItem = new Map<number, PriceSnapshotLearningRow[]>();
  if (!supabase || itemIds.length === 0) {
    return { rowsByItem, totalRows: 0, tableAvailable: false };
  }

  try {
    const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const allRows: PriceSnapshotLearningRow[] = [];

    for (let page = 0; page < LEARNING_MAX_PAGES; page += 1) {
      const from = page * LEARNING_PAGE_SIZE;
      const to = from + LEARNING_PAGE_SIZE - 1;
      const { data, error } = await supabase
        .from('price_snapshots')
        .select(
          'captured_at, item_id, latest_high, latest_low, avg_high_5m, avg_low_5m, avg_high_1h, avg_low_1h'
        )
        .in('item_id', [...itemIds])
        .gte('captured_at', since7d)
        .order('captured_at', { ascending: false })
        .order('item_id', { ascending: true })
        .range(from, to);

      if (error) {
        if (allRows.length === 0) {
          return { rowsByItem, totalRows: 0, tableAvailable: false };
        }
        break;
      }

      const batch = (data ?? []) as PriceSnapshotLearningRow[];
      allRows.push(...batch);
      if (batch.length < LEARNING_PAGE_SIZE) {
        break;
      }
    }

    for (const row of allRows) {
      const list = rowsByItem.get(row.item_id) ?? [];
      list.push(row);
      rowsByItem.set(row.item_id, list);
    }

    return { rowsByItem, totalRows: allRows.length, tableAvailable: true };
  } catch {
    return { rowsByItem, totalRows: 0, tableAvailable: false };
  }
}

/**
 * Enriches a pre-selected array of MarketItems with multi-timeframe Wiki timeseries,
 * Supabase personal trade history, and historical price snapshots.
 * Shared by both `/api/suggestions/enriched` and `/api/ai/suggest`.
 */
export async function enrichMarketCandidates(
  candidates: readonly MarketItem[],
  opts: {
    cashStack: number | null;
    refresh?: boolean;
    maxWikiEnrichItems?: number;
  },
  deps?: SuggestionLearningDeps
): Promise<EnrichedSuggestionsResponse> {
  const nowMs = deps?.nowMs ?? (() => Date.now());
  const tsFetcher = deps?.fetchItemTimeseries ?? fetchItemTimeseries;
  const supabase =
    deps && 'supabase' in deps ? (deps.supabase ?? null) : getSupabaseAdminClient();
  const supabaseConfigured = supabase !== null;
  const bypassCache = Boolean(opts.refresh);
  const maxEnrich = Math.max(1, Math.min(25, opts.maxWikiEnrichItems ?? 18));

  const normalized = candidates
    .map(normalizeMarketItemTax)
    .filter((item) => item.netMargin > 0 && item.buyPrice > 0 && item.sellPrice > 0);

  const enrichSlice = normalized.slice(0, maxEnrich);
  const enrichIds = enrichSlice.map((i) => i.id);

  // Fetch personal trade history + historical price snapshots + Wiki 1h/6h timeseries in parallel
  const [personalProfile, snapshotData, tsResults] = await Promise.all([
    loadPersonalFlipHistoryFromSupabase(supabase),
    loadPriceSnapshotsFromSupabase(supabase, enrichIds),
    runWithConcurrency(enrichSlice, DEFAULT_CONCURRENCY, async (item) => {
      const [series1h, series6h] = await Promise.all([
        fetchTimeseriesWithCache(item.id, '1h', tsFetcher, nowMs, bypassCache),
        fetchTimeseriesWithCache(item.id, '6h', tsFetcher, nowMs, bypassCache),
      ]);
      const metrics =
        series1h.length > 0 || series6h.length > 0
          ? analyzeTimeseries(item.id, item.buyPrice, item.sellPrice, series1h, series6h)
          : null;
      return { itemId: item.id, metrics };
    }),
  ]);

  const tsByItem = new Map<number, TimeseriesMetrics>();
  let wikiCandles1hAnalyzed = 0;
  let wikiCandles6hAnalyzed = 0;

  for (const res of tsResults) {
    if (res.metrics) {
      tsByItem.set(res.itemId, res.metrics);
      wikiCandles1hAnalyzed += res.metrics.candles1h;
      wikiCandles6hAnalyzed += res.metrics.candles6h;
    }
  }

  const scored: EnrichedSuggestion[] = normalized.map((item) => {
    const ts = tsByItem.get(item.id) ?? null;
    const personalHistory = personalProfile.byItemId[item.id] ?? null;
    const snapRows = snapshotData.rowsByItem.get(item.id) ?? [];
    const snapshotMetrics =
      snapRows.length > 0 ? analyzePriceSnapshots(item.id, item.buyPrice, snapRows) : null;

    return scoreEnrichedCandidate({
      item,
      cashStack: opts.cashStack,
      timeseries: ts,
      personalHistory,
      snapshotMetrics,
    });
  });

  scored.sort(
    (a, b) =>
      b.gpPerSlotHour - a.gpPerSlotHour ||
      b.predictiveScore - a.predictiveScore ||
      b.estProfit - a.estProfit ||
      b.item.volume1h - a.item.volume1h ||
      a.item.id - b.item.id
  );

  const capitalTier = classifyCapitalTier(opts.cashStack);

  return {
    suggestions: scored,
    telemetry: {
      wikiCandles1hAnalyzed,
      wikiCandles6hAnalyzed,
      wikiItemsEnriched: tsByItem.size,
      personalMatchesAnalyzed: personalProfile.totalMatchesAnalyzed,
      personalUniqueItems: personalProfile.uniqueItemsFlipped,
      personalGlobalWinRatePct: personalProfile.globalWinRatePct,
      priceSnapshotsUsed: snapshotData.totalRows,
      priceSnapshotsTableAvailable: snapshotData.tableAvailable,
      supabaseConfigured,
      capitalTier,
      cacheStatus: bypassCache ? 'REFRESHED' : 'MISS',
      generatedAt: new Date(nowMs()).toISOString(),
    },
    personalSummary: {
      totalMatches: personalProfile.totalMatchesAnalyzed,
      uniqueItems: personalProfile.uniqueItemsFlipped,
      globalWinRatePct: personalProfile.globalWinRatePct,
      totalRealizedProfit: personalProfile.totalRealizedProfit,
    },
  };
}

/**
 * Top-level entry point for `/api/suggestions/enriched`.
 * Pre-filters liquid live items, enriches top candidates via multi-timeframe Wiki
 * timeseries + personal trade history + price snapshots, and caches briefly.
 */
export async function getEnrichedSuggestions(
  opts?: EnrichedSuggestionsOptions,
  deps?: SuggestionLearningDeps
): Promise<EnrichedSuggestionsResponse> {
  const nowMs = deps?.nowMs ?? (() => Date.now());
  const liveLiquidGp = opts?.cashStack === undefined ? readLiveLiquidGpFromGeState() : null;
  const cashStack =
    opts?.cashStack !== undefined && opts.cashStack !== null && opts.cashStack > 0
      ? Math.floor(opts.cashStack)
      : liveLiquidGp;
  const tierInfo = classifyCapitalTier(cashStack);
  const members: MembersFilter = opts?.members ?? 'all';
  const limit = Math.max(1, Math.min(40, opts?.limit ?? 15));
  const refresh = Boolean(opts?.refresh);

  const cacheKey = `${cashStack ?? 'any'}|${members}|${limit}`;
  const now = nowMs();

  if (!refresh && !deps) {
    const hit = enrichedResponseCache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return {
        ...hit.response,
        telemetry: {
          ...hit.response.telemetry,
          cacheStatus: 'HIT',
        },
      };
    }
  }

  const snapshotFetcher = deps?.fetchMarketSnapshot ?? fetchMarketSnapshot;
  const snapshot = await snapshotFetcher();

  // Pre-filter liquid, affordable, exact-tax-profitable items
  const preFiltered = snapshot.items
    .map(normalizeMarketItemTax)
    .filter((item) => {
      if (item.netMargin <= 0 || item.buyPrice <= 0 || item.sellPrice <= 0) return false;
      if (item.volume1h < 5 || item.volume24h < 25) return false;
      if (members === 'members' && !item.members) return false;
      if (members === 'f2p' && item.members) return false;
      if (cashStack !== null && item.buyPrice > cashStack) return false;
      return true;
    })
    .sort((a, b) => {
      const qtyA = Math.max(
        1,
        Math.min(
          a.buyLimit && a.buyLimit > 0 ? a.buyLimit : 100,
          cashStack ? Math.floor(cashStack / a.buyPrice) : 100
        )
      );
      const qtyB = Math.max(
        1,
        Math.min(
          b.buyLimit && b.buyLimit > 0 ? b.buyLimit : 100,
          cashStack ? Math.floor(cashStack / b.buyPrice) : 100
        )
      );
      const rankA =
        a.score * 1.4 +
        Math.min(30, Math.log10(Math.max(1, a.netMargin * qtyA)) * 4.5) +
        Math.min(15, Math.log10(Math.max(1, a.volume1h)) * 4);
      const rankB =
        b.score * 1.4 +
        Math.min(30, Math.log10(Math.max(1, b.netMargin * qtyB)) * 4.5) +
        Math.min(15, Math.log10(Math.max(1, b.volume1h)) * 4);
      return rankB - rankA || b.score - a.score || b.volume1h - a.volume1h;
    });

  const candidatePool = preFiltered.slice(0, Math.max(limit + 8, 22));
  const enriched = await enrichMarketCandidates(
    candidatePool,
    {
      cashStack,
      refresh,
      maxWikiEnrichItems: opts?.maxWikiEnrichItems ?? Math.min(18, Math.max(limit + 4, 14)),
    },
    deps
  );

  const response: EnrichedSuggestionsResponse = {
    ...enriched,
    suggestions: enriched.suggestions.slice(0, limit),
  };

  if (!deps) {
    pruneMapCache(enrichedResponseCache, now, MAX_ENRICHED_CACHE_ENTRIES);
    enrichedResponseCache.set(cacheKey, {
      expiresAt: now + ENRICHED_RESPONSE_TTL_MS,
      response,
    });
  }

  return response;
}

/**
 * Triggers a live Wiki price snapshot capture into Supabase `item_catalog` &
 * `price_snapshots` using `buildWikiSnapshotRows`. Gracefully returns `skipped`
 * if Supabase is not configured or the `price_snapshots` table is not migrated yet.
 */
export async function captureWikiPriceSnapshotToSupabase(
  supabaseOverride?: SupabaseClient | null
): Promise<CaptureSnapshotResult> {
  const supabase =
    supabaseOverride !== undefined ? supabaseOverride : getSupabaseAdminClient();

  if (!supabase) {
    return {
      status: 'skipped',
      reason: 'Supabase service credentials are not configured.',
      catalogRows: 0,
      snapshotRows: 0,
    };
  }

  // Probe whether price_snapshots table exists before fetching 4 Wiki endpoints
  const { error: probeErr } = await supabase
    .from('price_snapshots')
    .select('item_id', { count: 'exact', head: true })
    .limit(1);

  if (probeErr) {
    return {
      status: 'skipped',
      reason: `price_snapshots table unavailable (${probeErr.message}). Apply migration 0002_price_snapshots.sql first.`,
      catalogRows: 0,
      snapshotRows: 0,
    };
  }

  const fetchJson = async <T,>(endpoint: string): Promise<T> => {
    const res = await fetch(`${WIKI_API_BASE}${endpoint}`, {
      headers: {
        'User-Agent': WIKI_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(SNAPSHOT_WIKI_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Wiki API ${res.status} on ${endpoint}`);
    }
    return (await res.json()) as T;
  };

  const [mapping, latestRes, fiveMinRes, oneHourRes] = await Promise.all([
    fetchJson<WikiMappingItem[]>('/mapping'),
    fetchJson<{ data?: WikiLatestMap }>('/latest'),
    fetchJson<{ data?: WikiAggregateMap }>('/5m'),
    fetchJson<{ data?: WikiAggregateMap }>('/1h'),
  ]);

  const { capturedAtIso, catalogRows, snapshotRows } = buildWikiSnapshotRows({
    mapping: Array.isArray(mapping) ? mapping : [],
    latest: latestRes?.data ?? {},
    fiveMin: fiveMinRes?.data ?? {},
    oneHour: oneHourRes?.data ?? {},
    capturedAt: new Date(),
  });

  const CHUNK_SIZE = 500;
  for (let i = 0; i < catalogRows.length; i += CHUNK_SIZE) {
    const chunk = catalogRows.slice(i, i + CHUNK_SIZE);
    const { error } = await supabase
      .from('item_catalog')
      .upsert(chunk, { onConflict: 'item_id' });
    if (error) {
      return {
        status: 'skipped',
        reason: `item_catalog upsert failed: ${error.message}`,
        catalogRows: 0,
        snapshotRows: 0,
      };
    }
  }

  for (let i = 0; i < snapshotRows.length; i += CHUNK_SIZE) {
    const chunk = snapshotRows.slice(i, i + CHUNK_SIZE);
    const { error } = await supabase
      .from('price_snapshots')
      .upsert(chunk, { onConflict: 'captured_at,item_id', ignoreDuplicates: true });
    if (error) {
      return {
        status: 'skipped',
        reason: `price_snapshots upsert failed: ${error.message}`,
        catalogRows: catalogRows.length,
        snapshotRows: 0,
      };
    }
  }

  return {
    status: 'captured',
    capturedAtIso,
    catalogRows: catalogRows.length,
    snapshotRows: snapshotRows.length,
  };
}
