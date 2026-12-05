'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Layers,
  Lock,
  LogOut,
  Maximize2,
  Monitor,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import {
  checkRuneLiteBridgeHealth,
  DEFAULT_RUNELITE_BRIDGE_PORT,
  getSavedBridgePort,
  loadBridgeToken,
  saveBridgePort,
  saveBridgeToken,
  type RuneLiteBridgeHealth,
} from '@/lib/runelite-bridge';
import {
  addAllowedAccount,
  MAX_SYNC_ACCOUNTS,
  MAX_SYNC_ACCOUNT_LEN,
  normalizeAllowedAccounts,
  removeAllowedAccount,
} from '@/lib/sync-settings';
import {
  applyUiPreferences,
  BLOOMBERG_THEMES,
  CLEAN_THEMES,
  DEFAULT_UI_PREFERENCES,
  loadUiPreferences,
  sameUiPreferences,
  saveUiPreferences,
  THEME_CHANGE_EVENT,
  THEMES,
  toggleAestheticMode,
  type AestheticMode,
  type IconSize,
  type LayoutFeel,
  type ThemeId,
  type UiPreferences,
} from '@/lib/theme-config';

const FEEL_OPTIONS: ReadonlyArray<{ id: LayoutFeel; label: string; desc: string }> = [
  {
    id: 'clean',
    label: 'Clean Hairline',
    desc: 'Pure OLED/slate contrast, crisp 12px cards, and subtle elevation with zero blur',
  },
  {
    id: 'glass',
    label: 'Soft Glass Depth',
    desc: 'Frosted translucent cards, soft ambient glow, and 16px rounded corners',
  },
  {
    id: 'fluid',
    label: 'Fluid Borderless',
    desc: 'Pill-shaped buttons, airy floating surfaces, and minimal hairlines',
  },
  {
    id: 'crisp',
    label: 'Crisp Terminal',
    desc: 'Sharp 2px corners, high-density solid panels, and classic desk gridlines',
  },
];

const ICON_SIZE_OPTIONS: ReadonlyArray<{ id: IconSize; label: string; px: string }> = [
  { id: 'md', label: 'Compact', px: '24px' },
  { id: 'lg', label: 'Standard', px: '32px' },
  { id: 'xl', label: 'Large', px: '40px' },
];

export interface SettingsPanelProps {
  authenticated?: boolean;
  authRequired?: boolean;
}

const MAX_GEM_PROMPT_CHARS = 6000;

