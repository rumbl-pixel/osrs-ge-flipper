'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Plus, Search, Smartphone } from 'lucide-react';
import { FormattedNumberInput } from '@/components/FormattedNumberInput';
import { OsrsItemIcon } from '@/components/OsrsItemIcon';
import { calculateGeTax } from '@/config/ge-tax-rules';
import { formatGp } from '@/lib/ge-math';
import type { MarketItem } from '@/lib/types';

const LAST_ACCOUNT_KEY = 'osrs_ge_last_account_v1';

interface MobileQuickLogFormProps {
  accounts: string[];
  marketItems: MarketItem[];
  defaultAccount?: string;
  onLogged: () => void;
}

function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `mob-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function MobileQuickLogForm({
  accounts,
  marketItems,
  defaultAccount,
  onLogged,
}: MobileQuickLogFormProps) {
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [accountName, setAccountName] = useState<string>('main');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const [itemIdInput, setItemIdInput] = useState<string>('');
  const [itemNameInput, setItemNameInput] = useState<string>('');
  const [quantityInput, setQuantityInput] = useState<string>('');
  const [unitPriceInput, setUnitPriceInput] = useState<string>('');
  const [clientRequestId, setClientRequestId] = useState<string>(() => generateRequestId());

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const hasUserEditedAccountRef = useRef(false);
  const hasInitializedAccountRef = useRef(false);
  const firstAccount = accounts[0] ?? '';

  useEffect(() => {
    if (defaultAccount && defaultAccount !== 'all') {
      hasUserEditedAccountRef.current = false;
      hasInitializedAccountRef.current = true;
      setAccountName(defaultAccount);
      return;
    }
    if (hasUserEditedAccountRef.current || hasInitializedAccountRef.current) {
      return;
    }
    try {
      const saved = localStorage.getItem(LAST_ACCOUNT_KEY);
      if (saved && saved.trim()) {
        setAccountName(saved.trim());
        hasInitializedAccountRef.current = true;
      } else if (firstAccount) {
        setAccountName(firstAccount);
        hasInitializedAccountRef.current = true;
      }
    } catch {
      if (firstAccount) {
        setAccountName(firstAccount);
        hasInitializedAccountRef.current = true;
      }
    }
  }, [defaultAccount, firstAccount]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDropdownOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dropdownOpen]);

  const matchedItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || marketItems.length === 0) return [];
    return marketItems
      .filter((it) => it.name.toLowerCase().includes(q) || String(it.id) === q)
      .slice(0, 8);
  }, [searchQuery, marketItems]);

  const selectedMarketItem = useMemo(() => {
    const id = Number(itemIdInput);
    if (!Number.isInteger(id) || id <= 0) return null;
    return marketItems.find((m) => m.id === id) ?? null;
  }, [itemIdInput, marketItems]);

  const parsedItemId = Number(itemIdInput);
  const parsedQty = Number(quantityInput.replace(/,/g, '').trim());
  const parsedPrice = Number(unitPriceInput.replace(/,/g, '').trim());

  const taxPreview = useMemo(() => {
    if (
      !Number.isSafeInteger(parsedQty) ||
      parsedQty <= 0 ||
      !Number.isSafeInteger(parsedPrice) ||
      parsedPrice < 0 ||
      !Number.isSafeInteger(parsedQty * parsedPrice)
    ) {
      return null;
    }
    return calculateGeTax({
      side,
      unitPrice: parsedPrice,
      quantity: parsedQty,
      itemId: Number.isInteger(parsedItemId) && parsedItemId > 0 ? parsedItemId : undefined,
    });
  }, [side, parsedQty, parsedPrice, parsedItemId]);

  const handleSelectItem = (item: MarketItem) => {
    const isDifferentItem = parsedItemId !== item.id;
    setItemIdInput(String(item.id));
    setItemNameInput(item.name);
    setSearchQuery(item.name);
    setDropdownOpen(false);
    if (!unitPriceInput || isDifferentItem) {
      setUnitPriceInput(String(side === 'buy' ? item.buyPrice : item.sellPrice));
    }
    setClientRequestId(generateRequestId());
    setSuccessMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!Number.isInteger(parsedItemId) || parsedItemId <= 0) {
      setError('Pick an item from search or enter a valid Item ID.');
      return;
    }
    if (!itemNameInput.trim()) {
      setError('Item name is required.');
      return;
    }
    if (!Number.isSafeInteger(parsedQty) || parsedQty <= 0) {
      setError('Quantity must be a positive whole number.');
      return;
    }
    if (!Number.isSafeInteger(parsedPrice) || parsedPrice < 0) {
      setError('Price per item must be 0 or greater.');
      return;
    }
    if (!Number.isSafeInteger(parsedPrice * parsedQty)) {
      setError('Total GP exceeds safe integer range.');
      return;
    }

    const finalAccount = accountName.trim() || 'main';
    setSubmitting(true);

    try {
      const res = await fetch('/api/bookkeeping/mobile-trade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientRequestId,
          accountName: finalAccount,
          side,
          itemId: parsedItemId,
          itemName: itemNameInput.trim(),
          quantity: parsedQty,
          unitPrice: parsedPrice,
        }),
      });
      let json: {
        duplicate?: boolean;
        error?: string;
        message?: string;
      } | null = null;
      try {
        json = (await res.json()) as {
          duplicate?: boolean;
          error?: string;
          message?: string;
        };
      } catch {
        json = null;
      }

      if (!res.ok) {
        throw new Error(json?.message ?? json?.error ?? `HTTP ${res.status}`);
      }

      try {
        localStorage.setItem(LAST_ACCOUNT_KEY, finalAccount);
      } catch {
        // Ignore storage errors
      }

      setSuccessMsg(
        json?.duplicate
          ? 'Already logged (duplicate prevented).'
          : `Saved ${side.toUpperCase()} ${parsedQty.toLocaleString('en-US')}x ${itemNameInput.trim()} @ ${formatGp(parsedPrice)} gp.`
      );
      setQuantityInput('');
      setUnitPriceInput('');
      setClientRequestId(generateRequestId());
      onLogged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log mobile trade');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]">
            <Smartphone className="h-5 w-5" />
          </span>
          <div>
            <h2 className="font-mono text-base font-semibold uppercase tracking-wider text-[var(--text)]">Quick Log Mobile / iPad Trade</h2>
            <p className="text-xs text-[var(--muted)]">
              Saves with <code className="text-[var(--text)]">source = &apos;mobile&apos;</code> and
              auto-pairs FIFO with your desktop flips
            </p>
          </div>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        {/* Big Touch Buy / Sell Toggle */}
        <div className="grid grid-cols-2 gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1">
          <button
            type="button"
            onClick={() => {
              setSide('buy');
              setClientRequestId(generateRequestId());
            }}
            className={`rounded-[var(--radius-btn)] py-2.5 font-mono text-sm font-semibold uppercase transition ${
              side === 'buy'
                ? 'border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                : 'text-[var(--muted)] hover:text-[var(--accent)]'
            }`}
          >
            BUY
          </button>
          <button
            type="button"
            onClick={() => {
              setSide('sell');
              setClientRequestId(generateRequestId());
            }}
            className={`rounded-[var(--radius-btn)] py-2.5 font-mono text-sm font-semibold uppercase transition ${
              side === 'sell'
                ? 'border border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                : 'text-[var(--muted)] hover:text-[var(--accent)]'
            }`}
          >
            SELL
          </button>
        </div>

        {/* Item Search + Account */}
        <div className="grid gap-3 sm:grid-cols-3">
          <div ref={searchContainerRef} className="relative sm:col-span-2">
            <label className="block font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
              Search OSRS Item (or enter ID &amp; name)
              <div className="relative mt-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--dim)]" />
                <input
                  type="text"
                  value={searchQuery}
                  onFocus={() => setDropdownOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setDropdownOpen(true);
                  }}
                  placeholder="Type item name (e.g. Abyssal whip, Blood rune)..."
                  className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] py-2.5 pr-3 pl-9 text-sm text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </label>

            {dropdownOpen && matchedItems.length > 0 && (
              <div className="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] shadow-2xl">
                {matchedItems.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => handleSelectItem(it)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-[var(--subtle)]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <OsrsItemIcon icon={it.icon} name={it.name} size="var" />
                      <span className="truncate font-medium text-[var(--text)]">{it.name}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">
                      #{it.id} · {formatGp(side === 'buy' ? it.buyPrice : it.sellPrice)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="block font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
            Account Name
            <input
              type="text"
              list="quick-log-accounts"
              value={accountName}
              onChange={(e) => {
                hasUserEditedAccountRef.current = true;
                setAccountName(e.target.value);
                setClientRequestId(generateRequestId());
              }}
              placeholder="main"
              className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            {accounts.length > 0 && (
              <datalist id="quick-log-accounts">
                {accounts.map((acc) => (
                  <option key={acc} value={acc} />
                ))}
              </datalist>
            )}
          </label>
        </div>

        {/* Item ID + Name + Qty + Price */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="block font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
            Item ID
            <input
              type="number"
              inputMode="numeric"
              min={1}
              value={itemIdInput}
              onChange={(e) => {
                setItemIdInput(e.target.value);
                setClientRequestId(generateRequestId());
              }}
              placeholder="e.g. 4151"
              className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5 font-mono text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
          </label>

          <label className="block font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
            Item Name
            <div className="mt-1 flex items-center gap-2">
              {(selectedMarketItem || itemNameInput.trim()) && (
                <OsrsItemIcon
                  icon={selectedMarketItem?.icon}
                  name={selectedMarketItem?.name ?? itemNameInput}
                  size={20}
                  framed
                />
              )}
              <input
                type="text"
                value={itemNameInput}
                onChange={(e) => {
                  setItemNameInput(e.target.value);
                  setClientRequestId(generateRequestId());
                }}
                placeholder="Abyssal whip"
                className="min-w-0 flex-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </label>

          <label className="block font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
            Quantity
            <FormattedNumberInput
              value={quantityInput}
              onValueChange={(val) => {
                setQuantityInput(val);
                setClientRequestId(generateRequestId());
              }}
              placeholder="e.g. 5 or 1k"
              className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5 font-mono text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
          </label>

          <label className="block font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
            <div className="flex items-center justify-between">
              <span>Price / item (GP)</span>
              {selectedMarketItem && (
                <button
                  type="button"
                  onClick={() => {
                    setUnitPriceInput(
                      String(
                        side === 'buy'
                          ? selectedMarketItem.buyPrice
                          : selectedMarketItem.sellPrice
                      )
                    );
                    setClientRequestId(generateRequestId());
                  }}
                  className="font-mono text-[11px] font-medium text-[var(--accent)] hover:text-[var(--text)]"
                >
                  Use live
                </button>
              )}
            </div>
            <FormattedNumberInput
              value={unitPriceInput}
              onValueChange={(val) => {
                setUnitPriceInput(val);
                setClientRequestId(generateRequestId());
              }}
              placeholder="e.g. 1.5m"
              className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5 font-mono text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
          </label>
        </div>

        {/* Live Tax & Total Preview + Submit */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-4 py-3">
          <div className="font-mono text-xs text-[var(--muted)] tabular-nums">
            {taxPreview ? (
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  Gross: <strong className="text-[var(--text)]">{formatGp(taxPreview.grossTotal)}</strong>
                </span>
                <span>
                  Tax:{' '}
                  <strong className="text-[var(--accent)]">
                    {taxPreview.isExempt ? '0 (Exempt)' : formatGp(taxPreview.taxTotal)}
                  </strong>
                </span>
                <span>
                  Net:{' '}
                  <strong className={side === 'buy' ? 'text-[var(--accent)]' : 'text-[var(--green)]'}>
                    {formatGp(taxPreview.netTotal)}
                  </strong>
                </span>
              </div>
            ) : (
              <span className="font-mono text-[var(--dim)]">
                Enter quantity and price to preview 2% GE tax &amp; net total
              </span>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-5 py-2.5 font-mono text-sm font-semibold uppercase text-[var(--text)] transition hover:bg-[var(--border)] disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            <span>{submitting ? 'Logging...' : `Log ${side === 'buy' ? 'Buy' : 'Sell'}`}</span>
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3.5 py-2 text-xs text-[var(--red)]">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div className="flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] px-3.5 py-2 text-xs text-[var(--green)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}
      </form>
    </section>
  );
}
