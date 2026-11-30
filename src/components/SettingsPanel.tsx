'use client';

import { useEffect, useState } from 'react';
import { Check, Layers, Maximize2, Palette, RotateCcw, Sparkles } from 'lucide-react';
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

  useEffect(() => {
    const loaded = loadUiPreferences();
    setPrefs(loaded);
    applyUiPreferences(loaded);
  }, []);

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
    </div>
  );
}