export function SettingsPanel({
  authenticated = true,
  authRequired = false,
}: SettingsPanelProps) {
  const [prefs, setPrefs] = useState<UiPreferences>(DEFAULT_UI_PREFERENCES);
  const prefsRef = useRef<UiPreferences>(prefs);
  const [bridgePortInput, setBridgePortInput] = useState<string>(
    String(DEFAULT_RUNELITE_BRIDGE_PORT)
  );
  const [bridgeToken, setBridgeToken] = useState<string>('');
  const [showToken, setShowToken] = useState<boolean>(false);
  const [currentOrigin, setCurrentOrigin] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testingBridge, setTestingBridge] = useState<boolean>(false);
  const [bridgeHealth, setBridgeHealth] = useState<RuneLiteBridgeHealth | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fuStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gemStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Flipping Utilities Auto-Sync settings (persisted in Supabase via /api/settings/sync)
  const [fuAutoSync, setFuAutoSync] = useState<boolean>(true);
  const [fuAccounts, setFuAccounts] = useState<string[]>([]);
  const [fuNewAccount, setFuNewAccount] = useState<string>('');
  const [fuAccountHint, setFuAccountHint] = useState<string | null>(null);
  const [fuLoading, setFuLoading] = useState<boolean>(true);
  const [fuSaving, setFuSaving] = useState<boolean>(false);
  const [fuStatusMsg, setFuStatusMsg] = useState<string | null>(null);
  const [fuError, setFuError] = useState<string | null>(null);

  // Flipbot Custom Gem Persona (persisted via /api/settings/sync)
  const [flipbotSystemPrompt, setFlipbotSystemPrompt] = useState<string>('');
  const [gemSaving, setGemSaving] = useState<boolean>(false);
  const [gemStatusMsg, setGemStatusMsg] = useState<string | null>(null);
  const [gemError, setGemError] = useState<string | null>(null);

  // AI provider preference (persisted via /api/settings/sync, fallback automatic)
  const [preferredProvider, setPreferredProvider] = useState<'gemini' | 'kilo'>('gemini');
  const [providerSaving, setProviderSaving] = useState<boolean>(false);
  const [providerStatusMsg, setProviderStatusMsg] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [providerHealth, setProviderHealth] = useState<
    Record<'gemini' | 'kilo', { configured: boolean; coolingDown: boolean }> | null
  >(null);
  const providerStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isLocked = authRequired && !authenticated;

  useEffect(() => {
    const loaded = loadUiPreferences();
    prefsRef.current = loaded;
    setPrefs(loaded);
    applyUiPreferences(loaded);
    const onThemeChange = () => {
      const next = loadUiPreferences();
      if (sameUiPreferences(prefsRef.current, next)) return;
      prefsRef.current = next;
      setPrefs(next);
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    setBridgePortInput(String(getSavedBridgePort()));
    setBridgeToken(loadBridgeToken());
    if (typeof window !== 'undefined' && window.location?.origin) {
      setCurrentOrigin(window.location.origin);
    }
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (fuStatusTimerRef.current) clearTimeout(fuStatusTimerRef.current);
      if (gemStatusTimerRef.current) clearTimeout(gemStatusTimerRef.current);
      if (providerStatusTimerRef.current) clearTimeout(providerStatusTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (isLocked) {
      setFuLoading(false);
      return;
    }
    const controller = new AbortController();
    setFuLoading(true);
    fetch('/api/settings/sync', { cache: 'no-store', signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data) return;
        if (data.settings) {
          setFuAutoSync(Boolean(data.settings.autoSyncEnabled));
          if (Array.isArray(data.settings.allowedAccounts)) {
            setFuAccounts(normalizeAllowedAccounts(data.settings.allowedAccounts));
          }
          if (typeof data.settings.flipbotSystemPrompt === 'string') {
            setFlipbotSystemPrompt(data.settings.flipbotSystemPrompt);
          }
        }
        if (typeof data.flipbotSystemPrompt === 'string') {
          setFlipbotSystemPrompt(data.flipbotSystemPrompt);
        }
        if (data.aiProvider?.preferredProvider === 'kilo' || data.aiProvider?.preferredProvider === 'gemini') {
          setPreferredProvider(data.aiProvider.preferredProvider);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setFuLoading(false);
      });
    return () => controller.abort();
  }, [isLocked]);

  useEffect(() => {
    if (isLocked) return;
    const controller = new AbortController();
    fetch('/api/ai/status', { cache: 'no-store', signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data?.providers) return;
        const next = { gemini: { configured: false, coolingDown: false }, kilo: { configured: false, coolingDown: false } };
        for (const p of data.providers as Array<{ id: 'gemini' | 'kilo'; configured?: boolean; coolingDown?: boolean }>) {
          if (p.id === 'gemini' || p.id === 'kilo') {
            next[p.id] = { configured: Boolean(p.configured), coolingDown: Boolean(p.coolingDown) };
          }
        }
        setProviderHealth(next);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [isLocked]);

  const persistFuSync = async (nextEnabled: boolean, nextAccounts: string[]) => {
    if (isLocked) return;
    setFuSaving(true);
    setFuError(null);
    setFuStatusMsg(null);
    const previousAccounts = fuAccounts;
    const previousEnabled = fuAutoSync;
    setFuAutoSync(nextEnabled);
    setFuAccounts(nextAccounts);
    try {
      const res = await fetch('/api/settings/sync', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autoSyncEnabled: nextEnabled,
          allowedAccounts: nextAccounts,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFuAutoSync(previousEnabled);
        setFuAccounts(previousAccounts);
        setFuError(data?.message || data?.error || `HTTP ${res.status}`);
        return;
      }
      if (data?.settings) {
        setFuAutoSync(Boolean(data.settings.autoSyncEnabled));
        setFuAccounts(normalizeAllowedAccounts(data.settings.allowedAccounts ?? []));
      }
      setFuStatusMsg('Saved');
      if (fuStatusTimerRef.current) clearTimeout(fuStatusTimerRef.current);
      fuStatusTimerRef.current = setTimeout(() => setFuStatusMsg(null), 2000);
    } catch (err) {
      setFuAutoSync(previousEnabled);
      setFuAccounts(previousAccounts);
      setFuError(err instanceof Error ? err.message : 'Failed to save sync settings');
    } finally {
      setFuSaving(false);
    }
  };

  const handleAddAccount = () => {
    const result = addAllowedAccount(fuAccounts, fuNewAccount);
    if (!result.added) {
      setFuAccountHint(
        result.reason === 'duplicate'
          ? 'That RSN is already in the list.'
          : result.reason === 'limit'
          ? `Limit reached (${MAX_SYNC_ACCOUNTS} accounts). Remove one first.`
          : 'Enter a RuneScape name (RSN).'
      );
      return;
    }
    setFuNewAccount('');
    setFuAccountHint(null);
    void persistFuSync(fuAutoSync, result.accounts);
  };

  const handleRemoveAccount = (target: string) => {
    setFuAccountHint(null);
    void persistFuSync(fuAutoSync, removeAllowedAccount(fuAccounts, target));
  };

  const persistGemPersona = async () => {
    if (isLocked) return;
    setGemSaving(true);
    setGemError(null);
    setGemStatusMsg(null);
    try {
      const trimmed = flipbotSystemPrompt.slice(0, MAX_GEM_PROMPT_CHARS);
      const res = await fetch('/api/settings/sync', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flipbotSystemPrompt: trimmed,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setGemError(data?.message || data?.error || `HTTP ${res.status}`);
        return;
      }
      if (typeof data?.settings?.flipbotSystemPrompt === 'string') {
        setFlipbotSystemPrompt(data.settings.flipbotSystemPrompt);
      } else if (typeof data?.flipbotSystemPrompt === 'string') {
        setFlipbotSystemPrompt(data.flipbotSystemPrompt);
      }
      setGemStatusMsg('Persona saved');
      if (gemStatusTimerRef.current) clearTimeout(gemStatusTimerRef.current);
      gemStatusTimerRef.current = setTimeout(() => setGemStatusMsg(null), 2200);
    } catch (err) {
      setGemError(err instanceof Error ? err.message : 'Failed to save Flipbot persona');
    } finally {
      setGemSaving(false);
    }
  };

  const persistProviderPreference = async (next: 'gemini' | 'kilo') => {
    if (isLocked || next === preferredProvider) return;
    const previous = preferredProvider;
    setPreferredProvider(next);
    setProviderSaving(true);
    setProviderError(null);
    setProviderStatusMsg(null);
    try {
      const res = await fetch('/api/settings/sync', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferredProvider: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPreferredProvider(previous);
        setProviderError(data?.message || data?.error || `HTTP ${res.status}`);
        return;
      }
      if (data?.aiProvider?.preferredProvider === 'gemini' || data?.aiProvider?.preferredProvider === 'kilo') {
        setPreferredProvider(data.aiProvider.preferredProvider);
      }
      setProviderStatusMsg('Provider saved');
      if (providerStatusTimerRef.current) clearTimeout(providerStatusTimerRef.current);
      providerStatusTimerRef.current = setTimeout(() => setProviderStatusMsg(null), 2200);
    } catch (err) {
      setPreferredProvider(previous);
      setProviderError(err instanceof Error ? err.message : 'Failed to save provider');
    } finally {
      setProviderSaving(false);
    }
  };

  const parsedPort = Number(bridgePortInput.trim());
  const isPortValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;

  const handlePortChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 5);
    setBridgePortInput(digits);
    const num = Number(digits);
    if (Number.isInteger(num) && num >= 1024 && num <= 65535) {
      saveBridgePort(num);
    }
  };

  const handleTokenChange = (next: string) => {
    setBridgeToken(next);
    saveBridgeToken(next);
  };

  const handleTestBridge = async () => {
    const portToTest = isPortValid ? parsedPort : DEFAULT_RUNELITE_BRIDGE_PORT;
    if (isPortValid) {
      saveBridgePort(portToTest);
    }
    saveBridgeToken(bridgeToken);
    setTestingBridge(true);
    setBridgeHealth(null);
    const res = await checkRuneLiteBridgeHealth(portToTest, bridgeToken);
    setBridgeHealth(res);
    setTestingBridge(false);
  };

  const handleCopyText = async (key: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const resolvedOrigin = currentOrigin || 'http://localhost:3000';
  const botPageUrl = `${resolvedOrigin}/bot`;
  const briefApiUrl = `${resolvedOrigin}/api/public/brief`;

  const applyPrefs = (next: UiPreferences) => {
    prefsRef.current = next;
    setPrefs(next);
    saveUiPreferences(next);
    applyUiPreferences(next);
  };

  const updatePrefs = (patch: Partial<UiPreferences>) => {
    const prev = prefsRef.current;
    const next: UiPreferences = { ...prev, ...patch };
    if (patch.theme === 'clean-dark' || patch.theme === 'clean-light') {
      next.mode = 'clean';
      next.lastCleanTheme = patch.theme;
    } else if (patch.theme) {
      next.mode = 'bloomberg';
      next.lastBloombergTheme = patch.theme;
      if (!patch.feel && prev.feel === 'clean') {
        next.feel = prev.lastBloombergFeel ?? 'crisp';
      }
    }
    if (patch.feel && patch.feel !== 'clean') {
      next.lastBloombergFeel = patch.feel;
    }
    applyPrefs(next);
  };

  const handleSelectMode = (targetMode: AestheticMode) => {
    const next = toggleAestheticMode(prefsRef.current, targetMode);
    if (next === prefsRef.current) return;
    applyPrefs(next);
  };

  const handleReset = () => {
    applyPrefs({ ...DEFAULT_UI_PREFERENCES });
  };

  const [signingOut, setSigningOut] = useState(false);
  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await fetch('/api/auth', { method: 'DELETE' });
    } catch {
      // Navigate to /login even if the request failed; middleware will re-prompt.
    }
    window.location.assign('/login');
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <section className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--accent-bg)] text-[var(--accent)]">
            <Palette className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h1 className="text-base font-semibold tracking-tight text-[var(--text)]">
              Appearance &amp; Theme Settings
            </h1>
            <p className="text-xs text-[var(--muted)]">
              Changes apply instantly across every panel, table, and live chart without reloading.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleReset}
          title="Restore default Clean Dark + 32px icons"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs font-medium text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Reset Defaults</span>
        </button>
      </section>

      {/* Aesthetic Mode Selector (Clean Default vs Bloomberg Terminal) */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text)]">Aesthetic Mode</h2>
            <p className="text-xs text-[var(--muted)]">
              Switch between the Gielinor Gains-inspired Modern Clean layout (default) and the classic Bloomberg Terminal desk.
            </p>
          </div>
          <span className="shrink-0 whitespace-nowrap rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--accent-fg)]">
            {prefs.mode === 'clean' ? 'Modern Clean' : 'Bloomberg Terminal'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => handleSelectMode('clean')}
            className={`flex items-start justify-between gap-3 rounded-[var(--radius-card)] border p-4 text-left transition ${
              prefs.mode === 'clean'
                ? 'border-[var(--accent)] bg-[var(--accent-bg)]'
                : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
            }`}
          >
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] text-[var(--accent-fg)]">
                <Sparkles className="h-4 w-4" />
              </span>
              <div>
                <div className="text-xs font-semibold text-[var(--text)]">
                  Modern Clean (Default)
                </div>
                <div className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
                  Top sticky navigation, pure OLED black or crisp light canvas, Atkinson Hyperlegible type, and spacious 5-column scannable flip rows.
                </div>
              </div>
            </div>
            {prefs.mode === 'clean' && (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-text)]">
                <Check className="h-3 w-3" />
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => handleSelectMode('bloomberg')}
            className={`flex items-start justify-between gap-3 rounded-[var(--radius-card)] border p-4 text-left transition ${
              prefs.mode === 'bloomberg'
                ? 'border-[var(--accent)] bg-[var(--accent-bg)]'
                : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
            }`}
          >
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] text-[var(--accent)]">
                <Monitor className="h-4 w-4" />
              </span>
              <div>
                <div className="text-xs font-semibold text-[var(--text)]">
                  Bloomberg Terminal
                </div>
                <div className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
                  Persistent resizable left sidebar with all 23 Wiki Lists, dense 8-column trading grid, signal badges, and all 7 terminal palettes.
                </div>
              </div>
            </div>
            {prefs.mode === 'bloomberg' && (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-text)]">
                <Check className="h-3 w-3" />
              </span>
            )}
          </button>
        </div>
      </section>

      {/* Theme Picker */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text)]">Color Theme</h2>
            <p className="text-xs text-[var(--muted)]">
              Clean Dark &amp; Light themes pair with Modern Clean; 7 terminal palettes pair with Bloomberg Terminal.
            </p>
          </div>
          <span className="shrink-0 whitespace-nowrap rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--accent-fg)]">
            {THEMES.find((t) => t.id === prefs.theme)?.name}
          </span>
        </div>

        <div className="mb-2 text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">
          Modern Clean Palettes
        </div>
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {CLEAN_THEMES.map((theme) => {
            const active = prefs.theme === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => updatePrefs({ theme: theme.id as ThemeId, feel: 'clean' })}
                title={`Switch to ${theme.name} theme`}
                className={`group flex flex-col justify-between rounded-[var(--radius-card)] border p-3.5 text-left transition ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-bg)] shadow-sm'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text)]">{theme.name}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[var(--muted)]">
                      {theme.tagline}
                    </div>
                  </div>
                  {active && (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-text)]">
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                </div>

                <div className="mt-3 flex items-center gap-1.5">
                  {theme.swatches.map((hex, i) => (
                    <span
                      key={`${theme.id}-${i}`}
                      className="h-5 flex-1 rounded-[6px] border border-black/15"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </div>

        <div className="mb-2 text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">
          Bloomberg Terminal Palettes
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {BLOOMBERG_THEMES.map((theme) => {
            const active = prefs.theme === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => updatePrefs({ theme: theme.id as ThemeId })}
                title={`Switch to ${theme.name} theme`}
                className={`group flex flex-col justify-between rounded-[var(--radius-card)] border p-3.5 text-left transition ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-bg)] shadow-sm'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text)]">{theme.name}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[var(--muted)]">
                      {theme.tagline}
                    </div>
                  </div>
                  {active && (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-text)]">
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                </div>

                <div className="mt-3 flex items-center gap-1.5">
                  {theme.swatches.map((hex, i) => (
                    <span
                      key={`${theme.id}-${i}`}
                      className="h-5 flex-1 rounded-[6px] border border-black/15"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Layout Feel + Icon Size */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Layout Feel */}
        <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
          <div className="mb-3 flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text)]">Layout Feel</h2>
          </div>

          <div className="space-y-2">
            {FEEL_OPTIONS.map((opt) => {
              const active = prefs.feel === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updatePrefs({ feel: opt.id })}
                  title={opt.desc}
                  className={`flex w-full items-center justify-between gap-3 rounded-[var(--radius-btn)] border px-3.5 py-2.5 text-left transition ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-bg)]'
                      : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
                  }`}
                >
                  <div>
                    <div className="text-xs font-semibold text-[var(--text)]">{opt.label}</div>
                    <div className="text-[11px] text-[var(--muted)]">{opt.desc}</div>
                  </div>
                  {active && <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" />}
                </button>
              );
            })}
          </div>
        </section>

        {/* Item Icon Size + Live Mini Preview */}
        <section className="glass-card flex flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
          <div>
            <div className="mb-3 flex items-center gap-2">
              <Maximize2 className="h-4 w-4 text-[var(--accent)]" />
              <h2 className="text-sm font-semibold text-[var(--text)]">Item Icon Size</h2>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {ICON_SIZE_OPTIONS.map((opt) => {
                const active = prefs.iconSize === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updatePrefs({ iconSize: opt.id })}
                    title={`Render OSRS item icons at ${opt.px}`}
                    className={`rounded-[var(--radius-btn)] border px-3 py-2.5 text-center transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="mt-0.5 font-mono text-[11px] tabular-nums">{opt.px}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live Mini Preview */}
          <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--canvas)] p-3.5">
            <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--muted)]">
              <span className="inline-flex items-center gap-1 font-medium">
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                Live Preview
              </span>
              <span className="font-mono text-[10px] uppercase text-[var(--dim)]">
                {prefs.theme} · {prefs.feel} · {prefs.iconSize}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="osrs-item-icon-frame flex shrink-0 items-center justify-center rounded-[var(--radius-btn)] border"
                  style={{
                    width: 'calc(var(--item-icon-size) + 8px)',
                    height: 'calc(var(--item-icon-size) + 8px)',
                  }}
                >
                  <img
                    src="https://oldschool.runescape.wiki/images/Abyssal_whip.png"
                    alt="Abyssal whip"
                    style={{ width: 'var(--item-icon-size)', height: 'var(--item-icon-size)' }}
                    className="osrs-item-icon object-contain"
                  />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text)]">Abyssal whip</div>
                  <div className="truncate font-mono text-[11px] text-[var(--muted)] tabular-nums">
                    Buy 1.50M · Sell 1.60M
                  </div>
                </div>
              </div>

              <div className="shrink-0 text-right font-mono tabular-nums">
                <div className="rounded-[var(--radius-btn)] border border-[var(--green-border)] bg-[var(--green-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--green)]">
                  +68.0k
                </div>
                <div className="mt-0.5 text-[10px] text-[var(--red)]">-32.0k tax</div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* RuneLite Local Bridge Settings */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Plug className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--text)]">RuneLite Local Bridge</h2>
              <p className="text-xs text-[var(--muted)]">
                Connects &ldquo;Send to RuneLite&rdquo; directly to your local GE Terminal plugin on{' '}
                <code className="font-mono text-[var(--text)]">127.0.0.1</code>.
              </p>
            </div>
          </div>

          {bridgeHealth && (
            <span
              className={`shrink-0 rounded-[var(--radius-btn)] border px-2.5 py-1 font-mono text-[11px] font-semibold ${
                bridgeHealth.ok
                  ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                  : 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]'
              }`}
            >
              {bridgeHealth.ok
                ? `Connected${bridgeHealth.rsn ? ` · ${bridgeHealth.rsn}` : ''}${
                    typeof bridgeHealth.queuedCount === 'number'
                      ? ` · ${bridgeHealth.queuedCount} queued`
                      : ''
                  }`
                : `Disconnected${bridgeHealth.status ? ` (HTTP ${bridgeHealth.status})` : ''}`}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div>
            <label
              htmlFor="runelite-bridge-port"
              className="mb-1 block font-mono text-[11px] font-medium text-[var(--muted)] uppercase"
            >
              Bridge Port (1024–65535)
            </label>
            <input
              id="runelite-bridge-port"
              type="text"
              inputMode="numeric"
              value={bridgePortInput}
              onChange={(e) => handlePortChange(e.target.value)}
              placeholder={String(DEFAULT_RUNELITE_BRIDGE_PORT)}
              className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            {!isPortValid && (
              <p className="mt-1 text-[11px] text-[var(--red)]">
                Enter a valid port between 1024 and 65535.
              </p>
            )}
          </div>

          <div className="md:col-span-2">
            <label
              htmlFor="runelite-bridge-token"
              className="mb-1 block font-mono text-[11px] font-medium text-[var(--muted)] uppercase"
            >
              Bridge Token (Optional · sent as X-GE-Terminal-Token)
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="runelite-bridge-token"
                type={showToken ? 'text' : 'password'}
                value={bridgeToken}
                onChange={(e) => handleTokenChange(e.target.value)}
                placeholder="Leave blank if no token is set in RuneLite"
                autoComplete="off"
                className="min-w-0 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                aria-label={showToken ? 'Hide bridge token' : 'Show bridge token'}
                className="shrink-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-2 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* Current Origin + Test Connection */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--canvas)] px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
              Allowed Origin for RuneLite Plugin Config
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              <code className="truncate font-mono text-xs text-[var(--text)]">
                {currentOrigin || 'http://localhost:3000'}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyText('origin', currentOrigin)}
                disabled={!currentOrigin}
                className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
              >
                {copiedKey === 'origin' ? (
                  <>
                    <Check className="h-3 w-3 text-[var(--green)]" />
                    <span className="text-[var(--green)]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>Copy Origin</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <button
            type="button"
            disabled={testingBridge || !isPortValid}
            onClick={() => void handleTestBridge()}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-3.5 py-2 font-mono text-xs font-bold text-[var(--accent-fg)] transition hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${testingBridge ? 'animate-spin' : ''}`} />
            <span>{testingBridge ? 'Testing...' : 'Test Connection'}</span>
          </button>
        </div>

        {bridgeHealth && !bridgeHealth.ok && bridgeHealth.error && (
          <div className="mt-3 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
            {bridgeHealth.error}
          </div>
        )}
      </section>

      {/* Flipping Utilities Auto-Sync */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <RefreshCw className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--text)]">
                Flipping Utilities Auto-Sync
              </h2>
              <p className="text-xs text-[var(--muted)]">
                Control automatic trade ingestion from your local Flipping Utilities watcher into
                Supabase.
              </p>
            </div>
          </div>

          {!isLocked && (
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center font-mono text-[11px] font-semibold text-[var(--muted)]">
                {fuAutoSync ? 'ON' : 'OFF'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={fuAutoSync}
                aria-label="Toggle Flipping Utilities Auto-Sync"
                disabled={fuLoading || fuSaving}
                onClick={() => void persistFuSync(!fuAutoSync, fuAccounts)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
                  fuAutoSync
                    ? 'border-[var(--green)] bg-[var(--green)]'
                    : 'border-[var(--border)] bg-[var(--canvas)]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-[var(--bg)] shadow transition ${
                    fuAutoSync ? 'translate-x-5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          )}
        </div>

        {isLocked ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-3 text-xs">
            <div className="flex items-center gap-2 text-[var(--muted)]">
              <Lock className="h-4 w-4 shrink-0 text-[var(--accent)]" />
              <span>Sign in with your passcode to edit server-side Flipping Utilities sync settings.</span>
            </div>
            <a
              href="/login?next=/"
              className="rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-3 py-1.5 font-mono text-[11px] font-bold text-[var(--accent-text)] transition hover:opacity-90"
            >
              Sign In
            </a>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <span className="block min-w-0 font-mono text-[11px] font-medium text-[var(--muted)] uppercase">
                  Synced Runescape Accounts
                </span>
                <span className="shrink-0 font-mono text-[10px] text-[var(--dim)] tabular-nums">
                  {fuAccounts.length} / {MAX_SYNC_ACCOUNTS}
                </span>
              </div>

              {fuAccounts.length === 0 ? (
                <p className="rounded-[var(--radius-btn)] border border-dashed border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-[11px] text-[var(--muted)]">
                  No accounts pinned yet — every RSN syncs automatically. Add one below to
                  restrict sync to specific accounts.
                </p>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {fuAccounts.map((acc) => (
                    <li
                      key={acc}
                      className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] py-1 pl-2.5 pr-1"
                    >
                      <span className="font-mono text-xs text-[var(--text)]">{acc}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${acc} from synced accounts`}
                        title={`Remove ${acc}`}
                        disabled={fuLoading || fuSaving}
                        onClick={() => handleRemoveAccount(acc)}
                        className="rounded-full p-0.5 text-[var(--muted)] transition hover:bg-[var(--red-bg)] hover:text-[var(--red)] disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label
                  htmlFor="fu-new-account"
                  className="mb-1 block font-mono text-[11px] font-medium text-[var(--muted)] uppercase"
                >
                  Add Account (RSN)
                </label>
                <input
                  id="fu-new-account"
                  type="text"
                  value={fuNewAccount}
                  maxLength={MAX_SYNC_ACCOUNT_LEN}
                  disabled={fuLoading || fuSaving || fuAccounts.length >= MAX_SYNC_ACCOUNTS}
                  onChange={(e) => {
                    setFuNewAccount(e.target.value);
                    if (fuAccountHint) setFuAccountHint(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddAccount();
                    }
                  }}
                  placeholder="r umbl"
                  className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-50"
                />
              </div>

              <button
                type="button"
                disabled={
                  fuLoading ||
                  fuSaving ||
                  !fuNewAccount.trim() ||
                  fuAccounts.length >= MAX_SYNC_ACCOUNTS
                }
                onClick={handleAddAccount}
                className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-4 py-2 font-mono text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </div>

            {fuAccountHint && (
              <p className="text-[11px] text-[var(--red)]">{fuAccountHint}</p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <p className="text-[var(--muted)]">
                Only matching RSN files sync automatically; other accounts are skipped. Removing
                every account restores sync for all RSNs.
              </p>
              {fuSaving ? (
                <span className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--muted)]">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Saving...
                </span>
              ) : (
                fuStatusMsg && (
                  <span className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--green)]">
                    <Check className="h-3.5 w-3.5" />
                    {fuStatusMsg}
                  </span>
                )
              )}
            </div>

            {fuError && (
              <div className="rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
                {fuError}
              </div>
            )}
          </div>
        )}
      </section>

      {/* RuneLite Exchange Logger watcher */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
        <div className="mb-3 flex items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text)]">
              RuneLite Exchange Logger (Recommended)
            </h2>
            <p className="text-xs text-[var(--muted)]">
              The Plugin Hub&apos;s <span className="text-[var(--text)]">Exchange Logger</span>{' '}
              writes every GE slot change to disk. The PC watcher tails that folder and pushes
              fills to Supabase, so this iPad sees them within seconds.
            </p>
          </div>
        </div>

        <ol className="space-y-2 text-xs text-[var(--muted)]">
          <li>
            <span className="font-mono text-[10px] font-bold text-[var(--accent)]">01</span>{' '}
            In RuneLite: <span className="text-[var(--text)]">Configuration → Plugin Hub</span>,
            install <span className="text-[var(--text)]">Exchange Logger</span>, and keep it
            enabled.
          </li>
          <li>
            <span className="font-mono text-[10px] font-bold text-[var(--accent)]">02</span>{' '}
            Its config: set{' '}
            <span className="text-[var(--text)]">Log Format = JSON</span> (or Tabular), leave{' '}
            <span className="text-[var(--text)]">One File = Off</span>, and turn{' '}
            <span className="text-[var(--text)]">Split By Account = On</span> so multi-account
            logs stay separated.
          </li>
          <li>
            <span className="font-mono text-[10px] font-bold text-[var(--accent)]">03</span>{' '}
            On the gaming PC, run the watcher once:
            <code className="mt-1 block rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-[11px] text-[var(--text)]">
              npm.cmd run watch:exchange
            </code>
            <span className="mt-1 block">
              It reads{' '}
              <code className="text-[var(--text)]">
                %USERPROFILE%\.runelite\exchange-logger
              </code>{' '}
              and posts to <code className="text-[var(--text)]">/api/trades</code> with{' '}
              <code className="text-[var(--text)]">TRADES_INGEST_TOKEN</code>. Set{' '}
              <code className="text-[var(--text)]">EXCHANGE_LOGGER_ACCOUNT</code> if the log is
              shared across accounts.
            </span>
          </li>
        </ol>

        <p className="mt-3 border-t border-[var(--border)] pt-3 text-[11px] text-[var(--muted)]">
          No watcher running? Use{' '}
          <span className="text-[var(--text)]">My Flips → Import → Import RuneLite Exchange
          Logger</span> to upload the files directly. Re-imports are safe; duplicates are
          skipped.
        </p>
      </section>

      {/* AI Provider Preference */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
        <div className="mb-3 flex items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text)]">AI Provider</h2>
            <p className="text-xs text-[var(--muted)]">
              Choose which provider answers first. If the preferred one errors, runs out of quota,
              or has no key, the other takes over automatically for 60s. All prices, tax and
              margins stay computed on the server.
            </p>
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {[
            { id: 'gemini' as const, label: 'Google Gemini', hint: 'Uses GEMINI_API_KEY' },
            { id: 'kilo' as const, label: 'Kilo Gateway', hint: 'Uses KILO_API_KEY' },
          ].map((option) => {
            const health = providerHealth?.[option.id];
            const selected = preferredProvider === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={isLocked || providerSaving}
                onClick={() => void persistProviderPreference(option.id)}
                className={`flex items-center justify-between gap-2 rounded-[var(--radius-btn)] border px-3.5 py-2.5 text-left transition disabled:opacity-60 ${
                  selected
                    ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                    : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--text)] hover:border-[var(--accent)]'
                }`}
              >
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">{option.label}</span>
                  <span className="block font-mono text-[10px] text-[var(--muted)]">{option.hint}</span>
                  <span className="mt-0.5 block font-mono text-[10px]">
                    {health
                      ? health.configured
                        ? health.coolingDown
                          ? <span className="text-[var(--red)]">key set · cooling down</span>
                          : <span className="text-[var(--green)]">key set · ready</span>
                        : <span className="text-[var(--dim)]">no key on server</span>
                      : <span className="text-[var(--dim)]">checking...</span>}
                  </span>
                </span>
                {selected && <Check className="h-4 w-4 shrink-0" />}
              </button>
            );
          })}
        </div>

        <div className="mt-2 flex items-center gap-2 text-[11px]">
          {providerStatusMsg && (
            <span className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--green)]">
              <Check className="h-3.5 w-3.5" />
              {providerStatusMsg}
            </span>
          )}
          {providerSaving && <span className="font-mono text-[var(--muted)]">Saving...</span>}
          {providerError && <span className="text-[var(--red)]">{providerError}</span>}
          {isLocked && <span className="text-[var(--muted)]">Sign in to change the provider.</span>}
        </div>
      </section>

      {/* Flipbot Custom Gem Persona & Public Gem Feed */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
        <div className="mb-3 flex items-center gap-2">
          <Bot className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text)]">
              Flipbot Custom Gem Persona &amp; Public Gem Feed
            </h2>
            <p className="text-xs text-[var(--muted)]">
              Paste your custom Gemini Gem system instructions for in-app Flipbot Chat, or point
              your external Gemini GUI Gem to the live read-only market feed URLs below.
            </p>
          </div>
        </div>

        {/* Custom Gem Persona Textarea */}
        {isLocked ? (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-3 text-xs">
            <div className="flex items-center gap-2 text-[var(--muted)]">
              <Lock className="h-4 w-4 shrink-0 text-[var(--accent)]" />
              <span>Sign in to save custom Flipbot Gem persona instructions.</span>
            </div>
            <a
              href="/login?next=/"
              className="rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-3 py-1.5 font-mono text-[11px] font-bold text-[var(--accent-text)] transition hover:opacity-90"
            >
              Sign In
            </a>
          </div>
        ) : (
          <div className="mb-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="flipbot-gem-persona"
                className="min-w-0 font-mono text-[11px] font-medium text-[var(--muted)] uppercase"
              >
                Flipbot Custom Gem Instructions (Optional)
              </label>
              <span className="shrink-0 font-mono text-[10px] text-[var(--dim)] tabular-nums">
                {flipbotSystemPrompt.length} / {MAX_GEM_PROMPT_CHARS}
              </span>
            </div>
            <textarea
              id="flipbot-gem-persona"
              rows={5}
              maxLength={MAX_GEM_PROMPT_CHARS}
              value={flipbotSystemPrompt}
              disabled={fuLoading || gemSaving}
              onChange={(e) => setFlipbotSystemPrompt(e.target.value)}
              placeholder="Paste your Gemini Gem's personality, flipping rules, risk tolerances, or preferred item categories here. Ground-truth 2% GE tax math is always preserved."
              className="w-full resize-y rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs leading-relaxed text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-50"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px]">
                {gemStatusMsg && (
                  <span className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--green)]">
                    <Check className="h-3.5 w-3.5" />
                    {gemStatusMsg}
                  </span>
                )}
                {gemError && <span className="text-[var(--red)]">{gemError}</span>}
              </div>
              <button
                type="button"
                disabled={fuLoading || gemSaving}
                onClick={() => void persistGemPersona()}
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-3.5 py-1.5 font-mono text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{gemSaving ? 'Saving...' : 'Save Persona'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Public Gemini Gem Feed URLs */}
        <div className="space-y-2 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--canvas)] p-3.5">
          <div className="font-mono text-[10px] font-bold tracking-wider text-[var(--accent)] uppercase">
            Public Gemini Gem Feed URLs (Read-Only · Zero Personal Data)
          </div>
          <p className="text-[11px] text-[var(--muted)]">
            Give either URL to your trained Gemini GUI Gem so it reads live post-tax OSRS Wiki
            prices, screeners, and conversion opportunities directly.
          </p>

          <div className="space-y-2 pt-1">
            {[
              {
                key: 'bot-url',
                label: 'HTML / Bot Page',
                url: botPageUrl,
              },
              {
                key: 'brief-url',
                label: 'Markdown / JSON API',
                url: briefApiUrl,
              },
            ].map((entry) => (
              <div
                key={entry.key}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] font-semibold text-[var(--dim)] uppercase">
                    {entry.label}
                  </div>
                  <code className="block truncate font-mono text-xs text-[var(--text)]">
                    {entry.url}
                  </code>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyText(entry.key, entry.url)}
                    className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1 font-mono text-[10px] font-semibold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                  >
                    {copiedKey === entry.key ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--green)]" />
                        <span className="text-[var(--green)]">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                  <a
                    href={entry.url}
                    target="_blank"
                    rel="noreferrer"
                    title={`Open ${entry.url} in new tab`}
                    className="inline-flex items-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {!isLocked && (
        <section className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text)]">Session</h2>
            <p className="mt-0.5 text-xs text-[var(--muted)]">
              End this browser session. You will need to sign in again with Discord or your
              access key.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-xs font-semibold text-[var(--muted)] transition hover:border-[var(--red-border)] hover:text-[var(--red)] disabled:opacity-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
          </button>
        </section>
      )}
    </div>
  );
}
