'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { FormattedNumberInput } from '@/components/FormattedNumberInput';
import { formatGp, formatPercent, getWikiIconUrl } from '@/lib/ge-math';
import type {
  EvidenceHorizonInput,
  EvidenceOfferAction,
  EvidenceOfferMode,
  EvidencePlanResponse,
  EvidenceRecommendation,
  EvidenceStatus,
} from '@/lib/evidence-bridge';
import type { MarketItem } from '@/lib/types';

interface EvidencePlannerPanelProps {
  marketItems: MarketItem[];
  onSelectItemId: (itemId: number) => void;
}

const CASH_PRESETS: Array<{ label: string; value: number }> = [
  { label: '5M', value: 5_000_000 },
  { label: '25M', value: 25_000_000 },
  { label: '50M', value: 50_000_000 },
  { label: '100M', value: 100_000_000 },
  { label: '250M', value: 250_000_000 },
];

type StrategyPreset = 'balanced' | 'conservative' | 'active' | 'patient' | 'time' | 'probe';

const STRATEGY_OPTIONS: Array<{ id: StrategyPreset; label: string; hint: string }> = [
  { id: 'balanced', label: 'Balanced', hint: 'Patient + Active + Time + Probe' },
  { id: 'conservative', label: 'Conservative', hint: 'Patient + Time + Active (no Probe)' },
  { id: 'active', label: 'Active', hint: 'Short 15-90m liquid spreads' },
  { id: 'patient', label: 'Patient', hint: '2-12h percentile band holds' },
  { id: 'time', label: 'Time', hint: 'UTC recurring daily windows' },
  { id: 'probe', label: 'Probe', hint: 'Small 5% cap near-band tests' },
];

const MAX_SLOT_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: 'All', value: null },
  { label: '1', value: 1 },
  { label: '2', value: 2 },
  { label: '4', value: 4 },
  { label: '6', value: 6 },
  { label: '8', value: 8 },
];

const VERDICT_HINTS: Record<EvidenceOfferAction['verdict'], string> = {
  hold: 'Keep this offer open — still inside its strategy band or entry window',
  reprice: 'Cancel and relist this offer at the updated target price shown',
  collect: 'Offer is filled or cancelled — collect items/GP in-game to free the GE slot',
  cancel: 'Cancel this offer in-game to free the GE slot and refund GP',
};

const VERDICT_BADGE_STYLES: Record<EvidenceOfferAction['verdict'], string> = {
  hold: 'border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]',
  reprice: 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]',
  collect: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
  cancel: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
};

function formatExactGp(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-US');
}

