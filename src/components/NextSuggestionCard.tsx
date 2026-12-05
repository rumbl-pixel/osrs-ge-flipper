'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Database,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import { OsrsItemIcon } from '@/components/OsrsItemIcon';
import { PocketGeCopyBar } from '@/components/PocketGeCopyBar';
import {
  formatCompactNumber,
  formatGp,
  formatPercent,
  formatSignedGp,
} from '@/lib/ge-math';
import type {
  EnrichedSuggestion,
  EnrichedSuggestionsResponse,
  LearningTelemetry,
  SignalTag,
} from '@/lib/suggestion-learning';
import type { MarketItem, MembersFilter } from '@/lib/types';
import { buildNextSuggestions, type NextSuggestionItem } from '@/lib/wiki-lists';

export interface NextSuggestionCardProps {
  items: MarketItem[];
  cashStackCap: number | null;
  membersFilter: MembersFilter;
  activeItemId: number | null;
  ignoredIds?: ReadonlySet<number>;
  onTelemetryChange?: (telemetry: LearningTelemetry | null) => void;
  onSelectItem: (item: MarketItem) => void;
}

const CLIENT_ENRICHED_TTL_MS = 2 * 60 * 1000;
const clientEnrichedCache = new Map<
  string,
  { expiresAt: number; data: EnrichedSuggestionsResponse }
>();

interface DisplaySuggestion {
  item: MarketItem;
  buyPrice: number;
  sellPrice: number;
  recommendedQty: number;
  capitalRequired: number;
  estProfit: number;
  roiPct: number;
  tag: string;
  enriched: EnrichedSuggestion | null;
}

const CONFIDENCE_BADGE_STYLES = {
  High: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
  Medium: 'border-[var(--border)] bg-[var(--accent-bg)] text-[var(--accent-fg)]',
  Speculative: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
} as const;

function getSignalChipSpec(
  tag: SignalTag,
  enriched: EnrichedSuggestion
): { label: string; className: string } {
  const ts = enriched.timeseries;
  const personal = enriched.personalHistory;

  switch (tag) {
    case 'DIP_VS_7D': {
      const pct = ts?.pctVs7dAvg;
      return {
        label: pct !== null && pct !== undefined ? `7D DIP ${pct.toFixed(1)}%` : '7D DIP',
        className: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
      };
    }
    case 'DIP_VS_24H':
      return {
        label: '24H DIP',
        className: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
      };
    case 'BUY_PRESSURE':
      return {
        label:
          ts?.buyPressurePct !== null && ts?.buyPressurePct !== undefined
            ? `BUY PRESSURE ${Math.round(ts.buyPressurePct)}%`
            : 'BUY PRESSURE',
        className: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
      };
    case 'STABLE_SPREAD':
      return {
        label:
          ts?.spreadStabilityPct !== null && ts?.spreadStabilityPct !== undefined
            ? `SPREAD ${ts.spreadStabilityPct}%`
            : 'STABLE SPREAD',
        className: 'border-[var(--border)] bg-[var(--accent-bg)] text-[var(--accent-fg)]',
      };
    case 'VOL_SURGE':
      return {
        label:
          ts?.volumeAccelRatio !== null && ts?.volumeAccelRatio !== undefined
            ? `VOL ${ts.volumeAccelRatio.toFixed(1)}X`
            : 'VOL SURGE',
        className: 'border-[var(--border)] bg-[var(--accent-bg)] text-[var(--accent-fg)]',
      };
    case 'PROVEN_WINNER':
      return {
        label: personal
          ? `YOU ${personal.winCount}W/${personal.lossCount}L (${Math.round(personal.bayesianWinRatePct)}%)`
          : 'PROVEN WINNER',
        className: 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]',
      };
    case 'REPEAT_LOSER':
      return {
        label: personal
          ? `LOSS DRAG ${personal.winCount}W/${personal.lossCount}L`
          : 'REPEAT LOSER',
        className: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
      };
    case 'HIGH_VOLATILITY_RISK':
      return {
        label:
          ts?.volatility7dPct !== null && ts?.volatility7dPct !== undefined
            ? `VOLATILE ${ts.volatility7dPct.toFixed(1)}%`
            : 'HIGH VOLATILITY',
        className: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
      };
    case 'OVEREXTENDED_SPIKE':
      return {
        label: 'SPIKE RISK',
        className: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
      };
    case 'SELL_PRESSURE_RISK':
      return {
        label:
          ts?.buyPressurePct !== null && ts?.buyPressurePct !== undefined
            ? `SELL FLOW ${Math.round(100 - ts.buyPressurePct)}%`
            : 'SELL PRESSURE',
        className: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
      };
    case 'UNSTABLE_SPREAD':
      return {
        label: 'UNSTABLE SPREAD',
        className: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
      };
    case 'SNAPSHOT_VERIFIED':
      return {
        label: 'SNAP VERIFIED',
        className: 'border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]',
      };
    case 'TAX_EXEMPT':
      return {
        label: 'TAX FREE',
        className: 'border-[var(--border)] bg-[var(--accent-bg)] text-[var(--accent-fg)]',
      };
  }
}

