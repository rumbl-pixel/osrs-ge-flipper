'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Bell,
  BookOpen,
  Bot,
  CornerDownLeft,
  LayoutDashboard,
  Search,
  Settings,
  User,
  Users,
  X,
} from 'lucide-react';
import { formatGp, formatSignedGp, getWikiIconUrl } from '@/lib/ge-math';
import type { MarketItem } from '@/lib/types';

export type CommandPaletteTab =
  | 'market'
  | 'arbitrage'
  | 'flips'
  | 'chat'
  | 'evidence'
  | 'intel'
  | 'alerts'
  | 'settings';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: MarketItem[];
  accounts: string[];
  onSelectItem: (item: MarketItem) => void;
  onNavigateTab: (tab: CommandPaletteTab) => void;
  onSelectAccount: (account: string) => void;
}

interface NavAction {
  id: CommandPaletteTab;
  label: string;
  subtitle: string;
  keywords: string[];
  icon: typeof LayoutDashboard;
}

const NAV_ACTIONS: NavAction[] = [
  {
    id: 'market',
    label: 'Desk',
    subtitle: 'Live GE scanner & market terminal',
    keywords: ['desk', 'market', 'scanner', 'ge', 'prices', 'home'],
    icon: LayoutDashboard,
  },
  {
    id: 'arbitrage',
    label: 'Conversion Desk',
    subtitle: 'Item sets, decanting & spread plays',
    keywords: ['conversion', 'desk', 'arbitrage', 'sets', 'alchemy', 'spreads'],
    icon: ArrowLeftRight,
  },
  {
    id: 'flips',
    label: 'Ledger',
    subtitle: 'My flips, FIFO P&L & trade history',
    keywords: ['ledger', 'flips', 'trades', 'profit', 'history', 'pnl'],
    icon: BookOpen,
  },
  {
    id: 'intel',
    label: 'Flipbot Intel',
    subtitle: 'Deterministic plan, open-offer triage & advisor chat',
    keywords: ['evidence', 'bot', 'flipbot', 'planner', 'plan', 'chat', 'triage', 'ai'],
    icon: Bot,
  },
  {
    id: 'alerts',
    label: 'Alerts',
    subtitle: 'Target price alerts & notifications',
    keywords: ['alerts', 'notifications', 'price', 'watch', 'bell'],
    icon: Bell,
  },
  {
    id: 'settings',
    label: 'Settings',
    subtitle: 'Theme, icon size, tax & workspace preferences',
    keywords: ['settings', 'theme', 'preferences', 'config'],
    icon: Settings,
  },
];

type PaletteEntry =
  | {
      key: string;
      section: 'nav';
      action: NavAction;
    }
  | {
      key: string;
      section: 'account';
      accountValue: string;
      label: string;
      isAll: boolean;
    }
  | {
      key: string;
      section: 'item';
      item: MarketItem;
    };

function scoreItemMatch(item: MarketItem, q: string): number {
  const nameLower = item.name.toLowerCase();
  if (nameLower === q || String(item.id) === q) return 4;
  if (nameLower.startsWith(q)) return 3;
  if (nameLower.includes(` ${q}`)) return 2;
  if (nameLower.includes(q)) return 1;
  return 0;
}

