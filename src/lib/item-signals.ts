import { calculateGeTax } from '../config/ge-tax-rules.ts';
import { calculateFlipScoreBreakdown, formatGp } from './ge-math.ts';
import type { FlipTier, MarketItem } from './types.ts';

export type BadgeTone = 'buy' | 'sell' | 'accent' | 'danger' | 'neutral';

export interface ItemSignalBadge {
  id: string;
  label: string;
  tone: BadgeTone;
  reason: string;
}

export interface ScoreFactor {
  label: string;
  score: number;
  max: number;
  detail: string;
}

export interface ItemSignalReport {
  badges: ItemSignalBadge[];
  isStale: boolean;
  freshnessMinutes: number | null;
  breakdown: {
    total: number;
    tier: FlipTier;
    factors: ScoreFactor[];
  };
}

function formatAgeMinutes(mins: number): string {
  if (mins < 1) return 'just now';
  if (mins < 60) return `${Math.round(mins)}m ago`;
  const hrs = mins / 60;
  return `${hrs.toFixed(1)}h ago`;
}

/**
 * Computes PocketGE / 07flip-inspired signal badges and the unified
 * score breakdown from `calculateFlipScoreBreakdown()` so every view
 * (Scanner table, Live Desk, Item Drawer, Share Card) agrees 100%.
 */
export function computeItemSignals(
  item: MarketItem,
  nowSec = Math.floor(Date.now() / 1000)
): ItemSignalReport {
  const badges: ItemSignalBadge[] = [];

  const latestTradeSec = Math.max(item.highTime ?? 0, item.lowTime ?? 0);
  const freshnessMinutes =
    latestTradeSec > 0 ? Math.max(0, (nowSec - latestTradeSec) / 60) : null;
  const isStale = freshnessMinutes !== null && freshnessMinutes > 30;

  // 0. Negative / zero post-tax margin warning (always prioritized)
  if (!Number.isFinite(item.netMargin) || item.netMargin <= 0) {
    badges.push({
      id: 'neg_margin',
      label: 'NEG MARGIN',
      tone: 'danger',
      reason: `Post-tax net margin is ${formatGp(item.netMargin)} GP — negative or zero profit after 2% GE tax.`,
    });
  }

  // 1. Staleness warning (07flip-inspired anti-bait guard)
  if (isStale && freshnessMinutes !== null) {
    badges.push({
      id: 'stale',
      label: 'STALE',
      tone: 'danger',
      reason: `Last recorded trade was ${formatAgeMinutes(freshnessMinutes)} (>30m). Margin may be outdated or a low-volume bait spread.`,
    });
  }

  // 2. 24h Dip / Peak relative to 24h average
  if (item.avgLow24h && item.avgLow24h > 0 && item.buyPrice <= item.avgLow24h * 0.985) {
    const dipPct = ((item.buyPrice - item.avgLow24h) / item.avgLow24h) * 100;
    badges.push({
      id: 'dip_24h',
      label: '▼ 24H DIP',
      tone: 'buy',
      reason: `Current buy price is ${Math.abs(dipPct).toFixed(1)}% below its 24h average low — favorable dip entry.`,
    });
  } else if (item.avgHigh24h && item.avgHigh24h > 0 && item.sellPrice >= item.avgHigh24h * 1.015) {
    const peakPct = ((item.sellPrice - item.avgHigh24h) / item.avgHigh24h) * 100;
    badges.push({
      id: 'peak_24h',
      label: '▲ 24H PEAK',
      tone: 'sell',
      reason: `Current sell price is ${peakPct.toFixed(1)}% above its 24h average high — strong exit or momentum peak.`,
    });
  }

  // 3. Sharp 24h spike or dump
  if (item.change24hPct !== null) {
    if (item.change24hPct >= 5) {
      badges.push({
        id: 'spike_up',
        label: `▲ +${item.change24hPct.toFixed(1)}%`,
        tone: 'buy',
        reason: `Up ${item.change24hPct.toFixed(1)}% over the last 24h — active upward momentum.`,
      });
    } else if (item.change24hPct <= -5) {
      badges.push({
        id: 'dump_down',
        label: `▼ ${item.change24hPct.toFixed(1)}%`,
        tone: 'danger',
        reason: `Down ${Math.abs(item.change24hPct).toFixed(1)}% over the last 24h — sharp dump; watch for knife-catching risk.`,
      });
    }
  }

  // 4. High liquidity
  if (item.volume24h >= 100_000) {
    badges.push({
      id: 'high_liq',
      label: 'HIGH LIQ',
      tone: 'accent',
      reason: `Trades ${item.volume24h.toLocaleString('en-US')} units/24h (100k+) — fast fills and quick capital turnover.`,
    });
  }

  // 5. Tax-free
  const taxInfo = calculateGeTax({
    side: 'sell',
    unitPrice: item.sellPrice,
    quantity: 1,
    itemId: item.id,
  });
  if (taxInfo.isExempt) {
    badges.push({
      id: 'tax_free',
      label: 'TAX FREE',
      tone: 'accent',
      reason: 'Exempt from the 2% OSRS GE sell tax — you keep 100% of the spread.',
    });
  }

  // Unified Score Breakdown (100 pts = Liquidity /35 + ROI Quality /30 + 4h Profit /35)
  // Negative-margin or zero-volume items are hard-capped at 0 ('Thin').
  const unified = calculateFlipScoreBreakdown({
    netMargin: item.netMargin,
    roiPct: item.roiPct,
    volume1h: item.volume1h,
    volume24h: item.volume24h,
    buyLimit: item.buyLimit,
    buyPrice: item.buyPrice,
  });

  const freshnessSuffix =
    freshnessMinutes !== null ? ` · last trade ${formatAgeMinutes(freshnessMinutes)}` : '';

  return {
    badges: badges.slice(0, 3),
    isStale,
    freshnessMinutes,
    breakdown: {
      total: unified.score,
      tier: unified.tier,
      factors: [
        {
          label: 'Liquidity',
          score: unified.liquidityScore,
          max: 35,
          detail: `${item.volume1h.toLocaleString('en-US')}/1h · ${item.volume24h.toLocaleString('en-US')}/24h${freshnessSuffix}`,
        },
        {
          label: 'ROI Quality',
          score: unified.roiScore,
          max: 30,
          detail:
            item.netMargin <= 0
              ? 'Negative/zero post-tax margin (score capped at 0)'
              : `${item.roiPct.toFixed(2)}% post-tax ROI (sweet spot 0.5%–15%)`,
        },
        {
          label: '4h Capacity',
          score: unified.profitScore,
          max: 35,
          detail:
            unified.achievable4hProfit > 0
              ? `~${formatGp(unified.achievable4hProfit)} achievable 4h profit`
              : 'No positive 4h profit capacity',
        },
      ],
    },
  };
}
