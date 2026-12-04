'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Maximize2, Send, Share2, Star, X } from 'lucide-react';
import { FormattedNumberInput } from '@/components/FormattedNumberInput';
import { calculateGeTax } from '@/config/ge-tax-rules';
import {
  formatCompactNumber,
  formatGp,
  formatPercent,
  formatSignedGp,
  getWikiIconUrl,
} from '@/lib/ge-math';
import { computeItemSignals } from '@/lib/item-signals';
import { sendFlipToRuneLite } from '@/lib/runelite-bridge';
import type { MarketItem } from '@/lib/types';
import { ItemChart } from './ItemChart';
import { ShareItemModal } from './ShareItemModal';

interface LiveDeskPanelProps {
  item: MarketItem;
  isWatchlisted: boolean;
  cashStackCap: number | null;
  onToggleWatchlist: (itemId: number) => void;
  onOpenFullDrawer: () => void;
}

function computeBreakEvenSell(buyUnitPrice: number, itemId: number): number {
  if (!Number.isFinite(buyUnitPrice) || buyUnitPrice <= 0) return 0;
  const safeBuy = Math.floor(buyUnitPrice);
  const exemptCheck = calculateGeTax({
    side: 'sell',
    unitPrice: safeBuy,
    quantity: 1,
    itemId,
  });
  if (exemptCheck.isExempt) {
    return safeBuy;
  }
  let p =
    safeBuy >= 245_000_000
      ? safeBuy + 5_000_000
      : Math.ceil((safeBuy * 100) / 98);
  while (
    p > safeBuy &&
    calculateGeTax({ side: 'sell', unitPrice: p - 1, quantity: 1, itemId }).netTotal >= safeBuy
  ) {
    p -= 1;
  }
  return p;
}

