'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Ban, Check, Link2 } from 'lucide-react';
import { FormattedNumberInput } from '@/components/FormattedNumberInput';
import { formatCompactNumber, formatGp, formatSignedGp, getWikiIconUrl } from '@/lib/ge-math';
import { resolveItemIconFile } from '@/lib/portfolio-analytics';

export interface LedgerMatchItem {
  id: string;
  accountName: string;
  itemId: number;
  itemName: string;
  buyTransactionId: string | null;
  sellTransactionId: string;
  quantity: number;
  buyCostTotal: number | null;
  sellGrossTotal: number;
  taxTotal: number;
  sellNetTotal: number;
  netProfit: number | null;
  status: 'matched' | 'needs_review' | 'confirmed' | 'ignored';
  reviewReason: string | null;
  openedAt: string | null;
  closedAt: string;
  resolvedAt: string | null;
}

export interface LedgerOpenBuyItem {
  id: string;
  accountName: string;
  itemId: number;
  itemName: string;
  quantity: number;
  remainingQty: number;
  unitPrice: number;
  netTotal: number;
  occurredAt: string;
}

interface ConfirmMatchesPanelProps {
  needsReview: LedgerMatchItem[];
  openBuys: LedgerOpenBuyItem[];
  iconLookup?: ReadonlyMap<number, string>;
  onResolved: () => void;
}

function ReviewItemIcon({ iconFile, itemName }: { iconFile: string; itemName: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [iconFile]);

  return (
    <span className="osrs-item-icon-frame flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border">
      {!failed ? (
        <img
          src={getWikiIconUrl(iconFile)}
          alt={itemName}
          width={22}
          height={22}
          loading="lazy"
          className="osrs-item-icon h-5 w-5 object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="font-mono text-[9px] font-bold text-[var(--gold)] uppercase">
          {itemName.slice(0, 2)}
        </span>
      )}
    </span>
  );
}

export function ConfirmMatchesPanel({
  needsReview,
  openBuys,
  iconLookup,
  onResolved,
}: ConfirmMatchesPanelProps) {
  const [manualPrices, setManualPrices] = useState<Record<string, string>>({});
  const [selectedBuys, setSelectedBuys] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (needsReview.length === 0) {
    return null;
  }

  const submitResolution = async (
    matchId: string,
    payload:
      | { action: 'manual_buy_price'; buyUnitPrice: number }
      | { action: 'link_buy'; buyTransactionId: string }
      | { action: 'ignore' }
  ) => {
    setBusyId(matchId);
    setError(null);
    try {
      const res = await fetch(`/api/bookkeeping/matches/${matchId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      let json: { error?: string } | null = null;
      try {
        json = (await res.json()) as { error?: string };
      } catch {
        json = null;
      }
      if (!res.ok) {
        throw new Error(json?.error ?? `HTTP ${res.status}`);
      }
      onResolved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve match');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--red-border)] bg-[var(--surface-glass)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--red-border)] bg-[var(--red-bg)] px-4 py-2">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-[var(--red)]" />
          <div>
            <h2 className="text-xs font-bold tracking-wider text-[var(--red)] uppercase">
              CONFIRM / FIX UNCLEAR SELLS ({needsReview.length})
            </h2>
            <p className="text-[11px] text-[var(--muted)]">
              Unmatched sells from bank/loot or pre-import buys. Link a buy, enter paid GP, or ignore.
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="m-3 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
          {error}
        </div>
      )}

      <div className="space-y-2.5 p-3">
        {needsReview.map((match) => {
          const matchingBuys = openBuys.filter(
            (b) => b.accountName === match.accountName && b.itemId === match.itemId
          );
          const storedBuyId = selectedBuys[match.id];
          const selectedBuyId =
            storedBuyId && matchingBuys.some((b) => b.id === storedBuyId)
              ? storedBuyId
              : (matchingBuys[0]?.id ?? '');
          const rawPrice = manualPrices[match.id] ?? '';
          const parsedUnitBuy = Number(rawPrice.replace(/,/g, '').trim());
          const isPriceValid =
            rawPrice.trim() !== '' &&
            Number.isSafeInteger(parsedUnitBuy) &&
            parsedUnitBuy >= 0 &&
            Number.isSafeInteger(parsedUnitBuy * match.quantity);
          const previewProfit = isPriceValid
            ? match.sellNetTotal - parsedUnitBuy * match.quantity
            : null;
          const sellUnitPrice =
            match.quantity > 0 ? Math.round(match.sellGrossTotal / match.quantity) : 0;
          const iconFile = resolveItemIconFile(match.itemId, match.itemName, iconLookup);
          const isBusy = busyId === match.id;

          return (
            <div
              key={match.id}
              className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <ReviewItemIcon iconFile={iconFile} itemName={match.itemName} />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-[var(--text)]">{match.itemName}</span>
                      <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                        {match.accountName}
                      </span>
                      <span className="rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-1.5 py-0.5 text-[10px] text-[var(--red)]">
                        {match.reviewReason ?? 'unmatched_sell'}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--muted)] tabular-nums">
                      Sold {formatCompactNumber(match.quantity)} @ {formatGp(sellUnitPrice)} gp ·
                      Net: <span className="text-[var(--accent)]">{formatGp(match.sellNetTotal)}</span>{' '}
                      (Tax {formatGp(match.taxTotal)}) ·{' '}
                      {new Date(match.closedAt).toLocaleString()}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => submitResolution(match.id, { action: 'ignore' })}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] px-2 py-1 text-[11px] font-bold text-[var(--muted)] hover:border-[var(--red)] hover:text-[var(--red)] disabled:opacity-50"
                >
                  <Ban className="h-3 w-3" />
                  <span>NOT A FLIP</span>
                </button>
              </div>

              <div className="mt-2.5 grid gap-2.5 border-t border-[var(--border-subtle)] pt-2.5 md:grid-cols-2">
                <div className="flex flex-wrap items-center gap-2">
                  <FormattedNumberInput
                    value={rawPrice}
                    onValueChange={(val) =>
                      setManualPrices((prev) => ({ ...prev, [match.id]: val }))
                    }
                    placeholder="Buy GP / unit (e.g. 1.5m)"
                    className="w-44 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] px-2.5 py-1 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={isBusy || !isPriceValid}
                    onClick={() =>
                      submitResolution(match.id, {
                        action: 'manual_buy_price',
                        buyUnitPrice: parsedUnitBuy,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--green)] disabled:opacity-40"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>CONFIRM</span>
                  </button>
                  {previewProfit !== null && (
                    <span
                      className={`text-xs font-bold tabular-nums ${
                        previewProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                      }`}
                    >
                      NET: {formatSignedGp(previewProfit)}
                    </span>
                  )}
                </div>

                {matchingBuys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedBuyId}
                      onChange={(e) =>
                        setSelectedBuys((prev) => ({ ...prev, [match.id]: e.target.value }))
                      }
                      className="max-w-xs flex-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] px-2 py-1 text-xs text-[var(--accent)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      {matchingBuys.map((b) => (
                        <option key={b.id} value={b.id}>
                          {formatCompactNumber(b.remainingQty)} avail @ {formatGp(b.unitPrice)} gp
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={isBusy || !selectedBuyId}
                      onClick={() =>
                        submitResolution(match.id, {
                          action: 'link_buy',
                          buyTransactionId: selectedBuyId,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--accent-bg)] px-2.5 py-1 text-[11px] font-bold text-[var(--text)] disabled:opacity-40"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      <span>LINK BUY</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
