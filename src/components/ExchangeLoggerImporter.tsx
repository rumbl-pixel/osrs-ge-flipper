'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, FileText, Upload } from 'lucide-react';
import { formatGp } from '@/lib/ge-math';
import {
  detectExchangeLoggerFormat,
  parseExchangeLoggerText,
  type ExchangeLoggerSnapshot,
} from '@/lib/exchange-logger-parser';
import { reduceExchangeLoggerSnapshots } from '@/lib/exchange-logger-reducer';

const LAST_ACCOUNT_KEY = 'osrs_ge_last_account_v1';

interface ImportSummary {
  files: number;
  snapshots: number;
  fills: number;
  openSlots: number;
  grossGp: number;
  inserted: number;
  duplicates: number;
  ignored: number;
  skipped: number;
  accounts: string[];
  warnings: string[];
}

interface ExchangeLoggerImporterProps {
  marketItems?: Array<{ id: number; name: string }>;
  onImportSuccess?: () => void;
}

function deriveAccountFromFilename(filename: string): string | null {
  const base = filename.replace(/\.(log|csv|json)$/i, '');
  const match = /^exchange_(.+)$/i.exec(base);
  if (!match) return null;
  const raw = match[1].replace(/_\d{4}-\d{2}-\d{2}$/i, '').trim();
  if (!raw || /^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return raw.replace(/_+/g, ' ');
}

function memoryAccountDefault(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(LAST_ACCOUNT_KEY) ?? '';
  } catch {
    return '';
  }
}

