'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Star, X } from 'lucide-react';
import { OsrsItemIcon } from '@/components/OsrsItemIcon';
import { calculateGeTax } from '@/config/ge-tax-rules';
import {
  formatCompactNumber,
  formatGp,
  formatPercent,
  formatSignedGp,
} from '@/lib/ge-math';
import { computeItemSignals } from '@/lib/item-signals';
import type { MarketItem } from '@/lib/types';
import { ItemChart } from './ItemChart';

interface ItemDetailDrawerProps {
  item: MarketItem | null;
  isWatchlisted: boolean;
  onToggleWatchlist: (itemId: number) => void;
  onClose: () => void;
}

const TIER_STYLES: Record<MarketItem['tier'], string> = {
  Prime: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
  Strong: 'border-[var(--border)] bg-[var(--accent-bg)] text-[var(--text)]',
  Solid: 'border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]',
  Thin: 'border-[var(--border-subtle)] bg-[var(--canvas)] text-[var(--dim)]',
};

function computeBreakEvenSell(buyUnitPrice: number, itemId: number): number {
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

export function ItemDetailDrawer({
  item,
  isWatchlisted,
  onToggleWatchlist,
  onClose,
}: ItemDetailDrawerProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [chartHeight, setChartHeight] = useState(460);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const updateChartHeight = () => {
      if (typeof window === 'undefined') return;
      setChartHeight(Math.min(460, Math.max(300, Math.round(window.innerHeight * 0.6))));
    };
    updateChartHeight();
    window.addEventListener('resize', updateChartHeight);
    return () => window.removeEventListener('resize', updateChartHeight);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setCopiedKey(null);
  }, [item?.id]);

  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  const exactTax = useMemo(() => {
    if (!item) return null;
    const taxRes = calculateGeTax({
      side: 'sell',
      unitPrice: item.sellPrice,
      quantity: 1,
      itemId: item.id,
    });
    const netMargin = item.sellPrice - taxRes.taxPerItem - item.buyPrice;
    const roiPct = item.buyPrice > 0 ? (netMargin / item.buyPrice) * 100 : 0;
    const breakEven = computeBreakEvenSell(item.buyPrice, item.id);
    const label = taxRes.isExempt
      ? item.sellPrice < 50
        ? 'TAX-FREE (< 50 GP)'
        : 'TAX-EXEMPT ITEM'
      : taxRes.taxPerItem >= 5_000_000
      ? 'TAX: 5.00M CAP'
      : `TAX: ${formatGp(taxRes.taxPerItem)} (2%)`;
    return { taxRes, netMargin, roiPct, breakEven, label };
  }, [item]);

  const signalReport = useMemo(() => (item ? computeItemSignals(item) : null), [item]);

  if (!item || !exactTax || !signalReport) return null;

  const copyValue = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1400);
    } catch {
      // Clipboard API may be blocked in insecure contexts
    }
  };

  const wikiPageUrl = `https://oldschool.runescape.wiki/w/${encodeURIComponent(
    item.name.replace(/ /g, '_')
  )}`;

  const potential4h =
    item.buyLimit !== null ? exactTax.netMargin * item.buyLimit : item.potential4hProfit;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[var(--canvas)]/80 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${item.name} market details`}
    >
      <div
        className="flex h-full w-full flex-col overflow-y-auto border-l border-[var(--border)] bg-[var(--surface-glass)] p-4 shadow-2xl backdrop-blur-md sm:p-5 md:max-w-3xl"
        style={{
          paddingTop: 'max(1rem, env(safe-area-inset-top))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
          paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 rounded-[var(--radius-card)] border-b border-[var(--border)] bg-[var(--subtle)] p-3">
          <div className="flex min-w-0 items-center gap-3">
            <OsrsItemIcon icon={item.icon} name={item.name} size="var" framed className="p-1.5" />

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-base font-bold text-[var(--text)] uppercase">
                  {item.name}
                </h2>
                <span
                  className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 text-[10px] font-bold ${TIER_STYLES[signalReport.breakdown.tier]}`}
                >
                  {signalReport.breakdown.total} · {signalReport.breakdown.tier.toUpperCase()}
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                <span>ID #{item.id}</span>
                <span>·</span>
                <span>{item.members ? 'MEMBERS' : 'F2P'}</span>
                <span>·</span>
                <span>
                  4H LIMIT: {item.buyLimit ? formatCompactNumber(item.buyLimit) : 'UNKNOWN'}
                </span>
                <span>·</span>
                <span>B/E: {exactTax.breakEven.toLocaleString('en-US')} gp</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => copyValue('name', item.name)}
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-[11px] font-bold text-[var(--accent)] hover:border-[var(--accent)]"
            >
              {copiedKey === 'name' ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[var(--green)]" />
                  <span className="text-[var(--green)]">COPIED</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>COPY</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => onToggleWatchlist(item.id)}
              className={`rounded-[var(--radius-btn)] border p-1.5 ${
                isWatchlisted
                  ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                  : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--text)]'
              }`}
              title={isWatchlisted ? 'Remove from watchlist' : 'Add to watchlist'}
            >
              <Star className={`h-3.5 w-3.5 ${isWatchlisted ? 'fill-[var(--accent)]' : ''}`} />
            </button>

            <a
              href={wikiPageUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1.5 text-[var(--muted)] hover:text-[var(--text)]"
              title="Open on OSRS Wiki"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>

            <button
              type="button"
              onClick={onClose}
              className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1.5 text-[var(--muted)] hover:text-[var(--text)]"
              aria-label="Close drawer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 4-Card KPI Strip */}
        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <button
            type="button"
            onClick={() => copyValue('buy', String(item.buyPrice))}
            className="min-w-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-2.5 text-left hover:border-[var(--green)]"
          >
            <div className="flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>INSTA-SELL (BUY)</span>
              {copiedKey === 'buy' ? (
                <Check className="h-3 w-3 text-[var(--green)]" />
              ) : (
                <Copy className="h-3 w-3 text-[var(--dim)]" />
              )}
            </div>
            <div className="mt-1 text-sm font-bold break-words text-[var(--green)] tabular-nums">
              {formatGp(item.buyPrice)}
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--dim)] tabular-nums">
              {item.buyPrice.toLocaleString('en-US')} gp
            </div>
          </button>

          <button
            type="button"
            onClick={() => copyValue('sell', String(item.sellPrice))}
            className="min-w-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-2.5 text-left hover:border-[var(--accent)]"
          >
            <div className="flex items-center justify-between text-[10px] text-[var(--muted)]">
              <span>INSTA-BUY (SELL)</span>
              {copiedKey === 'sell' ? (
                <Check className="h-3 w-3 text-[var(--green)]" />
              ) : (
                <Copy className="h-3 w-3 text-[var(--dim)]" />
              )}
            </div>
            <div className="mt-1 text-sm font-bold break-words text-[var(--text)] tabular-nums">
              {formatGp(item.sellPrice)}
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--dim)] tabular-nums">
              {item.sellPrice.toLocaleString('en-US')} gp
            </div>
          </button>

          <div className="min-w-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-2.5">
            <div className="text-[10px] text-[var(--muted)]">MARGIN &amp; ROI</div>
            <div
              className={`mt-1 text-sm font-bold break-words tabular-nums ${
                exactTax.netMargin > 0
                  ? 'text-[var(--green)]'
                  : exactTax.netMargin < 0
                  ? 'text-[var(--red)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              {formatSignedGp(exactTax.netMargin)}{' '}
              <span className="text-[11px] font-normal text-[var(--muted)]">
                ({formatPercent(exactTax.roiPct)})
              </span>
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--dim)]">{exactTax.label}</div>
          </div>

          <div className="min-w-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-2.5">
            <div className="text-[10px] text-[var(--muted)]">4H MAX PROFIT</div>
            <div className="mt-1 text-sm font-bold break-words text-[var(--accent)] tabular-nums">
              {formatGp(potential4h)}
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--dim)]">
              {item.buyLimit ? `CAP: ${formatGp(item.buyPrice * item.buyLimit)}` : 'NO LIMIT DATA'}
            </div>
          </div>
        </div>

        {/* Full-Height Interactive Dual-Pane Chart */}
        <div className="mt-3 min-w-0">
          <ItemChart
            itemId={item.id}
            itemName={item.name}
            height={chartHeight}
            compact={false}
            buyLimit={item.buyLimit}
            activeBuyPrice={item.buyPrice}
            activeSellPrice={item.sellPrice}
            breakEvenPrice={exactTax.breakEven}
            liveBuyPrice={item.buyPrice}
            liveSellPrice={item.sellPrice}
          />
        </div>

        {/* 24h Stats */}
        <div className="mt-3 grid grid-cols-2 gap-2.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-3 text-xs sm:grid-cols-4">
          <div>
            <div className="text-[10px] text-[var(--muted)]">1H VOLUME</div>
            <div className="mt-1 font-bold text-[var(--text)] tabular-nums">
              {formatCompactNumber(item.volume1h)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[var(--muted)]">24H VOLUME</div>
            <div className="mt-1 font-bold text-[var(--text)] tabular-nums">
              {formatCompactNumber(item.volume24h)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[var(--muted)]">24H TREND</div>
            <div
              className={`mt-1 font-bold tabular-nums ${
                (item.change24hPct ?? 0) > 0
                  ? 'text-[var(--green)]'
                  : (item.change24hPct ?? 0) < 0
                  ? 'text-[var(--red)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              {item.change24hPct !== null
                ? `${formatSignedGp(item.change24hGp)} (${formatPercent(item.change24hPct)})`
                : '—'}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[var(--muted)]">HIGH ALCH</div>
            <div className="mt-1 font-bold text-[var(--accent)] tabular-nums">
              {item.highAlch ? `${formatGp(item.highAlch)} gp` : '—'}
            </div>
          </div>
        </div>

        <p className="mt-3 text-[10px] text-[var(--dim)]">
          OSRS WIKI REAL-TIME API · DISPLAY &amp; ANALYSIS ONLY · NO GAME CLIENT AUTOMATION.
        </p>
      </div>
    </div>
  );
}
