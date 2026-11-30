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
export function calculateNetMargin(buyPrice: number, sellPrice: number): number {
  if (!Number.isFinite(buyPrice) || !Number.isFinite(sellPrice) || buyPrice <= 0 || sellPrice <= 0) {
    return 0;
  }
  const tax = calculateGeTaxPerItem(sellPrice);
  return sellPrice - tax - buyPrice;
}

/**
 * Net Return on Investment (%) relative to buyPrice.
 */
export function calculateRoiPercent(buyPrice: number, sellPrice: number): number {
  if (!Number.isFinite(buyPrice) || buyPrice <= 0) return 0;
  const netMargin = calculateNetMargin(buyPrice, sellPrice);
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

/**
 * Scores a flip from 0 to 100 based on positive net margin, liquidity,
 * realistic ROI range, and 4h buy-limit profit potential.
 */
export function calculateFlipScore(input: FlipScoreInput): { score: number; tier: FlipTier } {
  const { netMargin, roiPct, volume1h, volume24h, buyLimit, buyPrice } = input;

  if (netMargin <= 0 || buyPrice <= 0 || volume24h <= 0) {
    return { score: 0, tier: 'Thin' };
  }

  // 1. Liquidity score (0..35): combines 1h velocity and 24h depth
  const vol1hScore = Math.min(20, (Math.log10(Math.max(1, volume1h) + 1) / 4.2) * 20);
  const vol24hScore = Math.min(15, (Math.log10(Math.max(1, volume24h) + 1) / 5.2) * 15);
  const liquidityScore = vol1hScore + vol24hScore;

  // 2. ROI quality (0..30): sweet spot 0.5% - 15%; penalize tiny slivers and absurd illiquid spikes (>60%)
  let roiScore = 0;
  if (roiPct >= 0.5 && roiPct <= 15) {
    roiScore = 16 + Math.min(14, (roiPct / 10) * 14);
  } else if (roiPct > 15 && roiPct <= 40) {
    roiScore = 24 - ((roiPct - 15) / 25) * 10;
  } else if (roiPct > 40) {
    roiScore = Math.max(4, 14 - (roiPct - 40) / 10);
  } else {
    roiScore = Math.max(0, (roiPct / 0.5) * 12);
  }

  // 3. 4h profit / GP capacity score (0..35): estimates achievable 4h profit capped by liquidity
  const effectiveQty = Math.min(
    buyLimit && buyLimit > 0 ? buyLimit : Math.max(1, volume1h * 2),
    Math.max(1, Math.floor(volume24h * 0.25))
  );
  const achievable4hProfit = Math.max(1, netMargin * effectiveQty);
  const profitScore = Math.min(35, (Math.log10(achievable4hProfit) / 7.3) * 35);

  const rawScore = liquidityScore + roiScore + profitScore;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  let tier: FlipTier = 'Thin';
  if (score >= 80) tier = 'Prime';
  else if (score >= 62) tier = 'Strong';
  else if (score >= 42) tier = 'Solid';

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
