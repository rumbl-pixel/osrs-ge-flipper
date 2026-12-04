'use client';

import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Layers,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { OsrsItemIcon } from '@/components/OsrsItemIcon';
import { formatGp, formatPercent } from '@/lib/ge-math';
import {
  computeMarketIndexes,
  type MarketIndexId,
  type MarketIndexSummary,
} from '@/lib/market-indexes';
import type { MarketItem } from '@/lib/types';

export interface MarketIndexesStripProps {
  items: MarketItem[];
  activeIndexId: MarketIndexId | null;
  onSelectIndex: (index: MarketIndexSummary | null) => void;
}

export function MarketIndexesStrip({
  items,
  activeIndexId,
  onSelectIndex,
}: MarketIndexesStripProps) {
  const [collapsed, setCollapsed] = useState(false);

  const indexes = useMemo(() => computeMarketIndexes(items), [items]);
  const activeIndex = useMemo(
    () => indexes.find((idx) => idx.id === activeIndexId) ?? null,
    [indexes, activeIndexId]
  );

  return (
    <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-1.5">
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          className="flex min-w-0 items-center gap-1.5 text-left transition hover:opacity-80"
          aria-expanded={!collapsed}
        >
          <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <h2 className="text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase">
            MARKET INDEXES
          </h2>
          <span className="hidden text-[10px] text-[var(--muted)] sm:inline">24H BASKETS</span>
          {collapsed ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
          ) : (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
          )}
        </button>

        <div className="flex min-w-0 items-center gap-2">
          {activeIndex && (
            <button
              type="button"
              onClick={() => onSelectIndex(null)}
              className="inline-flex min-w-0 items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)] transition hover:bg-[var(--subtle)]"
            >
              <span className="truncate">Filter: {activeIndex.name}</span>
              <X className="h-3 w-3 shrink-0" />
            </button>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="grid grid-cols-1 gap-2 p-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {indexes.map((index) => {
            const isActive = activeIndexId === index.id;
            const change = index.avgChange24hPct;
            const isPositive = change !== null && change >= 0;
            const changeColor =
              change === null
                ? 'text-[var(--muted)]'
                : isPositive
                  ? 'text-[var(--green)]'
                  : 'text-[var(--red)]';

            const moverColor =
              index.topMover === null
                ? 'text-[var(--muted)]'
                : index.topMover.change24hPct >= 0
                  ? 'text-[var(--green)]'
                  : 'text-[var(--red)]';

            return (
              <button
                key={index.id}
                type="button"
                onClick={() => onSelectIndex(isActive ? null : index)}
                aria-pressed={isActive}
                title={index.description}
                className={`flex flex-col justify-between gap-1.5 rounded-[var(--radius-btn)] border p-2.5 text-left transition ${
                  isActive
                    ? 'border-[var(--accent)] bg-[var(--subtle)] ring-1 ring-[var(--accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--canvas)] hover:border-[var(--border)] hover:bg-[var(--subtle)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-bold text-[var(--accent)]">
                      {index.name}
                    </div>
                    <div className="text-[10px] text-[var(--muted)] tabular-nums">
                      {index.matchedCount}/{index.itemIds.length} items · {formatGp(index.totalVolume24h)} vol
                    </div>
                  </div>

                  <div
                    className={`inline-flex shrink-0 items-center gap-0.5 text-xs font-bold tabular-nums ${changeColor}`}
                  >
                    {change !== null &&
                      (isPositive ? (
                        <TrendingUp className="h-3 w-3" />
                      ) : (
                        <TrendingDown className="h-3 w-3" />
                      ))}
                    <span>{formatPercent(change)}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-1.5 text-[10px]">
                  {index.topMover ? (
                    <>
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-[var(--muted)]">
                        <OsrsItemIcon
                          icon={index.topMover.icon}
                          name={index.topMover.name}
                          size={14}
                        />
                        <span className="truncate">
                          Top:{' '}
                          <span className="text-[var(--accent)]">{index.topMover.name}</span>
                        </span>
                      </span>
                      <span className={`shrink-0 font-semibold tabular-nums ${moverColor}`}>
                        {formatPercent(index.topMover.change24hPct)}
                      </span>
                    </>
                  ) : (
                    <span className="text-[var(--dim)]">No 24h mover data</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
