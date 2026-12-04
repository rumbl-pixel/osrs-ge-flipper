'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Clock,
  Flame,
  PieChart,
  TrendingUp,
} from 'lucide-react';
import {
  formatCompactNumber,
  formatGp,
  formatSignedGp,
  getWikiIconUrl,
} from '@/lib/ge-math';
import type { LedgerMatchItem } from '@/lib/ledger-summary';
import {
  buildCumulativeProfitSeries,
  buildIconLookup,
  buildTradingActivityHeatmap,
  computeRecentFlips,
  computeSpendByCategory,
  computeTopItemsByProfit,
  timeframeToChartRange,
  type ChartRange,
  type CumulativeProfitPoint,
  type HeatmapDay,
  type PortfolioTimeframe,
} from '@/lib/portfolio-analytics';
import type { MarketItem } from '@/lib/types';

export interface PortfolioOverviewProps {
  /** Completed matches already scoped to the active account + selected timeframe. */
  matches: LedgerMatchItem[];
  /** All completed matches scoped to the active account (unfiltered by timeframe) for 13-week heatmap & 1D/1W/1M/All chart ranges. */
  allMatches: LedgerMatchItem[];
  marketItems: MarketItem[];
  timeframe: PortfolioTimeframe;
  onViewHistory?: () => void;
}

const CHART_RANGES: Array<{ id: ChartRange; label: string }> = [
  { id: '1D', label: '1D' },
  { id: '1W', label: '1W' },
  { id: '1M', label: '1M' },
  { id: 'ALL', label: 'All' },
];

const HEATMAP_ROW_LABELS: Record<number, string> = {
  0: 'Mon',
  2: 'Wed',
  4: 'Fri',
};

const HEATMAP_OPACITY: Record<HeatmapDay['intensity'], number> = {
  0: 0,
  1: 0.24,
  2: 0.46,
  3: 0.72,
  4: 1,
};

/**
 * Generates a monotone cubic Hermite spline SVG path so the cumulative profit
 * curve stays smooth without overshooting flat days.
 */
