/**
 * Shared Tailwind class fragments for the terminal's compact controls, so button
 * styling stays consistent instead of being retyped in every panel.
 *
 * These are plain strings (not components) so they compose with icons and
 * conditional Tailwind classes without any runtime cost.
 */

/** Neutral canvas button with a subtle border and accent hover. */
export const BTN_SECONDARY =
  'inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--accent)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)]';

/** Quiet button that reads as muted until hovered. */
export const BTN_QUIET =
  'inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1.5 font-mono text-[11px] font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]';
