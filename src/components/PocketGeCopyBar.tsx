'use client';

import { useCallback, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { formatGp, formatCompactNumber } from '@/lib/ge-math';

export interface PocketGeCopyBarProps {
  /** Item name as shown in GE search. */
  itemName: string;
  /** Recommended buy offer price (GP). */
  buyPrice: number;
  /** Recommended quantity to buy. */
  quantity: number;
  /** Recommended sell offer price (GP). */
  sellPrice: number;
  /** Optional buy limit for context. */
  buyLimit: number | null;
}

export function PocketGeCopyBar({
  itemName,
  buyPrice,
  quantity,
  sellPrice,
  buyLimit,
}: PocketGeCopyBarProps) {
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCopy = useCallback(async () => {
    const buyLabel = buyPrice > 0 ? formatGp(buyPrice) : '--';
    const sellLabel = sellPrice > 0 ? formatGp(sellPrice) : '--';
    const qtyLabel = formatCompactNumber(quantity);
    const limitLabel =
      buyLimit !== null && buyLimit > 0 ? ` / limit ${formatCompactNumber(buyLimit)}` : '';

    const text =
      `${itemName}\n` +
      `BUY  ${buyLabel.padStart(10)}  x${qtyLabel}${limitLabel}\n` +
      `SELL ${sellLabel.padStart(10)}`;

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable or blocked — silent fail.
    }
  }, [itemName, buyPrice, quantity, sellPrice, buyLimit]);

  return (
    <div
      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5"
    >
      <div className="flex flex-col sm:flex-row items-center gap-2.5 font-mono text-xs tabular-nums">
        <div className="flex items-center gap-1">
          <span className="text-[var(--muted)] uppercase tracking-wider text-[10px]">
            ITEM
          </span>
          <span className="text-[var(--text)] font-bold truncate max-w-[200px]">
            {itemName}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <span className="text-[var(--muted)] uppercase tracking-wider text-[10px]">
            BUY
          </span>
          <span className={`font-bold ${buyPrice > 0 ? 'text-[var(--green)]' : 'text-[var(--muted)]'}`}>
            {formatGp(buyPrice)}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <span className="text-[var(--muted)] uppercase tracking-wider text-[10px]">
            QTY
          </span>
          <span className="font-bold text-[var(--accent)]">
            {formatCompactNumber(quantity)}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <span className="text-[var(--muted)] uppercase tracking-wider text-[10px]">
            SELL
          </span>
          <span className={`font-bold ${sellPrice > 0 ? 'text-[var(--green)]' : 'text-[var(--muted)]'}`}>
            {formatGp(sellPrice)}
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={handleCopy}
        title="Copy item, buy price, quantity and sell price to clipboard for manual entry into the GE"
        className={`shrink-0 inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border min-h-[36px] px-2.5 py-1.5 font-bold text-[11px] transition ${
          copied
            ? 'border-[var(--green)] bg-[var(--green-bg)] text-[var(--green)]'
            : 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)] hover:border-[var(--accent)]'
        }`}
      >
        {copied ? (
          <Check className="h-3 w-3" />
        ) : (
          <Copy className="h-3 w-3" />
        )}
        <span className="font-bold uppercase">{copied ? 'COPIED' : 'COPY GE OFFER'}</span>
      </button>
    </div>
  );
}
