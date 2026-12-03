import { calculateGeTax } from '../config/ge-tax-rules.ts';
import type { FlipTier } from './types.ts';

export const GE_TAX_RATE = 0.02;
export const GE_TAX_CAP_PER_ITEM = 5_000_000;
export const GE_TAX_EXEMPT_UNDER = 50;

/**
 * Calculates the current-era OSRS Grand Exchange sell tax per item:
 * 2% rounded down, capped at 5,000,000 GP per item, exempt under 50 GP/item
 * and for explicitly tax-exempt item IDs.
 */
export function calculateGeTaxPerItem(sellPrice: number, itemId?: number): number {
  if (!Number.isFinite(sellPrice) || sellPrice < GE_TAX_EXEMPT_UNDER) {
    return 0;
  }
  return calculateGeTax({
    side: 'sell',
    unitPrice: sellPrice,
    quantity: 1,
    itemId,
  }).taxPerItem;
}

/**
 * Net profit per flipped item when buying at `buyPrice` (Wiki `low`)
 * and selling at `sellPrice` (Wiki `high`), after 2% GE sell tax.
 */
export function calculateNetMargin(buyPrice: number, sellPrice: number, itemId?: number): number {
  if (!Number.isFinite(buyPrice) || !Number.isFinite(sellPrice) || buyPrice <= 0 || sellPrice <= 0) {
    return 0;
  }
  const tax = calculateGeTaxPerItem(sellPrice, itemId);
  return sellPrice - tax - buyPrice;
}

/**
 * Net Return on Investment (%) relative to buyPrice.
 */
export function calculateRoiPercent(buyPrice: number, sellPrice: number, itemId?: number): number {
  if (!Number.isFinite(buyPrice) || buyPrice <= 0) return 0;
  const netMargin = calculateNetMargin(buyPrice, sellPrice, itemId);
  return (netMargin / buyPrice) * 100;
}

export interface FlipScoreInput {
  netMargin: number;
  roiPct: number;
  volume1h: number;
  volume24h: number;
  buyLimit: number | null;
  buyPrice: number;
}

export interface FlipScoreBreakdown {
  score: number;
  tier: FlipTier;
  liquidityScore: number;
  roiScore: number;
  profitScore: number;
  achievable4hProfit: number;
}

/**
 * Unified OSRS flip scorer (0–100) with transparent 3-factor breakdown:
 * - Liquidity (0..35): 1h velocity + 24h depth
 * - ROI Quality (0..30): sweet spot 0.5%–15%, penalizes slivers and illiquid spikes
 * - 4h Profit Capacity (0..35): liquidity-capped 4h buy-limit profit potential
 *
 * Non-positive net margin or zero volume always yields score 0 ('Thin').
 */
export function calculateFlipScoreBreakdown(input: FlipScoreInput): FlipScoreBreakdown {
  const { netMargin, roiPct, volume1h, volume24h, buyLimit, buyPrice } = input;

  if (
    !Number.isFinite(netMargin) ||
    !Number.isFinite(buyPrice) ||
    !Number.isFinite(volume24h) ||
    netMargin <= 0 ||
    buyPrice <= 0 ||
    volume24h <= 0
  ) {
    return {
      score: 0,
      tier: 'Thin',
      liquidityScore: 0,
      roiScore: 0,
      profitScore: 0,
      achievable4hProfit: 0,
    };
  }

  const safeVol1h = Number.isFinite(volume1h) && volume1h > 0 ? volume1h : 0;
  const safeRoi = Number.isFinite(roiPct) ? roiPct : 0;

  // 1. Liquidity score (0..35): combines 1h velocity and 24h depth
  const vol1hScore = Math.min(20, (Math.log10(Math.max(1, safeVol1h) + 1) / 4.2) * 20);
  const vol24hScore = Math.min(15, (Math.log10(Math.max(1, volume24h) + 1) / 5.2) * 15);
  const liquidityScore = Math.max(0, Math.min(35, Math.round(vol1hScore + vol24hScore)));

  // 2. ROI quality (0..30): sweet spot 0.5% - 15%; penalize tiny slivers and absurd illiquid spikes (>40%)
  let rawRoiScore = 0;
  if (safeRoi >= 0.5 && safeRoi <= 15) {
    rawRoiScore = 16 + Math.min(14, (safeRoi / 10) * 14);
  } else if (safeRoi > 15 && safeRoi <= 40) {
    rawRoiScore = 24 - ((safeRoi - 15) / 25) * 10;
  } else if (safeRoi > 40) {
    rawRoiScore = Math.max(4, 14 - (safeRoi - 40) / 10);
  } else {
    rawRoiScore = Math.max(0, (safeRoi / 0.5) * 12);
  }
  const roiScore = Math.max(0, Math.min(30, Math.round(rawRoiScore)));

  // 3. 4h profit / GP capacity score (0..35): estimates achievable 4h profit capped by liquidity
  const effectiveQty = Math.min(
    buyLimit && buyLimit > 0 ? buyLimit : Math.max(1, safeVol1h * 2),
    Math.max(1, Math.floor(volume24h * 0.25))
  );
  const achievable4hProfit = Math.max(1, netMargin * effectiveQty);
  const profitScore = Math.max(
    0,
    Math.min(35, Math.round((Math.log10(achievable4hProfit) / 7.3) * 35))
  );

  const score = Math.max(0, Math.min(100, liquidityScore + roiScore + profitScore));

  let tier: FlipTier = 'Thin';
  if (score >= 80) tier = 'Prime';
  else if (score >= 62) tier = 'Strong';
  else if (score >= 42) tier = 'Solid';

  return {
    score,
    tier,
    liquidityScore,
    roiScore,
    profitScore,
    achievable4hProfit,
  };
}

/**
 * Scores a flip from 0 to 100 based on positive net margin, liquidity,
 * realistic ROI range, and 4h buy-limit profit potential.
 */
export function calculateFlipScore(input: FlipScoreInput): { score: number; tier: FlipTier } {
  const { score, tier } = calculateFlipScoreBreakdown(input);
  return { score, tier };
}

/**
 * Formats GP amounts cleanly without 32-bit bitwise truncation,
 * supporting values above 2.147B (Platinum token / max cash overflow).
 */
export function formatGp(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);

  if (abs >= 1_000_000_000) {
    return `${sign}${(abs / 1_000_000_000).toFixed(2)}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  }
  if (abs >= 10_000) {
    return `${sign}${(abs / 1_000).toFixed(1)}k`;
  }
  return `${sign}${Math.round(abs).toLocaleString('en-US')}`;
}

export function formatSignedGp(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${formatGp(value)}`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(2)}%`;
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}k`;
  return Math.round(value).toLocaleString('en-US');
}

export function getWikiIconUrl(icon: string): string {
  const normalized = icon.replace(/ /g, '_');
  return `https://oldschool.runescape.wiki/images/${encodeURIComponent(normalized)}`;
}
