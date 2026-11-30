import { formatGp } from './ge-math.ts';
import {
  computeExactFlipEconomics,
  normalizeMarketItemTax,
  type EnrichedSuggestion,
  type LearningTelemetry,
} from './suggestion-learning.ts';
import type {
  AiFlipSuggestion,
  AiSuggestResponse,
  FlipTimeframe,
  MarketItem,
  MembersFilter,
  RiskProfile,
} from './types.ts';

export const AI_MAX_CANDIDATES = 30;

export interface CandidateFilterOptions {
  cashStack: number;
  timeframe: FlipTimeframe;
  riskProfile: RiskProfile;
  members: MembersFilter;
}

export interface AiPromptEnrichmentContext {
  byItemId?: ReadonlyMap<number, EnrichedSuggestion>;
  telemetry?: LearningTelemetry;
  personalSummary?: {
    totalMatches: number;
    uniqueItems: number;
    globalWinRatePct: number | null;
    totalRealizedProfit: number;
  };
}

export interface AiSuggestResponseWithTelemetry extends AiSuggestResponse {
  telemetry?: LearningTelemetry;
}

export interface RawGeminiFlipSuggestion {
  itemId: number;
  targetBuy: number;
  targetSell: number;
  recommendedQty: number;
  confidence: 'High' | 'Medium' | 'Speculative';
  whyNow: string;
  riskWarning: string;
}

export interface RawGeminiSuggestPayload {
  marketPulse: string;
  suggestions: RawGeminiFlipSuggestion[];
}

export const AI_SUGGESTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['marketPulse', 'suggestions'],
  properties: {
    marketPulse: {
      type: 'string',
      description:
        '1-2 concise sentences summarizing current opportunities, momentum/volatility signals, and personal-history fit in the candidate basket.',
    },
    suggestions: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'itemId',
          'targetBuy',
          'targetSell',
          'recommendedQty',
          'confidence',
          'whyNow',
          'riskWarning',
        ],
        properties: {
          itemId: { type: 'integer', description: 'Exact numeric itemId from candidate list.' },
          targetBuy: { type: 'integer', description: 'Recommended GP buy offer price per item.' },
          targetSell: { type: 'integer', description: 'Recommended GP sell offer price per item.' },
          recommendedQty: {
            type: 'integer',
            description:
              'Suggested quantity respecting cash stack, buy limit, and diversification.',
          },
          confidence: {
            type: 'string',
            enum: ['High', 'Medium', 'Speculative'],
          },
          whyNow: {
            type: 'string',
            description:
              'Short, concrete reason citing margin, 7d mean-reversion/volatility, spread stability, buy pressure, or personal win-rate history.',
          },
          riskWarning: {
            type: 'string',
            description:
              'Primary execution risk (undercutting, low volume, 4h limit, volatility, sell pressure, or past losses).',
          },
        },
      },
    },
  },
};

function matchesTimeframe(item: MarketItem, timeframe: FlipTimeframe): boolean {
  switch (timeframe) {
    case 'active':
      return item.volume1h >= 200 && item.score >= 45;
    case '4h':
      return item.volume1h >= 50 && item.volume24h >= 300 && item.score >= 45;
    case '8h':
    case '12h':
      return item.volume24h >= 250 && item.score >= 40;
    case 'overnight':
      return item.volume24h >= 500 && item.roiPct >= 0.5 && item.roiPct <= 18 && item.score >= 45;
  }
}

function matchesRisk(item: MarketItem, riskProfile: RiskProfile): boolean {
  switch (riskProfile) {
    case 'safe':
      return item.roiPct <= 10 && item.volume24h >= 1_000;
    case 'balanced':
      return item.roiPct <= 25;
    case 'aggressive':
      return true;
  }
}

function timeframeRank(item: MarketItem, timeframe: FlipTimeframe): number {
  if (timeframe === 'active') {
    return item.score * 2 + Math.log10(Math.max(1, item.volume1h)) * 10;
  }
  if (timeframe === 'overnight') {
    const stabilityBonus = item.roiPct >= 1 && item.roiPct <= 10 ? 15 : 0;
    return item.score * 2 + stabilityBonus + Math.log10(Math.max(1, item.volume24h)) * 8;
  }
  const pot = item.potential4hProfit ?? item.netMargin * Math.max(1, item.volume1h);
  return item.score * 2 + Math.log10(Math.max(1, pot)) * 6;
}

/**
 * Pre-filters the live market snapshot down to <= 30 affordable, tax-profitable
 * candidates tailored to the user's cash stack, timeframe, and risk profile.
 * Normalizes exact item-ID-aware GE tax (including all 47 exempt IDs).
 */
