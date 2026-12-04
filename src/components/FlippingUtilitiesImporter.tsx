'use client';

import { useState } from 'react';
import { AlertCircle, CheckCircle2, FileJson, Upload } from 'lucide-react';
import { formatGp, formatSignedGp } from '@/lib/ge-math';

interface ImportSummary {
  accountName: string;
  sourceVersion: string;
  totalOffersFound: number;
  rawEventsInserted: number;
  duplicatesSkipped: number;
  ignoredNonTerminal: number;
  transactionsCreated: number;
  matchesCreated: number;
  needsReviewCount: number;
  realizedProfit: number;
  totalTaxPaid: number;
  skippedMalformed: number;
  warnings: string[];
}

interface FlippingUtilitiesImporterProps {
  onImportSuccess?: () => void;
}

export function FlippingUtilitiesImporter({
  onImportSuccess,
}: FlippingUtilitiesImporterProps = {}) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [accountName, setAccountName] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  const handleFileChange = (file: File | null) => {
    setSelectedFile(file);
    setError(null);
    setSummary(null);
    if (file) {
      const derived = file.name
        .replace(/\.backup\.json$/i, '')
        .replace(/\.json$/i, '')
        .trim();
      setAccountName(derived || 'main');
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setError('Select a Flipping Utilities account JSON file first.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      if (accountName.trim()) {
        formData.append('accountName', accountName.trim());
      }

      const res = await fetch('/api/import/flipping-utilities', {
        method: 'POST',
        body: formData,
      });
      let json: (ImportSummary & { error?: string; message?: string }) | null = null;
      try {
        json = (await res.json()) as ImportSummary & {
          error?: string;
          message?: string;
        };
      } catch {
        json = null;
      }

      if (!res.ok || !json) {
        throw new Error(json?.message ?? json?.error ?? `HTTP ${res.status}`);
      }
      setSummary(json);
      onImportSuccess?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]">
              <FileJson className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-mono text-base font-semibold uppercase tracking-wider text-[var(--text)]">
                Import Flipping Utilities JSON
              </h3>
              <p className="text-xs text-[var(--muted)]">
                Pinned to <code className="text-[var(--text)]">v1.4.1</code> · Safe to re-import
                (duplicates are automatically skipped)
              </p>
            </div>
          </div>
        </div>

        <p className="mt-3 text-xs text-[var(--muted)]">
          On Windows, look in{' '}
          <code className="mt-1 block break-all rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[var(--text)]">
            %USERPROFILE%\.runelite\plugin-data\flipping-utilities\&lt;AccountName&gt;.json
          </code>{' '}
          (skip <code className="text-[var(--text)]">accountwide.json</code> and{' '}
          <code className="text-[var(--text)]">*.backup.json</code>).
        </p>

        <form onSubmit={handleImport} className="mt-4 grid gap-3 sm:grid-cols-3">
          <label className="block font-mono text-[11px] uppercase tracking-wider text-[var(--muted)] sm:col-span-2">
            Account JSON File
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
              className="mt-1.5 block w-full cursor-pointer rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs text-[var(--accent)] file:mr-3 file:rounded-[var(--radius-btn)] file:border file:border-[var(--accent)] file:bg-[var(--accent-bg)] file:px-2.5 file:py-1 file:font-mono file:text-xs file:font-medium file:text-[var(--text)] hover:file:bg-[var(--border)]"
            />
          </label>

          <label className="block font-mono text-[11px] uppercase tracking-wider text-[var(--muted)]">
            Account Name
            <input
              type="text"
              value={accountName}
              onChange={(e) => setAccountName(e.target.value)}
              placeholder="e.g. main"
              className="mt-1.5 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
          </label>

          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={loading || !selectedFile}
              className="inline-flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-4 py-2 font-mono text-xs font-semibold uppercase text-[var(--text)] transition hover:bg-[var(--border)] disabled:opacity-50"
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
                Import complete for {summary.accountName} ({summary.sourceVersion})
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 font-mono text-xs sm:grid-cols-4 tabular-nums">
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">Raw Events Saved</div>
                <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                  {summary.rawEventsInserted.toLocaleString('en-US')}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">Duplicates Skipped</div>
                <div className="mt-0.5 text-sm font-semibold text-[var(--accent)]">
                  {summary.duplicatesSkipped.toLocaleString('en-US')}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">Transactions Built</div>
                <div className="mt-0.5 text-sm font-semibold text-[var(--accent)]">
                  {summary.transactionsCreated.toLocaleString('en-US')}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">Ignored (In-Progress/0)</div>
                <div className="mt-0.5 text-sm font-semibold text-[var(--muted)]">
                  {summary.ignoredNonTerminal.toLocaleString('en-US')}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">Matched Flips</div>
                <div className="mt-0.5 text-sm font-semibold text-[var(--green)]">
                  {summary.matchesCreated.toLocaleString('en-US')}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">Needs Review</div>
                <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                  {summary.needsReviewCount.toLocaleString('en-US')}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">Realized Profit</div>
                <div
                  className={`mt-0.5 text-sm font-semibold ${
                    summary.realizedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                  }`}
                >
                  {formatSignedGp(summary.realizedProfit)}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">GE Tax Paid</div>
                <div className="mt-0.5 text-sm font-semibold text-[var(--accent)]">
                  {formatGp(summary.totalTaxPaid)}
                </div>
              </div>
            </div>

            {summary.warnings.length > 0 && (
              <ul className="list-inside list-disc text-[11px] text-[var(--accent)]">
                {summary.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
