'use client';

import { useEffect } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('GE Terminal error boundary caught:', error);
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] p-6 text-[var(--text)]">
      <div className="w-full max-w-md rounded-[var(--radius-card)] border border-[var(--red-border)] bg-[var(--surface)] p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]">
            <AlertTriangle className="h-5 w-5" />
          </span>
          <div>
            <h1 className="font-mono text-sm font-bold tracking-wider text-[var(--text)] uppercase">
              Terminal Render Error
            </h1>
            <p className="mt-0.5 text-xs text-[var(--muted)]">
              A panel encountered an unexpected runtime error.
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-3 font-mono text-[11px] text-[var(--muted)] break-words">
          {error?.message || 'Unexpected application error'}
          {error?.digest ? (
            <div className="mt-1 text-[10px] text-[var(--dim)]">Digest: {error.digest}</div>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={reset}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-3.5 py-2 font-mono text-xs font-bold text-[var(--accent-fg)] transition hover:opacity-90"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Try Again</span>
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-2 font-mono text-xs font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Reload Page</span>
          </button>
        </div>
      </div>
    </div>
  );
}