export function LiveDeskPanel({
  item,
  isWatchlisted,
  cashStackCap,
  onToggleWatchlist,
  onOpenFullDrawer,
}: LiveDeskPanelProps) {
  const [buyInput, setBuyInput] = useState<string>('');
  const [sellInput, setSellInput] = useState<string>('');
  const [qtyInput, setQtyInput] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [bridgeErrorCode, setBridgeErrorCode] = useState<number | null>(null);
  const bridgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const latestItemRef = useRef(item);
  latestItemRef.current = item;

  useEffect(() => {
    return () => {
      if (bridgeTimerRef.current) clearTimeout(bridgeTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const current = latestItemRef.current;
    const limit = current.buyLimit && current.buyLimit > 0 ? current.buyLimit : 100;
    const capQty =
      cashStackCap && current.buyPrice > 0
        ? Math.max(1, Math.floor(cashStackCap / current.buyPrice))
        : limit;
    const defaultQty = Math.max(1, Math.min(limit, capQty));

    setBuyInput(String(current.buyPrice));
    setSellInput(String(current.sellPrice));
    setQtyInput(String(defaultQty));
    setCopiedKey(null);
    if (bridgeTimerRef.current) {
      clearTimeout(bridgeTimerRef.current);
      bridgeTimerRef.current = null;
    }
    setBridgeStatus('idle');
    setBridgeError(null);
    setBridgeErrorCode(null);
  }, [item.id, cashStackCap]);

  const copyValue = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1300);
    } catch {
      // Ignore clipboard failures
    }
  };

  const parsedBuy = Math.floor(Number(buyInput.replace(/,/g, '').trim()));
  const parsedSell = Math.floor(Number(sellInput.replace(/,/g, '').trim()));
  const parsedQty = Math.floor(Number(qtyInput.replace(/,/g, '').trim()));

  const ticket = useMemo(() => {
    const valid =
      Number.isSafeInteger(parsedBuy) &&
      parsedBuy > 0 &&
      Number.isSafeInteger(parsedSell) &&
      parsedSell > 0 &&
      Number.isSafeInteger(parsedQty) &&
      parsedQty > 0;
    if (!valid) return null;

    const capitalIn = parsedBuy * parsedQty;
    if (!Number.isSafeInteger(capitalIn)) return null;

    const taxRes = calculateGeTax({
      side: 'sell',
      unitPrice: parsedSell,
      quantity: parsedQty,
      itemId: item.id,
    });
    if (
      !Number.isSafeInteger(taxRes.grossTotal) ||
      !Number.isSafeInteger(taxRes.netTotal)
    ) {
      return null;
    }
    const netProfit = taxRes.netTotal - capitalIn;
    if (!Number.isSafeInteger(netProfit)) return null;
    const roiPct = capitalIn > 0 ? (netProfit / capitalIn) * 100 : 0;
    const breakEven = computeBreakEvenSell(parsedBuy, item.id);
    const taxTag = taxRes.isExempt
      ? 'EXEMPT'
      : taxRes.taxPerItem >= 5_000_000
      ? '5M CAP'
      : '2%';

    return {
      taxRes,
      capitalIn,
      netProfit,
      roiPct,
      breakEven,
      taxTag,
    };
  }, [parsedBuy, parsedSell, parsedQty, item.id]);

  const wikiPageUrl = `https://oldschool.runescape.wiki/w/${encodeURIComponent(
    item.name.replace(/ /g, '_')
  )}`;

  const isExemptItem =
    calculateGeTax({
      side: 'sell',
      unitPrice: Math.max(1, item.sellPrice),
      quantity: 1,
      itemId: item.id,
    }).isExempt;

  const signalReport = useMemo(() => computeItemSignals(item), [item]);

  const verdictChip =
    item.netMargin <= 0
      ? { label: 'THIN', cls: 'border-[var(--red)] bg-[var(--canvas)] text-[var(--red)]' }
      : isExemptItem
      ? { label: 'TAX-FREE', cls: 'border-[var(--green)] bg-[var(--green-bg)] text-[var(--green)]' }
      : { label: 'ACTIVE', cls: 'border-[var(--green)] bg-[var(--green-bg)] text-[var(--green)]' };

  const bridgeButtonLabel =
    bridgeStatus === 'sending'
      ? 'SENDING...'
      : bridgeStatus === 'sent'
        ? 'SENT TO RUNELITE'
        : bridgeStatus === 'error'
          ? bridgeErrorCode === 401
            ? 'INVALID TOKEN'
            : bridgeErrorCode === 403
              ? 'ORIGIN BLOCKED'
              : 'BRIDGE ERROR'
          : 'SEND TO RUNELITE';

  return (
    <div className="grid min-w-0 w-full grid-cols-1 gap-3 lg:grid-cols-12">
      {/* Left: Item Chart & Quote */}
      <section className="min-w-0 w-full rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-md lg:col-span-7">
        {/* Title Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <img
              src={getWikiIconUrl(item.icon)}
              alt={item.name}
              style={{ width: 'var(--item-icon-size)', height: 'var(--item-icon-size)' }}
              className="osrs-item-icon shrink-0 object-contain"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
            <h2 className="truncate text-xs font-bold tracking-wider text-[var(--accent)] uppercase">
              {item.name}
            </h2>
          </div>

          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1 text-[10px]">
            <span
              className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-bold ${verdictChip.cls}`}
              title={
                verdictChip.label === 'THIN'
                  ? 'Net margin after 2% GE tax is <= 0 GP'
                  : verdictChip.label === 'TAX-FREE'
                  ? 'Exempt from 2% OSRS GE sell tax'
                  : 'Positive post-tax flip margin'
              }
            >
              {verdictChip.label}
            </span>
            <button
              type="button"
              disabled={bridgeStatus === 'sending'}
              onClick={async () => {
                setBridgeStatus('sending');
                setBridgeError(null);
                setBridgeErrorCode(null);
                const sendBuy =
                  Number.isSafeInteger(parsedBuy) && parsedBuy > 0 ? parsedBuy : item.buyPrice;
                const sendSell =
                  Number.isSafeInteger(parsedSell) && parsedSell > 0 ? parsedSell : item.sellPrice;
                const sendQty = Number.isSafeInteger(parsedQty) && parsedQty >= 1 ? parsedQty : 1;
                const res = await sendFlipToRuneLite({
                  itemId: item.id,
                  itemName: item.name,
                  buyPrice: sendBuy,
                  sellPrice: sendSell,
                  quantity: sendQty,
                  side: 'buy',
                });
                if (res.ok) {
                  setBridgeStatus('sent');
                  setBridgeError(null);
                  setBridgeErrorCode(null);
                  if (bridgeTimerRef.current) clearTimeout(bridgeTimerRef.current);
                  bridgeTimerRef.current = setTimeout(() => setBridgeStatus('idle'), 3000);
                } else {
                  setBridgeStatus('error');
                  setBridgeError(res.error ?? 'Failed to reach RuneLite local bridge.');
                  setBridgeErrorCode(res.status ?? null);
                  if (bridgeTimerRef.current) clearTimeout(bridgeTimerRef.current);
                  bridgeTimerRef.current = setTimeout(() => setBridgeStatus('idle'), 5000);
                }
              }}
              className={`inline-flex items-center gap-1 rounded-[var(--radius-btn)] border px-2 py-0.5 font-bold transition ${
                bridgeStatus === 'sent'
                  ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                  : bridgeStatus === 'error'
                    ? 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]'
                    : 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)] hover:opacity-90'
              }`}
              title={
                bridgeError ??
                "Send this item's Buy/Sell price & Qty directly to the GE Terminal RuneLite plugin (configure port & token in Settings)"
              }
            >
              <Send className="h-3 w-3" />
              <span>{bridgeButtonLabel}</span>
            </button>
            <button
              type="button"
              onClick={() => copyValue('name', item.name)}
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[var(--muted)] hover:text-[var(--text)]"
              title="Copy exact item name to clipboard for GE search"
            >
              {copiedKey === 'name' ? (
                <Check className="h-3 w-3 text-[var(--green)]" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>{copiedKey === 'name' ? 'COPIED' : 'COPY'}</span>
            </button>
            <button
              type="button"
              onClick={() => onToggleWatchlist(item.id)}
              className={`inline-flex items-center gap-1 rounded-[var(--radius-btn)] border px-1.5 py-0.5 ${
                isWatchlisted
                  ? 'border-[var(--accent)] bg-[var(--border-subtle)] text-[var(--text)]'
                  : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--text)]'
              }`}
              title={isWatchlisted ? 'Remove item from your Watchlist' : 'Pin item to your Watchlist'}
            >
              <Star className={`h-3 w-3 ${isWatchlisted ? 'fill-[var(--accent)]' : ''}`} />
              <span>WATCH</span>
            </button>
            <a
              href={wikiPageUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[var(--muted)] hover:text-[var(--text)]"
              title="Open this item's OSRS Wiki page in a new tab"
            >
              <ExternalLink className="h-3 w-3" />
              <span>WIKI</span>
            </a>
            <button
              type="button"
              onClick={() => setIsShareOpen(true)}
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              title="Open Share Flip Card modal (PNG, Discord caption & direct link)"
            >
              <Share2 className="h-3 w-3" />
              <span>SHARE</span>
            </button>
            <button
              type="button"
              onClick={onOpenFullDrawer}
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--border-subtle)] px-1.5 py-0.5 text-[var(--text)] hover:border-[var(--accent)]"
              title="Open full-height expanded chart & item detail drawer"
            >
              <Maximize2 className="h-3 w-3" />
              <span>EXPAND</span>
            </button>
          </div>
        </div>

        {bridgeError && (
          <div className="flex items-start justify-between gap-2 border-b border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-1.5 text-[11px] text-[var(--red)]">
            <span>RuneLite Bridge: {bridgeError}</span>
            <button
              type="button"
              onClick={() => setBridgeError(null)}
              aria-label="Dismiss RuneLite bridge error"
              className="shrink-0 rounded p-0.5 text-[var(--red)] hover:opacity-75"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="min-w-0 p-2.5">
          <ItemChart
            itemId={item.id}
            itemName={item.name}
            height={350}
            compact
            buyLimit={item.buyLimit}
            activeBuyPrice={Number.isSafeInteger(parsedBuy) && parsedBuy > 0 ? parsedBuy : null}
            activeSellPrice={Number.isSafeInteger(parsedSell) && parsedSell > 0 ? parsedSell : null}
            breakEvenPrice={ticket?.breakEven ?? null}
            liveBuyPrice={item.buyPrice}
            liveSellPrice={item.sellPrice}
          />

          {/* Metrics Footer Strip */}
          <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
              <div className="text-[10px] text-[var(--muted)]">BUY</div>
              <div className="mt-0.5 font-bold text-[var(--green)] tabular-nums">
                {formatGp(item.buyPrice)}
              </div>
            </div>
            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
              <div className="text-[10px] text-[var(--muted)]">SELL</div>
              <div className="mt-0.5 font-bold text-[var(--text)] tabular-nums">
                {formatGp(item.sellPrice)}
              </div>
            </div>
            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
              <div className="text-[10px] text-[var(--muted)]">MARGIN</div>
              <div
                className={`mt-0.5 font-bold tabular-nums ${
                  item.netMargin >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                }`}
              >
                {formatSignedGp(item.netMargin)}{' '}
                <span className="text-[10px] font-normal text-[var(--muted)]">
                  ({formatPercent(item.roiPct)})
                </span>
              </div>
            </div>
            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
              <div className="text-[10px] text-[var(--muted)]">
                4H MAX {item.buyLimit ? `· ${formatCompactNumber(item.buyLimit)}` : ''}
              </div>
              <div className="mt-0.5 font-bold text-[var(--accent)] tabular-nums">
                {formatGp(item.potential4hProfit)}
              </div>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-[10px] text-[var(--muted)]">
            <span>
              1H <strong className="text-[var(--accent)]">{formatCompactNumber(item.volume1h)}</strong> ·
              24H <strong className="text-[var(--accent)]">{formatCompactNumber(item.volume24h)}</strong>
            </span>
            <span>
              24H{' '}
              <strong
                className={
                  (item.change24hPct ?? 0) >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                }
              >
                {item.change24hPct !== null ? formatPercent(item.change24hPct) : '—'}
              </strong>{' '}
              · SCORE{' '}
              <strong className="text-[var(--text)]">
                {signalReport.breakdown.total} ({signalReport.breakdown.tier})
              </strong>
            </span>
          </div>
        </div>
      </section>

      {/* Right: Order Ticket */}
      <section className="flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-md lg:col-span-5">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-1.5">
          <h2 className="text-xs font-bold tracking-wider text-[var(--accent)] uppercase">
            ORDER TICKET
          </h2>
        </div>

        <div className="flex flex-1 flex-col justify-between p-3">
          <div className="space-y-3">
            {/* Big Obvious Target Buy / Target Sell Pills with Steppers */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-[var(--radius-btn)] border border-[var(--buy-border)] bg-[var(--buy-bg)] p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] font-bold tracking-wider text-[var(--buy-fg)] uppercase">
                  <span className="shrink-0">TARGET BUY</span>
                  <span className="shrink-0 font-mono opacity-80">INSTA-SELL</span>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={(e) => {
                      const mult = e.ctrlKey || e.metaKey ? 100 : e.shiftKey ? 10 : 1;
                      const cur = Math.max(1, Math.round(Number(buyInput) || item.buyPrice));
                      setBuyInput(String(Math.max(1, cur - mult)));
                    }}
                    title="Decrease buy price (-1 gp, Shift: -10, Ctrl: -100)"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--buy-border)] bg-[var(--canvas)] font-mono text-xs font-bold text-[var(--buy-fg)] hover:opacity-80"
                  >
                    −
                  </button>
                  <span className="min-w-0 flex-1 truncate text-center font-mono text-sm font-extrabold text-[var(--text)] tabular-nums">
                    {formatGp(Math.max(0, Math.round(Number(buyInput) || item.buyPrice)))}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      const mult = e.ctrlKey || e.metaKey ? 100 : e.shiftKey ? 10 : 1;
                      const cur = Math.max(1, Math.round(Number(buyInput) || item.buyPrice));
                      setBuyInput(String(cur + mult));
                    }}
                    title="Increase buy price (+1 gp, Shift: +10, Ctrl: +100)"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--buy-border)] bg-[var(--canvas)] font-mono text-xs font-bold text-[var(--buy-fg)] hover:opacity-80"
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="rounded-[var(--radius-btn)] border border-[var(--sell-border)] bg-[var(--sell-bg)] p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] font-bold tracking-wider text-[var(--sell-fg)] uppercase">
                  <span className="shrink-0">TARGET SELL</span>
                  <span className="shrink-0 font-mono opacity-80">INSTA-BUY</span>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={(e) => {
                      const mult = e.ctrlKey || e.metaKey ? 100 : e.shiftKey ? 10 : 1;
                      const cur = Math.max(1, Math.round(Number(sellInput) || item.sellPrice));
                      setSellInput(String(Math.max(1, cur - mult)));
                    }}
                    title="Decrease sell price (-1 gp, Shift: -10, Ctrl: -100)"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--sell-border)] bg-[var(--canvas)] font-mono text-xs font-bold text-[var(--sell-fg)] hover:opacity-80"
                  >
                    −
                  </button>
                  <span className="min-w-0 flex-1 truncate text-center font-mono text-sm font-extrabold text-[var(--text)] tabular-nums">
                    {formatGp(Math.max(0, Math.round(Number(sellInput) || item.sellPrice)))}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      const mult = e.ctrlKey || e.metaKey ? 100 : e.shiftKey ? 10 : 1;
                      const cur = Math.max(1, Math.round(Number(sellInput) || item.sellPrice));
                      setSellInput(String(cur + mult));
                    }}
                    title="Increase sell price (+1 gp, Shift: +10, Ctrl: +100)"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--sell-border)] bg-[var(--canvas)] font-mono text-xs font-bold text-[var(--sell-fg)] hover:opacity-80"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            {/* Clearly Stated After-Tax Profit Margin Bar */}
            {ticket && (() => {
              const qtyNum = Math.max(1, Math.round(Number(qtyInput) || 1));
              const netPerUnit = Math.round(ticket.netProfit / qtyNum);
              return (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3 py-2 font-mono text-[11px] tabular-nums">
                  <div>
                    <span className="text-[var(--muted)]">Net / ea: </span>
                    <strong
                      className={
                        netPerUnit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                      }
                    >
                      {formatSignedGp(netPerUnit)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[var(--muted)]">Tax / ea: </span>
                    <strong className="text-[var(--red)]">
                      -{formatGp(ticket.taxRes.taxPerItem)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[var(--muted)]">Total: </span>
                    <strong
                      className={
                        ticket.netProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                      }
                    >
                      {formatSignedGp(ticket.netProfit)}
                    </strong>
                  </div>
                </div>
              );
            })()}

            {/* Signal Badges & Unified Score Breakdown */}
            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                  SIGNALS &amp; RATING
                </span>
                <span className="rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--accent-fg)] tabular-nums">
                  {signalReport.breakdown.total}/100 · {signalReport.breakdown.tier}
                </span>
              </div>
              {signalReport.badges.length > 0 && (
                <div className="space-y-1">
                  {signalReport.badges.map((b) => (
                    <div key={b.id} className="flex items-start gap-1.5 text-[10px]">
                      <span
                        className={`shrink-0 rounded-[4px] border px-1 py-px font-mono text-[9px] font-bold ${
                          b.tone === 'buy'
                            ? 'border-[var(--buy-border)] bg-[var(--buy-bg)] text-[var(--buy-fg)]'
                            : b.tone === 'sell'
                              ? 'border-[var(--sell-border)] bg-[var(--sell-bg)] text-[var(--sell-fg)]'
                              : b.tone === 'danger'
                                ? 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]'
                                : 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                        }`}
                      >
                        {b.label}
                      </span>
                      <span className="min-w-0 leading-snug break-words text-[var(--muted)]">{b.reason}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-3 gap-1.5 border-t border-[var(--border-subtle)] pt-1.5 font-mono text-[10px] tabular-nums">
                {signalReport.breakdown.factors.map((f) => (
                  <div
                    key={f.label}
                    title={f.detail}
                    className="rounded-[var(--radius-btn)] bg-[var(--subtle)] px-2 py-1"
                  >
                    <div className="text-[9px] text-[var(--muted)]">{f.label}</div>
                    <div className="font-bold text-[var(--text)]">
                      {f.score}/{f.max}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Editable Inputs */}
            <div className="grid grid-cols-3 gap-2">
              <label className="block min-w-0 text-[10px] text-[var(--muted)]">
                BUY
                <FormattedNumberInput
                  value={buyInput}
                  onValueChange={setBuyInput}
                  placeholder="e.g. 1.5m"
                  className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1.5 text-xs font-bold text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
                />
              </label>

              <label className="block min-w-0 text-[10px] text-[var(--muted)]">
                SELL
                <FormattedNumberInput
                  value={sellInput}
                  onValueChange={setSellInput}
                  placeholder="e.g. 1.6m"
                  className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1.5 text-xs font-bold text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
                />
              </label>

              <label className="block min-w-0 text-[10px] text-[var(--muted)]">
                QTY
                <FormattedNumberInput
                  value={qtyInput}
                  onValueChange={setQtyInput}
                  placeholder="e.g. 1k"
                  className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1.5 text-xs font-bold text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
                />
              </label>
            </div>

            {/* 4-Card Output Grid */}
            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2">
                <div className="text-[10px] text-[var(--muted)]">PROFIT</div>
                <div
                  className={`mt-1 text-sm font-bold break-words tabular-nums ${
                    ticket
                      ? ticket.netProfit >= 0
                        ? 'text-[var(--green)]'
                        : 'text-[var(--red)]'
                      : 'text-[var(--dim)]'
                  }`}
                >
                  {ticket ? formatSignedGp(ticket.netProfit) : '--'}
                </div>
              </div>

              <div className="min-w-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2">
                <div className="text-[10px] text-[var(--muted)]">ROI %</div>
                <div
                  className={`mt-1 text-sm font-bold break-words tabular-nums ${
                    ticket
                      ? ticket.roiPct >= 0
                        ? 'text-[var(--green)]'
                        : 'text-[var(--red)]'
                      : 'text-[var(--dim)]'
                  }`}
                >
                  {ticket ? formatPercent(ticket.roiPct) : '--'}
                </div>
              </div>

              <div className="min-w-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2">
                <div className="text-[10px] text-[var(--muted)]">
                  TAX {ticket ? `(${ticket.taxTag})` : ''}
                </div>
                <div className="mt-1 text-sm font-bold break-words text-[var(--accent)] tabular-nums">
                  {ticket ? `-${formatGp(ticket.taxRes.taxTotal)}` : '--'}
                </div>
              </div>

              <div className="min-w-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2">
                <div className="text-[10px] text-[var(--muted)]">BREAK-EVEN</div>
                <div className="mt-1 text-sm font-bold break-words text-[var(--text)] tabular-nums">
                  {ticket ? `${ticket.breakEven.toLocaleString('en-US')} gp` : '--'}
                </div>
              </div>
            </div>
          </div>

          {/* Copy Price Actions + Capital Footer */}
          <div className="mt-3 space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
            <div className="grid grid-cols-2 gap-2 text-xs">
              <button
                type="button"
                onClick={() => copyValue('buy', String(parsedBuy > 0 ? parsedBuy : item.buyPrice))}
                className="flex min-w-0 items-center justify-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--green)] bg-[var(--green-bg)] px-2.5 py-1.5 font-bold text-[var(--green)] transition hover:brightness-110"
              >
                {copiedKey === 'buy' ? <Check className="h-3.5 w-3.5 shrink-0" /> : <Copy className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">
                  {copiedKey === 'buy' ? 'COPIED' : `COPY BUY ${formatGp(parsedBuy > 0 ? parsedBuy : item.buyPrice)}`}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  copyValue('sell', String(parsedSell > 0 ? parsedSell : item.sellPrice))
                }
                className="flex min-w-0 items-center justify-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1.5 font-bold text-[var(--text)] transition hover:border-[var(--accent)]"
              >
                {copiedKey === 'sell' ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--green)]" /> : <Copy className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">
                  {copiedKey === 'sell'
                    ? 'COPIED'
                    : `COPY SELL ${formatGp(parsedSell > 0 ? parsedSell : item.sellPrice)}`}
                </span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--muted)] tabular-nums">
              <span>
                COST:{' '}
                <strong className="text-[var(--accent)]">
                  {ticket ? formatGp(ticket.capitalIn) : '--'}
                </strong>
              </span>
              <span>
                NET:{' '}
                <strong className="text-[var(--accent)]">
                  {ticket ? formatGp(ticket.taxRes.netTotal) : '--'}
                </strong>
              </span>
              <span>
                TAX/EA:{' '}
                <strong className="text-[var(--accent)]">
                  {ticket ? `${ticket.taxRes.taxPerItem.toLocaleString('en-US')} gp` : '--'}
                </strong>
              </span>
            </div>
          </div>
        </div>
      </section>
      <ShareItemModal
        item={item}
        isOpen={isShareOpen}
        onClose={() => setIsShareOpen(false)}
      />
    </div>
  );
}
