import type { SupabaseClient } from '@supabase/supabase-js';

export const FU_SYNC_SETTINGS_KEY = 'flipping_utilities_sync';
export const MAX_FLIPBOT_SYSTEM_PROMPT_LEN = 6000;

export interface FlippingUtilitiesSyncSettings {
  autoSyncEnabled: boolean;
  allowedAccounts: string[];
  flipbotSystemPrompt: string;
  updatedAt: string | null;
}

export const DEFAULT_FU_SYNC_SETTINGS: FlippingUtilitiesSyncSettings = {
  autoSyncEnabled: true,
  allowedAccounts: ['r umbl'],
  flipbotSystemPrompt: '',
  updatedAt: null,
};

export function normalizeAllowedAccounts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_FU_SYNC_SETTINGS.allowedAccounts];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const cleaned = entry.replace(/\s+/g, ' ').trim().slice(0, MAX_SYNC_ACCOUNT_LEN);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_SYNC_ACCOUNTS) break;
  }
  return out;
}

export const MAX_SYNC_ACCOUNTS = 10;
export const MAX_SYNC_ACCOUNT_LEN = 64;

export function addAllowedAccount(
  accounts: readonly string[],
  candidate: string
): { accounts: string[]; added: boolean; reason?: 'invalid' | 'duplicate' | 'limit' } {
  const cleaned = candidate.replace(/\s+/g, ' ').trim().slice(0, MAX_SYNC_ACCOUNT_LEN);
  const current = normalizeAllowedAccounts([...accounts]);
  if (!cleaned) return { accounts: current, added: false, reason: 'invalid' };
  const key = cleaned.toLowerCase();
  if (current.some((acc) => acc.toLowerCase() === key)) {
    return { accounts: current, added: false, reason: 'duplicate' };
  }
  if (current.length >= MAX_SYNC_ACCOUNTS) {
    return { accounts: current, added: false, reason: 'limit' };
  }
  return { accounts: [...current, cleaned], added: true };
}

export function removeAllowedAccount(
  accounts: readonly string[],
  target: string
): string[] {
  const key = target.trim().toLowerCase();
  return normalizeAllowedAccounts([...accounts]).filter(
    (acc) => acc.toLowerCase() !== key
  );
}

export function normalizeFlipbotSystemPrompt(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n/g, '\n').trim().slice(0, MAX_FLIPBOT_SYSTEM_PROMPT_LEN);
}

export function isAccountAllowedForSync(
  accountName: string,
  allowedAccounts: readonly string[]
): boolean {
  if (allowedAccounts.length === 0) return true;
  const target = accountName.trim().toLowerCase();
  if (!target) return false;
  return allowedAccounts.some((acc) => acc.trim().toLowerCase() === target);
}

export async function loadFuSyncSettings(
  supabase: SupabaseClient | null
): Promise<FlippingUtilitiesSyncSettings> {
  if (!supabase) return { ...DEFAULT_FU_SYNC_SETTINGS };
  try {
    const { data, error } = await supabase
      .from('app_settings')
      .select('value, updated_at')
      .eq('key', FU_SYNC_SETTINGS_KEY)
      .maybeSingle();

    if (error || !data || typeof data.value !== 'object' || data.value === null) {
      return { ...DEFAULT_FU_SYNC_SETTINGS };
    }

    const val = data.value as Record<string, unknown>;
    return {
      autoSyncEnabled:
        typeof val.autoSyncEnabled === 'boolean'
          ? val.autoSyncEnabled
          : DEFAULT_FU_SYNC_SETTINGS.autoSyncEnabled,
      allowedAccounts:
        Array.isArray(val.allowedAccounts)
          ? normalizeAllowedAccounts(val.allowedAccounts)
          : [...DEFAULT_FU_SYNC_SETTINGS.allowedAccounts],
      flipbotSystemPrompt: normalizeFlipbotSystemPrompt(val.flipbotSystemPrompt),
      updatedAt: typeof data.updated_at === 'string' ? data.updated_at : null,
    };
  } catch {
    return { ...DEFAULT_FU_SYNC_SETTINGS };
  }
}

export async function saveFuSyncSettings(
  supabase: SupabaseClient,
  patch: {
    autoSyncEnabled: boolean;
    allowedAccounts: string[];
    flipbotSystemPrompt?: string;
  }
): Promise<FlippingUtilitiesSyncSettings> {
  const normalized: FlippingUtilitiesSyncSettings = {
    autoSyncEnabled: Boolean(patch.autoSyncEnabled),
    allowedAccounts: normalizeAllowedAccounts(patch.allowedAccounts),
    flipbotSystemPrompt: normalizeFlipbotSystemPrompt(patch.flipbotSystemPrompt ?? ''),
    updatedAt: new Date().toISOString(),
  };

  const { error } = await supabase.from('app_settings').upsert(
    {
      key: FU_SYNC_SETTINGS_KEY,
      value: {
        autoSyncEnabled: normalized.autoSyncEnabled,
        allowedAccounts: normalized.allowedAccounts,
        flipbotSystemPrompt: normalized.flipbotSystemPrompt,
      },
      updated_at: normalized.updatedAt,
    },
    { onConflict: 'key' }
  );

  if (error) {
    throw new Error(`Failed to save sync settings: ${error.message}`);
  }

  return normalized;
}
