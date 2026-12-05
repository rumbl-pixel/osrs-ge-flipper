'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  Download,
  History,
  KeyRound,
  LayoutDashboard,
  PackageOpen,
  Plus,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';
import {
  formatCompactNumber,
  formatGp,
  formatPercent,
  formatSignedGp,
  getWikiIconUrl,
} from '@/lib/ge-math';
import {
  calculateFlipMarginPct,
  type AccountLedgerSummary,
  type BookkeepingMatchesResponse,
} from '@/lib/ledger-summary';
import {
  buildIconLookup,
  computePortfolioKpis,
  filterMatchesByTimeframe,
  resolveItemIconFile,
  type PortfolioTimeframe,
} from '@/lib/portfolio-analytics';
import type { MarketItem } from '@/lib/types';
import { ConfirmMatchesPanel } from './ConfirmMatchesPanel';
import { FlippingUtilitiesImporter } from './FlippingUtilitiesImporter';
import { ExchangeLoggerImporter } from './ExchangeLoggerImporter';
import { MobileQuickLogForm } from './MobileQuickLogForm';
import { PortfolioOverview } from './PortfolioOverview';

export interface MyFlipsViewProps {
  marketItems?: MarketItem[];
  accountFilter?: string;
  onAccountFilterChange?: (account: string) => void;
}

type PortfolioSubTab = 'overview' | 'positions' | 'history' | 'review' | 'import';

const TIMEFRAMES: Array<{ id: PortfolioTimeframe; label: string }> = [
  { id: '7D', label: '7D' },
  { id: '30D', label: '30D' },
  { id: '90D', label: '90D' },
  { id: 'ALL', label: 'All' },
];

function formatWinRate(summary: AccountLedgerSummary): string {
  if (summary.matchedFlipsCount === 0) return '—';
  return `${summary.winRatePct.toFixed(1)}%`;
}

function formatClosedDate(raw: string): string {
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return '—';
  return new Date(ts).toLocaleDateString();
}

