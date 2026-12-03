'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, Download, KeyRound, RefreshCw } from 'lucide-react';
import { formatCompactNumber, formatGp, formatPercent, formatSignedGp } from '@/lib/ge-math';
import {
  calculateFlipMarginPct,
  type AccountLedgerSummary,
  type BookkeepingMatchesResponse,
} from '@/lib/ledger-summary';
import type { MarketItem } from '@/lib/types';
import { ConfirmMatchesPanel } from './ConfirmMatchesPanel';
import { FlippingUtilitiesImporter } from './FlippingUtilitiesImporter';
import { MobileQuickLogForm } from './MobileQuickLogForm';

export interface MyFlipsViewProps {
  marketItems?: MarketItem[];
  accountFilter?: string;
  onAccountFilterChange?: (account: string) => void;
}

function formatWinRate(summary: AccountLedgerSummary): string {
  if (summary.matchedFlipsCount === 0) return '—';
  return `${summary.winRatePct.toFixed(1)}%`;
}

function formatClosedDate(raw: string): string {
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return '—';
  return new Date(ts).toLocaleDateString();
}

export function MyFlipsView({
  marketItems = [],
  accountFilter,
  onAccountFilterChange,
}: MyFlipsViewProps) {
  const [internalAccountFilter, setInternalAccountFilter] = useState<string>('all');
  const [data, setData] = useState<BookkeepingMatchesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [showManualUpload, setShowManualUpload] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeAccount = accountFilter ?? internalAccountFilter;

  const handleAccountChange = useCallback(
    (nextAccount: string) => {
      if (accountFilter === undefined) {
        setInternalAccountFilter(nextAccount);
      }
      onAccountFilterChange?.(nextAccount);
    },
    [accountFilter, onAccountFilterChange]
  );

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadLedger = useCallback(
    async (silent = false) => {
      const seq = ++requestSeqRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (!silent) setLoading(true);
      try {
        const qs =
          activeAccount !== 'all' ? `?account=${encodeURIComponent(activeAccount)}` : '';
        const res = await fetch(`/api/bookkeeping/matches${qs}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        let json: (BookkeepingMatchesResponse & { error?: string }) | null = null;
        try {
          json = (await res.json()) as BookkeepingMatchesResponse & { error?: string };
        } catch {
          json = null;
        }
        if (seq !== requestSeqRef.current) return;
        if (!res.ok || !json) {
          throw new Error(json?.error ?? `HTTP ${res.status}`);
        }
        setData(json);
        setError(null);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load ledger');
      } finally {
        if (!silent && seq === requestSeqRef.current) setLoading(false);
      }
    },
    [activeAccount]
  );

  useEffect(() => {
    loadLedger(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadLedger]);

  const isConfigured = data?.configured !== false;

  useEffect(() => {
    if (!autoRefresh || !isConfigured) return;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadLedger(true);
    }, 10_000);
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        loadLedger(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [autoRefresh, isConfigured, loadLedger]);

  const isFiltered = activeAccount !== 'all';
  const totalSummary = data?.totalSummary;
  const activeSummary = data?.summary;
  const accountSummaries = data?.accountSummaries ?? [];
  const visibleMatches = data?.completedMatches ?? [];

  const triggerDownload = (content: string, filename: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExportCsv = () => {
    if (visibleMatches.length === 0) return;
    const escapeCsv = (val: string | number | null | undefined) => {
      const str = val === null || val === undefined ? '' : String(val);
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    const headers = [
      'itemName',
      'accountName',
      'quantity',
      'buyCostTotal',
      'sellNetTotal',
      'taxTotal',
      'netProfit',
      'marginPct',
      'status',
      'closedAt',
    ];
    const rows = visibleMatches.map((m) => {
      const marginPct = calculateFlipMarginPct(m.netProfit, m.buyCostTotal);
      return [
        m.itemName,
        m.accountName,
        m.quantity,
        m.buyCostTotal,
        m.sellNetTotal,
        m.taxTotal,
        m.netProfit,
        marginPct === null ? '' : marginPct.toFixed(2),
        m.status,
        m.closedAt,
      ]
        .map(escapeCsv)
        .join(',');
    });
    const csv = [headers.join(','), ...rows].join('\n');
    const suffix = activeAccount === 'all' ? 'all' : activeAccount.replace(/[^a-z0-9_-]/gi, '_');
    triggerDownload(csv, `ge-terminal-flips-${suffix}.csv`, 'text/csv;charset=utf-8;');
  };

  const handleExportJson = () => {
    if (visibleMatches.length === 0) return;
    const suffix = activeAccount === 'all' ? 'all' : activeAccount.replace(/[^a-z0-9_-]/gi, '_');
    triggerDownload(
      JSON.stringify(visibleMatches, null, 2),
      `ge-terminal-flips-${suffix}.json`,
      'application/json;charset=utf-8;'
    );
  };

  return (
    <div className="space-y-3">
      {/* Header & Account Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <h1 className="text-sm font-bold tracking-wider text-[var(--text)] uppercase">LEDGER</h1>
          {data && (
            <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2 py-0.5 text-[10px] font-bold text-[var(--muted)] uppercase tabular-nums">
              {data.accounts.length === 1
                ? '1 ACCOUNT'
                : `${data.accounts.length} ACCOUNTS`}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={activeAccount}
            onChange={(e) => handleAccountChange(e.target.value)}
            aria-label="Filter by OSRS account"
            className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-xs font-bold text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          >
            <option value="all">
              {totalSummary && totalSummary.matchedFlipsCount > 0
                ? `All Accounts (Total) · ${formatSignedGp(totalSummary.realizedProfit)}`
                : 'All Accounts (Total)'}
            </option>
            {accountSummaries.map((acc) => (
              <option key={acc.accountName} value={acc.accountName}>
                {acc.accountName} ({formatSignedGp(acc.realizedProfit)} ·{' '}
                {formatPercent(acc.profitMarginPct)})
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border px-2.5 py-1.5 text-[11px] font-bold transition ${
              autoRefresh
                ? 'border-[var(--green)] bg-[var(--subtle)] text-[var(--green)]'
                : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                autoRefresh ? 'bg-[var(--green)]' : 'bg-[var(--muted)]'
              }`}
            />
            <span>{autoRefresh ? 'LIVE' : 'PAUSED'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={visibleMatches.length === 0}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={handleExportJson}
            disabled={visibleMatches.length === 0}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export JSON</span>
          </button>

          <button
            type="button"
            onClick={() => loadLedger(false)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--accent)] hover:border-[var(--accent)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>SYNC</span>
          </button>
        </div>
      </div>

      {/* Always-visible TOTAL (All Accounts) Summary Bar */}
      {totalSummary && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
            <span className="text-[10px] font-bold tracking-wider text-[var(--accent)] uppercase">
              TOTAL · ALL ACCOUNTS
            </span>
            <span
              className={`font-bold ${
                totalSummary.realizedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
              }`}
            >
              {formatSignedGp(totalSummary.realizedProfit)}
            </span>
            <span className="text-[var(--muted)]">
              MARGIN{' '}
              <strong
                className={
                  totalSummary.profitMarginPct >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                }
              >
                {formatPercent(totalSummary.profitMarginPct)}
              </strong>
            </span>
            <span className="text-[var(--muted)]">
              WIN <strong className="text-[var(--text)]">{formatWinRate(totalSummary)}</strong>
            </span>
            <span className="text-[var(--muted)]">
              FLIPS{' '}
              <strong className="text-[var(--text)]">
                {totalSummary.matchedFlipsCount.toLocaleString('en-US')}
              </strong>
            </span>
            <span className="text-[var(--muted)]">
              TAX <strong className="text-[var(--accent)]">{formatGp(totalSummary.totalTaxPaid)}</strong>
            </span>
          </div>

          {isFiltered && (
            <button
              type="button"
              onClick={() => handleAccountChange('all')}
              className="rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--canvas)] px-2 py-0.5 text-[10px] font-bold tracking-wider text-[var(--text)] uppercase hover:bg-[var(--subtle)]"
            >
              ALL ACCOUNTS
            </button>
          )}
        </div>
      )}

      {data && !data.configured && (
        <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3.5 py-2.5 text-xs text-[var(--accent)]">
          <div className="flex items-center gap-2 font-bold text-[var(--text)]">
            <KeyRound className="h-3.5 w-3.5" />
            <span>SUPABASE NOT CONFIGURED</span>
          </div>
          <p className="mt-1 text-[11px] text-[var(--muted)]">
            Set <code className="text-[var(--text)]">NEXT_PUBLIC_SUPABASE_URL</code> &amp;{' '}
            <code className="text-[var(--text)]">SUPABASE_SERVICE_ROLE_KEY</code> in{' '}
            <code className="text-[var(--text)]">.env.local</code>.
          </p>
        </div>
      )}

      {error && (
        <div className="rounded-[var(--radius-btn)] border border-[var(--red)] bg-[var(--surface-glass)] px-3.5 py-2 text-xs text-[var(--red)]">
          {error}
        </div>
      )}

      {/* Selected Scope KPI Cards */}
      {activeSummary && (
        <section className="space-y-1.5">
          {isFiltered && (
            <div className="flex items-center gap-2 px-0.5 text-[10px] font-bold tracking-wider text-[var(--accent)] uppercase">
              <span>ACCOUNT SCOPE</span>
              <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1.5 py-0.5 text-[var(--text)]">
                {activeAccount}
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] p-3">
              <div className="text-[10px] font-bold text-[var(--muted)] uppercase">NET P&amp;L</div>
              <div
                className={`mt-1 text-base font-bold tabular-nums ${
                  activeSummary.realizedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                }`}
              >
                {formatSignedGp(activeSummary.realizedProfit)}
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] p-3">
              <div className="text-[10px] font-bold text-[var(--muted)] uppercase">MARGIN %</div>
              <div
                className={`mt-1 text-base font-bold tabular-nums ${
                  activeSummary.profitMarginPct >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                }`}
              >
                {activeSummary.totalBuyCost > 0
                  ? formatPercent(activeSummary.profitMarginPct)
                  : '—'}
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] p-3">
              <div className="text-[10px] font-bold text-[var(--muted)] uppercase">WIN RATE</div>
              <div className="mt-1 text-base font-bold text-[var(--text)] tabular-nums">
                {formatWinRate(activeSummary)}
              </div>
              <div className="mt-0.5 text-[10px] text-[var(--muted)] tabular-nums">
                {activeSummary.winCount}W / {activeSummary.lossCount}L
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] p-3">
              <div className="text-[10px] font-bold text-[var(--muted)] uppercase">BUY COST</div>
              <div className="mt-1 text-base font-bold text-[var(--accent)] tabular-nums">
                {formatGp(activeSummary.totalBuyCost)}
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] p-3">
              <div className="text-[10px] font-bold text-[var(--muted)] uppercase">TAX PAID</div>
              <div className="mt-1 text-base font-bold text-[var(--accent)] tabular-nums">
                {formatGp(activeSummary.totalTaxPaid)}
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)] p-3">
              <div className="text-[10px] font-bold text-[var(--muted)] uppercase">FLIPS</div>
              <div className="mt-1 text-base font-bold text-[var(--text)] tabular-nums">
                {activeSummary.matchedFlipsCount.toLocaleString('en-US')}
              </div>
              <div
                className={`mt-0.5 text-[10px] font-bold tabular-nums ${
                  activeSummary.needsReviewCount > 0 ? 'text-[var(--red)]' : 'text-[var(--muted)]'
                }`}
              >
                {activeSummary.needsReviewCount} REVIEW
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Per-Account Breakdown (2+ Accounts) */}
      {totalSummary && accountSummaries.length >= 2 && (
        <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
          <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-4 py-1.5">
            <h2 className="text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase">
              ACCOUNTS ({accountSummaries.length})
            </h2>
            <button
              type="button"
              onClick={() => handleAccountChange('all')}
              className={`rounded-[var(--radius-btn)] border px-2 py-0.5 text-[10px] font-bold uppercase transition ${
                !isFiltered
                  ? 'border-[var(--accent)] bg-[var(--canvas)] text-[var(--text)]'
                  : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
              }`}
            >
              ALL ACCOUNTS
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--canvas)] text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                <tr>
                  <th className="px-3.5 py-1.5">ACCOUNT</th>
                  <th className="px-3 py-1.5 text-right">FLIPS</th>
                  <th className="px-3 py-1.5 text-right">BUY COST</th>
                  <th className="px-3 py-1.5 text-right">NET P&amp;L</th>
                  <th className="px-3 py-1.5 text-right">MARGIN %</th>
                  <th className="px-3 py-1.5 text-right">WIN RATE</th>
                  <th className="px-3 py-1.5 text-right">TAX</th>
                  <th className="px-3.5 py-1.5 text-right">REVIEW</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                <tr
                  onClick={() => handleAccountChange('all')}
                  className={`cursor-pointer transition ${
                    !isFiltered ? 'bg-[var(--subtle)]' : 'bg-[var(--surface-glass)] hover:bg-[var(--subtle)]'
                  }`}
                >
                  <td className="px-3.5 py-1.5 font-bold text-[var(--text)]">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleAccountChange('all');
                      }}
                      className="text-left font-bold text-[var(--text)]"
                    >
                      All Accounts
                    </button>
                  </td>
                  <td className="px-3 py-1.5 text-right text-[var(--text)] tabular-nums">
                    {totalSummary.matchedFlipsCount.toLocaleString('en-US')}
                  </td>
                  <td className="px-3 py-1.5 text-right text-[var(--muted)] tabular-nums">
                    {formatGp(totalSummary.totalBuyCost)}
                  </td>
                  <td
                    className={`px-3 py-1.5 text-right font-bold tabular-nums ${
                      totalSummary.realizedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                    }`}
                  >
                    {formatSignedGp(totalSummary.realizedProfit)}
                  </td>
                  <td
                    className={`px-3 py-1.5 text-right font-bold tabular-nums ${
                      totalSummary.profitMarginPct >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                    }`}
                  >
                    {totalSummary.totalBuyCost > 0
                      ? formatPercent(totalSummary.profitMarginPct)
                      : '—'}
                  </td>
                  <td className="px-3 py-1.5 text-right text-[var(--accent)] tabular-nums">
                    {formatWinRate(totalSummary)}
                  </td>
                  <td className="px-3 py-1.5 text-right text-[var(--muted)] tabular-nums">
                    {formatGp(totalSummary.totalTaxPaid)}
                  </td>
                  <td
                    className={`px-3.5 py-1.5 text-right font-bold tabular-nums ${
                      totalSummary.needsReviewCount > 0 ? 'text-[var(--red)]' : 'text-[var(--muted)]'
                    }`}
                  >
                    {totalSummary.needsReviewCount}
                  </td>
                </tr>

                {accountSummaries.map((acc) => {
                  const selected = activeAccount === acc.accountName;
                  return (
                    <tr
                      key={acc.accountName}
                      onClick={() => handleAccountChange(acc.accountName)}
                      className={`cursor-pointer transition ${
                        selected ? 'bg-[var(--subtle)]' : 'bg-[var(--canvas)] hover:bg-[var(--subtle)]'
                      }`}
                    >
                      <td className="px-3.5 py-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAccountChange(acc.accountName);
                          }}
                          className={`text-left font-bold ${
                            selected ? 'text-[var(--text)]' : 'text-[var(--accent)]'
                          }`}
                        >
                          {acc.accountName}
                        </button>
                      </td>
                      <td className="px-3 py-1.5 text-right text-[var(--text)] tabular-nums">
                        {acc.matchedFlipsCount.toLocaleString('en-US')}
                      </td>
                      <td className="px-3 py-1.5 text-right text-[var(--muted)] tabular-nums">
                        {formatGp(acc.totalBuyCost)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right font-bold tabular-nums ${
                          acc.realizedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                        }`}
                      >
                        {formatSignedGp(acc.realizedProfit)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right font-bold tabular-nums ${
                          acc.profitMarginPct >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                        }`}
                      >
                        {acc.totalBuyCost > 0 ? formatPercent(acc.profitMarginPct) : '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right text-[var(--accent)] tabular-nums">
                        {formatWinRate(acc)}
                      </td>
                      <td className="px-3 py-1.5 text-right text-[var(--muted)] tabular-nums">
                        {formatGp(acc.totalTaxPaid)}
                      </td>
                      <td
                        className={`px-3.5 py-1.5 text-right font-bold tabular-nums ${
                          acc.needsReviewCount > 0 ? 'text-[var(--red)]' : 'text-[var(--muted)]'
                        }`}
                      >
                        {acc.needsReviewCount}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Confirm Queue */}
      {data && data.needsReview.length > 0 ? (
        <ConfirmMatchesPanel
          needsReview={data.needsReview}
          openBuys={data.openBuys}
          onResolved={loadLedger}
        />
      ) : data && data.configured && data.completedMatches.length > 0 ? (
        <div className="flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--green)] bg-[var(--surface-glass)] px-3.5 py-1.5 text-xs font-bold text-[var(--green)]">
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>QUEUE CLEAR</span>
        </div>
      ) : null}

      {/* Completed Flips Ledger */}
      {data && data.completedMatches.length > 0 && (
        <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
          <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-4 py-2">
            <h2 className="text-xs font-bold tracking-wider text-[var(--accent)] uppercase">
              FLIPS ({data.completedMatches.length})
            </h2>
            {isFiltered && (
              <span className="text-[10px] font-bold text-[var(--text)] uppercase">
                {activeAccount}
              </span>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--canvas)] text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                <tr>
                  <th className="px-3.5 py-2">ITEM</th>
                  <th className="px-3 py-2">RSN</th>
                  <th className="px-3 py-2 text-right">QTY</th>
                  <th className="px-3 py-2 text-right">BUY COST</th>
                  <th className="px-3 py-2 text-right">SELL NET</th>
                  <th className="px-3 py-2 text-right">TAX</th>
                  <th className="px-3 py-2 text-right">NET P&amp;L</th>
                  <th className="px-3 py-2 text-right">MARGIN %</th>
                  <th className="px-3 py-2">STATUS</th>
                  <th className="px-3.5 py-2 text-right">CLOSED</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {data.completedMatches.map((m) => {
                  const flipMarginPct = calculateFlipMarginPct(m.netProfit, m.buyCostTotal);
                  return (
                    <tr
                      key={m.id}
                      className="odd:bg-[var(--surface-glass)] even:bg-[var(--canvas)] hover:bg-[var(--subtle)]"
                    >
                      <td className="px-3.5 py-2 font-bold text-[var(--text)]">{m.itemName}</td>
                      <td className="px-3 py-2 text-[var(--muted)]">{m.accountName}</td>
                      <td className="px-3 py-2 text-right text-[var(--accent)] tabular-nums">
                        {formatCompactNumber(m.quantity)}
                      </td>
                      <td className="px-3 py-2 text-right text-[var(--muted)] tabular-nums">
                        {formatGp(m.buyCostTotal)}
                      </td>
                      <td className="px-3 py-2 text-right text-[var(--accent)] tabular-nums">
                        {formatGp(m.sellNetTotal)}
                      </td>
                      <td className="px-3 py-2 text-right text-[var(--muted)] tabular-nums">
                        {formatGp(m.taxTotal)}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-bold tabular-nums ${
                          (m.netProfit ?? 0) >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                        }`}
                      >
                        {formatSignedGp(m.netProfit)}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-bold tabular-nums ${
                          flipMarginPct === null
                            ? 'text-[var(--muted)]'
                            : flipMarginPct >= 0
                              ? 'text-[var(--green)]'
                              : 'text-[var(--red)]'
                        }`}
                      >
                        {flipMarginPct === null ? '—' : formatPercent(flipMarginPct)}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                            m.status === 'confirmed'
                              ? 'border-[var(--border)] bg-[var(--subtle)] text-[var(--text)]'
                              : 'border-[var(--green)] bg-[var(--canvas)] text-[var(--green)]'
                          }`}
                        >
                          {m.status}
                        </span>
                      </td>
                      <td className="px-3.5 py-2 text-right text-[11px] text-[var(--muted)]">
                        {formatClosedDate(m.closedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Mobile / iPad Quick Log */}
      <MobileQuickLogForm
        accounts={data?.accounts ?? []}
        marketItems={marketItems}
        defaultAccount={activeAccount}
        onLogged={loadLedger}
      />

      {/* Manual JSON Import */}
      <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface-glass)]">
        <button
          type="button"
          onClick={() => setShowManualUpload((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs text-[var(--muted)] hover:text-[var(--text)]"
        >
          <span className="font-bold tracking-wider text-[var(--accent)] uppercase">
            MANUAL JSON IMPORT
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-[var(--muted)] transition-transform ${
              showManualUpload ? 'rotate-180' : ''
            }`}
          />
        </button>
        {showManualUpload && (
          <div className="border-t border-[var(--border)] p-3.5">
            <FlippingUtilitiesImporter onImportSuccess={() => loadLedger(false)} />
          </div>
        )}
      </div>
    </div>
  );
}
