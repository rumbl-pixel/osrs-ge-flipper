'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  customSeriesDefaultOptions,
  type CustomData,
  type CustomSeriesOptions,
  type CustomSeriesPricePlotValues,
  type CustomSeriesWhitespaceData,
  type IChartApi,
  type ICustomSeriesPaneRenderer,
  type ICustomSeriesPaneView,
  type ISeriesApi,
  type PaneRendererCustomData,
  type PriceToCoordinateConverter,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { calculateGeTax } from '@/config/ge-tax-rules';
import {
  clampToLatest,
  isPinnedToLatest,
  pinnedLogicalRange,
  pinnedVisibleBars,
  refreshDueSeconds,
  type VisibleLogicalRange,
} from '@/lib/chart-history';
import {
  formatCompactNumber,
  formatGp,
  formatPercent,
  formatSignedGp,
} from '@/lib/ge-math';
import type { TimeseriesPoint, TimeseriesTimestep } from '@/lib/types';

export interface ItemChartProps {
  itemId: number;
  itemName: string;
  height?: number;
  compact?: boolean;
  buyLimit?: number | null;
  activeBuyPrice?: number | null;
  activeSellPrice?: number | null;
  breakEvenPrice?: number | null;
  liveBuyPrice?: number | null;
  liveSellPrice?: number | null;
}

type TimeframeId = '6h' | '24h' | '7d' | '30d' | '90d';

interface TimeframePreset {
  id: TimeframeId;
  label: string;
  granularity: TimeseriesTimestep;
  windowParam: '6h' | '24h' | '7d' | '30d' | 'all';
  smaPeriod: number;
  showTimeOnAxis: boolean;
}

const TIMEFRAMES: readonly TimeframePreset[] = [
  {
    id: '6h',
    label: '6H',
    granularity: '5m',
    windowParam: '6h',
    smaPeriod: 12,
    showTimeOnAxis: true,
  },
  {
    id: '24h',
    label: '24H',
    granularity: '5m',
    windowParam: '24h',
    smaPeriod: 18,
    showTimeOnAxis: true,
  },
  {
    id: '7d',
    label: '7D',
    granularity: '1h',
    windowParam: '7d',
    smaPeriod: 12,
    showTimeOnAxis: true,
  },
  {
    id: '30d',
    label: '30D',
    granularity: '6h',
    windowParam: '30d',
    smaPeriod: 10,
    showTimeOnAxis: false,
  },
  {
    id: '90d',
    label: '90D+',
    granularity: '24h',
    windowParam: 'all',
    smaPeriod: 7,
    showTimeOnAxis: false,
  },
];

// ---------------------------------------------------------------------------
// Custom Series 1: Shaded Spread Corridor between Instant-Buy (High) & Sell (Low)
// ---------------------------------------------------------------------------
interface SpreadBandData extends CustomData<UTCTimestamp> {
  high: number;
  low: number;
}

interface SpreadBandOptions extends CustomSeriesOptions {
  fillPositive: string;
  fillNegative: string;
}

class SpreadBandRenderer implements ICustomSeriesPaneRenderer {
  private _data: PaneRendererCustomData<UTCTimestamp, SpreadBandData> | null = null;
  private _options: SpreadBandOptions | null = null;

  update(
    data: PaneRendererCustomData<UTCTimestamp, SpreadBandData>,
    options: SpreadBandOptions
  ): void {
    this._data = data;
    this._options = options;
  }

  draw(
    target: Parameters<ICustomSeriesPaneRenderer['draw']>[0],
    priceConverter: PriceToCoordinateConverter
  ): void {
    if (!this._data || !this._options || !this._data.visibleRange) return;
    const { bars, visibleRange } = this._data;
    if (bars.length < 2) return;

    const from = Math.max(0, visibleRange.from - 1);
    const to = Math.min(bars.length - 1, visibleRange.to + 1);
    if (to <= from) return;

    const fillPositive = this._options.fillPositive;
    const fillNegative = this._options.fillNegative;

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();

      for (let i = from; i < to; i += 1) {
        const a = bars[i];
        const b = bars[i + 1];
        if (!a || !b) continue;

        const yaHigh = priceConverter(a.originalData.high);
        const yaLow = priceConverter(a.originalData.low);
        const ybHigh = priceConverter(b.originalData.high);
        const ybLow = priceConverter(b.originalData.low);

        if (yaHigh === null || yaLow === null || ybHigh === null || ybLow === null) {
          continue;
        }

        const isPositive =
          a.originalData.high >= a.originalData.low &&
          b.originalData.high >= b.originalData.low;

        ctx.beginPath();
        ctx.moveTo(a.x, yaHigh);
        ctx.lineTo(b.x, ybHigh);
        ctx.lineTo(b.x, ybLow);
        ctx.lineTo(a.x, yaLow);
        ctx.closePath();
        ctx.fillStyle = isPositive ? fillPositive : fillNegative;
        ctx.fill();
      }

      ctx.restore();
    });
  }
}

class SpreadBandSeries
  implements ICustomSeriesPaneView<UTCTimestamp, SpreadBandData, SpreadBandOptions>
{
  private _renderer = new SpreadBandRenderer();

  priceValueBuilder(plotRow: SpreadBandData): CustomSeriesPricePlotValues {
    return [plotRow.low, plotRow.high, (plotRow.high + plotRow.low) / 2];
  }

  isWhitespace(
    data: SpreadBandData | CustomSeriesWhitespaceData<UTCTimestamp>
  ): data is CustomSeriesWhitespaceData<UTCTimestamp> {
    return (
      typeof (data as SpreadBandData).high !== 'number' ||
      typeof (data as SpreadBandData).low !== 'number'
    );
  }

  renderer(): ICustomSeriesPaneRenderer {
    return this._renderer;
  }

  update(
    data: PaneRendererCustomData<UTCTimestamp, SpreadBandData>,
    seriesOptions: SpreadBandOptions
  ): void {
    this._renderer.update(data, seriesOptions);
  }

  defaultOptions(): SpreadBandOptions {
    return {
      ...customSeriesDefaultOptions,
      fillPositive: 'rgba(217, 123, 24, 0.11)',
      fillNegative: 'rgba(240, 86, 63, 0.10)',
    };
  }
}

// ---------------------------------------------------------------------------
// Custom Series 2: Stacked Buy/Sell Volume Histogram (Buy = Green/Amber, Sell = Red)
// ---------------------------------------------------------------------------
interface DualVolumeData extends CustomData<UTCTimestamp> {
  buyVol: number;
  sellVol: number;
  totalVol: number;
  displayBuy: number;
  displaySell: number;
  displayTotal: number;
  isCapped: boolean;
}

interface DualVolumeOptions extends CustomSeriesOptions {
  buyColor: string;
  sellColor: string;
  dividerColor: string;
  capMarkerColor: string;
}

class DualVolumeRenderer implements ICustomSeriesPaneRenderer {
  private _data: PaneRendererCustomData<UTCTimestamp, DualVolumeData> | null = null;
  private _options: DualVolumeOptions | null = null;

  update(
    data: PaneRendererCustomData<UTCTimestamp, DualVolumeData>,
    options: DualVolumeOptions
  ): void {
    this._data = data;
    this._options = options;
  }

  draw(
    target: Parameters<ICustomSeriesPaneRenderer['draw']>[0],
    priceConverter: PriceToCoordinateConverter
  ): void {
    if (!this._data || !this._options || !this._data.visibleRange) return;
    const { bars, visibleRange, barSpacing } = this._data;
    if (bars.length === 0) return;

    const from = Math.max(0, visibleRange.from - 1);
    const to = Math.min(bars.length - 1, visibleRange.to + 1);
    const buyColor = this._options.buyColor;
    const sellColor = this._options.sellColor;
    const dividerColor = this._options.dividerColor;
    const capMarkerColor = this._options.capMarkerColor;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const zeroY = priceConverter(0) ?? mediaSize.height;
      const barWidth = Math.max(2, Math.min(18, barSpacing * 0.74));
      const halfWidth = barWidth / 2;

      ctx.save();
      for (let i = from; i <= to; i += 1) {
        const bar = bars[i];
        if (!bar) continue;
        const { displayBuy, displaySell, displayTotal, isCapped } = bar.originalData;
        if (displayTotal <= 0) continue;

        const topY = priceConverter(displayTotal);
        const buyTopY = priceConverter(displayBuy);
        if (topY === null || buyTopY === null) continue;

        const x = bar.x - halfWidth;

        // Bottom segment: Instant-Buy Volume (highPriceVolume)
        if (displayBuy > 0) {
          const buyHeight = Math.max(2, zeroY - buyTopY);
          ctx.fillStyle = buyColor;
          ctx.fillRect(x, zeroY - buyHeight, barWidth, buyHeight);
        }

        // Top segment: Instant-Sell Volume (lowPriceVolume)
        if (displaySell > 0) {
          const sellBottom = displayBuy > 0 ? buyTopY : zeroY;
          const sellHeight = Math.max(2, sellBottom - topY);
          ctx.fillStyle = sellColor;
          ctx.fillRect(x, topY, barWidth, sellHeight);
        }

        // Crisp 1px separator when both sides exist and bar is tall enough
        if (displayBuy > 0 && displaySell > 0 && zeroY - topY >= 5) {
          ctx.fillStyle = dividerColor;
          ctx.fillRect(x, buyTopY - 0.5, barWidth, 1);
        }

        // Subtle amber cap tick when an extreme spike was clamped to P95 scale
        if (isCapped) {
          ctx.fillStyle = capMarkerColor;
          ctx.fillRect(x, topY, barWidth, 2);
        }
      }
      ctx.restore();
    });
  }
}

