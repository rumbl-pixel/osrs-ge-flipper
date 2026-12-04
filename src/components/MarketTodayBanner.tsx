'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { formatGp } from '@/lib/ge-math';
import {
  computeMarketTodayReading,
  formatOrdinal,
  loadMarketReadingHistory,
  recordMarketReadingSample,
  type MarketReadingSample,
  type MarketRegime,
} from '@/lib/market-readings';
import type { MarketItem } from '@/lib/types';

interface MarketTodayBannerProps {
  items: readonly MarketItem[];
  ignoredIds?: ReadonlySet<number>;
}

const REGIME_COLORS: Record<MarketRegime, { dot: string; text: string }> = {
  Hot: { dot: 'bg-[var(--green)]', text: 'text-[var(--green)]' },
  Active: { dot: 'bg-[var(--green)]', text: 'text-[var(--green)]' },
  Normal: { dot: 'bg-[var(--accent)]', text: 'text-[var(--accent)]' },
  Quiet: { dot: 'bg-[var(--gold)]', text: 'text-[var(--gold)]' },
  Thin: { dot: 'bg-[var(--red)]', text: 'text-[var(--red)]' },
};

const COLLAPSE_STORAGE_KEY = 'osrs_ge_market_today_expanded_v1';

export function MarketTodayBanner({ items, ignoredIds }: MarketTodayBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<MarketReadingSample[]>([]);

  useEffect(() => {
    try {
      setExpanded(localStorage.getItem(COLLAPSE_STORAGE_KEY) === '1');
    } catch {
      // ignore storage errors
    }
    setHistory(loadMarketReadingHistory());
  }, []);

  const reading = useMemo(
    () => computeMarketTodayReading(items, history, ignoredIds),
    [items, history, ignoredIds]
  );

  // Persist current hourly reading once snapshot is populated
  useEffect(() => {
    if (reading.top25CycleProfit <= 0 || items.length < 25) return;
    const updated = recordMarketReadingSample(
      reading.top25CycleProfit,
      reading.typicalRoiPct
    );
    if (updated.length !== history.length) {
      setHistory(updated);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading.top25CycleProfit, reading.typicalRoiPct, items.length]);

  if (items.length === 0) return null;

  const colors = REGIME_COLORS[reading.regime];
  const signedDelta =
    reading.deltaVsUsualPct > 0
      ? `+${reading.deltaVsUsualPct}%`
      : reading.deltaVsUsualPct < 0
      ? `−${Math.abs(reading.deltaVsUsualPct)}%`
      : '0%';

  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  return (
    <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
      <button
        type="button"
        onClick={toggleExpanded}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left transition hover:bg-[var(--hover-surface)]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span className={`h-2 w-2 shrink-0 rounded-full ${colors.dot}`} />
          <span className="text-[var(--muted)]">Market today:</span>
          <span className={`font-bold ${colors.text}`}>{reading.regime}</span>
          <span className="text-[var(--dim)]">·</span>
          <span className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
            top 25 {signedDelta} vs usual
          </span>
        </div>

        <span className="shrink-0 text-[var(--muted)]">
          {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </span>
      </button>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--canvas)] px-4 py-3.5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <div className="text-[11px] text-[var(--muted)]">One cycle, top 25</div>
              <div className="mt-0.5 font-mono text-base font-bold text-[var(--text)] tabular-nums">
                {formatGp(reading.top25CycleProfit)}
              </div>
              <div className="font-mono text-[11px] text-[var(--dim)] tabular-nums">
                usual {formatGp(reading.usualCycleProfit)}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[var(--muted)]">Typical ROI</div>
              <div className="mt-0.5 font-mono text-base font-bold text-[var(--text)] tabular-nums">
                {reading.typicalRoiPct.toFixed(2)}%
              </div>
              <div className="font-mono text-[11px] text-[var(--dim)] tabular-nums">
                usual {reading.usualRoiPct.toFixed(2)}%
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[var(--muted)]">vs last 14 days</div>
              <div className="mt-0.5 font-mono text-base font-bold text-[var(--text)] tabular-nums">
                {formatOrdinal(reading.percentile14d)} pct
              </div>
              <div className="font-mono text-[11px] text-[var(--dim)]">
                {reading.sampleHours >= 12
                  ? `of ${reading.sampleHours} recorded hours`
                  : 'of hours (calibrating)'}
              </div>
            </div>
          </div>

          <p className="mt-3 text-xs text-[var(--text)]">{reading.summary}</p>
          <p className="mt-1.5 text-[11px] text-[var(--dim)]">
            What the board&apos;s top 25 would make from one buy-limit cycle (about 4 hours) at our
            recommended prices, after tax, compared with hourly readings over the last 14 days.
            Scores rank items against each other; this shows how good the market is overall.
          </p>
        </div>
      )}
    </section>
  );
}