export function NextSuggestionCard({
  items,
  cashStackCap,
  membersFilter,
  activeItemId,
  ignoredIds,
  onTelemetryChange,
  onSelectItem,
}: NextSuggestionCardProps) {
  const [skippedIds, setSkippedIds] = useState<Set<number>>(() => new Set());
  const [index, setIndex] = useState<number>(0);
  const [copiedKey, setCopiedKey] = useState<'buy' | 'sell' | null>(null);

  const [enrichedData, setEnrichedData] = useState<EnrichedSuggestionsResponse | null>(null);
  const [loadingEnriched, setLoadingEnriched] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [learnResult, setLearnResult] = useState<{
    status: 'learned' | 'skipped';
    message: string;
  } | null>(null);

  const fetchControllerRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onTelemetryChangeRef = useRef(onTelemetryChange);
  onTelemetryChangeRef.current = onTelemetryChange;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const fetchEnriched = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      const isManualRefresh = Boolean(opts?.forceRefresh);
      const cacheKey = `${cashStackCap ?? 'any'}|${membersFilter}`;
      if (!isManualRefresh) {
        const cached = clientEnrichedCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          setEnrichedData(cached.data);
          onTelemetryChangeRef.current?.(cached.data.telemetry ?? null);
          return;
        }
      }

      fetchControllerRef.current?.abort();
      const controller = new AbortController();
      fetchControllerRef.current = controller;

      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoadingEnriched(true);
      }
      setEnrichError(null);
      setLearnResult(null);

      try {
        let res: Response;
        if (isManualRefresh) {
          res = await fetch('/api/suggestions/enriched', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'refresh',
              cashStack: cashStackCap,
              members: membersFilter,
              limit: 25,
            }),
            signal: controller.signal,
          });
        } else {
          const params = new URLSearchParams({
            members: membersFilter,
            limit: '25',
          });
          if (cashStackCap !== null && cashStackCap > 0) {
            params.set('cashStack', String(Math.floor(cashStackCap)));
          }
          res = await fetch(`/api/suggestions/enriched?${params.toString()}`, {
            signal: controller.signal,
          });
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const rawText = await res.text();
        const json = rawText
          ? (JSON.parse(rawText) as EnrichedSuggestionsResponse & {
              learning?: {
                status: 'learned' | 'skipped';
                reason?: string;
                profile?: { tradesAnalyzed: number; itemsLearned: number; epochs: number };
              };
            })
          : null;
        if (!controller.signal.aborted && json && Array.isArray(json.suggestions)) {
          clientEnrichedCache.set(cacheKey, {
            expiresAt: Date.now() + CLIENT_ENRICHED_TTL_MS,
            data: json,
          });
          setEnrichedData(json);
          onTelemetryChangeRef.current?.(json.telemetry ?? null);
          if (isManualRefresh && json.learning) {
            const { status, reason, profile } = json.learning;
            if (status === 'learned' && profile) {
              setLearnResult({
                status: 'learned',
                message: `Learned from ${profile.tradesAnalyzed.toLocaleString('en-US')} trades · ${profile.itemsLearned} items`,
              });
            } else {
              setLearnResult({
                status: 'skipped',
                message: reason ?? 'Nothing new to learn yet.',
              });
            }
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setEnrichError('Live fallback active');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingEnriched(false);
          setRefreshing(false);
        }
      }
    },
    [cashStackCap, membersFilter]
  );

  useEffect(() => {
    void fetchEnriched();
    return () => {
      fetchControllerRef.current?.abort();
    };
  }, [fetchEnriched]);

  const localFallback = useMemo<NextSuggestionItem[]>(
    () =>
      buildNextSuggestions(items, {
        cashStackCap,
        members: membersFilter,
        skippedIds,
        ignoredIds,
        limit: 25,
      }),
    [items, cashStackCap, membersFilter, skippedIds, ignoredIds]
  );

  const suggestions = useMemo<DisplaySuggestion[]>(() => {
    if (enrichedData && enrichedData.suggestions.length > 0) {
      const active = enrichedData.suggestions.filter(
        (s) => !skippedIds.has(s.item.id) && !ignoredIds?.has(s.item.id)
      );
      if (active.length > 0) {
        return active.map((s) => ({
          item: s.item,
          buyPrice: s.predictedBuy,
          sellPrice: s.predictedSell,
          recommendedQty: s.recommendedQty,
          capitalRequired: s.capitalRequired,
          estProfit: s.estProfit,
          roiPct: s.predictedRoiPct,
          tag: s.primaryTag,
          enriched: s,
        }));
      }
    }

    return localFallback.map((s) => ({
      item: s.item,
      buyPrice: s.item.buyPrice,
      sellPrice: s.item.sellPrice,
      recommendedQty: s.recommendedQty,
      capitalRequired: s.capitalRequired,
      estProfit: s.estProfit,
      roiPct: s.roiPct,
      tag: s.tag,
      enriched: null,
    }));
  }, [enrichedData, localFallback, skippedIds, ignoredIds]);

  useEffect(() => {
    setIndex(0);
  }, [cashStackCap, membersFilter]);

  const safeIndex = suggestions.length > 0 ? index % suggestions.length : 0;
  const current: DisplaySuggestion | null = suggestions[safeIndex] ?? null;
  const telemetry: LearningTelemetry | null = enrichedData?.telemetry ?? null;

  const upNext = useMemo(() => {
    if (suggestions.length <= 1) return [];
    const count = Math.min(3, suggestions.length - 1);
    const list: Array<{ suggestion: DisplaySuggestion; idx: number }> = [];
    for (let offset = 1; offset <= count; offset += 1) {
      const idx = (safeIndex + offset) % suggestions.length;
      list.push({ suggestion: suggestions[idx], idx });
    }
    return list;
  }, [suggestions, safeIndex]);

  const handleCopy = async (key: 'buy' | 'sell', value: number) => {
    try {
      await navigator.clipboard.writeText(String(value));
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1200);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSkip = () => {
    if (!current) return;
    setSkippedIds((prev) => {
      const next = new Set(prev);
      next.add(current.item.id);
      return next;
    });
    setCopiedKey(null);
  };

  const handleNext = () => {
    if (suggestions.length <= 1) return;
    setIndex((prev) => (prev + 1) % suggestions.length);
    setCopiedKey(null);
  };

  const handlePrev = () => {
    if (suggestions.length <= 1) return;
    setIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
    setCopiedKey(null);
  };

  const handleReset = () => {
    setSkippedIds(new Set());
    setIndex(0);
    setCopiedKey(null);
  };

  const isLoaded = current !== null && activeItemId === current.item.id;
  const canReset = skippedIds.size > 0 || safeIndex > 0;
  const totalWikiCandles = telemetry
    ? telemetry.wikiCandles1hAnalyzed + telemetry.wikiCandles6hAnalyzed
    : 0;

  return (
    <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-md">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
          <h2 className="text-[11px] font-bold tracking-wider text-[var(--text)] uppercase">
            NEXT SUGGESTION
          </h2>
          <span className="font-mono text-[10px] font-bold text-[var(--muted)] tabular-nums">
            {suggestions.length > 0 ? `${safeIndex + 1} / ${suggestions.length}` : '0 / 0'}
          </span>
          {telemetry ? (
            <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--accent-bg)] px-2 py-0.5 font-mono text-[9px] font-bold text-[var(--accent-fg)] tabular-nums">
              {formatCompactNumber(totalWikiCandles)} WIKI PTS · {telemetry.personalMatchesAnalyzed}{' '}
              TRADES
            </span>
          ) : loadingEnriched ? (
            <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[9px] text-[var(--muted)]">
              ENRICHING 1H/6H...
            </span>
          ) : enrichError ? (
            <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[9px] text-[var(--dim)]">
              {enrichError.toUpperCase()}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <button
            type="button"
            onClick={() => void fetchEnriched({ forceRefresh: true })}
            disabled={refreshing || loadingEnriched}
            title="Re-scan Wiki 1h/6h timeseries and teach Flipbot from your personal flip history"
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--accent-bg)] min-h-[34px] px-2.5 py-1 font-bold text-[var(--accent-fg)] transition hover:border-[var(--accent)] disabled:opacity-45"
          >
            <RefreshCw className={`h-3 w-3 ${refreshing || loadingEnriched ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'LEARNING...' : 'LEARN'}</span>
          </button>
          <button
            type="button"
            onClick={handlePrev}
            disabled={suggestions.length <= 1}
            title="Go back to the previous ranked suggestion"
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] min-h-[34px] px-2.5 py-1 font-bold text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-40"
          >
            <ArrowLeft className="h-3 w-3" />
            <span>BACK</span>
          </button>
          <button
            type="button"
            onClick={handleSkip}
            disabled={!current}
            title="Skip this item for the rest of the session"
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] min-h-[34px] px-2.5 py-1 font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-40"
          >
            <SkipForward className="h-3 w-3" />
            <span>SKIP</span>
          </button>
          <button
            type="button"
            onClick={handleNext}
            disabled={suggestions.length <= 1}
            title="Show the next ranked suggestion"
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] min-h-[34px] px-2.5 py-1 font-bold text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-40"
          >
            <span>NEXT</span>
            <ArrowRight className="h-3 w-3" />
          </button>
          {canReset && (
            <button
              type="button"
              onClick={handleReset}
              title="Reset skipped items and return to #1"
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] min-h-[34px] px-2.5 py-1 font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>RESET</span>
            </button>
          )}
        </div>
      </div>

      {!current ? (
        <div className="flex items-center justify-between px-3.5 py-3 text-xs text-[var(--dim)]">
          <span>NO MATCHING SUGGESTIONS</span>
          {skippedIds.size > 0 && (
            <button
              type="button"
              onClick={handleReset}
              className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 text-[10px] font-bold text-[var(--text)] hover:border-[var(--accent)]"
            >
              RESET
            </button>
          )}
        </div>
      ) : (
        <div className="p-3">
          {/* Main Row */}
          <div className="flex flex-col gap-3 xl:flex-row xl:flex-wrap xl:items-center xl:justify-between">
            {/* Item identity */}
            <button
              type="button"
              onClick={() => onSelectItem(current.item)}
              className="flex min-w-0 items-center gap-3 text-left transition hover:opacity-90 xl:flex-1"
            >
              <OsrsItemIcon
                icon={current.item.icon}
                name={current.item.name}
                size="var"
                framed
                className="p-1.5"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-bold text-[var(--text)]">
                    {current.item.name}
                  </span>
                  <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)]">
                    {current.tag}
                  </span>
                  {current.enriched && (
                    <span
                      className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${
                        CONFIDENCE_BADGE_STYLES[current.enriched.confidence]
                      }`}
                    >
                      {current.enriched.confidence}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-[var(--muted)] tabular-nums">
                  1H VOL {formatCompactNumber(current.item.volume1h)} · COST{' '}
                  {formatGp(current.capitalRequired)}
                  {current.enriched?.timeseries?.volatility7dPct !== null &&
                  current.enriched?.timeseries?.volatility7dPct !== undefined ? (
                    <> · 7D VOLAT {current.enriched.timeseries.volatility7dPct.toFixed(1)}%</>
                  ) : null}
                  {current.enriched?.personalHistory ? (
                    <>
                      {' '}
                      · HIST {current.enriched.personalHistory.winCount}W/
                      {current.enriched.personalHistory.lossCount}L (
                      {formatSignedGp(current.enriched.personalHistory.totalRealizedProfit)})
                    </>
                  ) : null}
                </div>
              </div>
            </button>

            {/* 5 Compact Stat Cells */}
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5 xl:min-w-[460px]">
              <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                <div className="text-[9px] text-[var(--muted)]">BUY</div>
                <div className="font-mono text-xs font-bold text-[var(--green)] tabular-nums">
                  {formatGp(current.buyPrice)}
                </div>
              </div>
              <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                <div className="text-[9px] text-[var(--muted)]">SELL</div>
                <div className="font-mono text-xs font-bold text-[var(--text)] tabular-nums">
                  {formatGp(current.sellPrice)}
                </div>
              </div>
              <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                <div className="text-[9px] text-[var(--muted)]">QTY</div>
                <div className="font-mono text-xs font-bold text-[var(--accent)] tabular-nums">
                  {formatCompactNumber(current.recommendedQty)}
                </div>
              </div>
              <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                <div className="text-[9px] text-[var(--muted)]">EST. PROFIT</div>
                <div className="font-mono text-xs font-bold text-[var(--green)] tabular-nums">
                  {formatSignedGp(current.estProfit)}
                </div>
              </div>
              <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                <div className="text-[9px] text-[var(--muted)]">ROI %</div>
                <div
                  className={`font-mono text-xs font-bold tabular-nums ${
                    current.roiPct >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                  }`}
                >
                  {formatPercent(current.roiPct)}
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => onSelectItem(current.item)}
                title="Load this item into the Live Desk chart and order ticket"
                className={`rounded-[var(--radius-btn)] border min-h-[36px] px-2.5 py-1.5 font-bold transition ${
                  isLoaded
                    ? 'border-[var(--green)] bg-[var(--green-bg)] text-[var(--green)]'
                    : 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)] hover:opacity-90'
                }`}
              >
                {isLoaded ? 'ON DESK' : 'LOAD DESK'}
              </button>
              <button
                type="button"
                onClick={() => handleCopy('buy', current.buyPrice)}
                title="Copy recommended buy offer price to clipboard"
                className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] min-h-[36px] px-2.5 py-1.5 font-bold text-[var(--green)] transition hover:border-[var(--green)]"
              >
                {copiedKey === 'buy' ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedKey === 'buy' ? 'COPIED' : 'COPY BUY'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleCopy('sell', current.sellPrice)}
                title="Copy recommended sell offer price to clipboard"
                className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] min-h-[36px] px-2.5 py-1.5 font-bold text-[var(--text)] transition hover:border-[var(--accent)]"
              >
                {copiedKey === 'sell' ? (
                  <Check className="h-3 w-3 text-[var(--green)]" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedKey === 'sell' ? 'COPIED' : 'COPY SELL'}</span>
              </button>
            </div>

            {/* Full GE offer copy bar (PocketGE style — one click copies item + buy + qty + sell) */}
            <PocketGeCopyBar
              itemName={current.item.name}
              buyPrice={current.buyPrice}
              quantity={current.recommendedQty}
              sellPrice={current.sellPrice}
              buyLimit={current.item.buyLimit ?? null}
            />
          </div>

          {/* Enriched Signal Chips & Reasons */}
          {current.enriched && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--accent-bg)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--accent-fg)] tabular-nums">
                  PRED {current.enriched.predictiveScore}/100
                </span>
                {current.enriched.signalTags.map((tag) => {
                  const spec = getSignalChipSpec(tag, current.enriched!);
                  return (
                    <span
                      key={tag}
                      className={`rounded-[var(--radius-btn)] border px-2 py-0.5 font-mono text-[10px] font-bold ${spec.className}`}
                    >
                      {spec.label}
                    </span>
                  );
                })}
                {current.enriched.timeseries?.volatility24hPct !== null &&
                  current.enriched.timeseries?.volatility24hPct !== undefined && (
                    <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted)] tabular-nums">
                      24H VOLAT {current.enriched.timeseries.volatility24hPct.toFixed(1)}%
                    </span>
                  )}
              </div>

              {current.enriched.signalReasons.length > 0 && (
                <div className="text-[11px] text-[var(--muted)]">
                  {current.enriched.signalReasons.join(' · ')}
                </div>
              )}
            </div>
          )}

          {/* Up Next Strip */}
          {upNext.length > 0 && (
            <div className="mt-2.5 flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2 sm:flex-row sm:items-center">
              <span className="shrink-0 text-[10px] font-bold tracking-wider text-[var(--dim)]">
                UP NEXT
              </span>
              <div className="grid flex-1 grid-cols-1 gap-1.5 sm:grid-cols-3">
                {upNext.map(({ suggestion, idx }) => (
                  <button
                    key={suggestion.item.id}
                    type="button"
                    onClick={() => {
                      setIndex(idx);
                      setCopiedKey(null);
                      onSelectItem(suggestion.item);
                    }}
                    className="flex items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--canvas)] px-2.5 py-1.5 text-left transition hover:border-[var(--border)] hover:bg-[var(--subtle)]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <OsrsItemIcon
                        icon={suggestion.item.icon}
                        name={suggestion.item.name}
                        size="var"
                        varScale={0.7}
                      />
                      <span className="truncate text-[11px] font-medium text-[var(--text)]">
                        {suggestion.item.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums">
                      {suggestion.enriched && (
                        <span className="font-bold text-[var(--accent)]">
                          P{suggestion.enriched.predictiveScore}
                        </span>
                      )}
                      <span className="font-bold text-[var(--green)]">
                        {formatSignedGp(
                          suggestion.enriched
                            ? suggestion.enriched.predictedNetMargin
                            : suggestion.item.netMargin
                        )}
                      </span>
                      <span className="text-[var(--muted)]">{formatPercent(suggestion.roiPct)}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Learning Telemetry Strip */}
          {learnResult && (
            <div
              className={`mt-2.5 flex items-center gap-1.5 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-mono text-[10px] ${
                learnResult.status === 'learned'
                  ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                  : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)]'
              }`}
            >
              <Database className="h-3 w-3 shrink-0" />
              <span className="font-bold uppercase">
                {learnResult.status === 'learned' ? 'FLIPBOT LEARNED' : 'NOTHING TO LEARN'}
              </span>
              <span className="text-[var(--muted)]">·</span>
              <span>{learnResult.message}</span>
            </div>
          )}
          {telemetry && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 font-mono text-[10px] text-[var(--dim)] tabular-nums">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-[var(--muted)]">
                  <Database className="h-3 w-3 text-[var(--accent)]" />
                  <span>WIKI 1H/6H: {formatCompactNumber(totalWikiCandles)} CANDLES</span>
                </span>
                <span>·</span>
                <span>
                  PERSONAL FLIPS: {telemetry.personalMatchesAnalyzed}
                  {telemetry.personalGlobalWinRatePct !== null
                    ? ` (${telemetry.personalGlobalWinRatePct.toFixed(0)}% WIN)`
                    : ''}
                </span>
                <span>·</span>
                <span>SNAPSHOTS: {telemetry.priceSnapshotsUsed}</span>
              </div>
              <span className="text-[var(--muted)]">CACHE {telemetry.cacheStatus}</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