function buildMonotonePath(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) return `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)}`;
  if (coords.length === 2) {
    return `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)} L ${coords[1].x.toFixed(2)} ${coords[1].y.toFixed(2)}`;
  }

  const n = coords.length;
  const dx: number[] = new Array(n - 1);
  const slopes: number[] = new Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = coords[i + 1].x - coords[i].x;
    slopes[i] = dx[i] !== 0 ? (coords[i + 1].y - coords[i].y) / dx[i] : 0;
  }

  const tangents: number[] = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    const mPrev = slopes[i - 1];
    const mNext = slopes[i];
    if (mPrev * mNext <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / mPrev + w2 / mNext);
    }
  }

  let d = `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const h = dx[i];
    const cp1x = p0.x + h / 3;
    const cp1y = p0.y + (tangents[i] * h) / 3;
    const cp2x = p1.x - h / 3;
    const cp2y = p1.y - (tangents[i + 1] * h) / 3;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }

  return d;
}

function ItemIconBadge({ iconFile, itemName }: { iconFile: string; itemName: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [iconFile]);

  return (
    <span className="osrs-item-icon-frame flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border">
      {!failed ? (
        <img
          src={getWikiIconUrl(iconFile)}
          alt={itemName}
          width={24}
          height={24}
          loading="lazy"
          className="osrs-item-icon h-6 w-6 object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="font-mono text-[10px] font-bold text-[var(--gold)] uppercase">
          {itemName.slice(0, 2)}
        </span>
      )}
    </span>
  );
}

export function PortfolioOverview({
  matches,
  allMatches,
  marketItems,
  timeframe,
  onViewHistory,
}: PortfolioOverviewProps) {
  const gradientId = useId();
  const [chartRange, setChartRange] = useState<ChartRange>(() =>
    timeframeToChartRange(timeframe)
  );
  const [chartMode, setChartMode] = useState<'area' | 'bar'>('area');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null);
  const [hoveredDay, setHoveredDay] = useState<HeatmapDay | null>(null);

  // Sync chart default range whenever the top timeframe pill changes
  useEffect(() => {
    setChartRange(timeframeToChartRange(timeframe));
    setHoveredIdx(null);
  }, [timeframe]);

  const iconLookup = useMemo(() => buildIconLookup(marketItems), [marketItems]);

  const profitSeries = useMemo(
    () => buildCumulativeProfitSeries(allMatches, chartRange),
    [allMatches, chartRange]
  );

  const spendSummary = useMemo(() => computeSpendByCategory(matches), [matches]);

  const heatmap = useMemo(
    () => buildTradingActivityHeatmap(allMatches, undefined, 13),
    [allMatches]
  );

  const topItems = useMemo(
    () => computeTopItemsByProfit(matches, iconLookup, 6),
    [matches, iconLookup]
  );

  const recentFlips = useMemo(
    () => computeRecentFlips(matches, iconLookup, 6),
    [matches, iconLookup]
  );

  // --- Cumulative Profit SVG Geometry ---
  const chartSvg = useMemo(() => {
    const width = 640;
    const height = 228;
    const padLeft = 58;
    const padRight = 16;
    const padTop = 18;
    const padBottom = 30;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    if (profitSeries.length === 0) {
      return null;
    }

    const values = profitSeries.map((pt) =>
      chartMode === 'area' ? pt.cumulativeProfit : pt.periodProfit
    );

    let minVal = Math.min(...values, 0);
    let maxVal = Math.max(...values, 0);
    if (minVal === maxVal) {
      const pad = Math.max(10_000, Math.abs(maxVal) * 0.2);
      minVal -= pad;
      maxVal += pad;
    } else {
      const span = maxVal - minVal;
      minVal -= span * 0.08;
      maxVal += span * 0.1;
    }

    const yFor = (val: number) =>
      padTop + ((maxVal - val) / (maxVal - minVal)) * plotH;

    const zeroY = Math.max(padTop, Math.min(padTop + plotH, yFor(0)));

    const n = profitSeries.length;
    const coords = profitSeries.map((pt, i) => {
      const x =
        n === 1 ? padLeft + plotW / 2 : padLeft + (i / (n - 1)) * plotW;
      const val = chartMode === 'area' ? pt.cumulativeProfit : pt.periodProfit;
      return {
        x,
        y: yFor(val),
        point: pt,
      };
    });

    const linePath = buildMonotonePath(coords);
    const areaPath =
      coords.length >= 2
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(2)} ${(padTop + plotH).toFixed(2)} L ${coords[0].x.toFixed(2)} ${(padTop + plotH).toFixed(2)} Z`
        : '';

    const yTickCount = 4;
    const yTicks = Array.from({ length: yTickCount }, (_, idx) => {
      const ratio = idx / (yTickCount - 1);
      const val = maxVal - ratio * (maxVal - minVal);
      return {
        val,
        y: padTop + ratio * plotH,
      };
    });

    const maxXLabels = Math.min(6, n);
    const xLabelIndices: number[] = [];
    if (n === 1) {
      xLabelIndices.push(0);
    } else {
      for (let i = 0; i < maxXLabels; i++) {
        const idx = Math.round((i / (maxXLabels - 1)) * (n - 1));
        if (!xLabelIndices.includes(idx)) xLabelIndices.push(idx);
      }
    }

    const barWidth = Math.max(
      4,
      Math.min(28, (plotW / Math.max(1, n)) * 0.64)
    );

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      padBottom,
      plotW,
      plotH,
      zeroY,
      coords,
      linePath,
      areaPath,
      yTicks,
      xLabelIndices,
      barWidth,
      latestPoint: profitSeries[profitSeries.length - 1],
      totalFlipsInRange: profitSeries.reduce((sum, p) => sum + p.flipCount, 0),
    };
  }, [profitSeries, chartMode]);

  const activePoint: CumulativeProfitPoint | null =
    hoveredIdx !== null && profitSeries[hoveredIdx]
      ? profitSeries[hoveredIdx]
      : null;

  const activeCoord =
    hoveredIdx !== null && chartSvg?.coords[hoveredIdx]
      ? chartSvg.coords[hoveredIdx]
      : null;

  // --- Donut Chart Geometry ---
  const donutRadius = 62;
  const donutCircumference = 2 * Math.PI * donutRadius;

  const donutArcs = useMemo(() => {
    if (spendSummary.totalSpendGp <= 0 || spendSummary.slices.length === 0) {
      return [];
    }
    const gapPx = spendSummary.slices.length > 1 ? 2.5 : 0;
    let cumulativeFraction = 0;
    return spendSummary.slices
      .filter((s) => s.spendGp > 0)
      .map((slice) => {
        const fraction = slice.spendGp / spendSummary.totalSpendGp;
        const arcLen = Math.max(0, fraction * donutCircumference - gapPx);
        const dashOffset = -cumulativeFraction * donutCircumference;
        cumulativeFraction += fraction;
        return {
          slice,
          arcLen,
          dashOffset,
        };
      });
  }, [spendSummary, donutCircumference]);

  const hoveredSlice = useMemo(
    () =>
      hoveredCategory
        ? (spendSummary.slices.find((s) => s.category === hoveredCategory) ?? null)
        : null,
    [hoveredCategory, spendSummary.slices]
  );

  return (
    <div className="space-y-3">
      {/* Top 2-Column Row (2:1 on desktop) */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Cumulative Profit Card (2/3 width on desktop) */}
        <section className="glass-card flex flex-col justify-between overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-[var(--gold)]" />
                <h2 className="text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                  Cumulative Profit
                </h2>
                {chartSvg && (
                  <span
                    className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                      chartSvg.latestPoint.cumulativeProfit >= 0
                        ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                        : 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]'
                    }`}
                  >
                    {formatSignedGp(chartSvg.latestPoint.cumulativeProfit)} gp
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--muted)] tabular-nums">
                {chartSvg
                  ? `${chartSvg.totalFlipsInRange.toLocaleString('en-US')} flips · ${
                      chartMode === 'area' ? 'Running cumulative P&L' : 'Period net P&L'
                    }`
                  : 'Realized P&L trajectory across completed flips'}
              </p>
            </div>

            <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
              {/* Area / Bar Mode Toggle */}
              <div
                role="group"
                aria-label="Chart display mode"
                className="inline-flex rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setChartMode('area')}
                  aria-pressed={chartMode === 'area'}
                  title="Cumulative area chart"
                  className={`inline-flex items-center gap-1 rounded-[calc(var(--radius-btn)-2px)] px-2 py-1 text-[10px] font-bold uppercase transition ${
                    chartMode === 'area'
                      ? 'bg-[var(--gold-bg)] text-[var(--gold)]'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <TrendingUp className="h-3 w-3" />
                  <span>Area</span>
                </button>
                <button
                  type="button"
                  onClick={() => setChartMode('bar')}
                  aria-pressed={chartMode === 'bar'}
                  title="Period profit bar chart"
                  className={`inline-flex items-center gap-1 rounded-[calc(var(--radius-btn)-2px)] px-2 py-1 text-[10px] font-bold uppercase transition ${
                    chartMode === 'bar'
                      ? 'bg-[var(--gold-bg)] text-[var(--gold)]'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <BarChart3 className="h-3 w-3" />
                  <span>Bars</span>
                </button>
              </div>

              {/* 1D / 1W / 1M / All Range Toggle */}
              <div
                role="group"
                aria-label="Profit chart timeframe"
                className="inline-flex rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5"
              >
                {CHART_RANGES.map((r) => {
                  const active = chartRange === r.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setChartRange(r.id);
                        setHoveredIdx(null);
                      }}
                      aria-pressed={active}
                      className={`rounded-[calc(var(--radius-btn)-2px)] px-2 py-1 font-mono text-[10px] font-bold transition ${
                        active
                          ? 'bg-[var(--gold)] text-[var(--accent-text)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {r.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="relative p-3 sm:p-4">
            {!chartSvg ? (
              <div className="flex h-[228px] flex-col items-center justify-center rounded-[var(--radius-btn)] border border-dashed border-[var(--border)] bg-[var(--canvas)] px-4 text-center">
                <TrendingUp className="h-6 w-6 text-[var(--dim)]" />
                <p className="mt-2 text-xs font-bold text-[var(--muted)]">
                  No completed flips in this window ({chartRange === 'ALL' ? 'All time' : chartRange})
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                  Import Flipping Utilities trades or log a flip to plot your equity curve.
                </p>
              </div>
            ) : (
              <div className="relative">
                {/* Floating Hover Tooltip */}
                {activePoint && activeCoord && (
                  <div
                    className="pointer-events-none absolute top-2 z-20 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 shadow-xl backdrop-blur-md"
                    style={{
                      left:
                        activeCoord.x / chartSvg.width > 0.68
                          ? 'auto'
                          : `${Math.min(72, Math.max(4, (activeCoord.x / chartSvg.width) * 100 + 2))}%`,
                      right:
                        activeCoord.x / chartSvg.width > 0.68
                          ? `${Math.max(4, (1 - activeCoord.x / chartSvg.width) * 100 + 2)}%`
                          : 'auto',
                    }}
                  >
                    <div className="font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                      {activePoint.label} · {activePoint.flipCount}{' '}
                      {activePoint.flipCount === 1 ? 'flip' : 'flips'}
                    </div>
                    <div className="mt-1 flex items-baseline gap-2 font-mono text-xs tabular-nums">
                      <span className="text-[var(--dim)]">Cumulative</span>
                      <span
                        className={`font-bold ${
                          activePoint.cumulativeProfit >= 0
                            ? 'text-[var(--gold)]'
                            : 'text-[var(--red)]'
                        }`}
                      >
                        {formatSignedGp(activePoint.cumulativeProfit)} gp
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-2 font-mono text-[11px] tabular-nums">
                      <span className="text-[var(--dim)]">Period</span>
                      <span
                        className={`font-semibold ${
                          activePoint.periodProfit >= 0
                            ? 'text-[var(--green)]'
                            : 'text-[var(--red)]'
                        }`}
                      >
                        {formatSignedGp(activePoint.periodProfit)} gp
                      </span>
                    </div>
                  </div>
                )}

                <svg
                  viewBox={`0 0 ${chartSvg.width} ${chartSvg.height}`}
                  className="h-[220px] w-full select-none sm:h-[236px]"
                  role="img"
                  aria-label="Cumulative profit chart"
                  onMouseLeave={() => setHoveredIdx(null)}
                >
                  <defs>
                    <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--gold)" stopOpacity="0.34" />
                      <stop offset="65%" stopColor="var(--gold)" stopOpacity="0.08" />
                      <stop offset="100%" stopColor="var(--gold)" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  {/* Horizontal Gridlines + Y-axis labels */}
                  {chartSvg.yTicks.map((tick, idx) => (
                    <g key={idx}>
                      <line
                        x1={chartSvg.padLeft}
                        y1={tick.y}
                        x2={chartSvg.width - chartSvg.padRight}
                        y2={tick.y}
                        stroke="var(--border-subtle)"
                        strokeWidth={1}
                      />
                      <text
                        x={chartSvg.padLeft - 8}
                        y={tick.y + 3.5}
                        textAnchor="end"
                        fill="var(--dim)"
                        fontSize={10}
                        fontFamily="var(--font-mono), ui-monospace, monospace"
                      >
                        {formatGp(tick.val)}
                      </text>
                    </g>
                  ))}

                  {/* Zero Baseline */}
                  <line
                    x1={chartSvg.padLeft}
                    y1={chartSvg.zeroY}
                    x2={chartSvg.width - chartSvg.padRight}
                    y2={chartSvg.zeroY}
                    stroke="var(--border)"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />

                  {/* Area + Smooth Line OR Bars */}
                  {chartMode === 'area' ? (
                    <>
                      {chartSvg.areaPath && (
                        <path d={chartSvg.areaPath} fill={`url(#${gradientId})`} />
                      )}
                      {chartSvg.linePath && (
                        <path
                          d={chartSvg.linePath}
                          fill="none"
                          stroke="var(--gold)"
                          strokeWidth={2.25}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                      {chartSvg.coords.length === 1 && (
                        <circle
                          cx={chartSvg.coords[0].x}
                          cy={chartSvg.coords[0].y}
                          r={4.5}
                          fill="var(--gold)"
                          stroke="var(--surface)"
                          strokeWidth={2}
                        />
                      )}
                    </>
                  ) : (
                    chartSvg.coords.map((c, idx) => {
                      const val = c.point.periodProfit;
                      const barTop = Math.min(c.y, chartSvg.zeroY);
                      const barHeight = Math.max(
                        val === 0 ? 1 : 2,
                        Math.abs(c.y - chartSvg.zeroY)
                      );
                      const isHovered = hoveredIdx === idx;
                      return (
                        <rect
                          key={c.point.bucketKey}
                          x={c.x - chartSvg.barWidth / 2}
                          y={barTop}
                          width={chartSvg.barWidth}
                          height={barHeight}
                          rx={2}
                          fill={val >= 0 ? 'var(--green)' : 'var(--red)'}
                          opacity={hoveredIdx === null || isHovered ? 0.92 : 0.45}
                        />
                      );
                    })
                  )}

                  {/* Active Crosshair & Dot */}
                  {activeCoord && (
                    <g>
                      <line
                        x1={activeCoord.x}
                        y1={chartSvg.padTop}
                        x2={activeCoord.x}
                        y2={chartSvg.padTop + chartSvg.plotH}
                        stroke="var(--gold)"
                        strokeWidth={1}
                        strokeDasharray="3 3"
                        opacity={0.75}
                      />
                      <circle
                        cx={activeCoord.x}
                        cy={activeCoord.y}
                        r={5}
                        fill="var(--gold)"
                        stroke="var(--surface)"
                        strokeWidth={2}
                      />
                    </g>
                  )}

                  {/* X-axis Labels */}
                  {chartSvg.xLabelIndices.map((idx) => {
                    const c = chartSvg.coords[idx];
                    if (!c) return null;
                    return (
                      <text
                        key={c.point.bucketKey}
                        x={c.x}
                        y={chartSvg.height - 8}
                        textAnchor={
                          idx === 0
                            ? 'start'
                            : idx === chartSvg.coords.length - 1
                              ? 'end'
                              : 'middle'
                        }
                        fill="var(--dim)"
                        fontSize={10}
                        fontFamily="var(--font-mono), ui-monospace, monospace"
                      >
                        {c.point.label}
                      </text>
                    );
                  })}

                  {/* Interactive Hover Columns */}
                  {chartSvg.coords.map((c, idx) => {
                    const prevX =
                      idx > 0 ? (chartSvg.coords[idx - 1].x + c.x) / 2 : chartSvg.padLeft;
                    const nextX =
                      idx < chartSvg.coords.length - 1
                        ? (c.x + chartSvg.coords[idx + 1].x) / 2
                        : chartSvg.width - chartSvg.padRight;
                    const hitWidth = Math.max(4, nextX - prevX);
                    return (
                      <rect
                        key={`hit-${c.point.bucketKey}`}
                        x={prevX}
                        y={chartSvg.padTop}
                        width={hitWidth}
                        height={chartSvg.plotH}
                        fill="transparent"
                        className="cursor-crosshair"
                        onMouseEnter={() => setHoveredIdx(idx)}
                      />
                    );
                  })}
                </svg>
              </div>
            )}
          </div>
        </section>

        {/* Spend by Category Card (1/3 width on desktop) */}
        <section className="glass-card flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] lg:col-span-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <PieChart className="h-4 w-4 text-[var(--gold)]" />
              <h2 className="text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                Spend by Category
              </h2>
            </div>
            <span className="shrink-0 font-mono text-[10px] font-bold text-[var(--dim)] uppercase tabular-nums">
              {spendSummary.slices.length}{' '}
              {spendSummary.slices.length === 1 ? 'group' : 'groups'}
            </span>
          </div>

          <div className="flex flex-1 flex-col justify-between gap-3 p-4">
            {spendSummary.totalSpendGp <= 0 || donutArcs.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-[var(--radius-btn)] border border-dashed border-[var(--border)] bg-[var(--canvas)] px-4 py-8 text-center">
                <PieChart className="h-6 w-6 text-[var(--dim)]" />
                <p className="mt-2 text-xs font-bold text-[var(--muted)]">No spend recorded</p>
                <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                  Category spend appears once buy costs are matched.
                </p>
              </div>
            ) : (
              <>
                {/* SVG Donut Chart */}
                <div className="relative mx-auto flex h-[164px] w-[164px] items-center justify-center">
                  <svg
                    viewBox="0 0 160 160"
                    className="h-full w-full -rotate-90"
                    role="img"
                    aria-label="Spend by OSRS category donut chart"
                  >
                    <circle
                      cx={80}
                      cy={80}
                      r={donutRadius}
                      fill="none"
                      stroke="var(--subtle)"
                      strokeWidth={18}
                    />
                    {donutArcs.map(({ slice, arcLen, dashOffset }) => {
                      const isActive =
                        hoveredCategory === null || hoveredCategory === slice.category;
                      const isFocused = hoveredCategory === slice.category;
                      return (
                        <circle
                          key={slice.category}
                          cx={80}
                          cy={80}
                          r={donutRadius}
                          fill="none"
                          stroke={slice.color}
                          strokeWidth={isFocused ? 21 : 18}
                          strokeDasharray={`${arcLen} ${donutCircumference}`}
                          strokeDashoffset={dashOffset}
                          opacity={isActive ? 1 : 0.35}
                          className="cursor-pointer transition-all duration-150"
                          onMouseEnter={() => setHoveredCategory(slice.category)}
                          onMouseLeave={() => setHoveredCategory(null)}
                        />
                      );
                    })}
                  </svg>

                  {/* Center Readout */}
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
                    <span className="max-w-[96px] truncate font-mono text-[9px] font-bold tracking-wider text-[var(--dim)] uppercase">
                      {hoveredSlice ? hoveredSlice.category : 'TOTAL'}
                    </span>
                    <span className="mt-0.5 font-mono text-sm font-bold text-[var(--text)] tabular-nums">
                      {formatGp(hoveredSlice ? hoveredSlice.spendGp : spendSummary.totalSpendGp)}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--muted)] tabular-nums">
                      {hoveredSlice ? `${hoveredSlice.pct.toFixed(1)}%` : 'GP SPENT'}
                    </span>
                  </div>
                </div>

                {/* Breakdown Legend List */}
                <ul className="max-h-[144px] space-y-1.5 overflow-y-auto pr-1">
                  {spendSummary.slices.map((slice) => {
                    const isFocused = hoveredCategory === slice.category;
                    return (
                      <li key={slice.category}>
                        <div
                          onMouseEnter={() => setHoveredCategory(slice.category)}
                          onMouseLeave={() => setHoveredCategory(null)}
                          className={`flex cursor-default items-center justify-between gap-2 rounded-[var(--radius-btn)] px-2 py-1 text-xs transition ${
                            isFocused ? 'bg-[var(--subtle)]' : 'hover:bg-[var(--subtle)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: slice.color }}
                            />
                            <span className="truncate font-medium text-[var(--text)]">
                              {slice.category}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                            <span className="text-[var(--muted)]">{formatGp(slice.spendGp)}</span>
                            <span className="w-10 text-right font-bold text-[var(--text)]">
                              {slice.pct.toFixed(0)}%
                            </span>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        </section>
      </div>

      {/* Bottom 3-Column Row */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {/* Card 1: Trading Activity (13-Week Heatmap) */}
        <section className="glass-card flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Activity className="h-4 w-4 text-[var(--green)]" />
              <h2 className="text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                Trading Activity
              </h2>
            </div>
            <span className="shrink-0 font-mono text-[10px] font-bold text-[var(--dim)] uppercase">
              Last 13 weeks
            </span>
          </div>

          <div className="flex flex-1 flex-col justify-between gap-3 p-4">
            {/* Hover Readout Strip (fixed height so grid never jumps) */}
            <div className="flex min-h-[26px] items-center justify-between rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--canvas)] px-2.5 py-1 font-mono text-[11px] tabular-nums">
              {hoveredDay ? (
                <>
                  <span className="text-[var(--text)]">{hoveredDay.label}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--muted)]">
                      {hoveredDay.flipCount}{' '}
                      {hoveredDay.flipCount === 1 ? 'flip' : 'flips'}
                    </span>
                    {hoveredDay.flipCount > 0 && (
                      <span
                        className={`font-bold ${
                          hoveredDay.profitGp >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                        }`}
                      >
                        {formatSignedGp(hoveredDay.profitGp)}
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <span className="text-[var(--dim)]">Hover a day to inspect</span>
                  <span className="text-[var(--muted)]">
                    {heatmap.totalFlips.toLocaleString('en-US')} flips · {heatmap.activeDays}d active
                  </span>
                </>
              )}
            </div>

            {/* Heatmap Grid */}
            <div className="overflow-x-auto pb-1">
              <div className="inline-block min-w-full">
                {/* Month Headers Row */}
                <div className="mb-1.5 flex items-center pl-8">
                  <div className="grid flex-1 grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
                    {heatmap.weeks.map((_, wIdx) => {
                      const header = heatmap.monthHeaders.find((h) => h.weekIndex === wIdx);
                      return (
                        <div
                          key={`mh-${wIdx}`}
                          className="font-mono text-[9px] font-semibold text-[var(--dim)]"
                        >
                          {header?.label ?? ''}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 7 Rows (Mon..Sun) x 13 Columns */}
                <div className="space-y-1">
                  {[0, 1, 2, 3, 4, 5, 6].map((dayIdx) => (
                    <div key={`row-${dayIdx}`} className="flex items-center gap-1.5">
                      <span className="w-6 shrink-0 text-right font-mono text-[9px] text-[var(--dim)]">
                        {HEATMAP_ROW_LABELS[dayIdx] ?? ''}
                      </span>
                      <div className="grid flex-1 grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
                        {heatmap.weeks.map((week) => {
                          const cell = week[dayIdx];
                          if (!cell) return null;
                          const fillOpacity = HEATMAP_OPACITY[cell.intensity];
                          const isSelected = hoveredDay?.dateKey === cell.dateKey;
                          return (
                            <button
                              key={cell.dateKey}
                              type="button"
                              disabled={cell.isFuture}
                              onMouseEnter={() => setHoveredDay(cell)}
                              onFocus={() => setHoveredDay(cell)}
                              onMouseLeave={() => setHoveredDay(null)}
                              aria-label={`${cell.label}: ${cell.flipCount} flips, ${formatSignedGp(cell.profitGp)} gp`}
                              className={`relative aspect-square w-full min-w-[12px] overflow-hidden rounded-[3px] border transition ${
                                cell.isFuture
                                  ? 'cursor-default border-transparent bg-transparent'
                                  : isSelected
                                    ? 'border-[var(--gold)] bg-[var(--subtle)] ring-1 ring-[var(--gold)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--subtle)] hover:border-[var(--accent)]'
                              }`}
                            >
                              {!cell.isFuture && fillOpacity > 0 && (
                                <span
                                  className="absolute inset-0 block"
                                  style={{
                                    backgroundColor: 'var(--green)',
                                    opacity: fillOpacity,
                                  }}
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Intensity Legend */}
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 font-mono text-[10px] text-[var(--dim)]">
              <span>{heatmap.activeDays} active days</span>
              <div className="flex items-center gap-1">
                <span>Less</span>
                {([0, 1, 2, 3, 4] as const).map((level) => (
                  <span
                    key={level}
                    className="relative inline-block h-2.5 w-2.5 overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--subtle)]"
                  >
                    {HEATMAP_OPACITY[level] > 0 && (
                      <span
                        className="absolute inset-0 block"
                        style={{
                          backgroundColor: 'var(--green)',
                          opacity: HEATMAP_OPACITY[level],
                        }}
                      />
                    )}
                  </span>
                ))}
                <span>More</span>
              </div>
            </div>
          </div>
        </section>

        {/* Card 2: Top Items by Profit (Top 6) */}
        <section className="glass-card flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Flame className="h-4 w-4 text-[var(--gold)]" />
              <h2 className="text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                Top Items by Profit
              </h2>
            </div>
            <span className="shrink-0 font-mono text-[10px] font-bold text-[var(--dim)] uppercase">
              Top 6
            </span>
          </div>

          <div className="flex flex-1 flex-col p-4">
            {topItems.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-[var(--radius-btn)] border border-dashed border-[var(--border)] bg-[var(--canvas)] px-4 py-8 text-center">
                <Flame className="h-6 w-6 text-[var(--dim)]" />
                <p className="mt-2 text-xs font-bold text-[var(--muted)]">No item profits yet</p>
                <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                  Your highest-earning items will rank here automatically.
                </p>
              </div>
            ) : (
              <ul className="space-y-3">
                {topItems.map((item) => {
                  const isPositive = item.totalProfit >= 0;
                  const widthPct =
                    item.barRatio > 0 ? Math.max(6, Math.round(item.barRatio * 100)) : 4;
                  return (
                    <li
                      key={`${item.itemId}-${item.itemName}`}
                      className="flex items-center gap-2.5"
                    >
                      <ItemIconBadge iconFile={item.iconFile} itemName={item.itemName} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="flex min-w-0 items-baseline gap-1.5">
                            <span className="truncate text-xs font-bold text-[var(--text)]">
                              {item.itemName}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-[var(--dim)] tabular-nums">
                              ×{item.flipCount}
                            </span>
                          </div>
                          <span
                            className={`shrink-0 font-mono text-xs font-bold tabular-nums ${
                              isPositive ? 'text-[var(--green)]' : 'text-[var(--red)]'
                            }`}
                          >
                            {formatSignedGp(item.totalProfit)}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--subtle)]">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${widthPct}%`,
                              backgroundColor: isPositive ? 'var(--green)' : 'var(--red)',
                            }}
                          />
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        {/* Card 3: Recent Flips (Newest-first 6) */}
        <section className="glass-card flex flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] md:col-span-2 xl:col-span-1">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Clock className="h-4 w-4 text-[var(--accent)]" />
              <h2 className="text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                Recent Flips
              </h2>
            </div>
            {onViewHistory && recentFlips.length > 0 && (
              <button
                type="button"
                onClick={onViewHistory}
                className="inline-flex items-center gap-0.5 font-mono text-[10px] font-bold text-[var(--gold)] uppercase transition hover:text-[var(--text)]"
              >
                <span>History</span>
                <ArrowUpRight className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex flex-1 flex-col p-4">
            {recentFlips.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-[var(--radius-btn)] border border-dashed border-[var(--border)] bg-[var(--canvas)] px-4 py-8 text-center">
                <Clock className="h-6 w-6 text-[var(--dim)]" />
                <p className="mt-2 text-xs font-bold text-[var(--muted)]">No recent flips</p>
                <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                  Completed sells paired with buy lots show here newest-first.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)]">
                {recentFlips.map((flip) => {
                  const isPositive = flip.netProfit >= 0;
                  return (
                    <li
                      key={flip.id}
                      className="flex items-center justify-between gap-2.5 py-2 first:pt-0 last:pb-0"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <ItemIconBadge iconFile={flip.iconFile} itemName={flip.itemName} />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-[var(--text)]">
                            {flip.itemName}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[var(--muted)] tabular-nums">
                            {formatCompactNumber(flip.quantity)} sold · {flip.relativeTime}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 font-mono text-xs font-bold tabular-nums ${
                          isPositive ? 'text-[var(--green)]' : 'text-[var(--red)]'
                        }`}
                      >
                        {formatSignedGp(flip.netProfit)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
