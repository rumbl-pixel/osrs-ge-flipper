'use client';

import { useEffect, useMemo, useState } from 'react';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import type { FilterSpec } from '@/lib/filter-engine';
import {
  SPEC_FIELD_META,
  type EditableBoolKey,
  type EditableSpecKey,
  type FieldFormat,
  type ScreenerOverrides,
} from '@/lib/screener-overrides';
import { formatGp } from '@/lib/ge-math';
import type { WikiListDef } from '@/lib/wiki-lists';

interface EditScreenerFilterModalProps {
  open: boolean;
  def: WikiListDef | null;
  overrides: ScreenerOverrides;
  onClose: () => void;
  onSave: (overrides: ScreenerOverrides) => void;
  onReset: () => void;
}

/** Human-readable value preview for an untouched shipped threshold. */
function formatDefault(value: number | boolean, format: FieldFormat): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (format === 'gp') return formatGp(value);
  if (format === 'percent') return `${value}%`;
  if (format === 'ratio') return `${value}×`;
  if (format === 'seconds') return `${value}s`;
  return String(value);
}

export function EditScreenerFilterModal({
  open,
  def,
  overrides,
  onClose,
  onSave,
  onReset,
}: EditScreenerFilterModalProps) {
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [showAll, setShowAll] = useState(false);

  // Fields relevant to this screener: every numeric/bool key the shipped spec
  // sets, plus anything already overridden. "Show all" reveals the full catalog.
  const relevantKeys = useMemo(() => {
    const base = (def?.spec ?? {}) as Record<string, unknown>;
    return SPEC_FIELD_META.filter(
      (f) =>
        (f.format === 'boolean' ? base[f.key] !== undefined : typeof base[f.key] === 'number') ||
        f.key in overrides
    );
  }, [def, overrides]);

  const fields = showAll ? SPEC_FIELD_META : relevantKeys;

  useEffect(() => {
    if (!open) return;
    const base = (def?.spec ?? {}) as Record<string, unknown>;
    const next: Record<string, string | boolean> = {};
    for (const f of SPEC_FIELD_META) {
      if (f.format === 'boolean') {
        next[f.key] = f.key in overrides ? Boolean(overrides[f.key as EditableBoolKey]) : Boolean(base[f.key]);
      } else {
        const current = f.key in overrides ? overrides[f.key as EditableSpecKey] : (base[f.key] as number | undefined);
        next[f.key] = current === undefined || current === null ? '' : String(current);
      }
    }
    setDraft(next);
    setShowAll(false);
  }, [open, def, overrides]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !def) return null;

  const base = (def.spec ?? {}) as Record<string, unknown>;

  const setValue = (key: string, value: string | boolean) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  const handleSave = () => {
    // Persist only keys the user actually changed from the shipped default.
    const next: ScreenerOverrides = {};
    for (const f of SPEC_FIELD_META) {
      const draftVal = draft[f.key];
      const shipped = base[f.key];
      if (f.format === 'boolean') {
        const val = Boolean(draftVal);
        if (val !== Boolean(shipped)) next[f.key as EditableBoolKey] = val;
      } else {
        const raw = typeof draftVal === 'string' ? draftVal.trim() : '';
        const hadShippedBound = typeof shipped === 'number';
        if (raw === '') {
          // Cleared a bound the default had -> user wants it unbounded (null).
          if (hadShippedBound) (next as Record<string, unknown>)[f.key] = null;
          continue;
        }
        const num = Number(raw.replace(/,/g, ''));
        if (!Number.isFinite(num)) continue;
        if (num !== shipped) next[f.key as EditableSpecKey] = num;
      }
    }
    onSave(next);
  };

  const handleReset = () => {
    onReset();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Edit ${def.label} filter`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-4 py-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
            <div>
              <h2 className="text-sm font-bold text-[var(--text)]">Edit “{def.label}” filter</h2>
              <p className="text-[11px] text-[var(--muted)]">{def.description}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-[var(--radius-btn)] p-1 text-[var(--muted)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2 text-[11px]">
          <label className="inline-flex items-center gap-1.5 text-[var(--muted)]">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(e) => setShowAll(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            Show all fields
          </label>
          <span className="font-mono text-[var(--dim)]">
            {fields.length} field{fields.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="grid max-h-[52vh] grid-cols-1 gap-2.5 overflow-y-auto p-4 sm:grid-cols-2">
          {fields.map((f) => {
            const shipped = base[f.key];
            const draftVal = draft[f.key];
            const isBool = f.format === 'boolean';
            let overridden: boolean;
            if (isBool) {
              overridden = Boolean(draftVal) !== Boolean(shipped);
            } else {
              const raw = typeof draftVal === 'string' ? draftVal.trim() : '';
              const drafted = raw === '' ? null : Number(raw.replace(/,/g, ''));
              const shippedNum = typeof shipped === 'number' ? shipped : null;
              overridden = drafted !== shippedNum && !(drafted === null && shippedNum === null);
              if (drafted !== null && !Number.isFinite(drafted)) overridden = false;
            }
            return (
              <label key={f.key} className="flex flex-col gap-1" title={f.hint}>
                <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-wide text-[var(--muted)] uppercase">
                  {f.label}
                  {overridden && (
                    <span className="rounded bg-[var(--accent-bg)] px-1 py-0.5 text-[8px] font-bold text-[var(--accent)]">
                      EDITED
                    </span>
                  )}
                </span>
                {isBool ? (
                  <span className="flex items-center gap-2 text-xs text-[var(--text)]">
                    <input
                      type="checkbox"
                      checked={Boolean(draftVal)}
                      onChange={(e) => setValue(f.key, e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    {draftVal ? 'On' : 'Off'}
                  </span>
                ) : (
                  <input
                    type="text"
                    inputMode="decimal"
                    value={String(draftVal ?? '')}
                    onChange={(e) => setValue(f.key, e.target.value)}
                    placeholder={
                      typeof shipped === 'number'
                        ? String(shipped)
                        : f.format === 'percent'
                          ? 'e.g. 2'
                          : 'any'
                    }
                    className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  />
                )}
                <span className="font-mono text-[9px] text-[var(--dim)]">
                  default: {typeof shipped === 'number' || typeof shipped === 'boolean' ? formatDefault(shipped, f.format) : '—'}
                  {f.format === 'percent' ? ' (%)' : f.format === 'seconds' ? ' (s)' : ''}
                </span>
              </label>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--subtle)] px-4 py-3">
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs font-bold text-[var(--muted)] transition hover:border-[var(--red)] hover:text-[var(--red)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset to default
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-[var(--radius-btn)] border border-[var(--border)] px-3 py-1.5 text-xs font-bold text-[var(--muted)] hover:text-[var(--text)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-4 py-1.5 text-xs font-bold text-[var(--accent-text)] hover:opacity-90"
            >
              Save filter
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
