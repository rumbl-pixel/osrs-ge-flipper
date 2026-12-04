import { Suspense } from 'react';
import { getAppAccessKey } from '@/lib/auth';
import { isDiscordAuthConfigured } from '@/lib/discord-auth';
import { LoginClient } from './LoginClient';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] font-mono text-xs text-[var(--muted)]">
          Loading...
        </div>
      }
    >
      <LoginClient
        discordEnabled={isDiscordAuthConfigured()}
        passcodeEnabled={Boolean(getAppAccessKey())}
      />
    </Suspense>
  );
}
