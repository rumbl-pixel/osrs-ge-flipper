'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Check, GripVertical, Lock, X } from 'lucide-react';
import {
  DEFAULT_PINNED_SCREENERS,
  WIKI_LIST_DEFS,
  type WikiListId,
} from '@/lib/wiki-lists';

export const MAX_PINNED_SCREENERS = 8;

interface CustomizeScreenersModalProps {
  open: boolean;
  pinnedIds: readonly WikiListId[];
  onClose: () => void;
  onSave: (nextPinned: WikiListId[]) => void;
}

export function CustomizeScreenersModal({
  open,
  pinnedIds,
  onClose,
  onSave,
}: CustomizeScreenersModalProps) {
  const [selected, setSelected] = useState<WikiListId[]>([]);

  useEffect(() => {
    if (!open) return;
    const withoutAll = pinnedIds.filter((id) => id !== 'all');
    setSelected(['all', ...withoutAll]);
  }, [open, pinnedIds]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const selectedSet = new Set(selected);
  const nonLockedSelected = selected.filter((id) => id !== 'all');
  const unselectedDefs = WIKI_LIST_DEFS.filter(
    (def) => !def.locked && !selectedSet.has(def.id)
  );
  const selectedDefs = nonLockedSelected
    .map((id) => WIKI_LIST_DEFS.find((d) => d.id === id))
    .filter((d): d is (typeof WIKI_LIST_DEFS)[number] => Boolean(d));
  const lockedDef = WIKI_LIST_DEFS.find((d) => d.locked);

  const toggleId = (id: WikiListId) => {
    if (id === 'all') return;
    setSelected((prev) => {
      if (prev.includes(id)) {
        return prev.filter((x) => x !== id);
      }
      if (prev.length - 1 >= MAX_PINNED_SCREENERS) {
        return prev;
      }
      return [...prev, id];
    });
  };

  const moveSelected = (id: WikiListId, dir: -1 | 1) => {
    setSelected((prev) => {
      const rest: WikiListId[] = prev.filter((x) => x !== 'all');
      const idx = rest.indexOf(id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= rest.length) return prev;
      const next = [...rest];
      [next[idx], next[target]] = [next[target], next[idx]];
      return ['all', ...next];
    });
  };

  const handleReset = () => {
    setSelected([...DEFAULT_PINNED_SCREENERS]);
  };

  const handleSave = () => {
    const clean: WikiListId[] = ['all', ...selected.filter((id) => id !== 'all')];
    onSave(clean);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Customize Screeners"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div>
            <h2 className="text-sm font-bold text-[var(--text)]">Customize Screeners</h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)] tabular-nums">
              {nonLockedSelected.length}/{MAX_PINNED_SCREENERS} selected
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close customize screeners"
            className="rounded-[var(--radius-btn)] p-1 text-[var(--muted)] transition hover:bg-[var(--hover-surface)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* List */}
        <div className="flex-1 space-y-1.5 overflow-y-auto px-4 py-3">
          {/* Locked first item (Flip / All) */}
          {lockedDef && (
            <div className="flex items-center justify-between gap-2.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5 opacity-90">
              <div className="flex min-w-0 items-center gap-2.5">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--dim)]" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text)]">{lockedDef.label}</div>
                  <div className="truncate text-[10px] text-[var(--muted)]">
                    {lockedDef.description}
                  </div>
                </div>
              </div>
              <span className="shrink-0 font-mono text-[9px] font-bold tracking-wider text-[var(--dim)] uppercase">
                LOCKED FIRST
              </span>
            </div>
          )}

          {/* Selected screeners (reorderable) */}
          {selectedDefs.map((def, idx) => (
            <div
              key={def.id}
              className="flex items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2 transition hover:border-[var(--accent)]"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <GripVertical className="h-3.5 w-3.5 shrink-0 text-[var(--dim)]" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[var(--text)]">{def.label}</div>
                  <div className="truncate text-[10px] text-[var(--muted)]">{def.description}</div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => moveSelected(def.id, -1)}
                  title="Move up"
                  aria-label={`Move ${def.label} up`}
                  className="rounded p-1 text-[var(--muted)] transition hover:bg-[var(--hover-surface)] hover:text-[var(--text)] disabled:opacity-30"
                >
                  <ArrowUp className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={idx === selectedDefs.length - 1}
                  onClick={() => moveSelected(def.id, 1)}
                  title="Move down"
                  aria-label={`Move ${def.label} down`}
                  className="rounded p-1 text-[var(--muted)] transition hover:bg-[var(--hover-surface)] hover:text-[var(--text)] disabled:opacity-30"
                >
                  <ArrowDown className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => toggleId(def.id)}
                  aria-label={`Remove ${def.label}`}
                  className="ml-1 flex h-4 w-4 items-center justify-center rounded border border-[var(--gold)] bg-[var(--gold)] text-[var(--accent-text)] transition"
                >
                  <Check className="h-3 w-3 stroke-[3]" />
                </button>
              </div>
            </div>
          ))}

          {/* Unselected screeners */}
          {unselectedDefs.map((def) => {
            const atMax = nonLockedSelected.length >= MAX_PINNED_SCREENERS;
            return (
              <button
                key={def.id}
                type="button"
                disabled={atMax}
                onClick={() => toggleId(def.id)}
                className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-left transition hover:border-[var(--border)] hover:bg-[var(--hover-surface)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-[var(--text)]">{def.label}</div>
                  <div className="truncate text-[10px] text-[var(--muted)]">{def.description}</div>
                </div>
                <span className="h-4 w-4 shrink-0 rounded border border-[var(--border)] bg-[var(--canvas)]" />
              </button>
            );
          })}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-4 py-3">
          <button
            type="button"
            onClick={handleReset}
            className="text-xs font-medium text-[var(--muted)] transition hover:text-[var(--text)]"
          >
            Reset to default
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs font-semibold text-[var(--muted)] transition hover:text-[var(--text)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="rounded-[var(--radius-btn)] border border-[var(--gold)] bg-[var(--gold)] px-4 py-1.5 text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90"
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