class DualVolumeSeries
  implements ICustomSeriesPaneView<UTCTimestamp, DualVolumeData, DualVolumeOptions>
{
  private _renderer = new DualVolumeRenderer();

  priceValueBuilder(plotRow: DualVolumeData): CustomSeriesPricePlotValues {
    return [0, plotRow.displayTotal, plotRow.displayTotal];
  }

  isWhitespace(
    data: DualVolumeData | CustomSeriesWhitespaceData<UTCTimestamp>
  ): data is CustomSeriesWhitespaceData<UTCTimestamp> {
    return typeof (data as DualVolumeData).displayTotal !== 'number';
  }

  renderer(): ICustomSeriesPaneRenderer {
    return this._renderer;
  }

  update(
    data: PaneRendererCustomData<UTCTimestamp, DualVolumeData>,
    seriesOptions: DualVolumeOptions
  ): void {
    this._renderer.update(data, seriesOptions);
  }

  defaultOptions(): DualVolumeOptions {
    return {
      ...customSeriesDefaultOptions,
      buyColor: 'rgba(85, 196, 106, 0.78)',
      sellColor: 'rgba(240, 86, 63, 0.74)',
      dividerColor: '#08080A',
      capMarkerColor: '#F29A2E',
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function formatChartPrice(price: number): string {
  if (!Number.isFinite(price)) return '—';
  const abs = Math.abs(price);
  if (abs >= 1_000_000_000) return `${(price / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(price / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(price / 1_000).toFixed(1)}k`;
  return Math.round(price).toLocaleString('en-US');
}

function formatTooltipTimestamp(unixSec: number, granularity: TimeseriesTimestep): string {
  const date = new Date(unixSec * 1000);
  if (granularity === '24h') {
    return date.toLocaleDateString('en-US', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  const datePart = date.toLocaleDateString('en-US', {
    day: '2-digit',
    month: 'short',
  });
  const timePart = date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${datePart} · ${timePart}`;
}

function computeBreakEvenSellPrice(buyUnitPrice: number, itemId: number): number {
  if (!Number.isFinite(buyUnitPrice) || buyUnitPrice <= 0) return 0;
  const safeBuy = Math.floor(buyUnitPrice);
  const exemptCheck = calculateGeTax({
    side: 'sell',
    unitPrice: safeBuy,
    quantity: 1,
    itemId,
  });
  if (exemptCheck.isExempt) return safeBuy;

  let p = safeBuy >= 245_000_000 ? safeBuy + 5_000_000 : Math.ceil((safeBuy * 100) / 98);
  while (
    p > safeBuy &&
    calculateGeTax({ side: 'sell', unitPrice: p - 1, quantity: 1, itemId }).netTotal >= safeBuy
  ) {
    p -= 1;
  }
  return p;
}

interface HoverTelemetry {
  timestamp: number;
  x: number;
  y: number;
  paneWidth: number;
  high: number | null;
  low: number | null;
  sma: number | null;
  grossSpread: number | null;
  taxPerItem: number | null;
  taxLabel: string | null;
  netMargin: number | null;
  roiPct: number | null;
  buyVol: number;
  sellVol: number;
  totalVol: number;
  buyPressurePct: number | null;
}

interface PeriodStats {
  periodHigh: number | null;
  periodLow: number | null;
  avgMid: number | null;
  p20Price: number | null;
  p80Price: number | null;
  percentileRank: number | null;
  standing: 'DIP BUY' | 'FAIR' | 'EXTENDED' | null;
  latestHigh: number | null;
  latestLow: number | null;
  vsAvgPct: number | null;
  avgNetMargin: number | null;
  latestNetMargin: number | null;
  avgRoiPct: number | null;
  totalBuyVol: number;
  totalSellVol: number;
  totalVol: number;
  buyPressurePct: number | null;
  limitRatio4h: number | null;
}

interface HeatmapCell {
  vol: number;
  buyVol: number;
  sellVol: number;
  marginSum: number;
  marginCount: number;
}

const WEEKDAY_LABELS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
const UTC_BUCKET_LABELS = ['00', '03', '06', '09', '12', '15', '18', '21'] as const;

function calcPercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return Math.round(sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]));
}

interface ChartThemeColors {
  canvas: string;
  surface: string;
  border: string;
  grid: string;
  text: string;
  muted: string;
  dim: string;
  accent: string;
  accentBg: string;
  buyLine: string;
  sellLine: string;
  bandFill: string;
  green: string;
  red: string;
}

function readChartThemeColors(): ChartThemeColors {
  const defaults: ChartThemeColors = {
    canvas: '#08080A',
    surface: '#0D0D10',
    border: '#3D2712',
    grid: '#1F150C',
    text: '#F29A2E',
    muted: '#A67E56',
    dim: '#634930',
    accent: '#D97B18',
    accentBg: '#261708',
    buyLine: '#55C46A',
    sellLine: '#F29A2E',
    bandFill: 'rgba(217, 123, 24, 0.12)',
    green: '#55C46A',
    red: '#F0563F',
  };
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return defaults;
  }
  const cs = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    canvas: pick('--canvas', defaults.canvas),
    surface: pick('--surface', defaults.surface),
    border: pick('--border', defaults.border),
    grid: pick('--border-subtle', defaults.grid),
    text: pick('--text', defaults.text),
    muted: pick('--muted', defaults.muted),
    dim: pick('--dim', defaults.dim),
    accent: pick('--accent', defaults.accent),
    accentBg: pick('--accent-bg', defaults.accentBg),
    buyLine: pick('--buy-line', defaults.buyLine),
    sellLine: pick('--sell-line', defaults.sellLine),
    bandFill: pick('--band-fill', defaults.bandFill),
    green: pick('--green', defaults.green),
    red: pick('--red', defaults.red),
  };
}

export function ItemChart({
  itemId,
  itemName,
  height = 340,
  compact = false,
  buyLimit = null,
  activeBuyPrice = null,
  activeSellPrice = null,
  breakEvenPrice = null,
  liveBuyPrice = null,
  liveSellPrice = null,
}: ItemChartProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const priceContainerRef = useRef<HTMLDivElement | null>(null);
  const volumeContainerRef = useRef<HTMLDivElement | null>(null);
  const priceChartRef = useRef<IChartApi | null>(null);
  const volumeChartRef = useRef<IChartApi | null>(null);

  const [timeframeId, setTimeframeId] = useState<TimeframeId>('24h');
  const [points, setPoints] = useState<TimeseriesPoint[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState<number>(0);
  const pinnedRef = useRef<boolean>(true);
  const preservedRangeRef = useRef<VisibleLogicalRange | null>(null);
  const pinToLatestRef = useRef<(() => void) | null>(null);
  const [pinned, setPinned] = useState<boolean>(true);

  const [showBand, setShowBand] = useState<boolean>(true);
  const [showSma, setShowSma] = useState<boolean>(true);
  const [showVolume, setShowVolume] = useState<boolean>(true);
  const [showOffers, setShowOffers] = useState<boolean>(true);
  const [showPercentiles, setShowPercentiles] = useState<boolean>(true);
  const [showMarginHistory, setShowMarginHistory] = useState<boolean>(!compact);
  const [showHeatmap, setShowHeatmap] = useState<boolean>(false);
  const [hover, setHover] = useState<HoverTelemetry | null>(null);
  const [themeVersion, setThemeVersion] = useState<number>(0);

  useEffect(() => {
    const onThemeChange = () => setThemeVersion((v) => v + 1);
    window.addEventListener('osrs-theme-change', onThemeChange);
    return () => window.removeEventListener('osrs-theme-change', onThemeChange);
  }, []);

  const activeTimeframe = useMemo(
    () => TIMEFRAMES.find((tf) => tf.id === timeframeId) ?? TIMEFRAMES[1],
    [timeframeId]
  );

  // Fetch timeseries whenever itemId or timeframe changes. On live refreshes
  // (refreshTick) the existing candles stay on screen while new ones load.
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setHover(null);
    // A timeframe or item change is a fresh view: pin to latest and drop any
    // preserved zoom from the previous series.
    pinnedRef.current = true;
    preservedRangeRef.current = null;
    setPinned(true);

    const url = `/api/market/${itemId}/timeseries?timestep=${activeTimeframe.granularity}&window=${activeTimeframe.windowParam}`;
    fetch(url, { signal: controller.signal, cache: 'no-store' })
      .then(async (res) => {
        const rawText = await res.text();
        let json: { points?: TimeseriesPoint[]; history?: TimeseriesPoint[]; error?: string } | null =
          null;
        if (rawText) {
          try {
            json = JSON.parse(rawText) as {
              points?: TimeseriesPoint[];
              history?: TimeseriesPoint[];
              error?: string;
            };
          } catch {
            json = null;
          }
        }
        if (!res.ok) {
          throw new Error(json?.error ?? `HTTP ${res.status}`);
        }
        if (!json) {
          throw new Error(`Invalid server response (HTTP ${res.status})`);
        }
        const history = Array.isArray(json.history) ? json.history : [];
        return history.length > 0 ? history : json.points ?? [];
      })
      .then((data) => {
        setPoints(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to load chart');
        setLoading(false);
      });

    return () => controller.abort();
  }, [itemId, activeTimeframe, refreshTick]);

  // Live refresh: append the newest candle without resetting the zoomed range.
  useEffect(() => {
    const ms = refreshDueSeconds(activeTimeframe.granularity) * 1000;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setRefreshTick((v) => v + 1);
    }, ms);
    return () => clearInterval(timer);
  }, [activeTimeframe.granularity]);

  // Deduplicate, sort, and precompute SMA & lookup map
  const prepared = useMemo(() => {
    const sorted = Array.from(
      new Map(points.map((pt) => [pt.timestamp, pt])).values()
    ).sort((a, b) => a.timestamp - b.timestamp);

    const pointByTime = new Map<number, TimeseriesPoint>();
    const smaByTime = new Map<number, number>();
    const smaData: Array<{ time: UTCTimestamp; value: number }> = [];
    const midWindow: number[] = [];
    const allMids: number[] = [];
    const marginHistory: Array<{ timestamp: number; netMargin: number }> = [];
    const heatmapGrid: HeatmapCell[][] = Array.from({ length: 7 }, () =>
      Array.from({ length: 8 }, () => ({
        vol: 0,
        buyVol: 0,
        sellVol: 0,
        marginSum: 0,
        marginCount: 0,
      }))
    );

    let periodHigh: number | null = null;
    let periodLow: number | null = null;
    let midSum = 0;
    let midCount = 0;
    let latestMid: number | null = null;
    let latestHigh: number | null = null;
    let latestLow: number | null = null;
    let marginSum = 0;
    let roiSum = 0;
    let marginCount = 0;
    let latestNetMargin: number | null = null;
    let totalBuyVol = 0;
    let totalSellVol = 0;

    for (const pt of sorted) {
      pointByTime.set(pt.timestamp, pt);

      const hi = pt.avgHighPrice !== null && pt.avgHighPrice > 0 ? pt.avgHighPrice : null;
      const lo = pt.avgLowPrice !== null && pt.avgLowPrice > 0 ? pt.avgLowPrice : null;

      if (hi !== null) {
        periodHigh = periodHigh === null ? hi : Math.max(periodHigh, hi);
        periodLow = periodLow === null ? hi : Math.min(periodLow, hi);
        latestHigh = hi;
      }
      if (lo !== null) {
        periodHigh = periodHigh === null ? lo : Math.max(periodHigh, lo);
        periodLow = periodLow === null ? lo : Math.min(periodLow, lo);
        latestLow = lo;
      }

      const mid = hi !== null && lo !== null ? (hi + lo) / 2 : hi ?? lo;
      if (mid !== null) {
        allMids.push(mid);
        midSum += mid;
        midCount += 1;
        latestMid = mid;
        midWindow.push(mid);
        if (midWindow.length > activeTimeframe.smaPeriod) {
          midWindow.shift();
        }
        const smaVal =
          midWindow.reduce((acc, v) => acc + v, 0) / midWindow.length;
        smaByTime.set(pt.timestamp, smaVal);
        smaData.push({ time: pt.timestamp as UTCTimestamp, value: smaVal });
      }

      let candleNetMargin: number | null = null;
      if (hi !== null && lo !== null) {
        const taxRes = calculateGeTax({
          side: 'sell',
          unitPrice: hi,
          quantity: 1,
          itemId,
        });
        const net = hi - taxRes.taxPerItem - lo;
        candleNetMargin = net;
        marginHistory.push({ timestamp: pt.timestamp, netMargin: net });
        marginSum += net;
        roiSum += (net / lo) * 100;
        marginCount += 1;
        latestNetMargin = net;
      }

      const bv = Math.max(0, pt.highPriceVolume || 0);
      const sv = Math.max(0, pt.lowPriceVolume || 0);
      totalBuyVol += bv;
      totalSellVol += sv;

      const d = new Date(pt.timestamp * 1000);
      const dayIdx = (d.getUTCDay() + 6) % 7;
      const hourBucket = Math.floor(d.getUTCHours() / 3);
      const cell = heatmapGrid[dayIdx][hourBucket];
      cell.vol += bv + sv;
      cell.buyVol += bv;
      cell.sellVol += sv;
      if (candleNetMargin !== null) {
        cell.marginSum += candleNetMargin;
        cell.marginCount += 1;
      }
    }

    const totalVol = totalBuyVol + totalSellVol;
    const avgMid = midCount > 0 ? midSum / midCount : null;
    const refCurrentMid =
      liveSellPrice && liveBuyPrice
        ? (liveSellPrice + liveBuyPrice) / 2
        : latestMid;
    const vsAvgPct =
      refCurrentMid !== null && avgMid !== null && avgMid > 0
        ? ((refCurrentMid - avgMid) / avgMid) * 100
        : null;

    let p20Price: number | null = null;
    let p80Price: number | null = null;
    let percentileRank: number | null = null;
    let standing: PeriodStats['standing'] = null;

    if (allMids.length >= 4 && refCurrentMid !== null) {
      const sortedMids = [...allMids].sort((a, b) => a - b);
      p20Price = calcPercentile(sortedMids, 0.2);
      p80Price = calcPercentile(sortedMids, 0.8);
      let belowOrEqual = 0;
      for (const m of sortedMids) {
        if (m <= refCurrentMid) belowOrEqual += 1;
      }
      percentileRank = Math.max(0, Math.min(100, Math.round((belowOrEqual / sortedMids.length) * 100)));
      standing = percentileRank <= 25 ? 'DIP BUY' : percentileRank >= 75 ? 'EXTENDED' : 'FAIR';
    }

    let maxHeatmapVol = 0;
    for (const row of heatmapGrid) {
      for (const cell of row) {
        if (cell.vol > maxHeatmapVol) maxHeatmapVol = cell.vol;
      }
    }

    const spanHours =
      sorted.length >= 2
        ? Math.max(1 / 12, (sorted[sorted.length - 1].timestamp - sorted[0].timestamp) / 3600)
        : 0;
    const limitRatio4h =
      buyLimit && buyLimit > 0 && spanHours > 0 && totalVol > 0
        ? (totalVol / spanHours) * 4 / buyLimit
        : null;

    const stats: PeriodStats = {
      periodHigh,
      periodLow,
      avgMid: avgMid !== null ? Math.round(avgMid) : null,
      p20Price,
      p80Price,
      percentileRank,
      standing,
      latestHigh: latestHigh ?? liveSellPrice,
      latestLow: latestLow ?? liveBuyPrice,
      vsAvgPct,
      avgNetMargin: marginCount > 0 ? Math.round(marginSum / marginCount) : null,
      latestNetMargin,
      avgRoiPct: marginCount > 0 ? roiSum / marginCount : null,
      totalBuyVol,
      totalSellVol,
      totalVol,
      buyPressurePct: totalVol > 0 ? (totalBuyVol / totalVol) * 100 : null,
      limitRatio4h,
    };

    // Build interpolated high/low series for the Spread Band so the fill matches lines smoothly
    const bandData: Array<SpreadBandData | CustomSeriesWhitespaceData<UTCTimestamp>> = [];
    let lastValidHigh: number | null = null;
    let lastValidLow: number | null = null;

    for (const pt of sorted) {
      const hi = pt.avgHighPrice !== null && pt.avgHighPrice > 0 ? pt.avgHighPrice : null;
      const lo = pt.avgLowPrice !== null && pt.avgLowPrice > 0 ? pt.avgLowPrice : null;
      if (hi !== null) lastValidHigh = hi;
      if (lo !== null) lastValidLow = lo;

      const resolvedHigh = hi ?? lastValidHigh;
      const resolvedLow = lo ?? lastValidLow;

      if (resolvedHigh !== null && resolvedLow !== null) {
        bandData.push({
          time: pt.timestamp as UTCTimestamp,
          high: resolvedHigh,
          low: resolvedLow,
        });
      } else {
        bandData.push({ time: pt.timestamp as UTCTimestamp });
      }
    }

    return {
      sorted,
      pointByTime,
      smaByTime,
      smaData,
      bandData,
      stats,
      marginHistory,
      heatmapGrid,
      maxHeatmapVol,
    };
  }, [points, activeTimeframe.smaPeriod, itemId, buyLimit, liveBuyPrice, liveSellPrice]);

  // Effective break-even marker price (from explicit prop or computed from buy price)
  const resolvedBreakEven = useMemo(() => {
    if (breakEvenPrice && breakEvenPrice > 0) return breakEvenPrice;
    const refBuy = activeBuyPrice && activeBuyPrice > 0 ? activeBuyPrice : liveBuyPrice;
    if (refBuy && refBuy > 0) {
      return computeBreakEvenSellPrice(refBuy, itemId);
    }
    return null;
  }, [breakEvenPrice, activeBuyPrice, liveBuyPrice, itemId]);

  const hasOfferMarkers = Boolean(
    (activeBuyPrice && activeBuyPrice > 0) ||
      (activeSellPrice && activeSellPrice > 0) ||
      (resolvedBreakEven && resolvedBreakEven > 0)
  );

  // Split height cleanly between Price pane and Volume pane
  const volumeHeight = showVolume ? (compact ? 82 : 104) : 0;
  const priceHeight = Math.max(180, height - volumeHeight);

  // Mount & synchronize the dual-pane lightweight-charts instances
  useEffect(() => {
    const priceEl = priceContainerRef.current;
    const volumeEl = volumeContainerRef.current;
    if (!priceEl || loading || error || prepared.sorted.length === 0) {
      return;
    }
    const lastBarIndex = prepared.sorted.length - 1;

    const theme = readChartThemeColors();

    const commonLayout = {
      background: { type: ColorType.Solid, color: theme.canvas },
      textColor: theme.muted,
      fontSize: 10,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      attributionLogo: false,
    };

    const commonGrid = {
      vertLines: { color: theme.grid },
      horzLines: { color: theme.grid },
    };

    const commonCrosshair = {
      mode: CrosshairMode.Normal,
      vertLine: {
        color: theme.dim,
        width: 1 as const,
        style: LineStyle.Dashed,
        labelBackgroundColor: theme.accentBg,
      },
      horzLine: {
        color: theme.dim,
        width: 1 as const,
        style: LineStyle.Dashed,
        labelBackgroundColor: theme.accentBg,
      },
    };

    // On tablets a vertical swipe over the chart should scroll the page, not pan
    // the price scale. Horizontal drags and pinch still control the chart.
    const commonInteraction = {
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: true,
        axisDoubleClickReset: true,
      },
      kineticScroll: { touch: true, mouse: false },
    };

    const priceChart = createChart(priceEl, {
      width: priceEl.clientWidth,
      height: priceHeight,
      ...commonInteraction,
      layout: commonLayout,
      grid: commonGrid,
      crosshair: commonCrosshair,
      rightPriceScale: {
        borderColor: theme.border,
        minimumWidth: 68,
        scaleMargins: {
          top: 0.12,
          bottom: 0.12,
        },
      },
      timeScale: {
        borderColor: theme.border,
        visible: !showVolume,
        timeVisible: activeTimeframe.showTimeOnAxis,
        secondsVisible: false,
        fixLeftEdge: true,
        fixRightEdge: true,
      },
      localization: {
        priceFormatter: formatChartPrice,
      },
    });
    priceChartRef.current = priceChart;

    // 1. Always mount a timeline anchor via SpreadBandSeries (transparent if band disabled)
    // so both panes maintain exact 1:1 logical index mapping across all timestamps.
    const bandSeries = priceChart.addCustomSeries(new SpreadBandSeries(), {
      fillPositive: showBand ? theme.bandFill : 'rgba(0, 0, 0, 0)',
      fillNegative: showBand ? 'rgba(240, 86, 63, 0.10)' : 'rgba(0, 0, 0, 0)',
      priceLineVisible: false,
      lastValueVisible: false,
    });
    bandSeries.setData(prepared.bandData);

    // 2. Instant-Buy (High) Line
    const highSeries = priceChart.addLineSeries({
      color: theme.sellLine,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 3.5,
      crosshairMarkerBorderColor: theme.canvas,
      crosshairMarkerBackgroundColor: theme.sellLine,
    });

    // 3. Instant-Sell (Low) Line
    const lowSeries = priceChart.addLineSeries({
      color: theme.buyLine,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 3.5,
      crosshairMarkerBorderColor: theme.canvas,
      crosshairMarkerBackgroundColor: theme.buyLine,
    });

    const highData: Array<{ time: UTCTimestamp; value: number }> = [];
    const lowData: Array<{ time: UTCTimestamp; value: number }> = [];

    for (const pt of prepared.sorted) {
      const time = pt.timestamp as UTCTimestamp;
      if (pt.avgHighPrice !== null && pt.avgHighPrice > 0) {
        highData.push({ time, value: pt.avgHighPrice });
      }
      if (pt.avgLowPrice !== null && pt.avgLowPrice > 0) {
        lowData.push({ time, value: pt.avgLowPrice });
      }
    }

    highSeries.setData(highData);
    lowSeries.setData(lowData);

    // 4. Optional Midline Moving Average (SMA)
    if (showSma && prepared.smaData.length > 0) {
      const smaSeries = priceChart.addLineSeries({
        color: theme.muted,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      smaSeries.setData(prepared.smaData);
    }

    // 5. Optional Active Offer & Tax Break-Even Reference Lines (axisLabelVisible: false to prevent right-axis label collisions)
    if (showOffers) {
      const anchorSeries = highData.length > 0 ? highSeries : lowSeries;
      if (activeSellPrice && activeSellPrice > 0) {
        anchorSeries.createPriceLine({
          price: activeSellPrice,
          color: theme.accent,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: `SELL ${formatChartPrice(activeSellPrice)}`,
        });
      }
      if (activeBuyPrice && activeBuyPrice > 0) {
        anchorSeries.createPriceLine({
          price: activeBuyPrice,
          color: theme.green,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: `BUY ${formatChartPrice(activeBuyPrice)}`,
        });
      }
      if (resolvedBreakEven && resolvedBreakEven > 0) {
        anchorSeries.createPriceLine({
          price: resolvedBreakEven,
          color: theme.red,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: `B/E ${formatChartPrice(resolvedBreakEven)}`,
        });
      }
    }

    // 5b. Optional PocketGE-style P20–P80 Typical Range Reference Lines
    if (
      showPercentiles &&
      prepared.stats.p20Price !== null &&
      prepared.stats.p80Price !== null &&
      prepared.stats.p80Price > prepared.stats.p20Price
    ) {
      const anchorSeries = highData.length > 0 ? highSeries : lowSeries;
      anchorSeries.createPriceLine({
        price: prepared.stats.p80Price,
        color: theme.dim,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: false,
        title: 'P80',
      });
      anchorSeries.createPriceLine({
        price: prepared.stats.p20Price,
        color: theme.dim,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: false,
        title: 'P20',
      });
    }

    const applyPinnedView = () => {
      const ts = priceChart.timeScale();
      const width = priceEl.clientWidth || 640;
      const barSpacing = ts.options().barSpacing || 6;
      ts.setVisibleLogicalRange(
        pinnedLogicalRange(lastBarIndex, pinnedVisibleBars({ containerWidth: width, barSpacing }))
      );
    };

    // Preserve the user's zoom/pan across live rebuilds. When they are scrolled
    // back through history we restore the same relative window instead of
    // snapping them to "now" every refresh.
    const restoredRange = pinnedRef.current ? null : preservedRangeRef.current;
    if (restoredRange) {
      const span = Math.max(1, restoredRange.to - restoredRange.from);
      const from = Math.max(0, lastBarIndex + 1 - span);
      priceChart.timeScale().setVisibleLogicalRange({ from, to: from + span });
    } else {
      applyPinnedView();
    }

    // 6. Optional Bottom Synced Buy/Sell Volume Pane
    let volumeChart: IChartApi | null = null;
    let dualVolumeSeries: ISeriesApi<
      'Custom',
      Time,
      DualVolumeData | CustomSeriesWhitespaceData<Time>,
      DualVolumeOptions
    > | null = null;

    if (showVolume && volumeEl) {
      volumeChart = createChart(volumeEl, {
        width: volumeEl.clientWidth,
        height: volumeHeight,
        ...commonInteraction,
        layout: commonLayout,
        grid: commonGrid,
        crosshair: commonCrosshair,
        rightPriceScale: {
          borderColor: theme.border,
          minimumWidth: 68,
          scaleMargins: {
            top: 0.14,
            bottom: 0,
          },
        },
        timeScale: {
          borderColor: theme.border,
          visible: true,
          timeVisible: activeTimeframe.showTimeOnAxis,
          secondsVisible: false,
          fixLeftEdge: true,
          fixRightEdge: true,
        },
        localization: {
          priceFormatter: (val: number) => (val <= 0 ? '0' : formatCompactNumber(val)),
        },
      });
      volumeChartRef.current = volumeChart;

      dualVolumeSeries = volumeChart.addCustomSeries(new DualVolumeSeries(), {
        buyColor: theme.green,
        sellColor: theme.red,
        dividerColor: theme.canvas,
        capMarkerColor: theme.accent,
        priceLineVisible: false,
        lastValueVisible: false,
      }) as unknown as ISeriesApi<
        'Custom',
        Time,
        DualVolumeData | CustomSeriesWhitespaceData<Time>,
        DualVolumeOptions
      >;

      // Outlier-resistant P95 visual cap so a single 10k spike never squashes normal bars to 1px specks
      const nonZeroVols = prepared.sorted
        .map((pt) => Math.max(0, pt.highPriceVolume || 0) + Math.max(0, pt.lowPriceVolume || 0))
        .filter((v) => v > 0)
        .sort((a, b) => a - b);
      const p95Vol =
        nonZeroVols.length >= 6
          ? Math.max(1, Math.round(calcPercentile(nonZeroVols, 0.95) * 1.25))
          : Number.MAX_SAFE_INTEGER;

      const volData: DualVolumeData[] = prepared.sorted.map((pt) => {
        const buyVol = Math.max(0, pt.highPriceVolume || 0);
        const sellVol = Math.max(0, pt.lowPriceVolume || 0);
        const totalVol = buyVol + sellVol;
        const isCapped = totalVol > p95Vol;
        const displayTotal = isCapped ? p95Vol : totalVol;
        const scale = isCapped && totalVol > 0 ? p95Vol / totalVol : 1;
        return {
          time: pt.timestamp as UTCTimestamp,
          buyVol,
          sellVol,
          totalVol,
          displayBuy: Math.round(buyVol * scale),
          displaySell: Math.round(sellVol * scale),
          displayTotal,
          isCapped,
        };
      });

      dualVolumeSeries.setData(volData);
    }

    // 2-Way TimeScale Range Sync + forward-overflow lock.
    // Right edge is native-locked (fixRightEdge); any residual overscroll from
    // kinetic/touch panning is clamped back so the newest candle stays visible.
    let syncingRange = false;
    const enforceRange = (source: IChartApi, target: IChartApi | null) => {
      const onChange = (range: VisibleLogicalRange | null) => {
        if (syncingRange || !range) return;
        syncingRange = true;
        try {
          const clamped = clampToLatest({ range, lastBarIndex });
          if (clamped) {
            source.timeScale().setVisibleLogicalRange(clamped);
          }
          const nextRange = clamped ?? range;
          target?.timeScale().setVisibleLogicalRange(nextRange);
          const nextPinned = isPinnedToLatest({ range: nextRange, lastBarIndex });
          if (nextPinned) {
            preservedRangeRef.current = null;
          } else {
            preservedRangeRef.current = nextRange;
          }
          if (nextPinned !== pinnedRef.current) {
            pinnedRef.current = nextPinned;
            setPinned(nextPinned);
          }
        } finally {
          syncingRange = false;
        }
      };
      source.timeScale().subscribeVisibleLogicalRangeChange(onChange);
    };

    enforceRange(priceChart, volumeChart);
    if (volumeChart) enforceRange(volumeChart, priceChart);

    pinToLatestRef.current = () => {
      pinnedRef.current = true;
      preservedRangeRef.current = null;
      setPinned(true);
      applyPinnedView();
    };

    // Build hover HUD payload for any hovered timestamp
    const buildHoverState = (
      ts: number,
      x: number,
      y: number,
      paneWidth: number
    ): HoverTelemetry | null => {
      const pt = prepared.pointByTime.get(ts);
      if (!pt) return null;

      const hi = pt.avgHighPrice !== null && pt.avgHighPrice > 0 ? pt.avgHighPrice : null;
      const lo = pt.avgLowPrice !== null && pt.avgLowPrice > 0 ? pt.avgLowPrice : null;
      const sma = prepared.smaByTime.get(ts) ?? null;

      let grossSpread: number | null = null;
      let taxPerItem: number | null = null;
      let taxLabel: string | null = null;
      let netMargin: number | null = null;
      let roiPct: number | null = null;

      if (hi !== null && lo !== null) {
        const taxRes = calculateGeTax({
          side: 'sell',
          unitPrice: hi,
          quantity: 1,
          itemId,
        });
        grossSpread = hi - lo;
        taxPerItem = taxRes.taxPerItem;
        taxLabel = taxRes.isExempt
          ? 'EXEMPT'
          : taxRes.taxPerItem >= 5_000_000
          ? '5M CAP'
          : '2%';
        netMargin = hi - taxRes.taxPerItem - lo;
        roiPct = lo > 0 ? (netMargin / lo) * 100 : null;
      }

      const buyVol = Math.max(0, pt.highPriceVolume || 0);
      const sellVol = Math.max(0, pt.lowPriceVolume || 0);
      const totalVol = buyVol + sellVol;
      const buyPressurePct = totalVol > 0 ? (buyVol / totalVol) * 100 : null;

      return {
        timestamp: ts,
        x,
        y,
        paneWidth,
        high: hi,
        low: lo,
        sma,
        grossSpread,
        taxPerItem,
        taxLabel,
        netMargin,
        roiPct,
        buyVol,
        sellVol,
        totalVol,
        buyPressurePct,
      };
    };

    // 2-Way Crosshair Sync + Floating HUD Update
    let syncingCrosshair = false;

    priceChart.subscribeCrosshairMove((param) => {
      if (syncingCrosshair) return;
      syncingCrosshair = true;
      try {
        if (!param.time || !param.point || param.point.x < 0 || param.point.y < 0) {
          setHover(null);
          volumeChart?.clearCrosshairPosition();
          return;
        }
        const ts = Number(param.time);
        const pt = prepared.pointByTime.get(ts);
        if (volumeChart && dualVolumeSeries && pt) {
          const totalVol = Math.max(0, pt.highPriceVolume || 0) + Math.max(0, pt.lowPriceVolume || 0);
          volumeChart.setCrosshairPosition(totalVol, param.time, dualVolumeSeries);
        }
        setHover(
          buildHoverState(ts, param.point.x, param.point.y, priceEl.clientWidth)
        );
      } finally {
        syncingCrosshair = false;
      }
    });

    if (volumeChart) {
      volumeChart.subscribeCrosshairMove((param) => {
        if (syncingCrosshair) return;
        syncingCrosshair = true;
        try {
          if (!param.time || !param.point || param.point.x < 0 || param.point.y < 0) {
            setHover(null);
            priceChart.clearCrosshairPosition();
            return;
          }
          const ts = Number(param.time);
          const pt = prepared.pointByTime.get(ts);
          if (pt) {
            const refPrice = pt.avgHighPrice ?? pt.avgLowPrice;
            if (refPrice !== null && refPrice > 0) {
              priceChart.setCrosshairPosition(
                refPrice,
                param.time,
                pt.avgHighPrice ? highSeries : lowSeries
              );
            }
          }
          setHover(
            buildHoverState(
              ts,
              param.point.x,
              Math.max(12, priceHeight - 40),
              priceEl.clientWidth
            )
          );
        } finally {
          syncingCrosshair = false;
        }
      });
    }

    // ResizeObserver for responsive container updates
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextWidth = Math.floor(entry.contentRect.width);
      if (nextWidth <= 0) return;
      priceChartRef.current?.applyOptions({ width: nextWidth });
      volumeChartRef.current?.applyOptions({ width: nextWidth });
    });
    observer.observe(priceEl);

    return () => {
      observer.disconnect();
      pinToLatestRef.current = null;
      priceChart.remove();
      priceChartRef.current = null;
      if (volumeChart) {
        volumeChart.remove();
        volumeChartRef.current = null;
      }
    };
  }, [
    prepared,
    loading,
    error,
    priceHeight,
    volumeHeight,
    showBand,
    showSma,
    showVolume,
    showOffers,
    showPercentiles,
    activeBuyPrice,
    activeSellPrice,
    resolvedBreakEven,
    activeTimeframe.showTimeOnAxis,
    itemId,
    themeVersion,
  ]);

  const { stats } = prepared;
  const buyPct = stats.buyPressurePct ?? 50;
  const sellPct = stats.buyPressurePct !== null ? 100 - stats.buyPressurePct : 50;

  // Floating HUD positioning (auto-flip left/right so it never clips)
  const tooltipStyle = useMemo(() => {
    if (!hover) return undefined;
    const tooltipWidth = 228;
    const preferRight = hover.x + 18 + tooltipWidth < hover.paneWidth - 68;
    const left = preferRight
      ? Math.max(8, hover.x + 14)
      : Math.max(8, hover.x - tooltipWidth - 14);
    const top = Math.max(8, Math.min(hover.y - 12, Math.max(8, priceHeight - 160)));
    return { left, top, width: tooltipWidth };
  }, [hover, priceHeight]);

  return (
    <div className="min-w-0 w-full rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--canvas)]">
      {/* Top Toolbar: Legend, Overlay Toggles, Timeframe Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5">
        {/* Series Legend */}
        <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-[10px] font-bold tracking-wide text-[var(--muted)]">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-[1px] bg-[var(--sell-line)]" />
            <span className="text-[var(--accent)]">INSTA-BUY</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-[1px] bg-[var(--green)]" />
            <span className="text-[var(--green)]">INSTA-SELL</span>
          </span>
          {showSma && (
            <span className="hidden items-center gap-1 sm:inline-flex">
              <span className="h-0.5 w-3 border-t border-dashed border-[var(--muted)]" />
              <span>SMA({activeTimeframe.smaPeriod})</span>
            </span>
          )}
          {pinned ? (
            <span className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] px-1.5 py-0.5 text-[9px] font-bold text-[var(--green)]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--green)]" />
              LIVE
            </span>
          ) : (
            <button
              type="button"
              onClick={() => pinToLatestRef.current?.()}
              title="Jump to the newest candle and follow live prices"
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-1.5 py-0.5 text-[9px] font-bold text-[var(--accent-fg)] transition hover:opacity-90"
            >
              <ChevronRight className="h-3 w-3" />
              LATEST
            </button>
          )}
        </div>

        {/* Right Controls: Overlay Toggles + Timeframe Tabs */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
          {/* Overlay Toggles */}
          <div className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-0.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5">
            {(
              [
                {
                  key: 'band',
                  label: 'BAND',
                  active: showBand,
                  onClick: () => setShowBand((v) => !v),
                  tip: 'Shaded spread corridor between Instant-Buy (High) and Instant-Sell (Low) prices.',
                },
                {
                  key: 'sma',
                  label: 'SMA',
                  active: showSma,
                  onClick: () => setShowSma((v) => !v),
                  tip: `Simple Moving Average (${activeTimeframe.smaPeriod} candles) of the mid price to spot trend direction.`,
                },
                {
                  key: 'vol',
                  label: 'VOL',
                  active: showVolume,
                  onClick: () => setShowVolume((v) => !v),
                  tip: 'Bottom synced volume histogram (green = instant-buy vol, red = instant-sell vol, P95-scaled).',
                },
                ...(hasOfferMarkers
                  ? [
                      {
                        key: 'offers',
                        label: 'B/E',
                        active: showOffers,
                        onClick: () => setShowOffers((v) => !v),
                        tip: 'Dashed reference lines for your Order Ticket Buy/Sell prices and exact 2% GE tax break-even.',
                      },
                    ]
                  : []),
                {
                  key: 'pct',
                  label: 'P20-80',
                  active: showPercentiles,
                  onClick: () => setShowPercentiles((v) => !v),
                  tip: 'Dotted 20th & 80th percentile range lines — below P20 is dip-buy territory, above P80 is extended.',
                },
                {
                  key: 'margin',
                  label: 'MARGIN',
                  active: showMarginHistory,
                  onClick: () => setShowMarginHistory((v) => !v),
                  tip: 'Historical post-tax net margin sparkline below the chart to spot stable spreads vs bait spikes.',
                },
                {
                  key: 'heatmap',
                  label: 'HEATMAP',
                  active: showHeatmap,
                  onClick: () => setShowHeatmap((v) => !v),
                  tip: 'UTC hour × weekday liquidity & buy/sell pressure matrix to find the most active flipping hours.',
                },
              ] as const
            ).map((btn) => (
              <div key={btn.key} className="group relative">
                <button
                  type="button"
                  onClick={btn.onClick}
                  className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 text-[10px] font-bold transition ${
                    btn.active
                      ? 'border-[var(--border)] bg-[var(--accent-bg)] text-[var(--text)]'
                      : 'border-transparent text-[var(--dim)] hover:text-[var(--muted)]'
                  }`}
                  title={btn.tip}
                >
                  {btn.label}
                </button>
                <div className="pointer-events-none invisible absolute top-full right-0 z-30 mt-1 w-48 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[10px] font-normal text-[var(--muted)] opacity-0 shadow-xl transition-opacity duration-100 group-hover:visible group-hover:opacity-100">
                  {btn.tip}
                </div>
              </div>
            ))}
          </div>

          {/* Timeframe Selector (Window + Candle Granularity) */}
          <div className="inline-flex min-w-0 max-w-full flex-wrap items-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5">
            {TIMEFRAMES.map((tf) => {
              const isActive = timeframeId === tf.id;
              const tfTip = `Show ${tf.label} price & volume history using ${tf.granularity} OSRS Wiki candles.`;
              return (
                <div key={tf.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => setTimeframeId(tf.id)}
                    className={`inline-flex items-baseline gap-1 rounded-[var(--radius-btn)] border px-1.5 py-0.5 text-[10px] font-bold transition ${
                      isActive
                        ? 'border-[var(--border)] bg-[var(--accent-bg)] text-[var(--text)]'
                        : 'border-transparent text-[var(--muted)] hover:text-[var(--accent)]'
                    }`}
                    title={tfTip}
                  >
                    <span>{tf.label}</span>
                    <span
                      className={`text-[9px] font-normal ${
                        isActive ? 'text-[var(--accent)]' : 'text-[var(--dim)]'
                      }`}
                    >
                      {tf.granularity}
                    </span>
                  </button>
                  <div className="pointer-events-none invisible absolute top-full right-0 z-30 mt-1 w-44 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[10px] font-normal text-[var(--muted)] opacity-0 shadow-xl transition-opacity duration-100 group-hover:visible group-hover:opacity-100">
                    {tfTip}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Period Telemetry Strip */}
      <div
        className={`grid min-w-0 gap-px border-b border-[var(--border)] bg-[var(--border-subtle)] tabular-nums ${
          compact ? 'grid-cols-2 md:grid-cols-3 2xl:grid-cols-5' : 'grid-cols-2 sm:grid-cols-5'
        }`}
      >
        <div
          className="group relative min-w-0 bg-[var(--surface)] px-2 py-1.5"
          title="Highest and lowest traded prices in the selected timeframe window"
        >
          <div className="truncate text-[9px] tracking-wider text-[var(--dim)] uppercase">
            {activeTimeframe.label} HI / LO
          </div>
          <div className="mt-0.5 truncate text-[11px] font-bold text-[var(--text)]">
            {stats.periodHigh !== null ? formatGp(stats.periodHigh) : '—'}
            <span className="mx-1 text-[var(--dim)]">/</span>
            <span className="text-[var(--accent)]">
              {stats.periodLow !== null ? formatGp(stats.periodLow) : '—'}
            </span>
          </div>
          <div className="pointer-events-none invisible absolute top-full left-1 z-30 mt-1 w-48 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[10px] font-normal text-[var(--muted)] opacity-0 shadow-xl transition-opacity duration-100 group-hover:visible group-hover:opacity-100">
            Highest and lowest traded prices during the selected {activeTimeframe.label} window.
          </div>
        </div>

        <div
          className="group relative min-w-0 bg-[var(--surface)] px-2 py-1.5"
          title="Current price vs period average and percentile standing (DIP BUY <= P25, FAIR P26–P74, EXTENDED >= P75)"
        >
          <div className="flex items-center justify-between gap-1 text-[9px] tracking-wider text-[var(--dim)] uppercase">
            <span className="truncate">VS RANGE</span>
            {stats.standing && stats.percentileRank !== null && (
              <span
                className={`shrink-0 rounded-[var(--radius-btn)] border px-1 font-bold ${
                  stats.standing === 'DIP BUY'
                    ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                    : stats.standing === 'EXTENDED'
                    ? 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]'
                    : 'border-[var(--border)] bg-[var(--accent-bg)] text-[var(--text)]'
                }`}
              >
                {stats.standing} P{stats.percentileRank}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5 text-[11px] font-bold">
            <span
              className={
                stats.vsAvgPct === null
                  ? 'text-[var(--muted)]'
                  : stats.vsAvgPct >= 0
                  ? 'text-[var(--green)]'
                  : 'text-[var(--red)]'
              }
            >
              {stats.vsAvgPct !== null ? formatPercent(stats.vsAvgPct) : '—'}
            </span>
            {stats.avgMid !== null && (
              <span className="truncate text-[9px] font-normal text-[var(--dim)]">
                AVG {formatGp(stats.avgMid)}
              </span>
            )}
          </div>
          <div className="pointer-events-none invisible absolute top-full left-1 z-30 mt-1 w-56 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[10px] font-normal text-[var(--muted)] opacity-0 shadow-xl transition-opacity duration-100 group-hover:visible group-hover:opacity-100">
            Compares live price to the {activeTimeframe.label} average. DIP BUY (&le;P25) = cheap end of range; EXTENDED (&ge;P75) = near period highs.
          </div>
        </div>

        <div
          className="group relative min-w-0 bg-[var(--surface)] px-2 py-1.5"
          title="Average post-tax net profit and ROI per flip across this timeframe after 2% GE tax"
        >
          <div className="truncate text-[9px] tracking-wider text-[var(--dim)] uppercase">AVG NET MARGIN</div>
          <div className="mt-0.5 flex items-baseline gap-1 text-[11px] font-bold">
            <span
              className={
                stats.avgNetMargin === null
                  ? 'text-[var(--muted)]'
                  : stats.avgNetMargin >= 0
                  ? 'text-[var(--green)]'
                  : 'text-[var(--red)]'
              }
            >
              {stats.avgNetMargin !== null ? formatSignedGp(stats.avgNetMargin) : '—'}
            </span>
            {stats.avgRoiPct !== null && (
              <span className="truncate text-[9px] font-normal text-[var(--muted)]">
                ({stats.avgRoiPct.toFixed(1)}%)
              </span>
            )}
          </div>
          <div className="pointer-events-none invisible absolute top-full left-1 z-30 mt-1 w-52 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[10px] font-normal text-[var(--muted)] opacity-0 shadow-xl transition-opacity duration-100 group-hover:visible group-hover:opacity-100">
            Average net GP profit and ROI per item after exact 2% GE sell tax (5M cap / exempt rules).
          </div>
        </div>

        <div
          className="group relative min-w-0 bg-[var(--surface)] px-2 py-1.5"
          title="Total traded volume in this window and how many 4-hour GE buy limits trade every 4 hours"
        >
          <div className="truncate text-[9px] tracking-wider text-[var(--dim)] uppercase">
            VOL{stats.limitRatio4h !== null ? ' · 4H LIM' : ''}
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5 text-[11px] font-bold text-[var(--accent)]">
            <span className="truncate">{stats.totalVol > 0 ? formatCompactNumber(stats.totalVol) : '—'}</span>
            {stats.limitRatio4h !== null && (
              <span className="shrink-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1 text-[9px] text-[var(--text)]">
                {stats.limitRatio4h >= 10
                  ? `${Math.round(stats.limitRatio4h)}×`
                  : `${stats.limitRatio4h.toFixed(1)}×`}
              </span>
            )}
          </div>
          <div className="pointer-events-none invisible absolute top-full right-1 z-30 mt-1 w-52 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[10px] font-normal text-[var(--muted)] opacity-0 shadow-xl transition-opacity duration-100 group-hover:visible group-hover:opacity-100">
            Total items traded in this window. The &times; badge shows how many 4h GE buy limits clear per 4 hours (higher = faster fills).
          </div>
        </div>

        <div
          className="group relative col-span-2 min-w-0 bg-[var(--surface)] px-2 py-1.5 md:col-span-2 2xl:col-span-1"
          title="Instant-buy volume % (green) vs instant-sell volume % (red) across this timeframe"
        >
          <div className="flex items-center justify-between gap-1 text-[9px] tracking-wider uppercase">
            <span className="shrink-0 text-[var(--green)]">
              B {stats.buyPressurePct !== null ? `${Math.round(buyPct)}%` : '—'}
            </span>
            <span className="truncate text-[var(--dim)]">PRESSURE</span>
            <span className="shrink-0 text-[var(--red)]">
              S {stats.buyPressurePct !== null ? `${Math.round(sellPct)}%` : '—'}
            </span>
          </div>
          <div className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-[1px] bg-[var(--border-subtle)]">
            <div
              className="h-full bg-[var(--green)] transition-all"
              style={{ width: `${stats.buyPressurePct !== null ? buyPct : 50}%` }}
            />
            <div
              className="h-full bg-[var(--red)] transition-all"
              style={{ width: `${stats.buyPressurePct !== null ? sellPct : 50}%` }}
            />
          </div>
          <div className="pointer-events-none invisible absolute top-full right-1 z-30 mt-1 w-52 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[10px] font-normal text-[var(--muted)] opacity-0 shadow-xl transition-opacity duration-100 group-hover:visible group-hover:opacity-100">
            Ratio of instant-buy volume (green) vs instant-sell volume (red). High B% = buyers lifting offers; high S% = sellers dumping.
          </div>
        </div>
      </div>

      {/* Chart Canvas Area */}
      {loading ? (
        <div
          style={{ height }}
          className="flex items-center justify-center bg-[var(--canvas)] text-xs text-[var(--muted)]"
        >
          LOADING {itemName.toUpperCase()} ({activeTimeframe.label} ·{' '}
          {activeTimeframe.granularity.toUpperCase()}) TELEMETRY...
        </div>
      ) : error ? (
        <div
          style={{ height }}
          className="flex items-center justify-center bg-[var(--red-bg)] px-4 text-center text-xs text-[var(--red)]"
        >
          CHART ERROR: {error}
        </div>
      ) : prepared.sorted.length === 0 ? (
        <div
          style={{ height }}
          className="flex items-center justify-center bg-[var(--canvas)] text-xs text-[var(--dim)]"
        >
          NO HISTORICAL PRICE POINTS AVAILABLE
        </div>
      ) : (
        <div ref={wrapperRef} className="relative select-none">
          {/* Top Price Pane */}
          <div ref={priceContainerRef} style={{ height: priceHeight }} className="w-full" />

          {/* Bottom Synced Volume Pane */}
          {showVolume && (
            <div className="relative border-t border-[var(--border)]">
              <div className="pointer-events-none absolute top-1 left-2 z-10 flex items-center gap-2 text-[9px] font-bold tracking-wider uppercase">
                <span className="text-[var(--dim)]">VOL</span>
                <span className="inline-flex items-center gap-1 text-[var(--green)]">
                  <span className="h-1.5 w-1.5 rounded-[1px] bg-[var(--green)]" />
                  BUY
                </span>
                <span className="inline-flex items-center gap-1 text-[var(--red)]">
                  <span className="h-1.5 w-1.5 rounded-[1px] bg-[var(--red)]" />
                  SELL
                </span>
              </div>
              <div ref={volumeContainerRef} style={{ height: volumeHeight }} className="w-full" />
            </div>
          )}

          {/* FlipSmart-Style Floating Hover HUD Tooltip */}
          {hover && tooltipStyle && (
            <div
              style={tooltipStyle}
              className="pointer-events-none absolute z-20 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)]/95 p-2 text-[10px] shadow-xl tabular-nums"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-1">
                <span className="font-bold text-[var(--text)]">
                  {formatTooltipTimestamp(hover.timestamp, activeTimeframe.granularity)}
                </span>
                <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1 text-[9px] text-[var(--muted)] uppercase">
                  {activeTimeframe.granularity}
                </span>
              </div>

              <div className="mt-1.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">INSTA-BUY (HI)</span>
                  <span className="font-bold text-[var(--text)]">
                    {hover.high !== null ? `${hover.high.toLocaleString('en-US')} gp` : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">INSTA-SELL (LO)</span>
                  <span className="font-bold text-[var(--green)]">
                    {hover.low !== null ? `${hover.low.toLocaleString('en-US')} gp` : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">GROSS SPREAD</span>
                  <span className="font-bold text-[var(--accent)]">
                    {hover.grossSpread !== null ? formatSignedGp(hover.grossSpread) : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">
                    GE TAX {hover.taxLabel ? `(${hover.taxLabel})` : ''}
                  </span>
                  <span className="text-[var(--muted)]">
                    {hover.taxPerItem !== null
                      ? hover.taxPerItem === 0
                        ? '0 gp'
                        : `-${hover.taxPerItem.toLocaleString('en-US')} gp`
                      : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-1">
                  <span className="font-bold text-[var(--accent)]">NET MARGIN</span>
                  <span
                    className={`font-bold ${
                      hover.netMargin === null
                        ? 'text-[var(--muted)]'
                        : hover.netMargin >= 0
                        ? 'text-[var(--green)]'
                        : 'text-[var(--red)]'
                    }`}
                  >
                    {hover.netMargin !== null ? formatSignedGp(hover.netMargin) : '—'}
                    {hover.roiPct !== null && (
                      <span className="ml-1 text-[9px] font-normal">
                        ({formatPercent(hover.roiPct)})
                      </span>
                    )}
                  </span>
                </div>
              </div>

              <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--green)]">
                    BUY VOL <strong>{formatCompactNumber(hover.buyVol)}</strong>
                  </span>
                  <span className="text-[var(--red)]">
                    SELL VOL <strong>{formatCompactNumber(hover.sellVol)}</strong>
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <div className="flex h-1.5 flex-1 overflow-hidden rounded-[1px] bg-[var(--border-subtle)]">
                    <div
                      className="h-full bg-[var(--green)]"
                      style={{
                        width: `${hover.buyPressurePct !== null ? hover.buyPressurePct : 50}%`,
                      }}
                    />
                    <div
                      className="h-full bg-[var(--red)]"
                      style={{
                        width: `${
                          hover.buyPressurePct !== null ? 100 - hover.buyPressurePct : 50
                        }%`,
                      }}
                    />
                  </div>
                  <span className="text-[9px] text-[var(--muted)]">
                    {hover.buyPressurePct !== null
                      ? `${Math.round(hover.buyPressurePct)}% BUY`
                      : 'NO VOL'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 07flip-style Post-Tax Net Margin History Sub-Pane */}
      {!loading && !error && showMarginHistory && prepared.marginHistory.length >= 2 && (() => {
        const mh = prepared.marginHistory;
        let minM = 0;
        let maxM = 0;
        for (const pt of mh) {
          if (pt.netMargin < minM) minM = pt.netMargin;
          if (pt.netMargin > maxM) maxM = pt.netMargin;
        }
        if (maxM === minM) maxM = minM + 1;
        const w = 600;
        const h = 44;
        const toY = (val: number) => h - 4 - ((val - minM) / (maxM - minM)) * (h - 8);
        const zeroY = toY(0);
        const pts = mh
          .map((pt, i) => {
            const x = (i / Math.max(1, mh.length - 1)) * w;
            return `${x.toFixed(1)},${toY(pt.netMargin).toFixed(1)}`;
          })
          .join(' ');
        const areaPts = `0,${zeroY.toFixed(1)} ${pts} ${w},${zeroY.toFixed(1)}`;
        const isPos = (stats.avgNetMargin ?? 0) >= 0;

        return (
          <div className="border-t border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[9px] font-bold tracking-wider uppercase tabular-nums">
              <span className="text-[var(--muted)]">POST-TAX NET MARGIN HISTORY</span>
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-[var(--dim)]">
                  AVG{' '}
                  <strong className={isPos ? 'text-[var(--green)]' : 'text-[var(--red)]'}>
                    {stats.avgNetMargin !== null ? formatSignedGp(stats.avgNetMargin) : '—'}
                  </strong>
                </span>
                <span className="text-[var(--dim)]">
                  NOW{' '}
                  <strong
                    className={
                      (stats.latestNetMargin ?? 0) >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                    }
                  >
                    {stats.latestNetMargin !== null ? formatSignedGp(stats.latestNetMargin) : '—'}
                  </strong>
                </span>
              </div>
            </div>
            <svg
              viewBox={`0 0 ${w} ${h}`}
              preserveAspectRatio="none"
              className="h-11 w-full rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--canvas)]"
              aria-label="Post-tax net margin history"
            >
              <line
                x1="0"
                y1={zeroY}
                x2={w}
                y2={zeroY}
                stroke="#634930"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <polygon
                points={areaPts}
                fill={isPos ? 'rgba(85, 196, 106, 0.16)' : 'rgba(240, 86, 63, 0.16)'}
              />
              <polyline
                fill="none"
                stroke={isPos ? '#55C46A' : '#F0563F'}
                strokeWidth="1.6"
                points={pts}
              />
            </svg>
          </div>
        );
      })()}

      {/* UTC Hour × Weekday Buy/Sell Liquidity Heatmap */}
      {!loading && !error && showHeatmap && prepared.sorted.length > 0 && (
        <div className="border-t border-[var(--border)] bg-[var(--surface)] px-2.5 py-2">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[9px] font-bold tracking-wider uppercase">
            <span className="text-[var(--muted)]">UTC HOUR × WEEKDAY LIQUIDITY &amp; PRESSURE</span>
            <div className="flex items-center gap-2">
              {(timeframeId === '6h' || timeframeId === '24h') && (
                <button
                  type="button"
                  onClick={() => setTimeframeId('7d')}
                  className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--accent-bg)] px-1.5 py-0.5 text-[9px] font-bold text-[var(--text)] hover:border-[var(--accent)]"
                >
                  LOAD 7D (1H) FOR FULL WEEK
                </button>
              )}
              <span className="text-[var(--green)]">■ BUY HEAVY</span>
              <span className="text-[var(--red)]">■ SELL HEAVY</span>
            </div>
          </div>

          <div className="grid grid-cols-[32px_repeat(8,minmax(0,1fr))] gap-0.5 text-[9px] tabular-nums">
            <div className="text-[var(--dim)]">UTC</div>
            {UTC_BUCKET_LABELS.map((h) => (
              <div key={h} className="text-center text-[var(--dim)]">
                {h}h
              </div>
            ))}

            {WEEKDAY_LABELS.map((day, dIdx) => (
              <div key={day} className="contents">
                <div className="flex items-center text-[var(--muted)]">{day}</div>
                {prepared.heatmapGrid[dIdx].map((cell, hIdx) => {
                  const intensity =
                    prepared.maxHeatmapVol > 0 ? cell.vol / prepared.maxHeatmapVol : 0;
                  const buyShare = cell.vol > 0 ? cell.buyVol / cell.vol : 0.5;
                  const alpha = cell.vol > 0 ? Math.max(0.16, Math.min(0.88, intensity)) : 0;
                  const bg =
                    cell.vol === 0
                      ? '#08080A'
                      : buyShare >= 0.52
                      ? `rgba(85, 196, 106, ${alpha.toFixed(2)})`
                      : buyShare <= 0.48
                      ? `rgba(240, 86, 63, ${alpha.toFixed(2)})`
                      : `rgba(217, 123, 24, ${alpha.toFixed(2)})`;
                  const avgM =
                    cell.marginCount > 0 ? Math.round(cell.marginSum / cell.marginCount) : null;
                  const title =
                    cell.vol > 0
                      ? `${day} ${UTC_BUCKET_LABELS[hIdx]}:00–${String(
                          Number(UTC_BUCKET_LABELS[hIdx]) + 3
                        ).padStart(2, '0')}:00 UTC | Vol: ${formatCompactNumber(
                          cell.vol
                        )} (${Math.round(buyShare * 100)}% buy)${
                          avgM !== null ? ` | Avg Net: ${formatSignedGp(avgM)}` : ''
                        }`
                      : `${day} ${UTC_BUCKET_LABELS[hIdx]}:00 UTC | No data in window`;

                  return (
                    <div
                      key={`${day}-${hIdx}`}
                      title={title}
                      style={{ backgroundColor: bg }}
                      className="h-4 rounded-[1px] border border-[var(--border-subtle)]"
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