export function selectAiCandidates(
  items: MarketItem[],
  opts: CandidateFilterOptions
): MarketItem[] {
  const baseAffordable = items
    .map(normalizeMarketItemTax)
    .filter((item) => {
      if (opts.members === 'members' && !item.members) return false;
      if (opts.members === 'f2p' && item.members) return false;
      if (item.netMargin <= 0 || item.buyPrice <= 0) return false;
      if (item.buyPrice > opts.cashStack) return false;
      return true;
    });

  const strict = baseAffordable.filter(
    (item) => matchesTimeframe(item, opts.timeframe) && matchesRisk(item, opts.riskProfile)
  );

  let pool = strict;
  if (pool.length < 10) {
    const strictIds = new Set(strict.map((i) => i.id));
    const relaxed = baseAffordable
      .filter((item) => !strictIds.has(item.id) && item.volume24h >= 50)
      .sort((a, b) => b.score - a.score || b.volume1h - a.volume1h);
    pool = [...strict, ...relaxed];
  }

  return [...pool]
    .sort((a, b) => timeframeRank(b, opts.timeframe) - timeframeRank(a, opts.timeframe))
    .slice(0, AI_MAX_CANDIDATES);
}

export const AI_SYSTEM_INSTRUCTION = [
  'You are a candid, disciplined Old School RuneScape Grand Exchange flipping analyst.',
  'Display and analysis only: never suggest automation, bots, or client scripts.',
  'Only select items from the provided candidate JSON list using their exact numeric itemId.',
  'Recommend 3 to 5 diversified flips so the user does not lock 100% of their cash stack into one item.',
  'Keep targetBuy and targetSell realistic and close to the live buyPrice (low) and sellPrice (high) provided.',
  'Always factor in the 2% GE sell tax (5M cap/item, exempt under 50 GP and for taxExempt=true items) and 4h buy limits.',
  'Actively use the multi-timeframe Wiki signals (meanReversionZ7d dips vs spikes, volatility24hPct/volatility7dPct, spreadStabilityPct, buyPressurePct, volumeAccelRatio) and the user personalHistory track record when present: favor proven winners, stable spreads, healthy buy pressure, and mean-reversion dips; penalize repeat losers, overextended spikes, and unstable spreads.',
  'Keep whyNow and riskWarning concise, concrete, and free of fluff.',
].join(' ');

export function buildGeminiFlipPrompt(
  candidates: MarketItem[],
  opts: CandidateFilterOptions,
  enrichment?: AiPromptEnrichmentContext
): string {
  const byItemId = enrichment?.byItemId;

  const compactCandidates = candidates.map((rawItem) => {
    const item = normalizeMarketItemTax(rawItem);
    const econ = computeExactFlipEconomics(item.id, item.buyPrice, item.sellPrice);
    const enriched = byItemId?.get(item.id);
    const ts = enriched?.timeseries ?? null;
    const personal = enriched?.personalHistory ?? null;
    const snap = enriched?.snapshotMetrics ?? null;

    return {
      itemId: item.id,
      name: item.name,
      buyPrice: item.buyPrice,
      sellPrice: item.sellPrice,
      tax: econ.taxPerItem,
      taxExempt: econ.isTaxExempt,
      netMargin: econ.netMargin,
      roiPct: Number(econ.roiPct.toFixed(2)),
      buyLimit: item.buyLimit,
      vol1h: item.volume1h,
      vol24h: item.volume24h,
      change24hPct: item.change24hPct !== null ? Number(item.change24hPct.toFixed(2)) : null,
      score: item.score,
      ...(enriched
        ? {
            predictiveScore: enriched.predictiveScore,
            signalTags: enriched.signalTags,
          }
        : {}),
      ...(ts
        ? {
            volatility24hPct: ts.volatility24hPct,
            volatility7dPct: ts.volatility7dPct,
            meanReversionZ7d: ts.meanReversionZ7d,
            pctVs7dAvg: ts.pctVs7dAvg,
            spreadStabilityPct: ts.spreadStabilityPct,
            buyPressurePct: ts.buyPressurePct,
            volumeAccelRatio: ts.volumeAccelRatio,
          }
        : {}),
      ...(snap
        ? {
            snapshotCount: snap.snapshotCount,
            snapshotPositiveMarginRatePct: snap.positiveMarginRatePct,
            priceVsSnapshotBaselinePct: snap.priceVsSnapshotBaselinePct,
          }
        : {}),
      ...(personal
        ? {
            personalHistory: {
              flips: personal.flipCount,
              wins: personal.winCount,
              losses: personal.lossCount,
              bayesianWinRatePct: personal.bayesianWinRatePct,
              totalProfitGp: personal.totalRealizedProfit,
              avgRoiPct: personal.avgRoiPct,
            },
          }
        : {}),
    };
  });

  return JSON.stringify({
    request: {
      cashStackGp: opts.cashStack,
      cashStackFormatted: formatGp(opts.cashStack),
      timeframe: opts.timeframe,
      riskProfile: opts.riskProfile,
      membersFilter: opts.members,
    },
    ...(enrichment?.personalSummary && enrichment.personalSummary.totalMatches > 0
      ? {
          personalTrackRecord: {
            completedFlips: enrichment.personalSummary.totalMatches,
            uniqueItems: enrichment.personalSummary.uniqueItems,
            globalWinRatePct: enrichment.personalSummary.globalWinRatePct,
            totalRealizedProfitGp: enrichment.personalSummary.totalRealizedProfit,
          },
        }
      : {}),
    ...(enrichment?.telemetry
      ? {
          dataFeeds: {
            wikiCandles1h: enrichment.telemetry.wikiCandles1hAnalyzed,
            wikiCandles6h: enrichment.telemetry.wikiCandles6hAnalyzed,
            personalMatches: enrichment.telemetry.personalMatchesAnalyzed,
            priceSnapshots: enrichment.telemetry.priceSnapshotsUsed,
          },
        }
      : {}),
    candidates: compactCandidates,
  });
}

