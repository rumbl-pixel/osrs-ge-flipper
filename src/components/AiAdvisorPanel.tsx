'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Database, KeyRound, RefreshCw, Sparkles } from 'lucide-react';
import { FormattedNumberInput } from '@/components/FormattedNumberInput';
import type { AiSuggestResponseWithTelemetry } from '@/lib/ai-advisor';
import { formatCompactNumber, formatGp, formatPercent, getWikiIconUrl } from '@/lib/ge-math';
import type { EnrichedSuggestionsResponse, LearningTelemetry } from '@/lib/suggestion-learning';
import type {
  FlipTimeframe,
  MembersFilter,
  RiskProfile,
} from '@/lib/types';

interface AiAdvisorPanelProps {
  membersFilter: MembersFilter;
  ignoredIds?: ReadonlySet<number>;
  sharedTelemetry?: LearningTelemetry | null;
  onSelectItemId: (itemId: number) => void;
}

const CASH_PRESETS: Array<{ label: string; value: number }> = [
  { label: '5M', value: 5_000_000 },
  { label: '25M', value: 25_000_000 },
  { label: '100M', value: 100_000_000 },
  { label: '500M', value: 500_000_000 },
  { label: '2B', value: 2_000_000_000 },
];

const TIMEFRAMES: Array<{ id: FlipTimeframe; label: string }> = [
  { id: 'active', label: 'Active' },
  { id: '4h', label: '4h' },
  { id: '8h', label: '8h' },
  { id: '12h', label: '12h' },
  { id: 'overnight', label: 'Overnight' },
];

const RISK_PROFILES: Array<{ id: RiskProfile; label: string }> = [
  { id: 'safe', label: 'Safe' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'aggressive', label: 'Aggressive' },
];

const CONFIDENCE_STYLES = {
  High: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
  Medium: 'border-[var(--border)] bg-[var(--subtle)] text-[var(--text)]',
  Speculative: 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]',
} as const;

