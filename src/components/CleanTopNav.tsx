'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ChevronDown,
  LogIn,
  Monitor,
  Moon,
  Search,
  Sparkles,
  Sun,
  TrendingUp,
} from 'lucide-react';
import type { AestheticMode, ThemeId } from '@/lib/theme-config';

export type WorkspaceTab =
  | 'market'
  | 'arbitrage'
  | 'flips'
  | 'chat'
  | 'evidence'
  | 'intel'
  | 'alerts'
  | 'settings';

export interface CleanTopNavProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  onOpenSearch: () => void;
  mode: AestheticMode;
  theme: ThemeId;
  onToggleMode: (target?: AestheticMode) => void;
  onTogglePolarity: () => void;
  isSignedOutPublic: boolean;
  needsReviewCount?: number;
  alertsActiveCount?: number;
}

const PRIMARY_LINKS: ReadonlyArray<{ id: WorkspaceTab; label: string }> = [
  { id: 'market', label: 'Market' },
  { id: 'arbitrage', label: 'Conversion Desk' },
  { id: 'flips', label: 'Portfolio' },
  { id: 'chat', label: 'Flipbot' },
];

export function CleanTopNav({
  activeTab,
  onSelectTab,
  onOpenSearch,
  mode,
  theme,
  onToggleMode,
  onTogglePolarity,
  isSignedOutPublic,
  needsReviewCount = 0,
  alertsActiveCount = 0,
}: CleanTopNavProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  const isChatActive =
    activeTab === 'chat' || activeTab === 'intel' || activeTab === 'evidence';
  const isMoreActive = isChatActive || activeTab === 'alerts' || activeTab === 'settings';
  const isLight = theme === 'clean-light' || theme === 'parchment' || theme === 'nordic';

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--bg)] pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-3 px-4 sm:gap-4 sm:px-8">
        {/* Left: Brand + Primary Nav */}
        <div className="flex min-w-0 items-center gap-3 xl:gap-6">
          <button
            type="button"
            onClick={() => onSelectTab('market')}
            className="flex shrink-0 items-center gap-2.5 text-left transition hover:opacity-85"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
              <TrendingUp className="h-4 w-4 text-[var(--accent-fg)]" />
            </span>
            <span className="text-[15px] font-semibold tracking-tight text-[var(--text)]">
              GE Terminal
            </span>
          </button>

          <nav aria-label="Primary navigation" className="hidden items-center gap-1 lg:flex">
            {PRIMARY_LINKS.map((item) => {
              const active =
                activeTab === item.id || (item.id === 'chat' && isChatActive);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`relative inline-flex h-16 items-center gap-1.5 px-3 text-sm font-medium transition ${
                    active
                      ? 'text-[var(--text)]'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.id === 'flips' && needsReviewCount > 0 && (
                    <span className="rounded-full bg-[var(--red-bg)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--red)] tabular-nums">
                      {needsReviewCount}
                    </span>
                  )}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[var(--accent-fg)]"
                    />
                  )}
                </button>
              );
            })}

            {/* More Dropdown */}
            <div ref={moreRef} className="relative">
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                aria-expanded={moreOpen}
                className={`relative inline-flex h-16 items-center gap-1 px-3 text-sm font-medium transition ${
                  isMoreActive || moreOpen
                    ? 'text-[var(--text)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                <span>More</span>
                {alertsActiveCount > 0 && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-fg)]" />
                )}
                <ChevronDown
                  className={`h-3.5 w-3.5 transition ${moreOpen ? 'rotate-180' : ''}`}
                />
                {isMoreActive && (
                  <span
                    aria-hidden="true"
                    className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[var(--accent-fg)]"
                  />
                )}
              </button>

              {moreOpen && (
                <div className="absolute top-[calc(100%-4px)] left-0 z-50 w-56 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectTab('intel');
                      setMoreOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-[var(--radius-btn)] px-3 py-2 text-left text-sm transition ${
                      isChatActive
                        ? 'bg-[var(--subtle)] font-semibold text-[var(--text)]'
                        : 'text-[var(--muted)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                    }`}
                  >
                    <span>Flipbot Intel</span>
                    <span className="text-[11px] text-[var(--dim)]">Plan &amp; advisor</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onSelectTab('alerts');
                      setMoreOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-[var(--radius-btn)] px-3 py-2 text-left text-sm transition ${
                      activeTab === 'alerts'
                        ? 'bg-[var(--subtle)] font-semibold text-[var(--text)]'
                        : 'text-[var(--muted)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                    }`}
                  >
                    <span>Price Alerts</span>
                    {alertsActiveCount > 0 && (
                      <span className="rounded bg-[var(--subtle)] px-1.5 py-0.5 text-[11px] text-[var(--muted)] tabular-nums">
                        {alertsActiveCount}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onSelectTab('settings');
                      setMoreOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-[var(--radius-btn)] px-3 py-2 text-left text-sm transition ${
                      activeTab === 'settings'
                        ? 'bg-[var(--subtle)] font-semibold text-[var(--text)]'
                        : 'text-[var(--muted)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                    }`}
                  >
                    <span>Settings &amp; Themes</span>
                  </button>

                  <div className="my-1 border-t border-[var(--border-subtle)]" />

                  <Link
                    href="/bot"
                    onClick={() => setMoreOpen(false)}
                    className="flex w-full items-center justify-between rounded-[var(--radius-btn)] px-3 py-2 text-left text-sm text-[var(--muted)] transition hover:bg-[var(--hover-surface)] hover:text-[var(--text)]"
                  >
                    <span>Gem Feed</span>
                    <span className="font-mono text-[11px] text-[var(--dim)]">/bot</span>
                  </Link>
                </div>
              )}
            </div>
          </nav>
        </div>

        {/* Right: Search Trigger + Clean|Terminal Toggle + Polarity + Sign In */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onOpenSearch}
            title="Search items & screeners (Press / or Ctrl+K)"
            aria-label="Search items and screeners"
            className="inline-flex h-9 w-9 items-center justify-center gap-3 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-0 text-sm text-[var(--muted)] transition hover:border-[var(--accent-fg)] hover:text-[var(--text)] xl:w-52 xl:justify-between xl:px-3"
          >
            <span className="inline-flex items-center gap-2">
              <Search className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Search...</span>
            </span>
            <kbd className="hidden h-5 min-w-5 items-center justify-center rounded-[4px] border border-[var(--border)] bg-[var(--subtle)] px-1 font-mono text-[11px] font-medium text-[var(--muted)] xl:inline-flex">
              /
            </kbd>
          </button>

          {/* 1-Click Clean | Terminal Mode Pill */}
          <div
            role="group"
            aria-label="Aesthetic mode"
            className="inline-flex h-9 items-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-0.5 text-xs font-medium"
          >
            <button
              type="button"
              onClick={() => onToggleMode('clean')}
              title="Modern Clean aesthetic (Gielinor Gains-inspired)"
              aria-label="Use Modern Clean aesthetic"
              aria-pressed={mode === 'clean'}
              className={`inline-flex h-7 items-center gap-1 rounded-[6px] px-2 transition lg:px-2.5 ${
                mode === 'clean'
                  ? 'bg-[var(--subtle)] font-semibold text-[var(--text)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <Sparkles className="h-3 w-3 text-[var(--accent-fg)]" />
              <span className={mode === 'clean' ? 'inline' : 'hidden xl:inline'}>Clean</span>
            </button>
            <button
              type="button"
              onClick={() => onToggleMode('bloomberg')}
              title="Switch to classic Bloomberg Terminal view"
              aria-label="Use Bloomberg Terminal aesthetic"
              aria-pressed={mode === 'bloomberg'}
              className={`inline-flex h-7 items-center gap-1 rounded-[6px] px-2 transition lg:px-2.5 ${
                mode === 'bloomberg'
                  ? 'bg-[var(--subtle)] font-semibold text-[var(--text)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <Monitor className="h-3 w-3" />
              <span className={mode === 'bloomberg' ? 'inline' : 'hidden xl:inline'}>Terminal</span>
            </button>
          </div>

          {/* Clean Light / Dark Polarity Toggle */}
          <button
            type="button"
            onClick={onTogglePolarity}
            aria-label={isLight ? 'Switch to dark theme' : 'Switch to light theme'}
            title={isLight ? 'Switch to Clean Dark' : 'Switch to Clean Light'}
            className="inline-flex h-9 w-9 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] transition hover:border-[var(--accent-fg)] hover:text-[var(--text)]"
          >
            {isLight ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </button>

          {isSignedOutPublic && (
            <a
              href="/login?next=/"
              aria-label="Sign in"
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[var(--radius-btn)] bg-[var(--accent)] px-2.5 text-sm font-semibold text-[var(--accent-text)] transition hover:opacity-90 xl:px-3.5"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Sign in</span>
            </a>
          )}
        </div>
      </div>

      {/* Compact Mobile Sub-Nav */}
      <nav
        aria-label="Mobile navigation"
        className="flex items-center gap-1 overflow-x-auto border-t border-[var(--border-subtle)] px-4 py-1.5 text-xs lg:hidden"
      >
        {(
          [
            { id: 'market', label: 'Market' },
            { id: 'arbitrage', label: 'Conversion Desk' },
            { id: 'flips', label: 'Portfolio' },
            { id: 'chat', label: 'Flipbot' },
            { id: 'alerts', label: 'Alerts' },
            { id: 'settings', label: 'Settings' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelectTab(tab.id)}
            className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-medium whitespace-nowrap transition ${
              activeTab === tab.id || (tab.id === 'chat' && isChatActive)
                ? 'bg-[var(--subtle)] text-[var(--text)]'
                : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>
    </header>
  );
}