/**
 * Re-verifies every Gemini suggestion against live MarketItem truth and
 * enforces exact OSRS GE tax rules via `calculateGeTax` (2% floor, 5M cap,
 * <50 GP exempt, all 47 exempt IDs), cash stack limits, and 4h buy limits.
 */
export function verifyAiSuggestions(
  rawSuggestions: RawGeminiFlipSuggestion[],
  candidateMap: Map<number, MarketItem>,
  opts: Pick<CandidateFilterOptions, 'cashStack' | 'timeframe'>
): AiFlipSuggestion[] {
  const seenIds = new Set<number>();
  const verified: AiFlipSuggestion[] = [];

  for (const raw of rawSuggestions) {
    if (!Number.isInteger(raw.itemId) || seenIds.has(raw.itemId)) {
      continue;
    }
    const rawItem = candidateMap.get(raw.itemId);
    if (!rawItem) {
      continue;
    }
    const item = normalizeMarketItemTax(rawItem);

    let targetBuy =
      Number.isFinite(raw.targetBuy) && raw.targetBuy > 0
        ? Math.round(raw.targetBuy)
        : item.buyPrice;
    let targetSell =
      Number.isFinite(raw.targetSell) && raw.targetSell > 0
        ? Math.round(raw.targetSell)
        : item.sellPrice;

    // Fallback to live prices if AI prices yield non-positive exact post-tax margin or exceed cash stack
    if (
      targetBuy > opts.cashStack ||
      computeExactFlipEconomics(item.id, targetBuy, targetSell).netMargin <= 0
    ) {
      targetBuy = item.buyPrice;
      targetSell = item.sellPrice;
    }

    if (targetBuy <= 0 || targetBuy > opts.cashStack) {
      continue;
    }

    const econ = computeExactFlipEconomics(item.id, targetBuy, targetSell);
    const taxPerItem = econ.taxPerItem;
    const netMarginPerItem = econ.netMargin;
    if (netMarginPerItem <= 0) {
      continue;
    }

    const maxByCash = Math.floor(opts.cashStack / targetBuy);
    if (maxByCash < 1) {
      continue;
    }

    const maxByLimit =
      item.buyLimit && item.buyLimit > 0
        ? opts.timeframe === '8h'
          ? item.buyLimit * 2
          : opts.timeframe === '12h' || opts.timeframe === 'overnight'
          ? item.buyLimit * 3
          : item.buyLimit
        : maxByCash;

    const requestedQty =
      Number.isFinite(raw.recommendedQty) && raw.recommendedQty >= 1
        ? Math.round(raw.recommendedQty)
        : Math.min(maxByCash, maxByLimit);

    let recommendedQty = Math.max(1, Math.min(requestedQty, maxByCash, maxByLimit));
    while (
      recommendedQty > 1 &&
      (!Number.isSafeInteger(targetBuy * recommendedQty) ||
        !Number.isSafeInteger(netMarginPerItem * recommendedQty))
    ) {
      recommendedQty = Math.floor(recommendedQty / 2);
    }
    const capitalRequired = targetBuy * recommendedQty;
    const estimatedTotalProfit = netMarginPerItem * recommendedQty;
    if (!Number.isSafeInteger(capitalRequired) || !Number.isSafeInteger(estimatedTotalProfit)) {
      continue;
    }
    const roiPct = econ.roiPct;

    const confidence =
      raw.confidence === 'High' ||
      raw.confidence === 'Medium' ||
      raw.confidence === 'Speculative'
        ? raw.confidence
        : 'Medium';

    seenIds.add(item.id);
    verified.push({
      itemId: item.id,
      itemName: item.name,
      icon: item.icon,
      targetBuy,
      targetSell,
      recommendedQty,
      capitalRequired,
      taxPerItem,
      netMarginPerItem,
      estimatedTotalProfit,
      roiPct,
      timeframe: opts.timeframe,
      confidence,
      whyNow:
        raw.whyNow?.trim() || `Score ${item.score} (${item.tier}) with ${item.volume1h} 1h vol.`,
      riskWarning:
        raw.riskWarning?.trim() ||
        'Watch live 5m spread for undercutting before committing full limit.',
    });
  }

  return verified.slice(0, 5);
}
