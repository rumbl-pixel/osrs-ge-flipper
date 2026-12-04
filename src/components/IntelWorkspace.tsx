'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Lock,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ChatMessageRow, type FlipbotChatMessage, type ReferencedChatItem } from '@/components/FlipbotChatMessage';
import { FormattedNumberInput } from '@/components/FormattedNumberInput';
import { OsrsItemIcon } from '@/components/OsrsItemIcon';
import { formatGp, formatPercent } from '@/lib/ge-math';
import type {
  EvidenceOfferAction,
  EvidencePlanResponse,
  EvidenceStatus,
} from '@/lib/evidence-bridge';
import type { PlanRecommendation, PlanResponse, PlanRisk, PlanStrategy } from '@/lib/plan-engine';
import type { MarketItem, MembersFilter } from '@/lib/types';

export interface IntelWorkspaceProps {
  marketItems: MarketItem[];
  cashStackCap: number | null;
  membersFilter: MembersFilter;
  accountName?: string;
  authenticated: boolean;
  onSelectItemId: (itemId: number) => void;
  onOpenSettings: () => void;
}

type Mode = 'plan' | 'advisor';

const CASH_PRESETS: Array<{ label: string; value: number }> = [
  { label: '5M', value: 5_000_000 },
  { label: '25M', value: 25_000_000 },
  { label: '50M', value: 50_000_000 },
  { label: '100M', value: 100_000_000 },
  { label: '250M', value: 250_000_000 },
];

const STRATEGY_OPTIONS: Array<{ id: PlanStrategy; label: string; hint: string }> = [
  { id: 'balanced', label: 'Balanced', hint: 'Blend of fast and patient flips' },
  { id: 'conservative', label: 'Conservative', hint: 'Higher ROI floor, longer holds' },
  { id: 'active', label: 'Active', hint: 'Short 15-90m liquid spreads (needs you at the keyboard)' },
  { id: 'patient', label: 'Patient', hint: '2-12h holds inside the daily band' },
  { id: 'time', label: 'Time', hint: 'Recurring UTC windows' },
  { id: 'probe', label: 'Probe', hint: 'Small test orders near the band edge' },
];

const RISK_OPTIONS: Array<{ id: PlanRisk; label: string; hint: string }> = [
  { id: 'safe', label: 'Safe', hint: 'Deep liquidity only (24h vol >= 200)' },
  { id: 'balanced', label: 'Balanced', hint: 'Solid liquidity (24h vol >= 25)' },
  { id: 'aggressive', label: 'Aggressive', hint: 'Accepts thinner liquidity (24h vol >= 5)' },
];

const STARTER_PROMPTS: readonly string[] = [
  'Explain this plan in plain English',
  'Which of these flips is safest overnight?',
  'Where am I risking the most capital?',
  'What should I reprice first?',
];

const VERDICT_BADGE_STYLES: Record<EvidenceOfferAction['verdict'], string> = {
  hold: 'border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]',
  reprice: 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]',
  collect: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
  cancel: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
};

const VERDICT_HINTS: Record<EvidenceOfferAction['verdict'], string> = {
  hold: 'Keep this offer open — still inside its band or entry window',
  reprice: 'Cancel and relist at the updated price shown',
  collect: 'Offer is filled or cancelled — collect items/GP to free the slot',
  cancel: 'Cancel in-game to free the GE slot and refund GP',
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
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}

function formatFreshness(ageMinutes: number | null): string {
  if (ageMinutes === null || !Number.isFinite(ageMinutes)) return 'No snapshot';
  if (ageMinutes < 1) return '<1m ago';
  if (ageMinutes < 60) return `${Math.round(ageMinutes)}m ago`;
  return `${(ageMinutes / 60).toFixed(1)}h ago`;
}

