'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Layers,
  Maximize2,
  Palette,
  Plug,
  RefreshCw,
  RotateCcw,
  Sparkles,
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
  applyUiPreferences,
  DEFAULT_UI_PREFERENCES,
  loadUiPreferences,
  saveUiPreferences,
  THEMES,
  type IconSize,
  type LayoutFeel,
  type ThemeId,
  type UiPreferences,
} from '@/lib/theme-config';

const FEEL_OPTIONS: ReadonlyArray<{ id: LayoutFeel; label: string; desc: string }> = [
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

export function SettingsPanel() {
  const [prefs, setPrefs] = useState<UiPreferences>(DEFAULT_UI_PREFERENCES);
  const [bridgePortInput, setBridgePortInput] = useState<string>(
    String(DEFAULT_RUNELITE_BRIDGE_PORT)
  );
  const [bridgeToken, setBridgeToken] = useState<string>('');
  const [showToken, setShowToken] = useState<boolean>(false);
  const [currentOrigin, setCurrentOrigin] = useState<string>('');
  const [copiedOrigin, setCopiedOrigin] = useState<boolean>(false);
  const [testingBridge, setTestingBridge] = useState<boolean>(false);
  const [bridgeHealth, setBridgeHealth] = useState<RuneLiteBridgeHealth | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const loaded = loadUiPreferences();
    setPrefs(loaded);
    applyUiPreferences(loaded);
    setBridgePortInput(String(getSavedBridgePort()));
    setBridgeToken(loadBridgeToken());
    if (typeof window !== 'undefined' && window.location?.origin) {
      setCurrentOrigin(window.location.origin);
    }
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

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

  const handleCopyOrigin = async () => {
    if (!currentOrigin) return;
    try {
      await navigator.clipboard.writeText(currentOrigin);
      setCopiedOrigin(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedOrigin(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const updatePrefs = (patch: Partial<UiPreferences>) => {
    setPrefs((prev) => {
      const next: UiPreferences = { ...prev, ...patch };
      saveUiPreferences(next);
      applyUiPreferences(next);
      return next;
    });
  };

  const handleReset = () => {
    saveUiPreferences(DEFAULT_UI_PREFERENCES);
    applyUiPreferences(DEFAULT_UI_PREFERENCES);
    setPrefs(DEFAULT_UI_PREFERENCES);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <section className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--accent-bg)] text-[var(--accent)]">
            <Palette className="h-5 w-5" />
          </span>
          <div>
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
          title="Restore default Cyberpunk + Soft Glass Depth + 32px icons"
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-1.5 text-xs font-medium text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Reset Defaults</span>
        </button>
      </section>

      {/* Theme Picker */}
      <section className="glass-card rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface-glass)] p-5">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text)]">Color Theme</h2>
            <p className="text-xs text-[var(--muted)]">
              Pick from 7 curated light &amp; dark palettes tuned for GE flipping telemetry.
            </p>
          </div>
          <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--accent)]">
            {THEMES.find((t) => t.id === prefs.theme)?.name}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {THEMES.map((theme) => {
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
              <div className="flex items-center gap-2.5">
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
                <div>
                  <div className="text-xs font-semibold text-[var(--text)]">Abyssal whip</div>
                  <div className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
                    Buy 1.50M · Sell 1.60M
                  </div>
                </div>
              </div>

              <div className="text-right font-mono tabular-nums">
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
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-[var(--accent)]" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text)]">RuneLite Local Bridge</h2>
              <p className="text-xs text-[var(--muted)]">
                Connects &ldquo;Send to RuneLite&rdquo; directly to your local GE Terminal plugin on{' '}
                <code className="font-mono text-[var(--text)]">127.0.0.1</code>.
              </p>
            </div>
          </div>

          {bridgeHealth && (
            <span
              className={`rounded-[var(--radius-btn)] border px-2.5 py-1 font-mono text-[11px] font-semibold ${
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
                className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                aria-label={showToken ? 'Hide bridge token' : 'Show bridge token'}
                className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-2 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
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
                onClick={() => void handleCopyOrigin()}
                disabled={!currentOrigin}
                className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
              >
                {copiedOrigin ? (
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
    </div>
  );
}
