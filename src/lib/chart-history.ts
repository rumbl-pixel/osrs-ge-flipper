import type { TimeseriesPoint, TimeseriesTimestep } from './types.ts';

/**
 * Chart window presets. `window` is only the *initial* zoom; history context is
 * fetched from a finer Wiki timestep so panning/zooming back never hits a void.
 */
export type ChartWindowId = '6h' | '24h' | '7d' | '30d' | '90d' | 'all';

export interface VisibleLogicalRange {
  from: number;
  to: number;
}

const MAIN_STEP_SECONDS: Record<TimeseriesTimestep, number> = {
  '5m': 300,
  '1h': 3_600,
  '6h': 21_600,
  '24h': 86_400,
};

const CONTEXT_STEP_SECONDS: Record<TimeseriesTimestep, number> = {
  '5m': 60,
  '1h': 300,
  '6h': 3_600,
  '24h': 21_600,
};

export const CONTEXT_TIMESTEP: Record<TimeseriesTimestep, TimeseriesTimestep | null> = {
  '5m': null,
  '1h': '5m',
  '6h': '1h',
  '24h': '6h',
};

/** Minimum history span (seconds) served before the window's start, per window. */
export const WINDOW_CONTEXT_SECONDS: Record<ChartWindowId, number> = {
  '6h': 6 * 3_600,
  '24h': 3 * 86_400,
  '7d': 14 * 86_400,
  '30d': 60 * 86_400,
  '90d': 180 * 86_400,
  all: 0,
};

export function stepSeconds(timestep: TimeseriesTimestep): number {
  return MAIN_STEP_SECONDS[timestep];
}

export function contextStepSeconds(timestep: TimeseriesTimestep): number {
  return CONTEXT_STEP_SECONDS[timestep];
}

function validPoint(pt: TimeseriesPoint | null | undefined): pt is TimeseriesPoint {
  if (!pt || typeof pt.timestamp !== 'number' || !Number.isFinite(pt.timestamp)) return false;
  const hi = pt.avgHighPrice;
  const lo = pt.avgLowPrice;
  const hiOk = typeof hi === 'number' && Number.isFinite(hi) && hi > 0;
  const loOk = typeof lo === 'number' && Number.isFinite(lo) && lo > 0;
  return hiOk || loOk;
}

function dedupeSort(points: readonly TimeseriesPoint[]): TimeseriesPoint[] {
  const byTime = new Map<number, TimeseriesPoint>();
  for (const pt of points) {
    if (validPoint(pt)) byTime.set(pt.timestamp, pt);
  }
  return Array.from(byTime.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Merge fine-grained context history with the coarse window points.
 *
 * Strategy: the window points win on exact timestamp collisions, but where the
 * window has a gap the finer context points are inserted between them. This
 * keeps the window's authorised (Wiki-blessed) aggregates while filling the
 * back-history so the chart is never blank when scrolled left.
 */
export function mergeChartHistory(params: {
  windowPoints: readonly TimeseriesPoint[];
  contextPoints?: readonly TimeseriesPoint[];
  windowStepSeconds: number;
  contextStepSeconds: number;
}): TimeseriesPoint[] {
  const windowPoints = dedupeSort(params.windowPoints);
  const contextPoints = dedupeSort(params.contextPoints ?? []);
  if (windowPoints.length === 0) return contextPoints;
  if (contextPoints.length === 0) return windowPoints;

  const merged: TimeseriesPoint[] = [];
  const windowTimes = new Set(windowPoints.map((pt) => pt.timestamp));
  // A context point within one context step of a window point is the same
  // underlying observation the coarse window aggregate already covers.
  const dedupeWindow = Math.max(1, params.contextStepSeconds);
  let ctxIndex = 0;

  for (const pt of windowPoints) {
    while (ctxIndex < contextPoints.length) {
      const ctx = contextPoints[ctxIndex];
      if (ctx.timestamp >= pt.timestamp - dedupeWindow) break;
      if (!windowTimes.has(ctx.timestamp)) merged.push(ctx);
      ctxIndex += 1;
    }
    merged.push(pt);
    if (ctxIndex < contextPoints.length && contextPoints[ctxIndex].timestamp <= pt.timestamp) {
      ctxIndex += 1;
    }
  }

  return merged;
}

/**
 * Number of bars to keep visible when the chart is pinned to the newest candle.
 * Always at least one bar so a 1-point series still renders.
 */
export function pinnedVisibleBars(params: {
  containerWidth: number;
  barSpacing: number;
  minBars?: number;
  maxBars?: number;
}): number {
  const { containerWidth, barSpacing, minBars = 12, maxBars = 240 } = params;
  if (!Number.isFinite(barSpacing) || barSpacing <= 0) return minBars;
  const fit = Math.floor(containerWidth / barSpacing);
  return Math.max(minBars, Math.min(maxBars, fit));
}

/** Inclusive-index range to show when pinned to the latest candle (right edge). */
export function pinnedLogicalRange(
  lastBarIndex: number,
  visibleBars: number
): VisibleLogicalRange {
  if (!Number.isFinite(lastBarIndex) || lastBarIndex < 0) {
    return { from: 0, to: Math.max(1, visibleBars) };
  }
  const bars = Math.max(1, Math.round(visibleBars));
  const right = lastBarIndex + 1;
  const left = Math.max(0, right - bars);
  return { from: left, to: right };
}

/**
 * Clamp a user's pan/zoom range so the right edge never leaves the newest data
 * and the left edge never scrolls past the first bar. Returns the corrected
 * range, or `null` when the range is already legal.
 */
export function clampToLatest(params: {
  range: VisibleLogicalRange;
  lastBarIndex: number;
}): VisibleLogicalRange | null {
  const { range, lastBarIndex } = params;
  if (
    !Number.isFinite(range.from) ||
    !Number.isFinite(range.to) ||
    !Number.isFinite(lastBarIndex) ||
    lastBarIndex < 0
  ) {
    return null;
  }
  const span = Math.max(1, range.to - range.from);
  const rightLimit = lastBarIndex + 1;
  let from = range.from;
  let to = range.to;

  // Dragged past the newest candle -> snap the right edge back to it.
  if (to > rightLimit) {
    to = rightLimit;
    from = to - span;
  }
  // Zoomed out past the first bar -> pin the left edge.
  if (from < 0) {
    from = 0;
    to = Math.min(rightLimit, from + span);
  }

  const epsilon = 1e-6;
  if (Math.abs(from - range.from) < epsilon && Math.abs(to - range.to) < epsilon) {
    return null;
  }
  return { from, to };
}

/** True when the right edge is effectively at the newest candle. */
export function isPinnedToLatest(params: {
  range: VisibleLogicalRange | null;
  lastBarIndex: number;
}): boolean {
  const { range, lastBarIndex } = params;
  if (!range || !Number.isFinite(lastBarIndex) || lastBarIndex < 0) return false;
  return range.to >= lastBarIndex + 1 - 0.5;
}

/** Seconds that must have elapsed since the last candle before re-fetching. */
export function refreshDueSeconds(timestep: TimeseriesTimestep): number {
  switch (timestep) {
    case '5m':
      return 15;
    case '1h':
      return 60;
    case '6h':
      return 120;
    case '24h':
      return 300;
    default:
      return 60;
  }
}
