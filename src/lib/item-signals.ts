import { calculateGeTax } from '../config/ge-tax-rules.ts';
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
 * Computes PocketGE / 07flip-inspired signal badges and a transparent score
 * breakdown explaining *why* an item earned each badge and rating.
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

  // Transparent Score Breakdown (100 pts = Edge /45 + Liquidity /35 + Freshness /20)
  const edgeScore = Math.max(0, Math.min(45, Math.round((item.roiPct / 3) * 45)));
  const dailyGpVol = Math.max(0, item.volume24h * Math.max(1, item.buyPrice));
  const liqScore = Math.max(0, Math.min(35, Math.round((Math.log10(Math.max(1, dailyGpVol)) / 7) * 35)));
  const freshScore =
    freshnessMinutes === null
      ? 10
      : freshnessMinutes <= 5
        ? 20
        : freshnessMinutes <= 15
          ? 16
          : freshnessMinutes <= 30
            ? 12
            : 4;

  const total = Math.max(0, Math.min(100, edgeScore + liqScore + freshScore));
  const tier: FlipTier =
    total >= 85 ? 'Prime' : total >= 70 ? 'Strong' : total >= 55 ? 'Solid' : 'Thin';

  return {
    badges: badges.slice(0, 3),
    isStale,
    freshnessMinutes,
    breakdown: {
      total,
      tier,
      factors: [
        {
          label: 'Net Edge',
          score: edgeScore,
          max: 45,
          detail: `${item.roiPct.toFixed(2)}% post-tax ROI (full 45 at ≥3%)`,
        },
        {
          label: 'Liquidity',
          score: liqScore,
          max: 35,
          detail: `${item.volume24h.toLocaleString('en-US')} vol/24h (full 35 at ≥10M GP/day)`,
        },
        {
          label: 'Freshness',
          score: freshScore,
          max: 20,
          detail:
            freshnessMinutes !== null
              ? `Last trade ${formatAgeMinutes(freshnessMinutes)} (full 20 at ≤5m)`
              : 'Trade timestamp unavailable',
        },
      ],
    },
  };
}
