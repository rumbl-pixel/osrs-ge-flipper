/**
 * Discord OAuth helpers (authorization-code flow, `identify` scope only).
 *
 * Pure functions live here so they can be unit-tested without network access.
 */

export const DISCORD_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
export const DISCORD_TOKEN_URL = 'https://discord.com/api/v10/oauth2/token';
export const DISCORD_USER_URL = 'https://discord.com/api/v10/users/@me';
export const DISCORD_SCOPE = 'identify';

export const DISCORD_OAUTH_STATE_COOKIE = 'ge_terminal_discord_oauth_state';
export const DISCORD_OAUTH_NEXT_COOKIE = 'ge_terminal_discord_oauth_next';
export const DISCORD_OAUTH_COOKIE_PATH = '/api/auth/discord';
export const DISCORD_OAUTH_STATE_TTL_SECONDS = 10 * 60;

export interface DiscordAuthConfig {
  clientId: string;
  clientSecret: string;
  /** Empty means "derive from the request origin at runtime". */
  redirectUri: string;
  allowedUserIds: string[];
  allowAnyUser: boolean;
  /** Both a client id and secret are present. */
  configured: boolean;
}

export interface DiscordUser {
  id: string;
  username: string;
  globalName: string | null;
}

export function parseDiscordAllowedUserIds(raw: string | null | undefined): {
  ids: string[];
  allowAnyUser: boolean;
} {
  const parts = (raw ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  const allowAnyUser = parts.includes('*');
  const ids = Array.from(new Set(parts.filter((part) => part !== '*')));

  return { ids, allowAnyUser };
}

export function getDiscordAuthConfig(
  env: Record<string, string | undefined> = process.env
): DiscordAuthConfig {
  const clientId = (env.DISCORD_CLIENT_ID ?? '').trim();
  const clientSecret = (env.DISCORD_CLIENT_SECRET ?? '').trim();
  const redirectUri = (env.DISCORD_REDIRECT_URI ?? '').trim();
  const { ids, allowAnyUser } = parseDiscordAllowedUserIds(
    env.DISCORD_ALLOWED_USER_IDS
  );

  return {
    clientId,
    clientSecret,
    redirectUri,
    allowedUserIds: ids,
    allowAnyUser,
    configured: Boolean(clientId && clientSecret),
  };
}

export function isDiscordAuthConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return getDiscordAuthConfig(env).configured;
}

export function discordRedirectUriForRequest(
  origin: string,
  configuredRedirectUri: string
): string {
  const configured = configuredRedirectUri.trim();
  if (configured) return configured;
  const base = origin.replace(/\/+$/, '');
  return `${base}/api/auth/discord/callback`;
}

export function buildDiscordAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(DISCORD_AUTHORIZE_URL);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', DISCORD_SCOPE);
  url.searchParams.set('state', params.state);
  return url.toString();
}

export function isDiscordUserAllowed(
  userId: string,
  config: Pick<DiscordAuthConfig, 'allowedUserIds' | 'allowAnyUser'>
): boolean {
  if (!userId) return false;
  if (config.allowAnyUser) return true;
  return config.allowedUserIds.includes(userId);
}

export function parseDiscordUser(raw: unknown): DiscordUser | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const username = typeof obj.username === 'string' ? obj.username.trim() : '';
  if (!id || !username) return null;

  const globalNameRaw =
    typeof obj.global_name === 'string' ? obj.global_name.trim() : '';
  return {
    id,
    username,
    globalName: globalNameRaw || null,
  };
}
