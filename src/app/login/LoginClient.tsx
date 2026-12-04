'use client';

import { FormEvent, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, Lock, ShieldCheck } from 'lucide-react';
import { sanitizeNextRedirectPath } from '@/lib/auth';

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  discord_not_configured:
    'Discord sign-in is not configured on the server. Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET.',
  discord_state: 'That sign-in link expired or was already used. Please try again.',
  discord_denied: 'Discord sign-in was cancelled.',
  discord_error: 'Discord returned an error. Please try again.',
  discord_unavailable: 'Discord could not be reached right now. Please try again.',
  discord_not_allowed: 'This Discord account is not authorized to use this terminal.',
  rate_limited: 'Too many sign-in attempts. Wait a few minutes and try again.',
};

function DiscordIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={className}
      fill="currentColor"
    >
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.865-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.058a.082.082 0 0 0 .031.056 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .078-.01c3.928 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.099.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

export interface LoginClientProps {
  discordEnabled: boolean;
  passcodeEnabled: boolean;
}

export function LoginClient({ discordEnabled, passcodeEnabled }: LoginClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = sanitizeNextRedirectPath(searchParams.get('next'));

  const oauthErrorCode = searchParams.get('error');
  const oauthErrorMessage = oauthErrorCode
    ? OAUTH_ERROR_MESSAGES[oauthErrorCode] ??
      'Sign-in failed. Please try again.'
    : null;
  const deniedDiscordId = searchParams.get('discord_id');
  const deniedDiscordUser = searchParams.get('discord_user');

  const [passcode, setPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = passcode.trim();
    if (!trimmed) {
      setError('Enter your access passcode.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: trimmed }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };

      if (!res.ok || !json.ok) {
        setError(json.message || json.error || 'Authentication failed.');
        return;
      }

      router.replace(nextPath);
      router.refresh();
    } catch {
      setError('Network error while signing in. Check server connectivity.');
    } finally {
      setSubmitting(false);
    }
  };

  const discordHref = `/api/auth/discord/start?next=${encodeURIComponent(nextPath)}`;
  const subtitle = discordEnabled
    ? 'Personal OSRS Trading Desk · Sign in with Discord'
    : passcodeEnabled
      ? 'Personal OSRS Trading Desk · Passcode Required'
      : 'Personal OSRS Trading Desk';

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-4 py-12 text-[var(--text)]">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)]/95 p-6 shadow-2xl backdrop-blur">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--accent)]/40 bg-[var(--accent)]/15 text-[var(--accent)]">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-mono text-base font-bold tracking-wide text-[var(--text)]">
              GE TERMINAL
            </h1>
            <p className="text-xs text-[var(--muted)]">{subtitle}</p>
          </div>
        </div>

        {oauthErrorMessage && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            <p>{oauthErrorMessage}</p>
            {oauthErrorCode === 'discord_not_allowed' && deniedDiscordId && (
              <p className="mt-2 text-[11px] leading-relaxed text-rose-200/90">
                {deniedDiscordUser ? `@${deniedDiscordUser} · ` : ''}Add this Discord user ID to{' '}
                <code className="rounded bg-black/30 px-1 py-0.5 font-mono">
                  DISCORD_ALLOWED_USER_IDS
                </code>
                :
                <span className="mt-1 block select-all break-all rounded bg-black/30 px-2 py-1 font-mono text-[11px] text-white">
                  {deniedDiscordId}
                </span>
              </p>
            )}
          </div>
        )}

        {discordEnabled && (
          <a
            href={discordHref}
            className="mb-4 flex w-full items-center justify-center gap-2.5 rounded-xl bg-[#5865F2] px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-white transition hover:bg-[#4752C4] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5865F2] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
          >
            <DiscordIcon className="h-4 w-4" />
            <span>Continue with Discord</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </a>
        )}

        {discordEnabled && passcodeEnabled && (
          <div className="my-4 flex items-center gap-3 text-[10px] font-mono uppercase tracking-wider text-[var(--muted)]">
            <span className="h-px flex-1 bg-[var(--border)]" />
            <span>or use access key</span>
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>
        )}

        {passcodeEnabled ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="passcode"
                className="mb-1.5 block font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]"
              >
                Access Passcode
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  id="passcode"
                  name="passcode"
                  type="password"
                  autoComplete="current-password"
                  autoFocus={!discordEnabled}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Enter APP_ACCESS_KEY"
                  disabled={submitting}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] py-2.5 pl-10 pr-3 font-mono text-sm text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-[var(--accent)] px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-[var(--accent-text)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Verifying...' : 'Unlock Terminal'}
            </button>
          </form>
        ) : (
          !discordEnabled && (
            <p className="text-xs leading-relaxed text-[var(--muted)]">
              Authentication is not configured on the server. Set{' '}
              <code className="font-mono text-[var(--text)]">APP_ACCESS_KEY</code> or Discord OAuth
              credentials to enable private features.
            </p>
          )
        )}
      </div>
    </div>
  );
}
