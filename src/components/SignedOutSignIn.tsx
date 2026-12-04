'use client';

import { LogIn } from 'lucide-react';

/**
 * Shared "Sign In" call to action used across the terminal header/panels so the
 * unsigned-in state renders one consistent button everywhere. `compact` keeps the
 * tighter mobile-bar sizing (smaller icon/padding).
 */
export function SignedOutSignIn({
  label = 'Sign In',
  compact = false,
}: {
  label?: string;
  compact?: boolean;
}) {
  const cls = compact
    ? 'inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2 py-1 text-[11px] font-bold text-[var(--accent-text)]'
    : 'inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2.5 py-1.5 font-bold text-[var(--accent-text)] transition hover:opacity-90';
  return (
    <a href="/login?next=/" className={cls}>
      <LogIn className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
      <span>{label}</span>
    </a>
  );
}