export function AiAdvisorPanel({
  membersFilter,
  ignoredIds,
  sharedTelemetry,
  onSelectItemId,
}: AiAdvisorPanelProps) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [modelName, setModelName] = useState<string>('gemini-3.8-flash');

  const [cashStackInput, setCashStackInput] = useState<string>('25000000');
  const [timeframe, setTimeframe] = useState<FlipTimeframe>('4h');
  const [riskProfile, setRiskProfile] = useState<RiskProfile>('balanced');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiSuggestResponseWithTelemetry | null>(null);
  const [feedTelemetry, setFeedTelemetry] = useState<LearningTelemetry | null>(null);
  const suggestAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/ai/status', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        return text ? (JSON.parse(text) as { configured?: boolean; model?: string }) : {};
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setConfigured(Boolean(data.configured));
        if (data.model) setModelName(data.model);
      })
      .catch(() => {
        if (!controller.signal.aborted) setConfigured(false);
      });

    // Only fetch enriched telemetry if parent (NextSuggestionCard) is not already sharing it
    if (sharedTelemetry === undefined) {
      const params = new URLSearchParams({ members: membersFilter, limit: '25' });
      fetch(`/api/suggestions/enriched?${params.toString()}`, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) return null;
          const text = await res.text();
          return text ? (JSON.parse(text) as EnrichedSuggestionsResponse) : null;
        })
        .then((data) => {
          if (!controller.signal.aborted && data?.telemetry) {
            setFeedTelemetry(data.telemetry);
          }
        })
        .catch(() => {
          // Telemetry strip degrades gracefully
        });
    }

    return () => {
      controller.abort();
      suggestAbortRef.current?.abort();
    };
  }, [membersFilter, sharedTelemetry]);

  const trimmedCash = cashStackInput.replace(/,/g, '').trim();
  const parsedCashStack = trimmedCash === '' ? Number.NaN : Number(trimmedCash);
  const flooredCashStack = Math.floor(parsedCashStack);
  const isCashValid =
    trimmedCash !== '' &&
    Number.isFinite(parsedCashStack) &&
    Number.isSafeInteger(flooredCashStack) &&
    flooredCashStack >= 1_000;
  const activeTelemetry = result?.telemetry ?? sharedTelemetry ?? feedTelemetry;

  const { visibleSuggestions, ignoredSuggestionCount } = useMemo(() => {
    const all = result?.suggestions ?? [];
    if (!ignoredIds || ignoredIds.size === 0) {
      return { visibleSuggestions: all, ignoredSuggestionCount: 0 };
    }
    const kept = all.filter((s) => !ignoredIds.has(s.itemId));
    return { visibleSuggestions: kept, ignoredSuggestionCount: all.length - kept.length };
  }, [result, ignoredIds]);

  const handleSuggest = async (forceRefresh = false) => {
    if (!isCashValid) {
      setError('Enter a valid cash stack of at least 1,000 GP.');
      return;
    }

    suggestAbortRef.current?.abort();
    const controller = new AbortController();
    suggestAbortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/ai/suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cashStack: flooredCashStack,
          timeframe,
          riskProfile,
          members: membersFilter,
          forceRefresh,
        }),
        signal: controller.signal,
      });
      const rawText = await res.text();
      if (controller.signal.aborted) return;
      let json: (AiSuggestResponseWithTelemetry & { error?: string; message?: string }) | null =
        null;
      try {
        json = rawText
          ? (JSON.parse(rawText) as AiSuggestResponseWithTelemetry & {
              error?: string;
              message?: string;
            })
          : null;
      } catch {
        json = null;
      }
      if (!res.ok || !json) {
        if (json?.error === 'GEMINI_API_KEY_MISSING') {
          setConfigured(false);
        }
        throw new Error(json?.message ?? json?.error ?? `HTTP ${res.status}`);
      }
      setResult(json);
      if (json.telemetry) {
        setFeedTelemetry(json.telemetry);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      setError(err instanceof Error ? err.message : 'Failed to generate AI flip suggestions');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  };

  return (
    <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-4 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]">
            <Sparkles className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--text)]">
              Gemini Flip Advisor
            </h2>
            <p className="text-[11px] text-[var(--muted)]">
              On-demand only ({modelName}) · Zero background calls · Exact 2% tax &amp; 47 exempt IDs verified locally
            </p>
          </div>
        </div>

        {result && (
          <div className="flex items-center gap-2 text-[11px] text-[var(--muted)]">
            <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[var(--accent)]">
              {result.cached ? 'Cached' : 'Fresh'} ·{' '}
              {new Date(result.generatedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
        )}
      </div>

      {/* Data Feeds Active Telemetry Bar */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3 py-1.5 font-mono text-[10px] tabular-nums">
        <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[var(--text)]">
          <Database className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>Data Feeds Active</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] px-2 py-0.5 font-bold text-[var(--green)]">
            WIKI 5M/1H/6H:{' '}
            {activeTelemetry
              ? `${formatCompactNumber(
                  activeTelemetry.wikiCandles1hAnalyzed + activeTelemetry.wikiCandles6hAnalyzed
                )} PTS (${activeTelemetry.wikiItemsEnriched} ITEMS)`
              : 'LIVE'}
          </span>
          <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--accent-bg)] px-2 py-0.5 font-bold text-[var(--accent-fg)]">
            PERSONAL FLIPS:{' '}
            {activeTelemetry
              ? `${activeTelemetry.personalMatchesAnalyzed}${
                  activeTelemetry.personalGlobalWinRatePct !== null
                    ? ` · ${activeTelemetry.personalGlobalWinRatePct.toFixed(0)}% WIN`
                    : ''
                }`
              : 'READY'}
          </span>
          <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[var(--muted)]">
            SNAPSHOTS: {activeTelemetry ? activeTelemetry.priceSnapshotsUsed : 0}
          </span>
        </div>
      </div>

      {configured === false ? (
        <div className="mt-3 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] p-3.5 text-xs text-[var(--accent)]">
          <div className="flex items-center gap-2 font-semibold text-[var(--text)]">
            <KeyRound className="h-4 w-4" />
            <span>Gemini API key not configured yet</span>
          </div>
          <ol className="mt-2 list-inside list-decimal space-y-1 text-[var(--muted)]">
            <li>
              Create an API key at{' '}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="text-[var(--text)] underline hover:text-[var(--accent)]"
              >
                aistudio.google.com/apikey
              </a>
              .
            </li>
            <li>
              Add{' '}
              <code className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 font-mono text-[var(--text)]">
                GEMINI_API_KEY=your_key
              </code>{' '}
              to{' '}
              <code className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 font-mono text-[var(--text)]">
                .env.local
              </code>{' '}
              in the project root.
            </li>
            <li>Restart the dev server so Next.js loads the new key.</li>
          </ol>
        </div>
      ) : (
        <>
          {/* Controls */}
          <div className="mt-3 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:flex lg:flex-wrap lg:items-end">
              <div>
                <label className="block font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Cash Stack ({isCashValid ? formatGp(flooredCashStack) : 'Invalid'} GP)
                </label>
                <FormattedNumberInput
                  value={cashStackInput}
                  onValueChange={setCashStackInput}
                  placeholder="e.g. 25m"
                  className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none sm:w-44"
                />
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {CASH_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setCashStackInput(String(preset.value))}
                      className={`rounded-[var(--radius-btn)] border px-2 py-0.5 font-mono text-[10px] transition ${
                        flooredCashStack === preset.value
                          ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                          : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="block font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Timeframe
                </span>
                <div className="mt-1 inline-flex flex-wrap rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5">
                  {TIMEFRAMES.map((tf) => (
                    <button
                      key={tf.id}
                      type="button"
                      onClick={() => setTimeframe(tf.id)}
                      className={`rounded-[var(--radius-btn)] px-2.5 py-1 text-xs font-medium transition ${
                        timeframe === tf.id
                          ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {tf.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="block font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
                  Risk
                </span>
                <div className="mt-1 inline-flex rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-0.5">
                  {RISK_PROFILES.map((rp) => (
                    <button
                      key={rp.id}
                      type="button"
                      onClick={() => setRiskProfile(rp.id)}
                      className={`rounded-[var(--radius-btn)] px-2.5 py-1 text-xs font-medium transition ${
                        riskProfile === rp.id
                          ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {rp.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loading || configured === null}
                onClick={() => handleSuggest(false)}
                title="Generate 3-5 diversified flip suggestions grounded in Wiki 1h/6h timeseries and personal flip history"
                className="inline-flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] transition hover:opacity-90 disabled:opacity-50"
              >
                <Sparkles className={`h-3.5 w-3.5 ${loading ? 'animate-pulse' : ''}`} />
                <span>{loading ? 'Analyzing Market...' : 'Suggest Flips'}</span>
              </button>

              {result && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleSuggest(true)}
                  title="Bypass 15m cache and re-query Gemini"
                  className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-2 text-xs text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>
          </div>

          {error && (
            <div className="mt-3 flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {result && (
            <div className="mt-4 space-y-3">
              <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3.5 py-2.5 text-xs text-[var(--text)]">
                <span className="font-mono font-semibold uppercase tracking-wider text-[var(--accent)]">
                  Market Pulse:{' '}
                </span>
                {result.marketPulse}
              </div>

              {ignoredSuggestionCount > 0 && (
                <div className="text-[11px] text-[var(--muted)]">
                  {ignoredSuggestionCount} suggestion{ignoredSuggestionCount === 1 ? '' : 's'} hidden
                  by your Personal Gear Ignore List.
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {visibleSuggestions.map((s) => (
                  <button
                    key={s.itemId}
                    type="button"
                    onClick={() => onSelectItemId(s.itemId)}
                    className="flex flex-col justify-between rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--canvas)] p-3.5 text-left transition hover:border-[var(--accent)] hover:bg-[var(--subtle)]"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <img
                            src={getWikiIconUrl(s.icon)}
                            alt={s.itemName}
                            loading="lazy"
                            style={{
                              width: 'var(--item-icon-size)',
                              height: 'var(--item-icon-size)',
                            }}
                            className="osrs-item-icon shrink-0 object-contain"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-[var(--text)]">
                              {s.itemName}
                            </div>
                            <div className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
                              Qty: {formatCompactNumber(s.recommendedQty)} · Cap:{' '}
                              {formatGp(s.capitalRequired)}
                            </div>
                          </div>
                        </div>

                        <span
                          className={`shrink-0 rounded-[var(--radius-btn)] border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                            CONFIDENCE_STYLES[s.confidence]
                          }`}
                        >
                          {s.confidence}
                        </span>
                      </div>

                      <div className="mt-3 grid grid-cols-3 gap-2 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--surface)] p-2 font-mono text-xs tabular-nums">
                        <div>
                          <div className="text-[10px] text-[var(--dim)]">Buy</div>
                          <div className="text-[var(--accent)]">{formatGp(s.targetBuy)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-[var(--dim)]">Sell</div>
                          <div className="text-[var(--text)]">{formatGp(s.targetSell)}</div>
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] text-[var(--dim)]">
                            Profit ({formatPercent(s.roiPct)})
                          </div>
                          <div className="font-semibold text-[var(--green)]">
                            +{formatGp(s.estimatedTotalProfit)}
                          </div>
                        </div>
                      </div>

                      <p className="mt-2.5 text-xs text-[var(--muted)]">{s.whyNow}</p>
                    </div>

                    <p className="mt-2 border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--accent)]">
                      Risk: {s.riskWarning}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
