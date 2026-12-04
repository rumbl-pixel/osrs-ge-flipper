import { NextRequest, NextResponse } from 'next/server';
import { calculateGeTax } from '@/config/ge-tax-rules';
import {
  CONTEXT_TIMESTEP,
  contextStepSeconds,
  mergeChartHistory,
  stepSeconds,
  WINDOW_CONTEXT_SECONDS,
} from '@/lib/chart-history';
import { fetchItemTimeseries } from '@/lib/wiki-api';
import type { TimeseriesPoint, TimeseriesTimestep } from '@/lib/types';

const VALID_TIMESTEPS = new Set<TimeseriesTimestep>(['5m', '1h', '6h', '24h']);

type TimeseriesWindow = '6h' | '24h' | '7d' | '30d' | '90d' | 'all';

const WINDOW_SECONDS: Record<Exclude<TimeseriesWindow, 'all'>, number> = {
  '6h': 6 * 3600,
  '24h': 24 * 3600,
  '7d': 7 * 86400,
  '30d': 30 * 86400,
  '90d': 90 * 86400,
};

const VALID_WINDOWS = new Set<TimeseriesWindow>(['6h', '24h', '7d', '30d', '90d', 'all']);

/** Extra back-history (seconds) so panning/zooming left never shows a void. */
const CONTEXT_LOOKBACK_SECONDS: Record<TimeseriesWindow, number> = {
  '6h': WINDOW_CONTEXT_SECONDS['6h'],
  '24h': WINDOW_CONTEXT_SECONDS['24h'],
  '7d': WINDOW_CONTEXT_SECONDS['7d'],
  '30d': WINDOW_CONTEXT_SECONDS['30d'],
  '90d': WINDOW_CONTEXT_SECONDS['90d'],
  all: 0,
};

const MAX_CONTEXT_POINTS = 3_000;

function sliceContextBefore(
  points: TimeseriesPoint[],
  windowPoints: TimeseriesPoint[],
  lookbackSeconds: number
): TimeseriesPoint[] {
  if (lookbackSeconds <= 0 || windowPoints.length === 0) return [];
  const windowStart = windowPoints[0].timestamp;
  const cutoff = windowStart - lookbackSeconds;
  const context = points.filter((pt) => pt.timestamp < windowStart && pt.timestamp >= cutoff);
  if (context.length <= MAX_CONTEXT_POINTS) return context;
  // Keep the most recent history nearest the window start.
  return context.slice(context.length - MAX_CONTEXT_POINTS);
}

export interface TimeseriesSummary {
  pointCount: number;
  firstTimestamp: number | null;
  lastTimestamp: number | null;
  spanHours: number;
  periodHigh: number | null;
  periodLow: number | null;
  avgHigh: number | null;
  avgLow: number | null;
  avgMid: number | null;
  latestHigh: number | null;
  latestLow: number | null;
  latestMid: number | null;
  vsAvgPct: number | null;
  periodChangeGp: number | null;
  periodChangePct: number | null;
  avgGrossSpread: number | null;
  avgNetMargin: number | null;
  avgRoiPct: number | null;
  totalBuyVolume: number;
  totalSellVolume: number;
  totalVolume: number;
  buyPressurePct: number | null;
}

function sliceByWindow(points: TimeseriesPoint[], windowKey: TimeseriesWindow): TimeseriesPoint[] {
  if (windowKey === 'all' || points.length <= 2) {
    return points;
  }
  const seconds = WINDOW_SECONDS[windowKey];
  const anchor = points[points.length - 1]?.timestamp ?? Math.floor(Date.now() / 1000);
  const cutoff = anchor - seconds;
  const sliced = points.filter((pt) => pt.timestamp >= cutoff);
  return sliced.length >= 2 ? sliced : points;
}

