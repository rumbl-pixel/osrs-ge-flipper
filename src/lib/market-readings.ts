import type { MarketItem } from './types.ts';

export type MarketRegime = 'Hot' | 'Active' | 'Normal' | 'Quiet' | 'Thin';

export interface MarketReadingSample {
  /** Hour bucket timestamp (epoch ms, floored to the hour). */
  hourMs: number;
  cycleProfit: number;
  typicalRoiPct: number;
}

export interface MarketTodayReading {
  regime: MarketRegime;
  deltaVsUsualPct: number;
  top25CycleProfit: number;
  usualCycleProfit: number;
  typicalRoiPct: number;
  usualRoiPct: number;
  percentile14d: number;
  sampleHours: number;
  top25Count: number;
  summary: string;
}

const HISTORY_STORAGE_KEY = 'osrs_ge_market_readings_v1';
const MAX_HISTORY_HOURS = 336; // 14 days * 24 hours

// Calibrated OSRS baseline used to blend with local history during initial warm-up
const CALIBRATED_USUAL_CYCLE_PROFIT = 133_000_000;
const CALIBRATED_USUAL_ROI_PCT = 2.23;

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function loadMarketReadingHistory(): MarketReadingSample[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - MAX_HISTORY_HOURS * 3_600_000;
    return parsed
      .filter(
        (s): s is MarketReadingSample =>
          Boolean(s) &&
          typeof s === 'object' &&
          typeof s.hourMs === 'number' &&
          Number.isFinite(s.hourMs) &&
          s.hourMs >= cutoff &&
          typeof s.cycleProfit === 'number' &&
          Number.isFinite(s.cycleProfit) &&
          s.cycleProfit > 0 &&
          typeof s.typicalRoiPct === 'number' &&
          Number.isFinite(s.typicalRoiPct)
      )
      .sort((a, b) => a.hourMs - b.hourMs);
  } catch {
    return [];
  }
}

export function recordMarketReadingSample(
  cycleProfit: number,
  typicalRoiPct: number,
  nowMs = Date.now()
): MarketReadingSample[] {
  if (typeof window === 'undefined' || cycleProfit <= 0) return [];
  const hourMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
  const history = loadMarketReadingHistory();
  const idx = history.findIndex((s) => s.hourMs === hourMs);
  const sample: MarketReadingSample = { hourMs, cycleProfit, typicalRoiPct };
  if (idx >= 0) {
    history[idx] = sample;
  } else {
    history.push(sample);
  }
  const trimmed = history.slice(-MAX_HISTORY_HOURS);
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
  return trimmed;
}

export function classifyMarketRegime(deltaPct: number): MarketRegime {
  if (deltaPct >= 20) return 'Hot';
  if (deltaPct >= 8) return 'Active';
  if (deltaPct > -12) return 'Normal';
  if (deltaPct > -35) return 'Quiet';
  return 'Thin';
}

export function getRegimeSummary(regime: MarketRegime): string {
  switch (regime) {
    case 'Hot':
      return 'Margins on the top picks are much wider than usual. Great window for active 4-hour buy-limit flips across high-score items.';
    case 'Active':
      return 'Margins are healthier than usual across the top 25. Good liquidity and room to scale up position sizes.';
    case 'Normal':
      return 'Market conditions are right around normal. Standard 4-hour buy-limit flips and balanced spreads are working cleanly.';
    case 'Quiet':
      return 'Margins on the top picks are thinner than usual. The scores still rank the best of what is there; consider fewer or smaller flips.';
    case 'Thin':
      return 'Spreads are tightly compressed right now. Stay selective, favor fresh high-volume fills, or wait for volatility to return.';
  }
}