export function ExchangeLoggerImporter({
  marketItems = [],
  onImportSuccess,
}: ExchangeLoggerImporterProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [accountName, setAccountName] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  useEffect(() => {
    const saved = memoryAccountDefault();
    if (saved) setAccountName((current) => current || saved);
  }, []);

  const nameLookup = useMemo(() => {
    const map = new Map<number, string>();
    for (const item of marketItems) map.set(item.id, item.name);
    return map;
  }, [marketItems]);

  const handleFileChange = (selected: FileList | null) => {
    const next = Array.from(selected ?? []);
    setFiles(next);
    setError(null);
    setSummary(null);

    if (!accountName.trim()) {
      const derived = next
        .map((file) => deriveAccountFromFilename(file.name))
        .find((value): value is string => Boolean(value));
      if (derived) setAccountName(derived);
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (files.length === 0) {
      setError('Select one or more Exchange Logger files first.');
      return;
    }

    setLoading(true);
    setError(null);
    setSummary(null);

    try {
      const ordered = [...files].sort(
        (a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name)
      );

      // Group by account so each slot's cumulative counters stay isolated.
      const byAccount = new Map<string, ExchangeLoggerSnapshot[]>();
      let snapshotCount = 0;
      const warnings: string[] = [];

      for (const file of ordered) {
        const content = await file.text();
        const format = detectExchangeLoggerFormat(file.name, content);
        const parsed = parseExchangeLoggerText(content, { format, filename: file.name });
        snapshotCount += parsed.snapshots.length;
        for (const warning of parsed.warnings.slice(0, 2)) {
          warnings.push(`${file.name}:${warning.lineNumber} ${warning.reason}`);
        }
        if (parsed.snapshots.length === 0) {
          warnings.push(`${file.name}: no Exchange Logger lines found`);
          continue;
        }

        const account =
          deriveAccountFromFilename(file.name) ||
          accountName.trim() ||
          'main';
        const bucket = byAccount.get(account) ?? [];
        bucket.push(...parsed.snapshots);
        byAccount.set(account, bucket);
      }

      if (byAccount.size === 0) {
        throw new Error(
          'No Exchange Logger lines found. Set Log Format to JSON or Tabular in the plugin, then retry.'
        );
      }

      const tzOffsetMinutes = -new Date().getTimezoneOffset();
      const payloads: Array<Record<string, unknown>> = [];
      let fillCount = 0;
      let openSlots = 0;
      let grossGp = 0;
      let skipped = 0;

      for (const [account, snapshots] of byAccount) {
        for (const snapshot of snapshots) {
          if (!snapshot.itemName && snapshot.itemId > 0) {
            snapshot.itemName = nameLookup.get(snapshot.itemId) ?? '';
          }
        }

        const reduced = reduceExchangeLoggerSnapshots(snapshots, {
          accountName: account,
          tzOffsetMinutes,
        });
        warnings.push(...reduced.warnings.slice(0, 3));
        openSlots += Object.keys(reduced.slots).length;

        for (const delta of reduced.deltas) {
          fillCount += 1;
          if (!delta.itemName) {
            skipped += 1;
            continue;
          }
          grossGp += delta.grossTotal;
          payloads.push({
            source: 'exchange_logger',
            accountName: delta.accountName,
            timestamp: delta.occurredAt,
            state: delta.ledgerState,
            slot: delta.slot,
            itemId: delta.itemId,
            itemName: delta.itemName,
            filledQty: delta.quantity,
            spent: delta.grossTotal,
            price: delta.offerPrice,
            tax: delta.taxTotal,
            ...(delta.totalOfferQty !== null ? { totalQty: delta.totalOfferQty } : {}),
          });
        }
      }

      if (payloads.length === 0) {
        throw new Error(
          'Files parsed, but no completed fills were found. Offers still open are not imported until they fill or cancel.'
        );
      }

      let inserted = 0;
      let duplicates = 0;
      let ignored = 0;
      const BATCH = 200;
      for (let i = 0; i < payloads.length; i += BATCH) {
        const res = await fetch('/api/trades', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trades: payloads.slice(i, i + BATCH) }),
        });

        let json: {
          inserted?: number;
          duplicates?: number;
          ignored?: number;
          error?: string;
          message?: string;
          details?: unknown;
        } | null = null;
        try {
          json = await res.json();
        } catch {
          json = null;
        }

        if (!res.ok) {
          throw new Error(json?.message ?? json?.error ?? `HTTP ${res.status}`);
        }
        inserted += json?.inserted ?? 0;
        duplicates += json?.duplicates ?? 0;
        ignored += json?.ignored ?? 0;
      }

      setSummary({
        files: files.length,
        snapshots: snapshotCount,
        fills: fillCount,
        openSlots,
        grossGp,
        inserted,
        duplicates,
        ignored,
        skipped,
        accounts: Array.from(byAccount.keys()),
        warnings: warnings.slice(0, 6),
      });
      onImportSuccess?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]">
          <FileText className="h-5 w-5" />
        </div>
        <div>
          <h3 className="font-mono text-base font-semibold tracking-wider text-[var(--text)] uppercase">
            Import RuneLite Exchange Logger
          </h3>
          <p className="text-xs text-[var(--muted)]">
            Reads the Plugin Hub&apos;s Exchange Logger output (<code className="text-[var(--text)]">.log</code>,{' '}
            <code className="text-[var(--text)]">.csv</code> or{' '}
            <code className="text-[var(--text)]">.json</code>). Safe to re-import. Select every
            file in the folder for a complete history.
          </p>
        </div>
      </div>

      <p className="mt-3 text-xs text-[var(--muted)]">
        On Windows:{' '}
        <code className="mt-1 block break-all rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[var(--text)]">
          %USERPROFILE%\.runelite\exchange-logger\
        </code>
        . For hands-off syncing (and to feed the iPad while you play), run{' '}
        <code className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[var(--text)]">
          npm.cmd run watch:exchange
        </code>{' '}
        on the gaming PC instead.
      </p>

      <form onSubmit={handleImport} className="mt-4 grid gap-3 sm:grid-cols-3">
        <label className="block font-mono text-[11px] tracking-wider text-[var(--muted)] uppercase sm:col-span-2">
          Exchange Logger File(s)
          <input
            type="file"
            multiple
            accept=".log,.csv,.json"
            onChange={(e) => handleFileChange(e.target.files)}
            className="mt-1.5 block w-full cursor-pointer rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs text-[var(--accent)] file:mr-3 file:rounded-[var(--radius-btn)] file:border file:border-[var(--accent)] file:bg-[var(--accent-bg)] file:px-2.5 file:py-1 file:font-mono file:text-xs file:font-medium file:text-[var(--text)] hover:file:bg-[var(--border)]"
          />
        </label>

        <label className="block font-mono text-[11px] tracking-wider text-[var(--muted)] uppercase">
          Fallback Account Name
          <input
            type="text"
            value={accountName}
            onChange={(e) => setAccountName(e.target.value)}
            placeholder="shared exchange.log"
            className="mt-1.5 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          />
        </label>

        <div className="sm:col-span-3">
          <button
            type="submit"
            disabled={loading || files.length === 0}
            className="inline-flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-4 py-2 font-mono text-xs font-semibold text-[var(--text)] uppercase transition hover:bg-[var(--border)] disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{loading ? 'Importing...' : 'Import into Supabase'}</span>
          </button>
        </div>
      </form>

      {error && (
        <div className="mt-4 flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3.5 py-2.5 text-xs text-[var(--red)]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {summary && (
        <div className="mt-4 space-y-3 rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--canvas)] p-4">
          <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[var(--green)]">
            <CheckCircle2 className="h-4 w-4" />
            <span>
              Imported {summary.inserted.toLocaleString('en-US')} fill(s) for{' '}
              {summary.accounts.join(', ')}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 font-mono text-xs tabular-nums sm:grid-cols-4">
            <div>
              <div className="text-[10px] tracking-wider text-[var(--muted)] uppercase">
                Files Read
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                {summary.files.toLocaleString('en-US')}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-wider text-[var(--muted)] uppercase">
                Fills Found
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                {summary.fills.toLocaleString('en-US')}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-wider text-[var(--muted)] uppercase">
                Duplicates
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--accent)]">
                {summary.duplicates.toLocaleString('en-US')}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-wider text-[var(--muted)] uppercase">
                Open Slots Seen
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                {summary.openSlots.toLocaleString('en-US')}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-wider text-[var(--muted)] uppercase">
                Gross GP
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--green)]">
                {formatGp(summary.grossGp)}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-wider text-[var(--muted)] uppercase">
                Ignored
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--muted)]">
                {summary.ignored.toLocaleString('en-US')}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-wider text-[var(--muted)] uppercase">
                Skipped (no name)
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--muted)]">
                {summary.skipped.toLocaleString('en-US')}
              </div>
            </div>
            <div>
              <div className="text-[10px] tracking-wider text-[var(--muted)] uppercase">
                State Lines
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                {summary.snapshots.toLocaleString('en-US')}
              </div>
            </div>
          </div>

          {summary.warnings.length > 0 && (
            <ul className="space-y-1 font-mono text-[11px] text-[var(--muted)]">
              {summary.warnings.map((warning, index) => (
                <li key={index}>· {warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
