'use client';

import { Fragment, useMemo, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  Hammer,
  Package,
  Search,
  Sparkles,
} from 'lucide-react';
import { OsrsItemIcon } from '@/components/OsrsItemIcon';
import {
  evaluateArbitrageRecipes,
  type ArbitrageCategory,
  type EvaluatedArbitrageOpportunity,
} from '@/lib/arbitrage';
import { formatGp, formatSignedGp } from '@/lib/ge-math';
import type { MarketItem } from '@/lib/types';

export interface ArbitragePanelProps {
  items: MarketItem[];
  ignoredIds?: ReadonlySet<number>;
  onSelectItemId: (id: number) => void;
}

type CategoryFilter = 'all' | ArbitrageCategory;

const CATEGORY_TABS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'set', label: 'Sets' },
  { id: 'decant', label: 'Decanting' },
  { id: 'recipe', label: 'Recipes' },
];

function CategoryBadge({ category }: { category: ArbitrageCategory }) {
  if (category === 'set') {
    return (
      <span className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--gold)] uppercase">
        <Package className="h-3 w-3" />
        Set
      </span>
    );
  }
  if (category === 'decant') {
    return (
      <span className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--accent)] uppercase">
        <FlaskConical className="h-3 w-3" />
        Decant
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--muted)] uppercase">
      <Hammer className="h-3 w-3" />
      Recipe
    </span>
  );
}

function LegIcon({ icon, name }: { icon: string; name: string }) {
  return <OsrsItemIcon icon={icon} name={name} size={24} framed />;
}