function formatRoiOneDecimal(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(1)}%`;
}

function TableItemIcon({
  iconFile,
  itemName,
}: {
  iconFile: string;
  itemName: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [iconFile]);

  return (
    <span className="osrs-item-icon-frame flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] border">
      {!failed ? (
        <img
          src={getWikiIconUrl(iconFile)}
          alt={itemName}
          width={20}
          height={20}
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

export function MyFlipsView({
  marketItems = [],
  accountFilter,
  onAccountFilterChange,
}: MyFlipsViewProps) {
  const [internalAccountFilter, setInternalAccountFilter] = useState<string>('all');
  const [timeframe, setTimeframe] = useState<PortfolioTimeframe>('ALL');
  const [activeTab, setActiveTab] = useState<PortfolioSubTab>('overview');
  const [historySearch, setHistorySearch] = useState<string>('');
  const [data, setData] = useState<BookkeepingMatchesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const quickLogSectionRef = useRef<HTMLDivElement | null>(null);
  const importSectionRef = useRef<HTMLDivElement | null>(null);
  const exchangeLoggerSectionRef = useRef<HTMLDivElement | null>(null);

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
  const accountSummaries = data?.accountSummaries ?? [];
  const allCompletedMatches = useMemo(() => data?.completedMatches ?? [], [data?.completedMatches]);
  const openBuys = useMemo(() => data?.openBuys ?? [], [data?.openBuys]);
  const needsReview = useMemo(() => data?.needsReview ?? [], [data?.needsReview]);

  const timeframeMatches = useMemo(
    () => filterMatchesByTimeframe(allCompletedMatches, timeframe),
    [allCompletedMatches, timeframe]
  );

  const kpis = useMemo(
    () => computePortfolioKpis(timeframeMatches, openBuys),
    [timeframeMatches, openBuys]
  );

  const iconLookup = useMemo(() => buildIconLookup(marketItems), [marketItems]);
  const marketById = useMemo(() => {
    const map = new Map<number, MarketItem>();
    for (const item of marketItems) {
      map.set(item.id, item);
    }
    return map;
  }, [marketItems]);

  const filteredHistoryMatches = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return timeframeMatches;
    return timeframeMatches.filter(
      (m) =>
        m.itemName.toLowerCase().includes(q) ||
        m.accountName.toLowerCase().includes(q) ||
        String(m.itemId) === q
    );
  }, [timeframeMatches, historySearch]);

  const jumpToImportSection = (target: 'quicklog' | 'fu' | 'exchange') => {
    setActiveTab('import');
    setTimeout(() => {
      const node =
        target === 'quicklog'
          ? quickLogSectionRef.current
          : target === 'fu'
            ? importSectionRef.current
            : exchangeLoggerSectionRef.current;
      node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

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
    if (timeframeMatches.length === 0) return;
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
    const rows = timeframeMatches.map((m) => {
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
    const tfSuffix = timeframe.toLowerCase();
    triggerDownload(csv, `ge-terminal-flips-${suffix}-${tfSuffix}.csv`, 'text/csv;charset=utf-8;');
  };

  const handleExportJson = () => {
    if (timeframeMatches.length === 0) return;
    const suffix = activeAccount === 'all' ? 'all' : activeAccount.replace(/[^a-z0-9_-]/gi, '_');
    const tfSuffix = timeframe.toLowerCase();
    triggerDownload(
      JSON.stringify(timeframeMatches, null, 2),
      `ge-terminal-flips-${suffix}-${tfSuffix}.json`,
      'application/json;charset=utf-8;'
    );
  };

  const subTabs: Array<{
    id: PortfolioSubTab;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
    badgeTone?: 'neutral' | 'danger';
  }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    {
      id: 'positions',
      label: 'Positions',
      icon: PackageOpen,
      badge: openBuys.length,
      badgeTone: 'neutral',
    },
    {
      id: 'history',
      label: 'History',
      icon: History,
      badge: timeframeMatches.length,
      badgeTone: 'neutral',
    },
    {
      id: 'review',
      label: 'Review',
      icon: AlertTriangle,
      badge: needsReview.length,
      badgeTone: needsReview.length > 0 ? 'danger' : 'neutral',
    },
    { id: 'import', label: 'Import & Quick Log', icon: Upload },
  ];

  return (
    <div className="space-y-3">
      {/* Top Bar: Title + Timeframe Pills + Account Switcher + Quick Actions */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--gold-bg)] text-[var(--gold)]">
              <Briefcase className="h-3.5 w-3.5" />
            </span>
            <h1 className="text-sm font-bold tracking-wider text-[var(--text)] uppercase">
              PORTFOLIO
            </h1>
          </div>

          {data && (
            <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--muted)] uppercase tabular-nums">
              {data.accounts.length === 1 ? '1 RSN' : `${data.accounts.length} RSNS`}
            </span>
          )}

          {/* Timeframe Pill Toggle: 7D, 30D, 90D, All */}
          <div
            role="group"
            aria-label="Portfolio timeframe"
            className="inline-flex rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5"
          >
            {TIMEFRAMES.map((tf) => {
              const active = timeframe === tf.id;
              return (
                <button
                  key={tf.id}
                  type="button"
                  onClick={() => setTimeframe(tf.id)}
                  aria-pressed={active}
                  className={`rounded-[calc(var(--radius-btn)-2px)] px-2.5 py-1 font-mono text-[11px] font-bold transition ${
                    active
                      ? 'bg-[var(--gold)] text-[var(--accent-text)]'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {tf.label}
                </button>
              );
            })}
          </div>

          {/* Account Switcher */}
          <select
            value={activeAccount}
            onChange={(e) => handleAccountChange(e.target.value)}
            aria-label="Filter by OSRS account"
            className="max-w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-xs font-bold text-[var(--text)] focus:border-[var(--gold)] focus:outline-none"
          >
            <option value="all">
              {totalSummary && totalSummary.matchedFlipsCount > 0
                ? `All Accounts · ${formatSignedGp(totalSummary.realizedProfit)}`
                : 'All Accounts'}
            </option>
            {accountSummaries.map((acc) => (
              <option key={acc.accountName} value={acc.accountName}>
                {acc.accountName} ({formatSignedGp(acc.realizedProfit)} ·{' '}
                {formatPercent(acc.profitMarginPct)})
              </option>
            ))}
          </select>
        </div>

        {/* Quick Actions + Live Polling + Sync */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => jumpToImportSection('quicklog')}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--gold)] bg-[var(--gold-bg)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--gold)] transition hover:brightness-110"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Log Trade</span>
          </button>

          <button
            type="button"
            onClick={() => jumpToImportSection('fu')}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--text)] transition hover:border-[var(--gold)] hover:text-[var(--gold)]"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Import FU</span>
          </button>

          <button
            type="button"
            onClick={() => jumpToImportSection('exchange')}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--text)] transition hover:border-[var(--gold)] hover:text-[var(--gold)]"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Upload Exchange Logger</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={timeframeMatches.length === 0}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>CSV</span>
          </button>

          <button
            type="button"
            onClick={handleExportJson}
            disabled={timeframeMatches.length === 0}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>JSON</span>
          </button>

          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border px-2.5 py-1.5 text-[11px] font-bold transition ${
              autoRefresh
                ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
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
            onClick={() => loadLedger(false)}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] font-bold text-[var(--accent)] transition hover:border-[var(--accent)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>SYNC</span>
          </button>
        </div>
      </div>

      {/* Filtered Account Total Context Strip */}
      {totalSummary && isFiltered && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-4 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums">
            <span className="font-bold tracking-wider text-[var(--gold)] uppercase">
              ALL ACCOUNTS TOTAL
            </span>
            <span
              className={`font-bold ${
                totalSummary.realizedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
              }`}
            >
              {formatSignedGp(totalSummary.realizedProfit)} gp
            </span>
            <span className="text-[var(--muted)]">
              FLIPS{' '}
              <strong className="text-[var(--text)]">
                {totalSummary.matchedFlipsCount.toLocaleString('en-US')}
              </strong>
            </span>
            <span className="text-[var(--muted)]">
              WIN <strong className="text-[var(--text)]">{formatWinRate(totalSummary)}</strong>
            </span>
          </div>
          <button
            type="button"
            onClick={() => handleAccountChange('all')}
            className="rounded-[var(--radius-btn)] border border-[var(--gold)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider text-[var(--gold)] uppercase transition hover:bg-[var(--gold-bg)]"
          >
            SHOW ALL ACCOUNTS
          </button>
        </div>
      )}

      {/* Supabase Not Configured Notice */}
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

      {/* Error Notice */}
      {error && (
        <div className="rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3.5 py-2 text-xs text-[var(--red)]">
          {error}
        </div>
      )}

      {/* 5 KPI Cards Row: INVESTED, PROFIT, TAX PAID, HIT RATE, ROI */}
      <section aria-label="Portfolio summary metrics">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
          {/* 1. INVESTED */}
          <div className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-3.5 py-3">
            <div className="font-mono text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
              INVESTED
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-[var(--text)] tabular-nums">
              {formatGp(kpis.investedGp)}{' '}
              <span className="text-xs font-semibold text-[var(--muted)]">gp</span>
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)] tabular-nums">
              {kpis.flipCount.toLocaleString('en-US')}{' '}
              {kpis.flipCount === 1 ? 'flip' : 'flips'}
              {kpis.openPositionsCount > 0 ? ` · ${kpis.openPositionsCount} open` : ''}
            </div>
          </div>

          {/* 2. PROFIT */}
          <div className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-3.5 py-3">
            <div className="font-mono text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
              PROFIT
            </div>
            <div
              className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                kpis.profitGp >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
              }`}
            >
              {formatSignedGp(kpis.profitGp)}{' '}
              <span className="text-xs font-semibold opacity-80">gp</span>
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)] uppercase">
              {timeframe === 'ALL' ? 'All time net' : `Last ${timeframe} net`}
            </div>
          </div>

          {/* 3. TAX PAID */}
          <div className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-3.5 py-3">
            <div className="font-mono text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
              TAX PAID
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-[var(--red)] tabular-nums">
              {kpis.taxPaidGp > 0 ? `-${formatGp(kpis.taxPaidGp)}` : '0'}{' '}
              <span className="text-xs font-semibold opacity-80">gp</span>
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">
              2% GE sell tax
            </div>
          </div>

          {/* 4. HIT RATE */}
          <div className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-3.5 py-3">
            <div className="font-mono text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
              HIT RATE
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-[var(--text)] tabular-nums">
              {kpis.hitRatePct !== null ? `${kpis.hitRatePct.toFixed(1)}%` : '—'}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)] tabular-nums">
              {kpis.winCount}W / {kpis.lossCount}L
              {kpis.breakevenCount > 0 ? ` / ${kpis.breakevenCount}B` : ''}
            </div>
          </div>

          {/* 5. ROI */}
          <div className="glass-card col-span-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-3.5 py-3 sm:col-span-1">
            <div className="font-mono text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
              ROI
            </div>
            <div
              className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                kpis.roiPct === null
                  ? 'text-[var(--muted)]'
                  : kpis.roiPct >= 0
                    ? 'text-[var(--green)]'
                    : 'text-[var(--red)]'
              }`}
            >
              {formatRoiOneDecimal(kpis.roiPct)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">
              Return on cost
            </div>
          </div>
        </div>
      </section>

      {/* Sub-Tabs Bar: Overview (default), Positions, History, Review, Import & Quick Log */}
      <nav
        aria-label="Portfolio sections"
        className="flex items-center gap-1 overflow-x-auto rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-1"
      >
        {subTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] px-3 py-2 text-xs font-bold transition ${
                active
                  ? 'border border-[var(--gold)] bg-[var(--gold-bg)] text-[var(--gold)]'
                  : 'border border-transparent text-[var(--muted)] hover:bg-[var(--subtle)] hover:text-[var(--text)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                    tab.badgeTone === 'danger'
                      ? 'bg-[var(--red-bg)] text-[var(--red)]'
                      : active
                        ? 'bg-[var(--canvas)] text-[var(--gold)]'
                        : 'bg-[var(--subtle)] text-[var(--muted)]'
                  }`}
                >
                  {tab.badge.toLocaleString('en-US')}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* TAB 1: OVERVIEW (Default) */}
      {activeTab === 'overview' && (
        <div className="space-y-3">
          {/* Quick alert if sells need review */}
          {needsReview.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-4 py-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-[var(--red)]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {needsReview.length} unmatched{' '}
                  {needsReview.length === 1 ? 'sell needs' : 'sells need'} review to complete your
                  P&amp;L.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('review')}
                className="rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--surface)] px-2.5 py-1 font-mono text-[11px] font-bold text-[var(--red)] uppercase transition hover:brightness-110"
              >
                Review Queue →
              </button>
            </div>
          )}

          <PortfolioOverview
            matches={timeframeMatches}
            allMatches={allCompletedMatches}
            marketItems={marketItems}
            timeframe={timeframe}
            onViewHistory={() => setActiveTab('history')}
          />

          {/* Per-Account Breakdown (2+ Accounts) */}
          {totalSummary && accountSummaries.length >= 2 && (
            <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
                <h2 className="min-w-0 text-[11px] font-bold tracking-wider text-[var(--gold)] uppercase">
                  ACCOUNTS ({accountSummaries.length})
                </h2>
                <button
                  type="button"
                  onClick={() => handleAccountChange('all')}
                  className={`shrink-0 rounded-[var(--radius-btn)] border px-2 py-0.5 text-[10px] font-bold uppercase transition ${
                    !isFiltered
                      ? 'border-[var(--gold)] bg-[var(--gold-bg)] text-[var(--gold)]'
                      : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:border-[var(--gold)] hover:text-[var(--text)]'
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
                        !isFiltered
                          ? 'bg-[var(--subtle)]'
                          : 'bg-[var(--surface-glass)] hover:bg-[var(--subtle)]'
                      }`}
                    >
                      <td className="px-3.5 py-1.5 font-bold text-[var(--text)]">All Accounts</td>
                      <td className="px-3 py-1.5 text-right text-[var(--text)] tabular-nums">
                        {totalSummary.matchedFlipsCount.toLocaleString('en-US')}
                      </td>
                      <td className="px-3 py-1.5 text-right text-[var(--muted)] tabular-nums">
                        {formatGp(totalSummary.totalBuyCost)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right font-bold tabular-nums ${
                          totalSummary.realizedProfit >= 0
                            ? 'text-[var(--green)]'
                            : 'text-[var(--red)]'
                        }`}
                      >
                        {formatSignedGp(totalSummary.realizedProfit)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right font-bold tabular-nums ${
                          totalSummary.profitMarginPct >= 0
                            ? 'text-[var(--green)]'
                            : 'text-[var(--red)]'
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
                          totalSummary.needsReviewCount > 0
                            ? 'text-[var(--red)]'
                            : 'text-[var(--muted)]'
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
                            selected
                              ? 'bg-[var(--subtle)]'
                              : 'bg-[var(--canvas)] hover:bg-[var(--subtle)]'
                          }`}
                        >
                          <td className="px-3.5 py-1.5 font-bold text-[var(--accent)]">
                            {acc.accountName}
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
                              acc.needsReviewCount > 0
                                ? 'text-[var(--red)]'
                                : 'text-[var(--muted)]'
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
        </div>
      )}

      {/* TAB 2: POSITIONS (Open Buy Lots) */}
      {activeTab === 'positions' && (
        <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <PackageOpen className="h-4 w-4 text-[var(--gold)]" />
              <h2 className="text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                OPEN POSITIONS ({openBuys.length})
              </h2>
            </div>
            <div className="font-mono text-xs text-[var(--muted)] tabular-nums">
              Locked Capital:{' '}
              <strong className="text-[var(--gold)]">{formatGp(kpis.openCapitalGp)} gp</strong>
            </div>
          </div>

          {openBuys.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <PackageOpen className="h-8 w-8 text-[var(--dim)]" />
              <p className="mt-2 text-xs font-bold text-[var(--text)]">No open buy lots</p>
              <p className="mt-1 text-[11px] text-[var(--muted)]">
                Unmatched buy positions waiting to be sold will appear here automatically.
              </p>
              <button
                type="button"
                onClick={() => jumpToImportSection('quicklog')}
                className="mt-3 inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--gold)] bg-[var(--gold-bg)] px-3 py-1.5 text-xs font-bold text-[var(--gold)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Log a Buy</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--canvas)] text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                  <tr>
                    <th className="px-3.5 py-2">ITEM</th>
                    <th className="px-3 py-2">RSN</th>
                    <th className="px-3 py-2 text-right">REMAINING QTY</th>
                    <th className="px-3 py-2 text-right">BUY PRICE</th>
                    <th className="px-3 py-2 text-right">COST BASIS</th>
                    <th className="px-3 py-2 text-right">LIVE SELL</th>
                    <th className="px-3 py-2 text-right">EST. UNREALIZED</th>
                    <th className="px-3.5 py-2 text-right">OPENED</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {openBuys.map((lot) => {
                    const iconFile = resolveItemIconFile(lot.itemId, lot.itemName, iconLookup);
                    const costBasis = lot.remainingQty * lot.unitPrice;
                    const liveItem = marketById.get(lot.itemId);
                    const estUnrealized =
                      liveItem && liveItem.sellPrice > 0
                        ? (liveItem.sellPrice - liveItem.tax - lot.unitPrice) * lot.remainingQty
                        : null;
                    return (
                      <tr
                        key={lot.id}
                        className="odd:bg-[var(--surface-glass)] even:bg-[var(--canvas)] hover:bg-[var(--subtle)]"
                      >
                        <td className="px-3.5 py-2">
                          <div className="flex items-center gap-2">
                            <TableItemIcon iconFile={iconFile} itemName={lot.itemName} />
                            <span className="font-bold text-[var(--text)]">{lot.itemName}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-[var(--muted)]">{lot.accountName}</td>
                        <td className="px-3 py-2 text-right font-mono text-[var(--text)] tabular-nums">
                          {formatCompactNumber(lot.remainingQty)}
                          {lot.remainingQty < lot.quantity && (
                            <span className="ml-1 text-[10px] text-[var(--dim)]">
                              / {formatCompactNumber(lot.quantity)}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[var(--muted)] tabular-nums">
                          {formatGp(lot.unitPrice)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-[var(--gold)] tabular-nums">
                          {formatGp(costBasis)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[var(--accent)] tabular-nums">
                          {liveItem ? formatGp(liveItem.sellPrice) : '—'}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                            estUnrealized === null
                              ? 'text-[var(--dim)]'
                              : estUnrealized >= 0
                                ? 'text-[var(--green)]'
                                : 'text-[var(--red)]'
                          }`}
                        >
                          {estUnrealized === null ? '—' : formatSignedGp(estUnrealized)}
                        </td>
                        <td className="px-3.5 py-2 text-right text-[11px] text-[var(--muted)]">
                          {formatClosedDate(lot.occurredAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 3: HISTORY (Completed Flips Ledger) */}
      {activeTab === 'history' && (
        <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-[var(--gold)]" />
              <h2 className="text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                FLIP HISTORY ({filteredHistoryMatches.length}
                {historySearch.trim() ? ` / ${timeframeMatches.length}` : ''})
              </h2>
              {timeframe !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setTimeframe('ALL')}
                  className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--gold)] uppercase hover:border-[var(--gold)]"
                >
                  {timeframe} · Show All
                </button>
              )}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--dim)]" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Filter by item or RSN..."
                aria-label="Filter flip history"
                className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] py-1.5 pr-3 pl-8 text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--gold)] focus:outline-none"
              />
            </div>
          </div>

          {filteredHistoryMatches.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <History className="h-8 w-8 text-[var(--dim)]" />
              <p className="mt-2 text-xs font-bold text-[var(--text)]">
                {timeframeMatches.length === 0
                  ? 'No completed flips in this timeframe'
                  : 'No flips match your filter'}
              </p>
              <p className="mt-1 text-[11px] text-[var(--muted)]">
                {timeframe !== 'ALL' && allCompletedMatches.length > 0
                  ? `You have ${allCompletedMatches.length} completed flips across All Time.`
                  : 'Import Flipping Utilities data or log trades to populate your flip ledger.'}
              </p>
            </div>
          ) : (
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
                  {filteredHistoryMatches.map((m) => {
                    const flipMarginPct = calculateFlipMarginPct(m.netProfit, m.buyCostTotal);
                    const iconFile = resolveItemIconFile(m.itemId, m.itemName, iconLookup);
                    return (
                      <tr
                        key={m.id}
                        className="odd:bg-[var(--surface-glass)] even:bg-[var(--canvas)] hover:bg-[var(--subtle)]"
                      >
                        <td className="px-3.5 py-2">
                          <div className="flex items-center gap-2">
                            <TableItemIcon iconFile={iconFile} itemName={m.itemName} />
                            <span className="font-bold text-[var(--text)]">{m.itemName}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-[var(--muted)]">{m.accountName}</td>
                        <td className="px-3 py-2 text-right font-mono text-[var(--accent)] tabular-nums">
                          {formatCompactNumber(m.quantity)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[var(--muted)] tabular-nums">
                          {formatGp(m.buyCostTotal)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[var(--accent)] tabular-nums">
                          {formatGp(m.sellNetTotal)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[var(--red)] tabular-nums">
                          {m.taxTotal > 0 ? `-${formatGp(m.taxTotal)}` : '0'}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                            (m.netProfit ?? 0) >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                          }`}
                        >
                          {formatSignedGp(m.netProfit)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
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
                                : 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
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
          )}
        </section>
      )}

      {/* TAB 4: REVIEW (Needs Review Queue) */}
      {activeTab === 'review' && (
        <div>
          {needsReview.length > 0 ? (
            <ConfirmMatchesPanel
              needsReview={needsReview}
              openBuys={openBuys}
              iconLookup={iconLookup}
              onResolved={loadLedger}
            />
          ) : (
            <div className="glass-card flex flex-col items-center justify-center rounded-[var(--radius-card)] border border-[var(--green-border)] bg-[var(--surface-glass)] px-6 py-12 text-center">
              <CheckCircle2 className="h-8 w-8 text-[var(--green)]" />
              <p className="mt-2 text-sm font-bold text-[var(--green)] uppercase">QUEUE CLEAR</p>
              <p className="mt-1 text-xs text-[var(--muted)]">
                All sold items are matched to buy lots or confirmed. Nothing needs manual review.
              </p>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: IMPORT & QUICK LOG */}
      {activeTab === 'import' && (
        <div className="space-y-4">
          <div ref={quickLogSectionRef}>
            <MobileQuickLogForm
              accounts={data?.accounts ?? []}
              marketItems={marketItems}
              defaultAccount={activeAccount}
              onLogged={loadLedger}
            />
          </div>

          <div ref={importSectionRef}>
            <FlippingUtilitiesImporter onImportSuccess={() => loadLedger(false)} />
          </div>

          <div ref={exchangeLoggerSectionRef}>
            <ExchangeLoggerImporter
              marketItems={marketItems}
              onImportSuccess={() => loadLedger(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