export function IntelWorkspace({
  marketItems,
  cashStackCap,
  membersFilter,
  accountName,
  authenticated,
  onSelectItemId,
  onOpenSettings,
}: IntelWorkspaceProps) {
  const [mode, setMode] = useState<Mode>('plan');

  // ---- Deterministic plan state ----
  const [cashStackInput, setCashStackInput] = useState<string>(
    cashStackCap ? String(cashStackCap) : '50000000'
  );
  const [horizon, setHorizon] = useState<'active' | 'overnight'>('active');
  const [strategy, setStrategy] = useState<PlanStrategy>('balanced');
  const [risk, setRisk] = useState<PlanRisk>('balanced');
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [planRunning, setPlanRunning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  // ---- Local-holder triage state ----
  const [status, setStatus] = useState<EvidenceStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [triage, setTriage] = useState<EvidencePlanResponse | null>(null);
  const [triageRunning, setTriageRunning] = useState(false);
  const [triageError, setTriageError] = useState<string | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const planAbortRef = useRef<AbortController | null>(null);
  const triageAbortRef = useRef<AbortController | null>(null);

  const itemsById = useMemo(() => {
    const map = new Map<number, MarketItem>();
    for (const item of marketItems) map.set(item.id, item);
    return map;
  }, [marketItems]);
  const itemsByName = useMemo(() => {
    const map = new Map<string, MarketItem>();
    for (const item of marketItems) map.set(item.name.toLowerCase(), item);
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

  const copyValue = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(
        () => setCopiedKey((prev) => (prev === key ? null : prev)),
        1300
      );
    } catch {
      /* clipboard unavailable */
    }
  }, []);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await fetch('/api/evidence/plan', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: EvidenceStatus;
        lastPlan?: EvidencePlanResponse | null;
      } | null;
      if (res.ok && data?.status) {
        setStatus(data.status);
        if (data.lastPlan) setTriage((prev) => prev ?? data.lastPlan ?? null);
      } else {
        setStatus(null);
      }
    } catch {
      setStatus(null);
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    return () => {
      planAbortRef.current?.abort();
      triageAbortRef.current?.abort();
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, [loadStatus]);

  const trimmedCash = cashStackInput.replace(/,/g, '').trim();
  const parsedCash = trimmedCash === '' ? NaN : Number(trimmedCash);
  const isCashValid =
    trimmedCash.length > 0 &&
    Number.isSafeInteger(parsedCash) &&
    parsedCash >= 0 &&
    parsedCash <= 50_000_000_000;

  const isContradiction = horizon === 'overnight' && strategy === 'active';

  const handleHorizonChange = (next: 'active' | 'overnight') => {
    setHorizon(next);
    if (next === 'overnight' && strategy === 'active') setStrategy('balanced');
  };

  const runPlan = useCallback(
    async (refreshMarket: boolean) => {
      if (!isCashValid) {
        setPlanError('Enter a valid non-negative integer GP cash stack (up to 50B).');
        return;
      }
      if (isContradiction) {
        setPlanError('Overnight cannot run the Active strategy. Pick Balanced, Patient, Time, or Conservative.');
        return;
      }
      planAbortRef.current?.abort();
      const controller = new AbortController();
      planAbortRef.current = controller;
      setPlanRunning(true);
      setPlanError(null);
      try {
        const res = await fetch('/api/plan/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cashStack: Math.floor(parsedCash),
            horizon,
            strategy,
            risk,
            intentMode: 'aggressive',
          }),
          signal: controller.signal,
        });
        const json = (await res.json().catch(() => null)) as
          | (PlanResponse & { message?: string; error?: string })
          | null;
        if (controller.signal.aborted) return;
        if (!res.ok || !json || !json.ok) {
          throw new Error(json?.message ?? json?.error ?? `Plan failed (HTTP ${res.status})`);
        }
        setPlan(json);
        if (refreshMarket) await loadStatus();
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
        setPlanError(err instanceof Error ? err.message : 'Failed to generate plan');
      } finally {
        if (!controller.signal.aborted) setPlanRunning(false);
      }
    },
    [isCashValid, isContradiction, parsedCash, horizon, strategy, risk, loadStatus]
  );

  const runTriage = useCallback(async () => {
    if (!isCashValid) {
      setTriageError('Enter a valid GP cash stack first.');
      return;
    }
    triageAbortRef.current?.abort();
    const controller = new AbortController();
    triageAbortRef.current = controller;
    setTriageRunning(true);
    setTriageError(null);
    try {
      const res = await fetch('/api/evidence/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cashStack: Math.floor(parsedCash),
          horizon,
          strategies: strategy,
          offerMode: 'auto',
          sync: true,
          writeIntents: false,
        }),
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => null)) as
        | (EvidencePlanResponse & { message?: string; error?: string })
        | null;
      if (controller.signal.aborted) return;
      if (!res.ok || !json || !json.ok) {
        throw new Error(json?.message ?? json?.error ?? `Triage failed (HTTP ${res.status})`);
      }
      setTriage(json);
      if (json.status) setStatus(json.status);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      setTriageError(err instanceof Error ? err.message : 'Failed to triage open offers');
    } finally {
      if (!controller.signal.aborted) setTriageRunning(false);
    }
  }, [isCashValid, parsedCash, horizon, strategy]);

  if (!authenticated) {
    return (
      <section className="glass-card mx-auto max-w-2xl rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6 text-center shadow-lg">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[var(--radius-card)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
          <Lock className="h-5 w-5" />
        </div>
        <h2 className="mt-3 text-base font-bold text-[var(--text)]">Flipbot Intel is Locked</h2>
        <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[var(--muted)]">
          Sign in to build deterministic flip plans, triage your open GE offers, and talk to
          Flipbot about your live positions and history.
        </p>
        <a
          href="/login?next=/"
          className="mt-4 inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90"
        >
          <Lock className="h-3.5 w-3.5" />
          <span>Sign In with Passcode</span>
        </a>
      </section>
    );
  }

  return (
    <div className="space-y-3">
      {/* Unified header */}
      <section className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
            <Bot className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="font-mono text-xs font-bold tracking-wider text-[var(--text)] uppercase">
              Flipbot Intel
            </h2>
            <p className="text-[11px] text-[var(--muted)]">
              Deterministic plan · open-offer triage · conversational advisor
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setMode('plan')}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold transition ${
              mode === 'plan' ? 'bg-[var(--accent-bg)] text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--accent)]'
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            Plan & Triage
          </button>
          <button
            type="button"
            onClick={() => setMode('advisor')}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold transition ${
              mode === 'advisor' ? 'bg-[var(--accent-bg)] text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--accent)]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Advisor
          </button>
        </div>
      </section>

      {mode === 'plan' ? (
        <>
          {/* Control deck */}
          <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3.5 py-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold tracking-wider text-[var(--text)] uppercase">
                <Cpu className="h-3.5 w-3.5" />
                Deterministic planner
                <span className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] px-1.5 py-0.5 text-[9px] text-[var(--green)]">
                  <ShieldCheck className="h-2.5 w-2.5" />
                  Advisory
                </span>
              </span>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                {statusLoading ? (
                  <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[var(--muted)]">
                    Checking local holder…
                  </span>
                ) : status?.repoReady ? (
                  <>
                    <span className="rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] px-2 py-0.5 font-bold text-[var(--green)]">
                      Local holder ready
                    </span>
                    {status.rsn && (
                      <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[var(--accent)]">
                        RSN <strong className="text-[var(--text)]">{status.rsn}</strong>
                      </span>
                    )}
                    <span
                      className={`rounded-[var(--radius-btn)] border px-2 py-0.5 tabular-nums ${
                        status.isFresh
                          ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                          : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)]'
                      }`}
                    >
                      RL {formatFreshness(status.snapshotAgeMinutes)} · {status.cachedOfferCount} offers
                    </span>
                  </>
                ) : (
                  <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[var(--muted)]">
                    Local holder offline · live-priced plan only
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-3 p-3.5">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-12">
                <div className="xl:col-span-3">
                  <label className="block font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                    Spendable GP ({isCashValid ? formatGp(parsedCash) : 'Invalid'})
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
                        className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-mono text-[10px] font-bold transition ${
                          parsedCash === preset.value
                            ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                            : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--accent)]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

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
                        className={`rounded-[var(--radius-btn)] px-2 py-1 font-mono text-xs font-bold transition ${
                          horizon === h ? 'bg-[var(--accent-bg)] text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--accent)]'
                        }`}
                      >
                        {h === 'active' ? 'Active' : 'Overnight'}
                      </button>
                    ))}
                  </div>
                  <div className="mt-1.5 text-[10px] text-[var(--dim)]">
                    {horizon === 'overnight' ? '12h window · active disabled' : 'Intraday, at keyboard'}
                  </div>
                </div>

                <div className="md:col-span-2 xl:col-span-4">
                  <span className="block font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                    Strategy
                  </span>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {STRATEGY_OPTIONS.map((opt) => {
                      const disabled = horizon === 'overnight' && opt.id === 'active';
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={disabled}
                          onClick={() => setStrategy(opt.id)}
                          title={opt.hint}
                          className={`rounded-[var(--radius-btn)] border px-2 py-1 font-mono text-[11px] font-bold transition disabled:cursor-not-allowed disabled:opacity-35 ${
                            strategy === opt.id
                              ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                              : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--accent)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="xl:col-span-3">
                  <span className="block font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                    Risk
                  </span>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {RISK_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setRisk(opt.id)}
                        title={opt.hint}
                        className={`rounded-[var(--radius-btn)] border px-2 py-1 font-mono text-[11px] font-bold transition ${
                          risk === opt.id
                            ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                            : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--accent)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                <span className="text-[11px] text-[var(--muted)]">
                  Every price, tax, quantity and EV is computed server-side from live Wiki data.
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {status?.repoReady && (
                    <button
                      type="button"
                      disabled={triageRunning}
                      onClick={runTriage}
                      title="Sync local RuneLite, triage open offers, and re-derive economics with the TS engine"
                      className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 font-mono text-xs font-bold text-[var(--accent)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${triageRunning ? 'animate-spin' : ''}`} />
                      <span>{triageRunning ? 'Triaging…' : 'Sync & Triage'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={planRunning}
                    onClick={() => runPlan(true)}
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-4 py-1.5 font-mono text-xs font-bold text-[var(--text)] transition hover:bg-[var(--border)] disabled:opacity-50"
                  >
                    <Sparkles className={`h-3.5 w-3.5 ${planRunning ? 'animate-pulse' : ''}`} />
                    <span>{planRunning ? 'Optimising…' : 'Generate Plan'}</span>
                  </button>
                </div>
              </div>

              {planError && (
                <div className="flex items-start gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{planError}</span>
                </div>
              )}
              {triageError && (
                <div className="flex items-start gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{triageError}</span>
                </div>
              )}
            </div>
          </section>

          {!plan && !planRunning && (
            <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-4 py-8 text-center">
              <div className="mx-auto max-w-xl space-y-2">
                <div className="font-mono text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                  Ready to size your next GE cycle
                </div>
                <p className="text-xs text-[var(--muted)]">
                  Set a cash stack and hit <strong className="text-[var(--text)]">Generate Plan</strong> to
                  rank flips by expected profit per hour, cap quantity by realistic absorption, and
                  allocate your GE slots — with exact 2% tax, the 5M cap and all 47 exemptions applied.
                </p>
              </div>
            </section>
          )}

          {planRunning && (
            <section className="space-y-1.5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="font-mono text-xs text-[var(--text)]">
                Computing plan from live Wiki prices…
              </div>
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="h-9 animate-pulse rounded-[var(--radius-btn)] bg-[var(--subtle)]" />
              ))}
            </section>
          )}

          {plan && !planRunning && (
            <>
              <PlanSummaryStrip plan={plan} />

              <PlanOrdersTable
                recommendations={plan.recommendations}
                resolveMarketItem={resolveMarketItem}
                onSelectItemId={onSelectItemId}
                copyValue={copyValue}
                copiedKey={copiedKey}
              />

              {plan.skipped.length > 0 && (
                <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
                  <button
                    type="button"
                    onClick={() => setShowSkipped((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 bg-[var(--subtle)] px-3 py-2 text-left"
                  >
                    <span className="min-w-0 inline-flex items-center gap-1.5 font-mono text-[11px] font-bold tracking-wider text-[var(--accent)] uppercase">
                      {showSkipped ? <ChevronUp className="h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
                      Gated out ({plan.skipped.length})
                    </span>
                    <span className="shrink-0 text-right font-mono text-[10px] text-[var(--muted)]">
                      Why items did not qualify
                    </span>
                  </button>
                  {showSkipped && (
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {plan.skipped.map((s) => (
                        <div key={s.itemId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-1.5 text-[11px]">
                          <span className="min-w-0 break-words text-[var(--text)]">{s.item}</span>
                          <span className="shrink-0 font-mono text-right text-[var(--muted)]">{s.reason}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {triage && <TriageSection triage={triage} resolveMarketItem={resolveMarketItem} onSelectItemId={onSelectItemId} />}
        </>
      ) : (
        <AdvisorChat
          cashStackCap={cashStackCap}
          membersFilter={membersFilter}
          accountName={accountName}
          plan={plan}
          onSelectItemId={onSelectItemId}
          onOpenSettings={onOpenSettings}
        />
      )}
    </div>
  );
}

function PlanSummaryStrip({ plan }: { plan: PlanResponse }) {
  const s = plan.summary;
  const kpis: Array<{ label: string; value: string; sub?: string; tone?: string }> = [
    { label: 'DEPLOYING', value: formatGp(s.plannedBuyGp), sub: `${s.capitalUtilizationPct.toFixed(1)}% of budget` },
    { label: 'EXP. PROFIT', value: `+${formatGp(s.expectedProfit)}`, sub: `${formatPercent(s.portfolioRewardRiskRatio * 100)} R/R`, tone: 'text-[var(--green)]' },
    { label: 'EV / HOUR', value: `+${formatGp(s.expectedProfitPerHour)}`, sub: `~${s.expectedHours.toFixed(1)}h cycle`, tone: 'text-[var(--accent)]' },
    { label: 'GE SLOTS', value: `${s.slotAllocation} / ${s.slotsMax}`, sub: `${formatGp(s.unspentGp)} unspent` },
    { label: 'CASH STACK', value: formatGp(s.cashStack), sub: `${formatGp(s.reserveGp)} reserve` },
    {
      label: 'LIMITER',
      value: s.constraint === 'cash' ? 'Cash' : s.constraint === 'slots' ? 'Slots' : s.constraint === 'no-eligible' ? 'No edge' : '—',
      sub: `${plan.diagnostics.itemsEligible} eligible`,
    },
  ];
  return (
    <section className="grid grid-cols-2 gap-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-2.5 sm:grid-cols-3 xl:grid-cols-6">
      {kpis.map((k) => (
        <div key={k.label} className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2">
          <div className="font-mono text-[10px] text-[var(--muted)]">{k.label}</div>
          <div className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${k.tone ?? 'text-[var(--text)]'}`}>
            {k.value}
          </div>
          {k.sub && <div className="font-mono text-[10px] text-[var(--muted)] tabular-nums">{k.sub}</div>}
        </div>
      ))}
    </section>
  );
}

function PlanOrdersTable({
  recommendations,
  resolveMarketItem,
  onSelectItemId,
  copyValue,
  copiedKey,
}: {
  recommendations: PlanRecommendation[];
  resolveMarketItem: (itemId: number | null, itemName: string) => MarketItem | null;
  onSelectItemId: (id: number) => void;
  copyValue: (key: string, text: string) => void;
  copiedKey: string | null;
}) {
  return (
    <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-2">
        <span className="font-mono text-[11px] font-bold tracking-wider text-[var(--text)] uppercase">
          Recommended Buy Orders ({recommendations.length})
        </span>
        <span className="min-w-0 font-mono text-[10px] text-[var(--muted)]">
          Click price, qty or target to copy · tile opens the chart
        </span>
      </div>

      {recommendations.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-[var(--muted)]">
          No flips cleared the survival gates for this cash, horizon and risk. Loosen risk or raise the stack.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--canvas)] font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
              <tr>
                <th className="px-2.5 py-2">#</th>
                <th className="px-2.5 py-2">Item</th>
                <th className="px-2.5 py-2 text-right">Qty</th>
                <th className="px-2.5 py-2 text-right">Buy</th>
                <th className="px-2.5 py-2 text-right">Sell Target</th>
                <th className="px-2.5 py-2 text-right">Capital</th>
                <th className="px-2.5 py-2 text-right">Margin</th>
                <th className="px-2.5 py-2 text-right">ROI</th>
                <th className="px-2.5 py-2 text-right">Success</th>
                <th className="px-2.5 py-2 text-right">Exp. Profit</th>
                <th className="px-2.5 py-2 text-right">EV/hr</th>
                <th className="px-2.5 py-2">Deadline</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {recommendations.map((row, idx) => {
                const matched = resolveMarketItem(row.itemId, row.item);
                const qtyKey = `q-${idx}`;
                const buyKey = `b-${idx}`;
                const sellKey = `s-${idx}`;
                return (
                  <tr key={row.itemId} className="odd:bg-[var(--surface)] even:bg-[var(--subtle)] hover:bg-[var(--subtle)]">
                    <td className="px-2.5 py-2 font-mono text-[var(--dim)] tabular-nums">{idx + 1}</td>
                    <td className="px-2.5 py-2">
                      <button
                        type="button"
                        onClick={() => onSelectItemId(row.itemId)}
                        className="inline-flex items-center gap-2 text-left transition hover:text-[var(--text)]"
                      >
                        <OsrsItemIcon icon={matched?.icon} name={row.item} size="var" framed />
                        <div>
                          <div className="flex items-center gap-1 font-bold text-[var(--text)]">
                            {row.item}
                            <ArrowUpRight className="h-3 w-3 text-[var(--dim)]" />
                          </div>
                          <div className="flex flex-wrap items-center gap-1 font-mono text-[9px] text-[var(--muted)]">
                            {row.isTaxExempt && (
                              <span className="rounded border border-[var(--border)] px-1 text-[var(--accent)]">TAX FREE</span>
                            )}
                            <span>Vol {formatGp(row.volume24h)}/24h</span>
                          </div>
                          {row.reasons.length > 0 && (
                            <div className="mt-0.5 font-mono text-[9px] text-[var(--dim)]">{row.reasons.join(' · ')}</div>
                          )}
                        </div>
                      </button>
                    </td>
                    <td className="px-2.5 py-2 text-right">
                      <CopyButton k={qtyKey} label={formatExactGp(row.qty)} copiedKey={copiedKey} onCopy={copyValue} />
                    </td>
                    <td className="px-2.5 py-2 text-right">
                      <CopyButton k={buyKey} label={formatExactGp(row.buyPrice)} copiedKey={copiedKey} onCopy={copyValue} bold />
                    </td>
                    <td className="px-2.5 py-2 text-right">
                      <CopyButton k={sellKey} label={formatExactGp(row.sellTarget)} copiedKey={copiedKey} onCopy={copyValue} tone="green" />
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono text-[var(--accent)] tabular-nums">
                      {formatGp(row.capital)}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatGp(row.netMarginPerItem)}</td>
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatPercent(row.roiPct)}</td>
                    <td className="px-2.5 py-2 text-right font-mono text-[11px] tabular-nums">
                      {Math.round(row.successProbability * 100)}%
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono font-bold text-[var(--green)] tabular-nums">
                      +{formatGp(row.expectedProfit)}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono text-[var(--accent)] tabular-nums">
                      +{formatGp(row.expectedProfitPerHour)}
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[11px] text-[var(--muted)] tabular-nums whitespace-nowrap">
                      {Math.round(row.offerDeadlineMinutes)}m
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CopyButton({
  k,
  label,
  copiedKey,
  onCopy,
  bold,
  tone,
}: {
  k: string;
  label: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  bold?: boolean;
  tone?: 'green';
}) {
  return (
    <button
      type="button"
      onClick={() => onCopy(k, label.replace(/,/g, ''))}
      className={`inline-flex items-center gap-1 rounded-[var(--radius-btn)] px-1 py-0.5 font-mono tabular-nums hover:bg-[var(--accent-bg)] ${
        tone === 'green' ? 'text-[var(--green)]' : bold ? 'font-bold text-[var(--text)]' : 'text-[var(--accent)]'
      }`}
      title="Click to copy"
    >
      <span>{label}</span>
      {copiedKey === k ? (
        <Check className="h-3 w-3 text-[var(--green)]" />
      ) : (
        <Copy className="h-2.5 w-2.5 text-[var(--dim)]" />
      )}
    </button>
  );
}

function TriageSection({
  triage,
  resolveMarketItem,
  onSelectItemId,
}: {
  triage: EvidencePlanResponse;
  resolveMarketItem: (itemId: number | null, itemName: string) => MarketItem | null;
  onSelectItemId: (id: number) => void;
}) {
  const orders = [...triage.sellFills, ...triage.recommendations];
  return (
    <div className="space-y-3">
      {triage.warning && (
        <div className="flex items-start gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3 py-2 text-xs text-[var(--accent)]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text)]" />
          <span>{triage.warning}</span>
        </div>
      )}

      {triage.offerActions.length > 0 && (
        <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-2">
            <span className="font-mono text-[11px] font-bold tracking-wider text-[var(--text)] uppercase">
              Open Offer Actions ({triage.offerActions.length})
            </span>
            <span className="min-w-0 text-right font-mono text-[10px] text-[var(--muted)]">Local RuneLite snapshot</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[var(--border)] bg-[var(--canvas)] font-mono text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                <tr>
                  <th className="px-2.5 py-2">Action</th>
                  <th className="px-2.5 py-2">Item</th>
                  <th className="px-2.5 py-2 text-right">Qty</th>
                  <th className="px-2.5 py-2 text-right">Price</th>
                  <th className="px-2.5 py-2 text-right">Live Lo / Hi</th>
                  <th className="px-2.5 py-2 text-right">Age</th>
                  <th className="px-2.5 py-2">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {triage.offerActions.map((offer, idx) => {
                  const matched = resolveMarketItem(offer.itemId, offer.item);
                  const resolvedId = matched?.id ?? offer.itemId;
                  return (
                    <tr key={`${offer.itemId ?? offer.item}-${offer.slot ?? idx}`} className="odd:bg-[var(--surface)] even:bg-[var(--subtle)]">
                      <td className="px-2.5 py-2">
                        <span
                          title={VERDICT_HINTS[offer.verdict]}
                          className={`inline-block rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${VERDICT_BADGE_STYLES[offer.verdict]}`}
                        >
                          {offer.action}
                        </span>
                      </td>
                      <td className="px-2.5 py-2">
                        <button
                          type="button"
                          disabled={!resolvedId}
                          onClick={() => resolvedId && onSelectItemId(resolvedId)}
                          className="inline-flex items-center gap-2 text-left font-bold text-[var(--text)] disabled:cursor-default"
                        >
                          <OsrsItemIcon icon={matched?.icon} name={offer.item} size={16} />
                          <span>{offer.item}</span>
                          <span className="font-mono text-[10px] font-normal text-[var(--muted)]">
                            {offer.slot !== null ? `Slot ${offer.slot + 1}` : 'GE Slot'}
                          </span>
                        </button>
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatExactGp(offer.qty)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatExactGp(offer.effectivePrice)}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-[11px] text-[var(--muted)] tabular-nums whitespace-nowrap">
                        {formatExactGp(offer.liveLow)} / {formatExactGp(offer.liveHigh)}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono text-[11px] text-[var(--muted)] tabular-nums">
                        {offer.ageHours !== null ? `${offer.ageHours.toFixed(1)}h` : '—'}
                      </td>
                      <td className="max-w-md px-2.5 py-2 text-[11px] text-[var(--muted)]">{offer.note || offer.basis}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-2">
          <span className="font-mono text-[11px] font-bold tracking-wider text-[var(--text)] uppercase">
            Local-holder Orders ({orders.length})
          </span>
          <span className="min-w-0 text-right font-mono text-[10px] text-[var(--muted)]">
            Sizing &amp; economics re-derived by the TS engine
          </span>
        </div>
        {orders.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-[var(--muted)]">
            No orders from the local holder cleared the gates.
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
                  <th className="px-2.5 py-2 text-right">Target</th>
                  <th className="px-2.5 py-2 text-right">Exp. Profit</th>
                  <th className="px-2.5 py-2">Deadline</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {orders.map((row, idx) => {
                  const matched = resolveMarketItem(row.itemId, row.item);
                  const roiPct =
                    row.capital && row.capital > 0 && row.expectedProfit !== null
                      ? (row.expectedProfit / row.capital) * 100
                      : null;
                  return (
                    <tr key={`${row.action}-${row.itemId ?? row.item}-${idx}`} className="odd:bg-[var(--surface)] even:bg-[var(--subtle)]">
                      <td className="px-2.5 py-2">
                        <span
                          className={`inline-block rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                            row.action === 'buy'
                              ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                              : 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                          }`}
                        >
                          {row.action}
                        </span>
                        <div className="font-mono text-[9px] text-[var(--muted)] uppercase">{row.strategy}</div>
                      </td>
                      <td className="px-2.5 py-2">
                        <button
                          type="button"
                          onClick={() => row.itemId && onSelectItemId(row.itemId)}
                          className="inline-flex items-center gap-2 text-left font-bold text-[var(--text)]"
                        >
                          <OsrsItemIcon icon={matched?.icon} name={row.item} size={16} />
                          <span>{row.item}</span>
                        </button>
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatExactGp(row.qty)}</td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">{formatExactGp(row.price)}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-[var(--accent)] tabular-nums">
                        {row.capital !== null ? formatGp(row.capital) : '—'}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                        {row.sellTarget !== null ? formatExactGp(row.sellTarget) : '—'}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                        {row.expectedProfit !== null ? (
                          <div>
                            <div className={`font-bold ${row.expectedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'}`}>
                              {row.expectedProfit >= 0 ? '+' : ''}
                              {formatGp(row.expectedProfit)}
                            </div>
                            {roiPct !== null && <div className="text-[10px] text-[var(--muted)]">{formatPercent(roiPct)}</div>}
                          </div>
                        ) : (
                          <span className="text-[var(--dim)]">—</span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 font-mono text-[11px] text-[var(--accent)] tabular-nums whitespace-nowrap">
                        {formatDeadline(row.deadline)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function AdvisorChat({
  cashStackCap,
  membersFilter,
  accountName,
  plan,
  onSelectItemId,
  onOpenSettings,
}: {
  cashStackCap: number | null;
  membersFilter: MembersFilter;
  accountName?: string;
  plan: PlanResponse | null;
  onSelectItemId: (id: number) => void;
  onOpenSettings: () => void;
}) {
  const [messages, setMessages] = useState<FlipbotChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, sending]);

  const sendMessage = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || sending) return;

    let content = trimmed;
    if (plan && plan.recommendations.length > 0) {
      const context = plan.recommendations
        .map(
          (r) =>
            `${r.item}: buy ${r.buyPrice} x${r.qty} -> sell ${r.sellTarget} (ROI ${r.roiPct.toFixed(2)}%, EV/hr ${r.expectedProfitPerHour})`
        )
        .join('; ');
      content = `${trimmed}\n\n[Current deterministic plan context: cash ${plan.summary.cashStack}, planned ${plan.summary.plannedBuyGp}, expected profit ${plan.summary.expectedProfit}, EV/hr ${plan.summary.expectedProfitPerHour}. Orders: ${context}]`;
    }

    const userMsg: FlipbotChatMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content: trimmed,
      createdAt: Date.now(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setError(null);
    setSending(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const payload = nextHistory
        .slice(-12)
        .map((m) => ({ role: m.role, content: m.id === userMsg.id ? content : m.content }));
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          messages: payload,
          cashStack: cashStackCap,
          members: membersFilter,
          accountName: accountName && accountName !== 'all' ? accountName : undefined,
          agentMode: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        model?: string;
        referencedItems?: ReferencedChatItem[];
        error?: string;
        message?: string;
      };
      if (!res.ok || !data.reply) {
        throw new Error(data.message || data.error || `Flipbot failed (HTTP ${res.status})`);
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'assistant',
          content: data.reply ?? '',
          model: data.model,
          referencedItems: Array.isArray(data.referencedItems) ? data.referencedItems : [],
          createdAt: Date.now(),
        },
      ]);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to reach Flipbot');
    } finally {
      if (abortRef.current === controller) setSending(false);
    }
  };

  return (
    <section className="flex h-[calc(100vh-13rem)] min-h-[420px] flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
            <Bot className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="font-mono text-xs font-bold tracking-wider text-[var(--text)] uppercase">Flipbot Advisor</div>
            <div className="text-[10px] text-[var(--muted)]">
              Grounded in live prices, exact tax and {plan ? 'your current plan' : 'your ledger'}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1 text-[11px] font-semibold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
          >
            <Bot className="h-3 w-3" />
            Persona
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                abortRef.current?.abort();
                setSending(false);
                setMessages([]);
                setError(null);
              }}
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1 text-[11px] font-semibold text-[var(--muted)] transition hover:border-[var(--red)] hover:text-[var(--red)]"
            >
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto bg-[var(--canvas)] p-4">
        {messages.length === 0 ? (
          <div className="mx-auto flex max-w-xl flex-col items-center justify-center py-6 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
              <Sparkles className="h-5 w-5" />
            </span>
            <h3 className="mt-3 text-sm font-bold text-[var(--text)]">Ask Flipbot about your plan</h3>
            <p className="mt-1 max-w-md text-xs text-[var(--muted)]">
              Every number is computed by the engine, not the model. Flipbot explains, ranks and flags
              risk using your live plan and flip history.
            </p>
            <div className="mt-5 grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendMessage(prompt)}
                  className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left text-xs font-semibold text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)]"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <ChatMessageRow key={msg.id} message={msg} onSelectItemId={onSelectItemId} />
          ))
        )}

        {sending && (
          <div className="flex items-start gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
              <Bot className="h-3.5 w-3.5 animate-pulse" />
            </span>
            <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--muted)]">
              Reviewing your plan…
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{error}</span>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage(input);
        }}
        className="border-t border-[var(--border)] bg-[var(--subtle)] p-3"
      >
        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendMessage(input);
              }
            }}
            disabled={sending}
            placeholder="Ask about your plan, an item, or your flip history… (Enter to send)"
            className="max-h-36 min-h-[44px] flex-1 resize-y rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex h-[44px] shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            Send
          </button>
        </div>
      </form>
    </section>
  );
}