export function CommandPalette({
  open,
  onClose,
  items,
  accounts,
  onSelectItem,
  onNavigateTab,
  onSelectAccount,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const normalizedQuery = query.trim().toLowerCase();

  const { navEntries, accountEntries, itemEntries, flatEntries } = useMemo(() => {
    const matchedNav: PaletteEntry[] = NAV_ACTIONS.filter((action) => {
      if (!normalizedQuery) return true;
      return (
        action.label.toLowerCase().includes(normalizedQuery) ||
        action.subtitle.toLowerCase().includes(normalizedQuery) ||
        action.keywords.some((kw) => kw.includes(normalizedQuery))
      );
    }).map((action) => ({
      key: `nav-${action.id}`,
      section: 'nav',
      action,
    }));

    const uniqueAccounts = Array.from(
      new Set(
        accounts
          .map((a) => a.trim())
          .filter((a) => a.length > 0 && a.toLowerCase() !== 'all')
      )
    );

    const allAccountCandidates: Array<{ accountValue: string; label: string; isAll: boolean }> = [
      { accountValue: 'all', label: 'All Accounts', isAll: true },
      ...uniqueAccounts.map((rsn) => ({
        accountValue: rsn,
        label: rsn,
        isAll: false,
      })),
    ];

    const matchedAccounts: PaletteEntry[] = allAccountCandidates
      .filter((entry) => {
        if (!normalizedQuery) return true;
        return (
          entry.label.toLowerCase().includes(normalizedQuery) ||
          'account'.includes(normalizedQuery) ||
          'rsn'.includes(normalizedQuery)
        );
      })
      .map((entry) => ({
        key: `acct-${entry.accountValue}`,
        section: 'account',
        accountValue: entry.accountValue,
        label: entry.label,
        isAll: entry.isAll,
      }));

    let matchedItems: MarketItem[];
    if (!normalizedQuery) {
      matchedItems = [...items]
        .sort((a, b) => b.score - a.score || b.volume24h - a.volume24h)
        .slice(0, 12);
    } else {
      matchedItems = items
        .map((item) => ({ item, rank: scoreItemMatch(item, normalizedQuery) }))
        .filter((entry) => entry.rank > 0)
        .sort(
          (a, b) =>
            b.rank - a.rank ||
            b.item.score - a.item.score ||
            b.item.volume24h - a.item.volume24h
        )
        .slice(0, 12)
        .map((entry) => entry.item);
    }

    const itemList: PaletteEntry[] = matchedItems.map((item) => ({
      key: `item-${item.id}`,
      section: 'item',
      item,
    }));

    return {
      navEntries: matchedNav,
      accountEntries: matchedAccounts,
      itemEntries: itemList,
      flatEntries: [...matchedNav, ...matchedAccounts, ...itemList],
    };
  }, [accounts, items, normalizedQuery]);

  useEffect(() => {
    setActiveIndex(0);
  }, [normalizedQuery]);

  useEffect(() => {
    if (!open) return;
    const activeEl = rowRefs.current[activeIndex];
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  const executeEntry = (entry: PaletteEntry) => {
    if (entry.section === 'nav') {
      onNavigateTab(entry.action.id);
    } else if (entry.section === 'account') {
      onSelectAccount(entry.accountValue);
    } else {
      onSelectItem(entry.item);
    }
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (flatEntries.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % flatEntries.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + flatEntries.length) % flatEntries.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const target = flatEntries[activeIndex];
        if (target) executeEntry(target);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeIndex, flatEntries, onClose, open]);

  if (!open) return null;

  let runningIndex = 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 px-4 pt-[10vh] backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] bg-[var(--canvas)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search OSRS items, tabs, or accounts..."
            aria-label="Search commands, accounts, and OSRS items"
            className="w-full bg-transparent text-sm text-[var(--text)] placeholder:text-[var(--dim)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="rounded p-1 text-[var(--muted)] transition hover:bg-[var(--hover-row)] hover:text-[var(--text)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="hidden rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted)] sm:inline-block">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="max-h-[60vh] overflow-y-auto p-2">
          {flatEntries.length === 0 ? (
            <div className="py-10 text-center text-sm text-[var(--muted)]">
              No matching commands, accounts, or items for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            <div className="space-y-3">
              {/* Navigation Section */}
              {navEntries.length > 0 && (
                <div>
                  <div className="px-2.5 pb-1 text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
                    Navigation
                  </div>
                  <div className="space-y-0.5">
                    {navEntries.map((entry) => {
                      if (entry.section !== 'nav') return null;
                      const idx = runningIndex++;
                      const isActive = idx === activeIndex;
                      const Icon = entry.action.icon;
                      return (
                        <button
                          key={entry.key}
                          ref={(el) => {
                            rowRefs.current[idx] = el;
                          }}
                          type="button"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => executeEntry(entry)}
                          className={`flex w-full items-center justify-between gap-3 rounded-[var(--radius-btn)] px-2.5 py-2 text-left transition ${
                            isActive
                              ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                              : 'text-[var(--text)] hover:bg-[var(--hover-row)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border ${
                                isActive
                                  ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]'
                                  : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)]'
                              }`}
                            >
                              <Icon className="h-3.5 w-3.5" />
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium">
                                {entry.action.label}
                              </div>
                              <div className="truncate text-[11px] text-[var(--muted)]">
                                {entry.action.subtitle}
                              </div>
                            </div>
                          </div>
                          {isActive && (
                            <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Accounts Section */}
              {accountEntries.length > 0 && (
                <div>
                  <div className="px-2.5 pb-1 text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
                    Switch Account
                  </div>
                  <div className="space-y-0.5">
                    {accountEntries.map((entry) => {
                      if (entry.section !== 'account') return null;
                      const idx = runningIndex++;
                      const isActive = idx === activeIndex;
                      const Icon = entry.isAll ? Users : User;
                      return (
                        <button
                          key={entry.key}
                          ref={(el) => {
                            rowRefs.current[idx] = el;
                          }}
                          type="button"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => executeEntry(entry)}
                          className={`flex w-full items-center justify-between gap-3 rounded-[var(--radius-btn)] px-2.5 py-2 text-left transition ${
                            isActive
                              ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                              : 'text-[var(--text)] hover:bg-[var(--hover-row)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border ${
                                isActive
                                  ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]'
                                  : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)]'
                              }`}
                            >
                              <Icon className="h-3.5 w-3.5" />
                            </span>
                            <span className="truncate text-sm font-medium">{entry.label}</span>
                          </div>
                          <span className="shrink-0 text-[11px] text-[var(--muted)]">
                            {entry.isAll ? 'Combined' : 'RSN'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* OSRS Items Section */}
              {itemEntries.length > 0 && (
                <div>
                  <div className="px-2.5 pb-1 text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
                    OSRS Items {normalizedQuery ? `(Top ${itemEntries.length})` : '(Top Picks)'}
                  </div>
                  <div className="space-y-0.5">
                    {itemEntries.map((entry) => {
                      if (entry.section !== 'item') return null;
                      const idx = runningIndex++;
                      const isActive = idx === activeIndex;
                      const { item } = entry;
                      const marginPositive = item.netMargin >= 0;
                      return (
                        <button
                          key={entry.key}
                          ref={(el) => {
                            rowRefs.current[idx] = el;
                          }}
                          type="button"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => executeEntry(entry)}
                          className={`flex w-full items-center justify-between gap-3 rounded-[var(--radius-btn)] px-2.5 py-2 text-left transition ${
                            isActive
                              ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                              : 'text-[var(--text)] hover:bg-[var(--hover-row)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="osrs-item-icon-frame flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border">
                              <img
                                src={getWikiIconUrl(item.icon)}
                                alt={item.name}
                                loading="lazy"
                                className="osrs-item-icon h-6 w-6 object-contain"
                                onError={(e) => {
                                  (e.currentTarget as HTMLImageElement).style.display = 'none';
                                }}
                              />
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium">{item.name}</div>
                              <div className="flex items-center gap-2 text-[11px] tabular-nums">
                                <span className="text-[var(--buy)]">
                                  Buy {formatGp(item.buyPrice)}
                                </span>
                                <span className="text-[var(--dim)]">·</span>
                                <span className="text-[var(--sell)]">
                                  Sell {formatGp(item.sellPrice)}
                                </span>
                              </div>
                            </div>
                          </div>
                          <div className="shrink-0 text-right tabular-nums">
                            <div
                              className={`text-xs font-semibold ${
                                marginPositive ? 'text-[var(--green)]' : 'text-[var(--red)]'
                              }`}
                            >
                              {formatSignedGp(item.netMargin)}
                            </div>
                            <div className="text-[10px] text-[var(--muted)]">post-tax</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--canvas)] px-4 py-2 text-[11px] text-[var(--muted)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 font-mono text-[10px]">
                ↑↓
              </kbd>
              Navigate
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 font-mono text-[10px]">
                ↵
              </kbd>
              Select
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 font-mono text-[10px]">
                Esc
              </kbd>
              Close
            </span>
          </div>
          <span className="tabular-nums">{flatEntries.length} results</span>
        </div>
      </div>
    </div>
  );
}