function buildSummary(points: TimeseriesPoint[], itemId: number): TimeseriesSummary {
  if (points.length === 0) {
    return {
      pointCount: 0,
      firstTimestamp: null,
      lastTimestamp: null,
      spanHours: 0,
      periodHigh: null,
      periodLow: null,
      avgHigh: null,
      avgLow: null,
      avgMid: null,
      latestHigh: null,
      latestLow: null,
      latestMid: null,
      vsAvgPct: null,
      periodChangeGp: null,
      periodChangePct: null,
      avgGrossSpread: null,
      avgNetMargin: null,
      avgRoiPct: null,
      totalBuyVolume: 0,
      totalSellVolume: 0,
      totalVolume: 0,
      buyPressurePct: null,
    };
  }

  let periodHigh: number | null = null;
  let periodLow: number | null = null;
  let highSum = 0;
  let highCount = 0;
  let lowSum = 0;
  let lowCount = 0;
  let midSum = 0;
  let midCount = 0;
  let firstMid: number | null = null;
  let latestMid: number | null = null;
  let latestHigh: number | null = null;
  let latestLow: number | null = null;
  let grossSpreadSum = 0;
  let netMarginSum = 0;
  let roiSum = 0;
  let marginCount = 0;
  let totalBuyVolume = 0;
  let totalSellVolume = 0;

  for (const pt of points) {
    const hi = pt.avgHighPrice !== null && pt.avgHighPrice > 0 ? pt.avgHighPrice : null;
    const lo = pt.avgLowPrice !== null && pt.avgLowPrice > 0 ? pt.avgLowPrice : null;

    if (hi !== null) {
      periodHigh = periodHigh === null ? hi : Math.max(periodHigh, hi);
      periodLow = periodLow === null ? hi : Math.min(periodLow, hi);
      highSum += hi;
      highCount += 1;
      latestHigh = hi;
    }

    if (lo !== null) {
      periodHigh = periodHigh === null ? lo : Math.max(periodHigh, lo);
      periodLow = periodLow === null ? lo : Math.min(periodLow, lo);
      lowSum += lo;
      lowCount += 1;
      latestLow = lo;
    }

    const mid = hi !== null && lo !== null ? (hi + lo) / 2 : hi ?? lo;
    if (mid !== null) {
      if (firstMid === null) firstMid = mid;
      latestMid = mid;
      midSum += mid;
      midCount += 1;
    }

    if (hi !== null && lo !== null) {
      const taxRes = calculateGeTax({
        side: 'sell',
        unitPrice: hi,
        quantity: 1,
        itemId,
      });
      const gross = hi - lo;
      const net = hi - taxRes.taxPerItem - lo;
      grossSpreadSum += gross;
      netMarginSum += net;
      roiSum += (net / lo) * 100;
      marginCount += 1;
    }

    totalBuyVolume += Math.max(0, pt.highPriceVolume || 0);
    totalSellVolume += Math.max(0, pt.lowPriceVolume || 0);
  }

  const firstTimestamp = points[0].timestamp;
  const lastTimestamp = points[points.length - 1].timestamp;
  const spanHours = Math.max(0, (lastTimestamp - firstTimestamp) / 3600);
  const avgHigh = highCount > 0 ? Math.round(highSum / highCount) : null;
  const avgLow = lowCount > 0 ? Math.round(lowSum / lowCount) : null;
  const avgMid = midCount > 0 ? midSum / midCount : null;
  const vsAvgPct =
    latestMid !== null && avgMid !== null && avgMid > 0
      ? ((latestMid - avgMid) / avgMid) * 100
      : null;
  const periodChangeGp =
    latestMid !== null && firstMid !== null ? Math.round(latestMid - firstMid) : null;
  const periodChangePct =
    latestMid !== null && firstMid !== null && firstMid > 0
      ? ((latestMid - firstMid) / firstMid) * 100
      : null;
  const totalVolume = totalBuyVolume + totalSellVolume;
  const buyPressurePct = totalVolume > 0 ? (totalBuyVolume / totalVolume) * 100 : null;

  return {
    pointCount: points.length,
    firstTimestamp,
    lastTimestamp,
    spanHours,
    periodHigh,
    periodLow,
    avgHigh,
    avgLow,
    avgMid: avgMid !== null ? Math.round(avgMid) : null,
    latestHigh,
    latestLow,
    latestMid: latestMid !== null ? Math.round(latestMid) : null,
    vsAvgPct,
    periodChangeGp,
    periodChangePct,
    avgGrossSpread: marginCount > 0 ? Math.round(grossSpreadSum / marginCount) : null,
    avgNetMargin: marginCount > 0 ? Math.round(netMarginSum / marginCount) : null,
    avgRoiPct: marginCount > 0 ? roiSum / marginCount : null,
    totalBuyVolume,
    totalSellVolume,
    totalVolume,
    buyPressurePct,
  };
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: 'Invalid item id' }, { status: 400 });
  }
  const itemId = Number(id);

  if (!Number.isSafeInteger(itemId) || itemId <= 0 || itemId > 2_147_483_647) {
    return NextResponse.json({ error: 'Invalid item id' }, { status: 400 });
  }

  const rawTimestep = req.nextUrl.searchParams.get('timestep') ?? '5m';
  if (!VALID_TIMESTEPS.has(rawTimestep as TimeseriesTimestep)) {
    return NextResponse.json(
      { error: 'timestep must be one of 5m, 1h, 6h, 24h' },
      { status: 400 }
    );
  }

  const rawWindow = req.nextUrl.searchParams.get('window') ?? 'all';
  if (!VALID_WINDOWS.has(rawWindow as TimeseriesWindow)) {
    return NextResponse.json(
      { error: 'window must be one of 6h, 24h, 7d, 30d, 90d, all' },
      { status: 400 }
    );
  }

  const timestep = rawTimestep as TimeseriesTimestep;
  const windowKey = rawWindow as TimeseriesWindow;

  try {
    const rawPoints = await fetchItemTimeseries(itemId, timestep);
    const windowPoints = sliceByWindow(rawPoints, windowKey);
    const summary = buildSummary(windowPoints, itemId);

    // Back-history context: fetch a finer Wiki timestep so the chart has data
    // to the left of the window. Never fatal — window data alone still renders.
    const lookbackSeconds = CONTEXT_LOOKBACK_SECONDS[windowKey];
    const contextTimestep = CONTEXT_TIMESTEP[timestep];
    let historyPoints = windowPoints;
    let contextPointCount = 0;

    if (lookbackSeconds > 0 && contextTimestep) {
      try {
        const finerPoints = await fetchItemTimeseries(itemId, contextTimestep);
        const contextPoints = sliceContextBefore(finerPoints, windowPoints, lookbackSeconds);
        contextPointCount = contextPoints.length;
        historyPoints = mergeChartHistory({
          windowPoints,
          contextPoints,
          windowStepSeconds: stepSeconds(timestep),
          contextStepSeconds: contextStepSeconds(contextTimestep),
        });
      } catch {
        historyPoints = windowPoints;
        contextPointCount = 0;
      }
    }

    // Only annotate/trim when a genuine extension happened; otherwise point at
    // the exact window slice so clients can fall back to it.
    const history =
      historyPoints.length > windowPoints.length ? historyPoints : undefined;

    return NextResponse.json(
      {
        itemId,
        timestep,
        window: windowKey,
        points: windowPoints,
        history,
        summary,
        historyMeta: contextTimestep
          ? { contextTimestep, contextPointCount, lookbackSeconds }
          : null,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 's-maxage=60, stale-while-revalidate=120',
        },
      }
    );
  } catch (err) {
    console.error(
      `GET /api/market/${itemId}/timeseries failed:`,
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json({ error: 'Failed to fetch item timeseries' }, { status: 502 });
  }
}