export function ArbitragePanel({ items, ignoredIds, onSelectItemId }: ArbitragePanelProps) {
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [search, setSearch] = useState('');
  const [profitableOnly, setProfitableOnly] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const allEvaluated = useMemo(() => evaluateArbitrageRecipes(items), [items]);
  const { evaluated, hiddenByIgnoreCount } = useMemo(() => {
    if (!ignoredIds || ignoredIds.size === 0) {
      return { evaluated: allEvaluated, hiddenByIgnoreCount: 0 };
    }
    const kept: EvaluatedArbitrageOpportunity[] = [];
    let hidden = 0;
    for (const opp of allEvaluated) {
      const touchesIgnored =
        opp.inputs.some((leg) => ignoredIds.has(leg.itemId)) ||
        opp.outputs.some((leg) => ignoredIds.has(leg.itemId));
      if (touchesIgnored) {
        hidden += 1;
      } else {
        kept.push(opp);
      }
    }
    return { evaluated: kept, hiddenByIgnoreCount: hidden };
  }, [allEvaluated, ignoredIds]);

  const counts = useMemo(() => {
    const map: Record<CategoryFilter, number> = {
      all: evaluated.length,
      set: 0,
      decant: 0,
      recipe: 0,
    };
    for (const row of evaluated) {
      map[row.recipe.category] += 1;
    }
    return map;
  }, [evaluated]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return evaluated.filter((row) => {
      if (category !== 'all' && row.recipe.category !== category) return false;
      if (profitableOnly && row.netProfit <= 0) return false;
      if (!q) return true;
      if (row.recipe.name.toLowerCase().includes(q)) return true;
      if (row.recipe.note.toLowerCase().includes(q)) return true;
      return (
        row.inputs.some((i) => i.name.toLowerCase().includes(q)) ||
        row.outputs.some((o) => o.name.toLowerCase().includes(q))
      );
    });
  }, [evaluated, category, profitableOnly, search]);

  const profitableCount = useMemo(
    () => evaluated.filter((r) => r.netProfit > 0).length,
    [evaluated]
  );

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const formatRoi = (roi: number) => `${roi >= 0 ? '+' : ''}${roi.toFixed(2)}%`;

  const renderBreakdown = (opp: EvaluatedArbitrageOpportunity) => (
    <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] bg-[var(--canvas)]/60 p-3 md:grid-cols-2">
      {/* Inputs */}
      <div className="space-y-1.5">
        <div className="text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
          Inputs (Buy at Low)
        </div>
        <div className="space-y-1">
          {opp.inputs.map((leg) => (
            <button
              key={`in-${opp.recipe.id}-${leg.itemId}`}
              type="button"
              onClick={() => onSelectItemId(leg.itemId)}
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--surface-glass)] px-2 py-1.5 text-left text-xs transition hover:border-[var(--border)] hover:bg-[var(--subtle)]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <LegIcon icon={leg.icon} name={leg.name} />
                <span className="font-mono text-[11px] font-bold text-[var(--gold)]">
                  {leg.qty}×
                </span>
                <span className="truncate font-medium text-[var(--accent)]">{leg.name}</span>
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <div className="font-medium text-[var(--accent)]">{formatGp(leg.totalPrice)}</div>
                <div className="text-[10px] text-[var(--muted)]">
                  {formatGp(leg.unitPrice)} ea · {leg.volume1h.toLocaleString()}/hr
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Outputs */}
      <div className="space-y-1.5">
        <div className="text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
          Outputs (Sell at High, 2% Tax Deducted)
        </div>
        <div className="space-y-1">
          {opp.outputs.map((leg) => (
            <button
              key={`out-${opp.recipe.id}-${leg.itemId}`}
              type="button"
              onClick={() => onSelectItemId(leg.itemId)}
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--surface-glass)] px-2 py-1.5 text-left text-xs transition hover:border-[var(--border)] hover:bg-[var(--subtle)]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <LegIcon icon={leg.icon} name={leg.name} />
                <span className="font-mono text-[11px] font-bold text-[var(--green)]">
                  {leg.qty}×
                </span>
                <span className="truncate font-medium text-[var(--accent)]">{leg.name}</span>
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <div className="font-medium text-[var(--accent)]">{formatGp(leg.netTotal)}</div>
                <div className="text-[10px] text-[var(--muted)]">
                  {formatGp(leg.unitPrice)} ea · -{formatGp(leg.taxTotal)} tax ·{' '}
                  {leg.volume1h.toLocaleString()}/hr
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Note */}
      <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted)] md:col-span-2">
        <ArrowRight className="h-3 w-3 shrink-0 text-[var(--dim)]" />
        <span>{opp.recipe.note}</span>
      </div>
    </div>
  );

  return (
    <div className="space-y-3">
      {/* Header & Controls */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--gold)]" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold tracking-wide text-[var(--accent)] uppercase">
                Conversion Desk
              </h2>
              <p className="text-[11px] text-[var(--muted)]">
                Armour sets (box/unpack), potion decanting, and crafting conversions after 2% GE tax.
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums">
            {hiddenByIgnoreCount > 0 && (
              <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-[11px] text-[var(--muted)]">
                {hiddenByIgnoreCount} ignored
              </span>
            )}
            <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2 py-1 text-[var(--muted)]">
              <strong className="text-[var(--green)]">{profitableCount}</strong> / {evaluated.length}{' '}
              profitable
            </span>
          </div>
        </div>

        {/* Filter bar */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORY_TABS.map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategory(tab.id)}
                  className={`rounded-[var(--radius-btn)] border px-2.5 py-1 text-xs font-semibold transition ${
                    active
                      ? 'border-[var(--gold)] bg-[var(--gold-bg)] text-[var(--gold)]'
                      : 'border-[var(--border)] bg-[var(--subtle)] text-[var(--muted)] hover:text-[var(--accent)]'
                  }`}
                >
                  {tab.label}
                  <span className="ml-1.5 text-[10px] opacity-75">{counts[tab.id]}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--dim)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter sets, potions, items..."
                className="w-52 max-w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] py-1 pr-2.5 pl-8 text-xs text-[var(--accent)] placeholder:text-[var(--dim)] focus:border-[var(--gold)] focus:outline-none"
              />
            </label>

            <button
              type="button"
              onClick={() => setProfitableOnly((v) => !v)}
              className={`rounded-[var(--radius-btn)] border px-2.5 py-1 text-xs font-semibold transition ${
                profitableOnly
                  ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                  : 'border-[var(--border)] bg-[var(--subtle)] text-[var(--muted)] hover:text-[var(--accent)]'
              }`}
            >
              Profitable only
            </button>
          </div>
        </div>
      </section>

      {/* Results Table */}
      <section className="glass-card overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)]">
        {filtered.length === 0 ? (
          <div className="py-10 text-center text-xs text-[var(--muted)]">
            {evaluated.length === 0
              ? 'Waiting for live market snapshot...'
              : 'No conversions match the current filters.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--subtle)] text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                  <th className="px-3 py-2">Conversion</th>
                  <th className="px-3 py-2 text-right">Input Cost</th>
                  <th className="px-3 py-2 text-right">Output Net</th>
                  <th className="px-3 py-2 text-right">Net Profit</th>
                  <th className="px-3 py-2 text-right">ROI %</th>
                  <th className="px-3 py-2 text-right">Bottleneck 1h Vol</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filtered.map((opp) => {
                  const isOpen = !!expandedIds[opp.recipe.id];
                  const isProfit = opp.netProfit > 0;
                  return (
                    <Fragment key={opp.recipe.id}>
                      <tr
                        onClick={() => toggleExpand(opp.recipe.id)}
                        className="cursor-pointer transition hover:bg-[var(--subtle)]"
                      >
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            {isOpen ? (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                            )}
                            <OsrsItemIcon
                              icon={opp.outputs[0]?.icon ?? opp.inputs[0]?.icon}
                              name={opp.outputs[0]?.name ?? opp.recipe.name}
                              size={isOpen ? 30 : 18}
                              framed
                              className="transition-all duration-200"
                            />
                            <CategoryBadge category={opp.recipe.category} />
                            <span className="font-semibold text-[var(--accent)]">
                              {opp.recipe.name}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-[var(--muted)]">
                          {formatGp(opp.inputCost)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-[var(--accent)]">
                          {formatGp(opp.outputNet)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-bold tabular-nums ${
                            isProfit ? 'text-[var(--green)]' : 'text-[var(--red)]'
                          }`}
                        >
                          {formatSignedGp(opp.netProfit)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-semibold tabular-nums ${
                            isProfit ? 'text-[var(--green)]' : 'text-[var(--red)]'
                          }`}
                        >
                          {formatRoi(opp.roiPct)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-[var(--muted)]">
                          {opp.bottleneckVol1h.toLocaleString()}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={6} className="p-0">
                            {renderBreakdown(opp)}
                          </td>
                        </tr>
                      )}
                    </Fragment>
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
