'use client';

import { ArrowDownRight, ArrowUpRight, Sparkles } from 'lucide-react';
import { formatPercent, formatSignedGp, getWikiIconUrl } from '@/lib/ge-math';
import type { MarketItem } from '@/lib/types';

interface MarketOverviewCardsProps {
  topGainers: MarketItem[];
  topLosers: MarketItem[];
  topPicks: MarketItem[];
  onSelectItem: (item: MarketItem) => void;
}

function SmallItemIcon({ item }: { item: MarketItem }) {
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)]"
      style={{
        width: 'calc(var(--item-icon-size) + 6px)',
        height: 'calc(var(--item-icon-size) + 6px)',
      }}
    >
      <img
        src={getWikiIconUrl(item.icon)}
        alt={item.name}
        loading="lazy"
        style={{ width: 'var(--item-icon-size)', height: 'var(--item-icon-size)' }}
        className="object-contain"
        onError={(e) => {
          (e.currentTarget as HTMLImageElement).style.display = 'none';
        }}
      />
    </span>
  );
}

export function MarketOverviewCards({
  topGainers,
  topLosers,
  topPicks,
  onSelectItem,
}: MarketOverviewCardsProps) {
  const gainers = topGainers.slice(0, 4);
  const losers = topLosers.slice(0, 4);
  const picks = topPicks.slice(0, 4);

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
      {/* Gainers */}
      <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <ArrowUpRight className="h-3.5 w-3.5 text-[var(--green)]" />
            <h2 className="text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase">
              GAINERS
            </h2>
          </div>
          <span className="text-[10px] text-[var(--muted)]">24H</span>
        </div>

        <div className="divide-y divide-[var(--border-subtle)] p-1.5">
          {gainers.length === 0 ? (
            <p className="py-3 text-center text-xs text-[var(--dim)]">NONE</p>
          ) : (
            gainers.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectItem(item)}
                className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left transition hover:bg-[var(--subtle)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <SmallItemIcon item={item} />
                  <span className="truncate text-xs font-medium text-[var(--accent)]">{item.name}</span>
                </div>
                <div className="shrink-0 text-right text-xs tabular-nums">
                  <span className="font-bold text-[var(--green)]">{formatPercent(item.change24hPct)}</span>
                  <span className="ml-1.5 text-[11px] text-[var(--muted)]">
                    {formatSignedGp(item.change24hGp)}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      </section>

      {/* Dumps */}
      <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <ArrowDownRight className="h-3.5 w-3.5 text-[var(--red)]" />
            <h2 className="text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase">
              DUMPS
            </h2>
          </div>
          <span className="text-[10px] text-[var(--muted)]">24H</span>
        </div>

        <div className="divide-y divide-[var(--border-subtle)] p-1.5">
          {losers.length === 0 ? (
            <p className="py-3 text-center text-xs text-[var(--dim)]">NONE</p>
          ) : (
            losers.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectItem(item)}
                className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left transition hover:bg-[var(--subtle)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <SmallItemIcon item={item} />
                  <span className="truncate text-xs font-medium text-[var(--accent)]">{item.name}</span>
                </div>
                <div className="shrink-0 text-right text-xs tabular-nums">
                  <span className="font-bold text-[var(--red)]">{formatPercent(item.change24hPct)}</span>
                  <span className="ml-1.5 text-[11px] text-[var(--muted)]">
                    {formatSignedGp(item.change24hGp)}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      </section>

      {/* Top Picks */}
      <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-[var(--text)]" />
            <h2 className="text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase">
              TOP PICKS
            </h2>
          </div>
          <span className="text-[10px] text-[var(--muted)]">NET</span>
        </div>

        <div className="divide-y divide-[var(--border-subtle)] p-1.5">
          {picks.length === 0 ? (
            <p className="py-3 text-center text-xs text-[var(--dim)]">NONE</p>
          ) : (
            picks.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectItem(item)}
                className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left transition hover:bg-[var(--subtle)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <SmallItemIcon item={item} />
                  <span className="truncate text-xs font-medium text-[var(--accent)]">{item.name}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums">
                  <span
                    className={`font-bold ${
                      item.netMargin >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                    }`}
                  >
                    {formatSignedGp(item.netMargin)}
                  </span>
                  <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--text)]">
                    {item.score}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