function formatDeadline(raw: string): string {
  if (!raw) return '—';
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw;
  const d = new Date(parsed);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

function formatFreshness(ageMinutes: number | null): string {
  if (ageMinutes === null || !Number.isFinite(ageMinutes)) return 'No snapshot';
  if (ageMinutes < 1) return '<1m ago';
  if (ageMinutes < 60) return `${Math.round(ageMinutes)}m ago`;
  const hours = ageMinutes / 60;
  return `${hours.toFixed(1)}h ago`;
}

export function EvidencePlannerPanel({
  marketItems,
  onSelectItemId,
}: EvidencePlannerPanelProps) {
  const [status, setStatus] = useState<EvidenceStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [plan, setPlan] = useState<EvidencePlanResponse | null>(null);

  const [cashStackInput, setCashStackInput] = useState<string>('50000000');
  const [horizon, setHorizon] = useState<EvidenceHorizonInput>('active');
  const [strategy, setStrategy] = useState<StrategyPreset>('balanced');
  const [maxNewSlots, setMaxNewSlots] = useState<number | null>(null);
  const [offerMode, setOfferMode] = useState<EvidenceOfferMode>('auto');
  const [writeIntents, setWriteIntents] = useState<boolean>(false);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showMarkdown, setShowMarkdown] = useState(false);

  const statusAbortRef = useRef<AbortController | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const itemsById = useMemo(() => {
    const map = new Map<number, MarketItem>();
    for (const item of marketItems) {
      map.set(item.id, item);
    }
    return map;
  }, [marketItems]);

  const itemsByName = useMemo(() => {
    const map = new Map<string, MarketItem>();
    for (const item of marketItems) {
      map.set(item.name.toLowerCase(), item);
    }
    return map;
  }, [marketItems]);

  const resolveMarketItem = useCallback(
    (itemId: number | null, itemName: string): MarketItem | null => {
      if (itemId !== null) {
        const byId = itemsById.get(itemId);
        if (byId) return byId;
      }
      return itemsByName.get(itemName.toLowerCase()) ?? null;
    },
    [itemsById, itemsByName]
  );

  const loadStatus = useCallback(async () => {
    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;

    setStatusLoading(true);
    try {
      const res = await fetch('/api/evidence/plan', {
        cache: 'no-store',
        signal: controller.signal,
      });
      const text = await res.text();
      if (controller.signal.aborted) return;
      let data: {
        ok?: boolean;
        status?: EvidenceStatus;
        lastPlan?: EvidencePlanResponse | null;
        message?: string;
      } | null = null;
      try {
        data = JSON.parse(text) as {
          ok?: boolean;
          status?: EvidenceStatus;
          lastPlan?: EvidencePlanResponse | null;
          message?: string;
        };
      } catch {
        data = null;
      }
      if (res.ok && data?.status) {
        setStatus(data.status);
        if (data.lastPlan) {
          setPlan((prev) => prev ?? data?.lastPlan ?? null);
        }
      }
    } catch {
      // Ignore transient status fetch failure or abort; user can still run plan
    } finally {
      if (!controller.signal.aborted) {
        setStatusLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadStatus();
    return () => {
      statusAbortRef.current?.abort();
      planAbortRef.current?.abort();
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, [loadStatus]);

  const trimmedCashInput = cashStackInput.replace(/,/g, '').trim();
  const parsedCashStack = trimmedCashInput === '' ? NaN : Number(trimmedCashInput);
  const isCashValid =
    trimmedCashInput.length > 0 &&
    Number.isSafeInteger(parsedCashStack) &&
    parsedCashStack >= 0 &&
    parsedCashStack <= 50_000_000_000;

  const isContradiction = horizon === 'overnight' && strategy === 'active';

  const handleHorizonChange = (next: EvidenceHorizonInput) => {
    setHorizon(next);
    if (next === 'overnight' && strategy === 'active') {
      setStrategy('balanced');
    }
  };

  const handleRunPlan = async (syncFirst: boolean) => {
    if (!isCashValid) {
      setError('Enter a valid non-negative integer GP cash stack (up to 50B).');
      return;
    }
    if (isContradiction) {
      setError('Overnight horizon cannot run Active-only strategy. Switch to Balanced, Patient, or Time.');
      return;
    }

    planAbortRef.current?.abort();
    const controller = new AbortController();
    planAbortRef.current = controller;

    setRunning(true);
    setError(null);
    try {
      const res = await fetch('/api/evidence/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cashStack: Math.floor(parsedCashStack),
          horizon,
          strategies: strategy,
          maxNewSlots,
          writeIntents,
          sync: syncFirst,
          offerMode,
        }),
        signal: controller.signal,
      });
      const text = await res.text();
      if (controller.signal.aborted) return;
      let json: (EvidencePlanResponse & { error?: string; message?: string }) | null = null;
      try {
        json = JSON.parse(text) as EvidencePlanResponse & {
          error?: string;
          message?: string;
        };
      } catch {
        json = null;
      }
      if (!res.ok || !json || !json.ok) {
        throw new Error(json?.message ?? json?.error ?? `Planner request failed (HTTP ${res.status})`);
      }
      setPlan(json);
      if (json.status) {
        setStatus(json.status);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      setError(err instanceof Error ? err.message : 'Failed to run Evidence Flipper planner');
    } finally {
      if (!controller.signal.aborted) {
        setRunning(false);
      }
    }
  };

  const copyValue = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1300);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const allOrders: EvidenceRecommendation[] = useMemo(() => {
    if (!plan) return [];
    return [...plan.sellFills, ...plan.recommendations];
  }, [plan]);

  const totalExpectedProfit = useMemo(() => {
    if (!plan) return 0;
    return plan.recommendations.reduce((sum, rec) => sum + (rec.expectedProfit ?? 0), 0);
  }, [plan]);

  return (
    <div className="space-y-3">
      {/* Top Banner & Control Deck */}
      <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
        {/* Title Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] text-[var(--text)]">
              <Cpu className="h-4 w-4" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-mono text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                  Evidence Flipper — Deterministic Planner
                </h2>
                <span
                  title="Jagex-compliant advisory only: reads local RuneLite snapshots and outputs manual GE orders — never automates clicks"
                  className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--green)]"
                >
                  <ShieldCheck className="h-3 w-3" />
                  <span>Advisory Only</span>
                </span>
              </div>
              <p className="text-[11px] text-[var(--muted)]">
                Zero LLM trade selection · Survival-gated replay sizing · Manual GE execution only
              </p>
            </div>
          </div>

          {/* Engine & RuneLite Status Pills */}
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
            {statusLoading ? (
              <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[var(--muted)]">
                Checking engine...
              </span>
            ) : status ? (
              <>
                <span
                  className={`rounded-[var(--radius-btn)] border px-2 py-0.5 font-bold ${
                    status.available
                      ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                      : 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]'
                  }`}
                >
                  Engine: {status.available ? 'Ready' : 'Missing'}
                </span>
                {status.rsn && (
                  <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[var(--accent)]">
                    RSN: <strong className="text-[var(--text)]">{status.rsn}</strong>
                  </span>
                )}
                <span
                  className={`rounded-[var(--radius-btn)] border px-2 py-0.5 tabular-nums ${
                    status.isFresh
                      ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                      : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)]'
                  }`}
                >
                  RL State: {formatFreshness(status.snapshotAgeMinutes)} ({status.cachedOfferCount}{' '}
                  offers)
                </span>
              </>
            ) : null}
          </div>
        </div>

        {/* Parameter Controls */}
        <div className="space-y-3 p-3.5">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-12">
            {/* Cash Stack */}
            <div className="xl:col-span-3">
              <label className="block font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                Spendable GP ({isCashValid ? formatGp(parsedCashStack) : 'Invalid'})
              </label>
              <FormattedNumberInput
                value={cashStackInput}
                onValueChange={setCashStackInput}
                placeholder="e.g. 25m"
                aria-label="Spendable cash stack in GP"
                className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {CASH_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setCashStackInput(String(preset.value))}
                    title={`Set spendable cash stack to ${preset.label} GP`}
                    className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-mono text-[10px] font-bold transition ${
                      parsedCashStack === preset.value
                        ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--accent)]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Horizon */}
            <div className="xl:col-span-2">
              <span className="block font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                Horizon
              </span>
              <div className="mt-1 grid grid-cols-2 gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5">
                {(['active', 'overnight'] as const).map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => handleHorizonChange(h)}
                    title={
                      h === 'active'
                        ? 'At keyboard — enables short 15-90m active margin flips alongside patient & time-of-day'
                        : 'Away 8-12h — disables 30m active flips and sizes patient offers for a 12h fill window'
                    }
                    className={`rounded-[var(--radius-btn)] px-2 py-1 font-mono text-xs font-bold transition ${
                      horizon === h
                        ? 'bg-[var(--accent-bg)] text-[var(--text)]'
                        : 'text-[var(--muted)] hover:text-[var(--accent)]'
                    }`}
                  >
                    {h === 'active' ? 'Active' : 'Overnight'}
                  </button>
                ))}
              </div>
              <div className="mt-1.5 text-[10px] text-[var(--dim)]">
                {horizon === 'overnight' ? '12h away · disables Active 30m' : 'At keyboard · intraday'}
              </div>
            </div>

            {/* Strategy */}
            <div className="md:col-span-2 xl:col-span-4">
              <span className="block font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                Strategy Profile
              </span>
              <div className="mt-1 flex flex-wrap gap-1">
                {STRATEGY_OPTIONS.map((opt) => {
                  const disabled = horizon === 'overnight' && opt.id === 'active';
                  const active = strategy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => setStrategy(opt.id)}
                      title={opt.hint}
                      className={`rounded-[var(--radius-btn)] border px-2 py-1 font-mono text-[11px] font-bold transition disabled:cursor-not-allowed disabled:opacity-35 ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--accent)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1.5 text-[10px] text-[var(--dim)]">
                {STRATEGY_OPTIONS.find((o) => o.id === strategy)?.hint}
              </div>
            </div>

            {/* Max New Slots */}
            <div className="xl:col-span-3">
              <span className="block font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                Max New Slots
              </span>
              <div className="mt-1 flex flex-wrap gap-1">
                {MAX_SLOT_OPTIONS.map((opt) => {
                  const selected = maxNewSlots === opt.value;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setMaxNewSlots(opt.value)}
                      title={
                        opt.value === null
                          ? 'Use all free GE slots remaining after open-offer triage'
                          : `Cap new buy recommendations to at most ${opt.value} GE slot${opt.value === 1 ? '' : 's'}`
                      }
                      className={`rounded-[var(--radius-btn)] border px-2 py-1 font-mono text-[11px] font-bold tabular-nums transition ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--accent)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1.5 flex items-center gap-2 text-[10px] text-[var(--muted)]">
                <span>Offers:</span>
                <select
                  value={offerMode}
                  onChange={(e) => setOfferMode(e.target.value as EvidenceOfferMode)}
                  aria-label="Open offers source"
                  title="Choose whether to triage live RuneLite slots, fall back to cached slots when offline, or plan against 8 empty slots"
                  className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="auto">Auto (Live → Cached)</option>
                  <option value="live">Live RuneLite Only</option>
                  <option value="cached">Last Cached Slots</option>
                  <option value="empty">8 Free Slots (Empty)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
            <label
              title="Queue recommended orders in state/intents so the next RuneLite sync binds their strategy and stop-loss deadline"
              className="inline-flex cursor-pointer items-center gap-2 font-mono text-[11px] text-[var(--muted)]"
            >
              <input
                type="checkbox"
                checked={writeIntents}
                onChange={(e) => setWriteIntents(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              <span>
                Write order intents (<code className="text-[var(--accent)]">--write-intents</code> when live)
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={running}
                onClick={() => handleRunPlan(false)}
                title="Run the deterministic planner without re-syncing local RuneLite files first"
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 font-mono text-xs font-bold text-[var(--accent)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
              >
                <Terminal className="h-3.5 w-3.5" />
                <span>Plan Only</span>
              </button>

              <button
                type="button"
                disabled={running}
                onClick={() => handleRunPlan(true)}
                title="Sync RuneLite GE state + Flipping Utilities history, triage open offers, and generate new buy orders"
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-4 py-1.5 font-mono text-xs font-bold text-[var(--text)] transition hover:bg-[var(--border)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />
                <span>{running ? 'Running Survival Gates...' : 'Sync & Generate Plan'}</span>
              </button>
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {plan?.warning && (
            <div className="flex items-start gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3 py-2 text-xs text-[var(--accent)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text)]" />
              <span>{plan.warning}</span>
            </div>
          )}
        </div>
      </section>

      {/* Initial Empty State */}
      {!plan && !running && (
        <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-4 py-8 text-center">
          <div className="mx-auto max-w-xl space-y-2">
            <div className="font-mono text-xs font-bold tracking-wider text-[var(--text)] uppercase">
              Ready to Evaluate GE Offers &amp; Market Survival Gates
            </div>
            <p className="text-xs text-[var(--muted)]">
              Click <strong className="text-[var(--text)]">Sync &amp; Generate Plan</strong> to snapshot
              RuneLite&apos;s local GE state, triage every open offer (Hold / Cancel / Collect /
              Reprice), and size deterministic buy orders against live OSRS Wiki liquidity and
              replayed forced-exit risk.
            </p>
          </div>
        </section>
      )}

      {/* Running Skeleton */}
      {running && (
        <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="font-mono text-xs text-[var(--text)]">
            Running deterministic planner (syncing RuneLite + scanning live bands, active spreads &amp;
            UTC holdouts)...
          </div>
          <div className="space-y-1.5">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div key={idx} className="h-9 animate-pulse rounded-[var(--radius-btn)] bg-[var(--subtle)]" />
            ))}
          </div>
        </section>
      )}

      {/* Plan Results */}
      {plan && !running && (
        <>
          {/* Summary KPI Strip */}
          <section className="grid grid-cols-2 gap-2 overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2">
              <div className="font-mono text-[10px] text-[var(--muted)]">DEPLOYABLE GP</div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--text)] tabular-nums">
                {formatGp(plan.summary.deployableGp)}
              </div>
              {(plan.summary.releasedBuyGp > 0 || plan.summary.releasedSellGp > 0) && (
                <div className="font-mono text-[10px] text-[var(--green)] tabular-nums">
                  +{formatGp(plan.summary.releasedBuyGp + plan.summary.releasedSellGp)} released
                </div>
              )}
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2">
              <div className="font-mono text-[10px] text-[var(--muted)]">PLANNED BUY GP</div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--accent)] tabular-nums">
                {formatGp(plan.summary.plannedBuyGp)}
              </div>
              <div className="font-mono text-[10px] text-[var(--muted)] tabular-nums">
                {plan.summary.utilizationPct.toFixed(1)}% deployed
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2">
              <div className="font-mono text-[10px] text-[var(--muted)]">EXP. PROFIT</div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--green)] tabular-nums">
                +{formatGp(totalExpectedProfit)}
              </div>
              <div className="font-mono text-[10px] text-[var(--muted)] tabular-nums">
                {plan.recommendations.length} buy{plan.recommendations.length === 1 ? '' : 's'}
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2">
              <div className="font-mono text-[10px] text-[var(--muted)]">GE SLOTS</div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--text)] tabular-nums">
                {plan.summary.slotsRetained +
                  plan.summary.slotsSellFills +
                  plan.summary.slotsNewBuys}{' '}
                / {plan.summary.slotsMax}
              </div>
              <div className="font-mono text-[10px] text-[var(--muted)] tabular-nums">
                {plan.summary.slotsFree} free · {plan.summary.slotsRetained} held
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2">
              <div className="font-mono text-[10px] text-[var(--muted)]">SOURCE</div>
              <div className="mt-0.5 font-mono text-xs font-bold text-[var(--text)] uppercase">
                {plan.offerSource === 'live_runelite'
                  ? 'Live RL'
                  : plan.offerSource === 'cached_state'
                    ? 'Cached'
                    : 'Empty 8'}
              </div>
              <div className="font-mono text-[10px] text-[var(--muted)]">
                {plan.intentsWritten ? 'Intents queued' : 'Read-only run'}
              </div>
            </div>

            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2">
              <div className="font-mono text-[10px] text-[var(--muted)]">GENERATED</div>
              <div className="mt-0.5 font-mono text-xs font-bold text-[var(--accent)] tabular-nums">
                {new Date(plan.generatedAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </div>
              <div className="font-mono text-[10px] text-[var(--dim)] tabular-nums">
                Gated out:{' '}
                {plan.skippedCounts.patient + plan.skippedCounts.active + plan.skippedCounts.time}
              </div>
            </div>
          </section>

          {plan.summary.constraint && (
            <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3 py-2 font-mono text-[11px] text-[var(--accent)]">
              <span className="font-bold text-[var(--text)]">DEPLOYMENT LIMIT: </span>
              {formatGp(plan.summary.unspentGp)} unspent — limited by {plan.summary.constraint}
            </div>
          )}

          {/* Open Offer Triage Table */}
          {plan.offerActions.length > 0 && (
            <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
              <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-2">
                <span className="font-mono text-[11px] font-bold tracking-wider text-[var(--text)] uppercase">
                  Open Offer Actions ({plan.offerActions.length})
                </span>
                <span className="font-mono text-[10px] text-[var(--muted)]">
                  Click price or qty to copy · Click item for chart drawer
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--canvas)] font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                    <tr>
                      <th className="px-2.5 py-2">Action</th>
                      <th className="px-2.5 py-2">Item</th>
                      <th className="px-2.5 py-2 text-right">Qty</th>
                      <th className="px-2.5 py-2 text-right">Target / Price</th>
                      <th className="px-2.5 py-2 text-right">Live Lo / Hi</th>
                      <th className="px-2.5 py-2 text-right">Age</th>
                      <th className="px-2.5 py-2">Deterministic Triage Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {plan.offerActions.map((offer, idx) => {
                      const matched = resolveMarketItem(offer.itemId, offer.item);
                      const resolvedId = matched?.id ?? offer.itemId;
                      const priceToCopy = offer.effectivePrice;
                      const priceKey = `offer-price-${idx}`;
                      const qtyKey = `offer-qty-${idx}`;
                      const staleThresholdMin =
                        offer.staleThresholdMinutes ??
                        (offer.medianFillMinutes ?? 60) * 1.5;
                      const isStale =
                        offer.verdict !== 'collect' &&
                        (Boolean(offer.isStaleOffer) ||
                          (offer.ageHours !== null && offer.ageHours * 60 > staleThresholdMin));

                      return (
                        <tr
                          key={`${offer.itemId ?? offer.item}-${offer.slot ?? idx}`}
                          className="odd:bg-[var(--surface)] even:bg-[var(--subtle)] hover:bg-[var(--subtle)]"
                        >
                          <td className="px-2.5 py-2 whitespace-nowrap">
                            <div className="flex flex-col items-start gap-1">
                              <span
                                title={VERDICT_HINTS[offer.verdict]}
                                className={`inline-block cursor-help rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                                  VERDICT_BADGE_STYLES[offer.verdict]
                                }`}
                              >
                                {offer.action}
                              </span>
                              {isStale && (
                                <span
                                  title={`Open time exceeds 1.5x median fill duration (${Math.round(staleThresholdMin)}m) — reprice undercut offer`}
                                  className="inline-block rounded-[var(--radius-btn)] border border-[var(--red)] bg-[var(--red-bg)] px-1.5 py-0.5 font-mono text-[9px] font-bold text-[var(--red)] uppercase"
                                >
                                  STALE &gt;1.5x · REPRICE
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-2.5 py-2">
                            <button
                              type="button"
                              disabled={!resolvedId}
                              onClick={() => resolvedId && onSelectItemId(resolvedId)}
                              className="inline-flex items-center gap-2 text-left transition hover:text-[var(--text)] disabled:cursor-default"
                            >
                              {matched && (
                                <span className="flex shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1">
                                  <img
                                    src={getWikiIconUrl(matched.icon)}
                                    alt={offer.item}
                                    loading="lazy"
                                    style={{
                                      width: 'var(--item-icon-size)',
                                      height: 'var(--item-icon-size)',
                                    }}
                                    className="object-contain"
                                    onError={(e) => {
                                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                                    }}
                                  />
                                </span>
                              )}
                              <div>
                                <div className="flex items-center gap-1 font-bold text-[var(--text)]">
                                  <span>{offer.item}</span>
                                  {resolvedId && <ExternalLink className="h-3 w-3 text-[var(--dim)]" />}
                                </div>
                                <div className="font-mono text-[10px] text-[var(--muted)]">
                                  {offer.slot !== null ? `Slot ${offer.slot + 1}` : 'GE Slot'}
                                  {offer.filledQty !== null && offer.filledQty > 0
                                    ? ` · ${formatExactGp(offer.filledQty)} filled`
                                    : ''}
                                  {offer.untracked ? ' · untracked' : ''}
                                </div>
                              </div>
                            </button>
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                            <button
                              type="button"
                              onClick={() => copyValue(qtyKey, String(offer.qty))}
                              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] px-1 py-0.5 text-[var(--accent)] hover:bg-[var(--accent-bg)] hover:text-[var(--text)]"
                              title="Click to copy quantity"
                            >
                              <span>{formatExactGp(offer.qty)}</span>
                              {copiedKey === qtyKey ? (
                                <Check className="h-3 w-3 text-[var(--green)]" />
                              ) : (
                                <Copy className="h-2.5 w-2.5 text-[var(--dim)]" />
                              )}
                            </button>
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                            {priceToCopy !== null ? (
                              <button
                                type="button"
                                onClick={() => copyValue(priceKey, String(Math.round(priceToCopy)))}
                                className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] px-1 py-0.5 font-bold text-[var(--text)] hover:bg-[var(--accent-bg)]"
                                title="Click to copy GP price"
                              >
                                <span>{formatExactGp(priceToCopy)}</span>
                                {copiedKey === priceKey ? (
                                  <Check className="h-3 w-3 text-[var(--green)]" />
                                ) : (
                                  <Copy className="h-2.5 w-2.5 text-[var(--dim)]" />
                                )}
                              </button>
                            ) : (
                              <span className="text-[var(--dim)]">—</span>
                            )}
                            {offer.verdict === 'reprice' &&
                              offer.price !== null &&
                              offer.newPrice !== null && (
                                <div className="text-[10px] text-[var(--dim)] line-through">
                                  {formatExactGp(offer.price)}
                                </div>
                              )}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono text-[11px] text-[var(--muted)] tabular-nums whitespace-nowrap">
                            {formatExactGp(offer.liveLow)} / {formatExactGp(offer.liveHigh)}
                          </td>
                          <td
                            className={`px-2.5 py-2 text-right font-mono text-[11px] tabular-nums whitespace-nowrap ${
                              isStale ? 'font-bold text-[var(--red)]' : 'text-[var(--muted)]'
                            }`}
                          >
                            {offer.ageHours !== null ? `${offer.ageHours.toFixed(1)}h` : '—'}
                          </td>
                          <td className="max-w-md px-2.5 py-2 text-[11px] text-[var(--muted)]">
                            {offer.note || offer.basis}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Recommended New Orders & Sell Fills Table */}
          <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-2">
              <span className="font-mono text-[11px] font-bold tracking-wider text-[var(--text)] uppercase">
                Recommended GE Orders ({allOrders.length})
              </span>
              <span className="font-mono text-[10px] text-[var(--muted)]">
                Click qty, buy price, or sell target to copy exact integer
              </span>
            </div>

            {allOrders.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[var(--muted)]">
                No new orders cleared the deterministic survival gates for the current parameters.
                {plan.summary.constraint ? ` (${plan.summary.constraint})` : ''}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--canvas)] font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                    <tr>
                      <th className="px-2.5 py-2">Action</th>
                      <th className="px-2.5 py-2">Item</th>
                      <th className="px-2.5 py-2 text-right">Qty</th>
                      <th className="px-2.5 py-2 text-right">Price</th>
                      <th className="px-2.5 py-2 text-right">Capital</th>
                      <th className="px-2.5 py-2 text-right">Exp. Profit</th>
                      <th className="px-2.5 py-2 text-right">Live Lo / Hi</th>
                      <th className="px-2.5 py-2 text-right">Sell Target</th>
                      <th className="px-2.5 py-2">Deadline</th>
                      <th className="px-2.5 py-2">Basis</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {allOrders.map((row, idx) => {
                      const matched = resolveMarketItem(row.itemId, row.item);
                      const resolvedId = matched?.id ?? row.itemId;
                      const roiPct =
                        row.capital && row.capital > 0 && row.expectedProfit !== null
                          ? (row.expectedProfit / row.capital) * 100
                          : null;
                      const qtyKey = `rec-qty-${idx}`;
                      const priceKey = `rec-price-${idx}`;
                      const targetKey = `rec-target-${idx}`;

                      return (
                        <tr
                          key={`${row.action}-${row.itemId ?? row.item}-${idx}`}
                          className="odd:bg-[var(--surface)] even:bg-[var(--subtle)] hover:bg-[var(--subtle)]"
                        >
                          <td className="px-2.5 py-2 whitespace-nowrap">
                            <div className="flex flex-col gap-1">
                              <span
                                title={
                                  row.action === 'buy'
                                    ? 'Place a new GE buy offer at the listed price and quantity'
                                    : 'List filled or returned units for sale at the target price'
                                }
                                className={`inline-block w-fit cursor-help rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                                  row.action === 'buy'
                                    ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                                    : 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                                }`}
                              >
                                {row.action}
                              </span>
                              <span className="font-mono text-[9px] text-[var(--muted)] uppercase">
                                {row.strategy}
                              </span>
                            </div>
                          </td>

                          <td className="px-2.5 py-2">
                            <button
                              type="button"
                              disabled={!resolvedId}
                              onClick={() => resolvedId && onSelectItemId(resolvedId)}
                              className="inline-flex items-center gap-2 text-left transition hover:text-[var(--text)] disabled:cursor-default"
                            >
                              {matched && (
                                <span className="flex shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1">
                                  <img
                                    src={getWikiIconUrl(matched.icon)}
                                    alt={row.item}
                                    loading="lazy"
                                    style={{
                                      width: 'var(--item-icon-size)',
                                      height: 'var(--item-icon-size)',
                                    }}
                                    className="object-contain"
                                    onError={(e) => {
                                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                                    }}
                                  />
                                </span>
                              )}
                              <div>
                                <div className="flex items-center gap-1 font-bold text-[var(--text)]">
                                  <span>{row.item}</span>
                                  {resolvedId && <ExternalLink className="h-3 w-3 text-[var(--dim)]" />}
                                </div>
                                {row.horizon && (
                                  <div className="font-mono text-[10px] text-[var(--dim)]">
                                    Window {row.horizon}
                                  </div>
                                )}
                              </div>
                            </button>
                          </td>

                          <td className="px-2.5 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => copyValue(qtyKey, String(row.qty))}
                              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] px-1 py-0.5 text-[var(--accent)] hover:bg-[var(--accent-bg)] hover:text-[var(--text)]"
                              title="Click to copy quantity"
                            >
                              <span>{formatExactGp(row.qty)}</span>
                              {copiedKey === qtyKey ? (
                                <Check className="h-3 w-3 text-[var(--green)]" />
                              ) : (
                                <Copy className="h-2.5 w-2.5 text-[var(--dim)]" />
                              )}
                            </button>
                          </td>

                          <td className="px-2.5 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => copyValue(priceKey, String(row.price))}
                              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] px-1 py-0.5 font-bold text-[var(--green)] hover:bg-[var(--green-bg)]"
                              title="Click to copy limit price"
                            >
                              <span>{formatExactGp(row.price)}</span>
                              {copiedKey === priceKey ? (
                                <Check className="h-3 w-3 text-[var(--green)]" />
                              ) : (
                                <Copy className="h-2.5 w-2.5 text-[var(--dim)]" />
                              )}
                            </button>
                          </td>

                          <td className="px-2.5 py-2 text-right font-mono text-[var(--accent)] tabular-nums whitespace-nowrap">
                            {row.capital !== null ? formatGp(row.capital) : '—'}
                          </td>

                          <td className="px-2.5 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {row.expectedProfit !== null ? (
                              <div>
                                <div
                                  className={`font-bold ${
                                    row.expectedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                                  }`}
                                >
                                  {row.expectedProfit >= 0 ? '+' : ''}
                                  {formatGp(row.expectedProfit)}
                                </div>
                                {roiPct !== null && (
                                  <div className="text-[10px] text-[var(--muted)]">
                                    {formatPercent(roiPct)}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-[var(--dim)]">—</span>
                            )}
                          </td>

                          <td className="px-2.5 py-2 text-right font-mono text-[11px] text-[var(--muted)] tabular-nums whitespace-nowrap">
                            {formatExactGp(row.liveLow)} / {formatExactGp(row.liveHigh)}
                          </td>

                          <td className="px-2.5 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {row.sellTarget !== null ? (
                              <button
                                type="button"
                                onClick={() =>
                                  copyValue(targetKey, String(Math.round(row.sellTarget ?? 0)))
                                }
                                className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] px-1 py-0.5 font-bold text-[var(--text)] hover:bg-[var(--accent-bg)]"
                                title="Click to copy sell target"
                              >
                                <span>{formatExactGp(row.sellTarget)}</span>
                                {copiedKey === targetKey ? (
                                  <Check className="h-3 w-3 text-[var(--green)]" />
                                ) : (
                                  <Copy className="h-2.5 w-2.5 text-[var(--dim)]" />
                                )}
                              </button>
                            ) : (
                              <span className="text-[var(--dim)]">—</span>
                            )}
                          </td>

                          <td className="px-2.5 py-2 font-mono text-[11px] text-[var(--accent)] tabular-nums whitespace-nowrap">
                            {formatDeadline(row.deadline)}
                          </td>

                          <td className="max-w-xs px-2.5 py-2 text-[11px] text-[var(--muted)]">
                            <div className="text-[var(--accent)]">{row.basis}</div>
                            {row.reason && row.reason !== row.basis && (
                              <div className="mt-0.5 text-[10px] text-[var(--dim)]">{row.reason}</div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Raw Markdown Output Collapsible */}
          <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
            <div className="flex items-center justify-between bg-[var(--subtle)] px-3 py-2">
              <button
                type="button"
                onClick={() => setShowMarkdown((v) => !v)}
                className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase hover:text-[var(--text)]"
              >
                {showMarkdown ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
                <span>Raw Planner Markdown</span>
              </button>

              <button
                type="button"
                onClick={() => copyValue('raw-md', plan.rawMarkdown)}
                className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--accent)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                {copiedKey === 'raw-md' ? (
                  <>
                    <Check className="h-3 w-3 text-[var(--green)]" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>Copy Markdown</span>
                  </>
                )}
              </button>
            </div>

            {showMarkdown && (
              <pre className="overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--canvas)] p-3 font-mono text-[11px] text-[var(--accent)]">
                {plan.rawMarkdown}
              </pre>
            )}
          </section>
        </>
      )}
    </div>
  );
}