export function formatOrdinal(n: number): string {
  const rounded = Math.max(1, Math.min(99, Math.round(n)));
  const mod100 = rounded % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rounded}th`;
  switch (rounded % 10) {
    case 1:
      return `${rounded}st`;
    case 2:
      return `${rounded}nd`;
    case 3:
      return `${rounded}rd`;
    default:
      return `${rounded}th`;
  }
}

export function computeMarketTodayReading(
  items: readonly MarketItem[],
  history: readonly MarketReadingSample[] = [],
  ignoredIds?: ReadonlySet<number>
): MarketTodayReading {
  const candidates: Array<{ item: MarketItem; cycleProfit: number }> = [];

  for (const item of items) {
    if (ignoredIds?.has(item.id)) continue;
    if (item.netMargin <= 0 || item.buyPrice <= 0) continue;
    if (item.volume1h < 10) continue;
    if (!item.buyLimit || item.buyLimit <= 0) continue;

    // Realistic 1-cycle fillable qty bounded by both 4h buy limit and ~3h observed flow
    const fillableQty = Math.max(
      1,
      Math.min(item.buyLimit, Math.floor(item.volume1h * 3))
    );
    const cycleProfit = item.netMargin * fillableQty;
    if (!Number.isFinite(cycleProfit) || cycleProfit <= 0) continue;

    candidates.push({ item, cycleProfit });
  }

  candidates.sort((a, b) => {
    if (b.item.score !== a.item.score) return b.item.score - a.item.score;
    return b.cycleProfit - a.cycleProfit;
  });

  const top25 = candidates.slice(0, 25);
  const top25CycleProfit = top25.reduce((sum, entry) => sum + entry.cycleProfit, 0);
  const typicalRoiPct = median(top25.map((entry) => entry.item.roiPct));

  // Blend historical samples with calibrated baseline until >=24 hourly readings exist
  const validHistory = history.filter((s) => s.cycleProfit > 0);
  const historyWeight = Math.min(1, validHistory.length / 24);
  const histMedianProfit =
    validHistory.length > 0
      ? median(validHistory.map((s) => s.cycleProfit))
      : CALIBRATED_USUAL_CYCLE_PROFIT;
  const histMedianRoi =
    validHistory.length > 0
      ? median(validHistory.map((s) => s.typicalRoiPct))
      : CALIBRATED_USUAL_ROI_PCT;

  const usualCycleProfit =
    validHistory.length === 0
      ? CALIBRATED_USUAL_CYCLE_PROFIT
      : Math.round(
          histMedianProfit * historyWeight +
            CALIBRATED_USUAL_CYCLE_PROFIT * (1 - historyWeight)
        );
  const usualRoiPct =
    validHistory.length === 0
      ? CALIBRATED_USUAL_ROI_PCT
      : histMedianRoi * historyWeight + CALIBRATED_USUAL_ROI_PCT * (1 - historyWeight);

  const deltaVsUsualPct =
    usualCycleProfit > 0
      ? Math.round(((top25CycleProfit - usualCycleProfit) / usualCycleProfit) * 100)
      : 0;

  // Percentile rank: empirical once >=12 samples exist, otherwise smooth normal-approx mapping
  let percentile14d: number;
  if (validHistory.length >= 12) {
    const belowOrEq = validHistory.filter((s) => s.cycleProfit <= top25CycleProfit).length;
    percentile14d = Math.max(
      1,
      Math.min(99, Math.round((belowOrEq / validHistory.length) * 100))
    );
  } else {
    // Smooth logistic curve centered at 0% delta -> 50th pct, -32% -> ~13th pct, +32% -> ~87th pct
    const z = deltaVsUsualPct / 17;
    const prob = 1 / (1 + Math.exp(-z));
    percentile14d = Math.max(1, Math.min(99, Math.round(prob * 100)));
  }

  const regime = classifyMarketRegime(deltaVsUsualPct);

  return {
    regime,
    deltaVsUsualPct,
    top25CycleProfit,
    usualCycleProfit,
    typicalRoiPct,
    usualRoiPct,
    percentile14d,
    sampleHours: validHistory.length,
    top25Count: top25.length,
    summary: getRegimeSummary(regime),
  };
}
