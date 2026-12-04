'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coins,
  Copy,
  Cpu,
  Flame,
  Globe,
  Layers,
  LayoutGrid,
  Lock,
  LogIn,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Maximize2,
  Monitor,
  Moon,
  RefreshCw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Star,
  TrendingDown,
  TrendingUp,
  Wand2,
  Zap,
} from 'lucide-react';
import { FormattedNumberInput } from '@/components/FormattedNumberInput';
import {
  formatCompactNumber,
  formatGp,
  formatPercent,
  formatSignedGp,
  getWikiIconUrl,
} from '@/lib/ge-math';
import type { BookkeepingMatchesResponse } from '@/lib/ledger-summary';
import type {
  MarketItem,
  MarketSnapshotResponse,
  MembersFilter,
  ScannerPreset,
  SortField,
} from '@/lib/types';
import { computeItemSignals, type BadgeTone } from '@/lib/item-signals';
import { BUDGET_TIERS, SCREENER_SORT_OPTIONS } from '@/lib/filter-engine';
import {
  evaluateAlerts,
  loadDiscordWebhook,
  loadIgnoredItemIds,
  loadPriceAlerts,
  saveDiscordWebhook,
  saveIgnoredItemIds,
  savePriceAlerts,
  sendDiscordAlert,
  type PriceAlert,
} from '@/lib/price-alerts';
import type { LearningTelemetry } from '@/lib/suggestion-learning';
import {
  DEFAULT_PINNED_SCREENERS,
  WIKI_LIST_DEFS,
  getWikiListDef,
  matchesWikiList,
  type WikiListId,
} from '@/lib/wiki-lists';
import {
  applyUiPreferences,
  DEFAULT_UI_PREFERENCES,
  loadUiPreferences,
  sameUiPreferences,
  saveUiPreferences,
  THEME_CHANGE_EVENT,
  toggleAestheticMode,
  toggleCleanPolarity,
  type AestheticMode,
  type UiPreferences,
} from '@/lib/theme-config';
import { AiAdvisorPanel } from './AiAdvisorPanel';
import { ArbitragePanel } from './ArbitragePanel';
import { CleanTopNav } from './CleanTopNav';
import { CommandPalette } from './CommandPalette';
import { CustomizeScreenersModal } from './CustomizeScreenersModal';
import { EvidencePlannerPanel } from './EvidencePlannerPanel';
import { FlipbotChatPanel } from './FlipbotChatPanel';
import { ItemDetailDrawer } from './ItemDetailDrawer';
import { LiveDeskPanel } from './LiveDeskPanel';
import { MarketIndexesStrip } from './MarketIndexesStrip';
import { MarketOverviewCards } from './MarketOverviewCards';
import { MarketTodayBanner } from './MarketTodayBanner';
import type { MarketIndexSummary } from '@/lib/market-indexes';
import { MyFlipsView } from './MyFlipsView';
import { NextSuggestionCard } from './NextSuggestionCard';
import { PriceAlertsPanel } from './PriceAlertsPanel';
import { SettingsPanel } from './SettingsPanel';

const WATCHLIST_STORAGE_KEY = 'osrs_ge_watchlist_v1';
const AI_ENABLED_STORAGE_KEY = 'osrs_ge_ai_enabled_v1';
const PINNED_SCREENERS_STORAGE_KEY = 'osrs_ge_pinned_screeners_v2';
const PAGE_SIZE = 50;

const TIER_STYLES: Record<MarketItem['tier'], string> = {
  Prime: 'border-[var(--green)] bg-[var(--green-bg)] text-[var(--green)]',
  Strong: 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]',
  Solid: 'border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]',
  Thin: 'border-[var(--border-subtle)] bg-[var(--canvas)] text-[var(--dim)]',
};

const WIKI_LIST_ICONS: Record<WikiListId, typeof LayoutGrid> = {
  all: LayoutGrid,
  starter_flips: Sparkles,
  high_margin: Coins,
  price_dip: TrendingDown,
  dumps_24h: TrendingDown,
  bulk_margin: Layers,
  high_volume: Flame,
  at_24h_lows: TrendingDown,
  spikes: TrendingUp,
  stable_flips: Shield,
  f2p: Globe,
  volume_spike: Activity,
  oversold_dip: TrendingDown,
  momentum_recovery: TrendingUp,
  low_volatility: Shield,
  volatile: Activity,
  top_picks: Sparkles,
  low_vol_margins: Coins,
  fresh_movers: Zap,
  at_24h_highs: TrendingUp,
  overnight: Moon,
  high_alch: Wand2,
  tax_free: Zap,
  watchlist: Star,
};

const SIGNAL_BADGE_CLASSES: Record<BadgeTone, string> = {
  buy: 'border-[var(--buy-border)] bg-[var(--buy-bg)] text-[var(--buy-fg)]',
  sell: 'border-[var(--sell-border)] bg-[var(--sell-bg)] text-[var(--sell-fg)]',
  accent: 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]',
  danger: 'border-[var(--red-border)] bg-[var(--red-bg)] text-[var(--red)]',
  neutral: 'border-[var(--border)] bg-[var(--subtle)] text-[var(--muted)]',
};

const SIDEBAR_WIKI_LISTS = WIKI_LIST_DEFS.filter((def) => def.id !== 'watchlist');

const CASH_STACK_OPTIONS: Array<{ label: string; value: number | null; hint: string }> =
  BUDGET_TIERS.map((tier) => ({ label: tier.label, value: tier.cap, hint: tier.hint }));

interface FilterState {
  minPrice: string;
  maxPrice: string;
  minMargin: string;
  minRoi: string;
  minVol1h: string;
  members: MembersFilter;
  sortBy: SortField;
  sortDir: 'desc' | 'asc';
}

const DEFAULT_FILTERS: FilterState = {
  minPrice: '',
  maxPrice: '',
  minMargin: '',
  minRoi: '',
  minVol1h: '',
  members: 'all',
  sortBy: 'score',
  sortDir: 'desc',
};

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function MarketTerminal() {
  const [activeTab, setActiveTab] = useState<
    'market' | 'arbitrage' | 'flips' | 'chat' | 'evidence' | 'alerts' | 'settings'
  >('market');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [snapshot, setSnapshot] = useState<MarketSnapshotResponse | null>(null);
  const [ledgerData, setLedgerData] = useState<BookkeepingMatchesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [authStatus, setAuthStatus] = useState<{
    checked: boolean;
    authenticated: boolean;
    authRequired: boolean;
  }>({ checked: false, authenticated: false, authRequired: false });
  const authStatusRef = useRef(authStatus);

  const [search, setSearch] = useState('');
  const [preset, setPreset] = useState<ScannerPreset>('all');
  const userSelectedPresetRef = useRef(false);
  const autoRetryDoneRef = useRef(false);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastLoadedAtRef = useRef<number>(0);
  const pendingUrlItemIdRef = useRef<number | null>(null);
  const [cashStackCap, setCashStackCap] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState<MarketIndexSummary | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [showDesk, setShowDesk] = useState(true);
  const [showPulse, setShowPulse] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(224);
  const sidebarWidthRef = useRef(224);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [sidebarListsCollapsed, setSidebarListsCollapsed] = useState(false);
  const [pinnedScreeners, setPinnedScreeners] = useState<WikiListId[]>([
    ...DEFAULT_PINNED_SCREENERS,
  ]);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [page, setPage] = useState(1);

  const [watchlist, setWatchlist] = useState<number[]>([]);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [deskItemId, setDeskItemId] = useState<number | null>(null);
  const [drawerItemId, setDrawerItemId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  // Lifted Price Alerts + Discord Webhook + Ignored Gear state (active across ALL tabs)
  const [alerts, setAlerts] = useState<PriceAlert[]>([]);
  const [webhookUrl, setWebhookUrl] = useState<string>('');
  const [ignoredIds, setIgnoredIds] = useState<number[]>([]);
  const [alertsHydrated, setAlertsHydrated] = useState<boolean>(false);
  const [enrichedTelemetry, setEnrichedTelemetry] = useState<LearningTelemetry | null>(null);
  const [uiPrefs, setUiPrefs] = useState<UiPreferences>(DEFAULT_UI_PREFERENCES);
  const uiPrefsRef = useRef<UiPreferences>(uiPrefs);
  const [cleanTableCompact, setCleanTableCompact] = useState<boolean>(true);

  useEffect(() => {
    uiPrefsRef.current = uiPrefs;
  }, [uiPrefs]);

  const handleToggleMode = useCallback((target?: AestheticMode) => {
    const next = toggleAestheticMode(uiPrefsRef.current, target);
    if (next === uiPrefsRef.current) return;
    // Side effects stay out of the state updater: React may run updaters during
    // render, and applyUiPreferences dispatches THEME_CHANGE_EVENT synchronously.
    uiPrefsRef.current = next;
    setUiPrefs(next);
    saveUiPreferences(next);
    applyUiPreferences(next);
  }, []);

  const handleToggleCleanPolarity = useCallback(() => {
    const next = toggleCleanPolarity(uiPrefsRef.current);
    if (next === uiPrefsRef.current) return;
    uiPrefsRef.current = next;
    setUiPrefs(next);
    saveUiPreferences(next);
    applyUiPreferences(next);
  }, []);

  const isCleanMode = uiPrefs.mode === 'clean';

  useEffect(() => {
    const initialPrefs = loadUiPreferences();
    uiPrefsRef.current = initialPrefs;
    setUiPrefs(initialPrefs);
    applyUiPreferences(initialPrefs);
    const onThemeChange = () => {
      const next = loadUiPreferences();
      if (sameUiPreferences(uiPrefsRef.current, next)) return;
      uiPrefsRef.current = next;
      setUiPrefs(next);
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    // Capture deep-link ?item=<id> on initial load
    try {
      const params = new URLSearchParams(window.location.search);
      const rawItem = params.get('item');
      if (rawItem) {
        const parsedItem = Number(rawItem);
        if (Number.isInteger(parsedItem) && parsedItem > 0) {
          pendingUrlItemIdRef.current = parsedItem;
        }
      }
    } catch {
      // ignore URL parse errors
    }
    try {
      if (localStorage.getItem('osrs_ge_sidebar_collapsed_v1') === '1') {
        setSidebarCollapsed(true);
      }
      const savedWidth = Number(localStorage.getItem('osrs_ge_sidebar_width_v1'));
      if (Number.isFinite(savedWidth) && savedWidth >= 180 && savedWidth <= 420) {
        setSidebarWidth(savedWidth);
        sidebarWidthRef.current = savedWidth;
      }
      if (localStorage.getItem('osrs_ge_sidebar_lists_collapsed_v1') === '1') {
        setSidebarListsCollapsed(true);
      }
      const savedPinned = localStorage.getItem(PINNED_SCREENERS_STORAGE_KEY);
      if (savedPinned) {
        const validIds = new Set<string>(WIKI_LIST_DEFS.map((d) => d.id));
        const parsedPinned = JSON.parse(savedPinned);
        if (Array.isArray(parsedPinned)) {
          const valid = parsedPinned.filter(
            (x): x is WikiListId => typeof x === 'string' && validIds.has(x) && x !== 'all'
          );
          const deduped = Array.from(new Set(valid));
          setPinnedScreeners(['all', ...deduped]);
        }
      }
    } catch {
      // ignore storage errors
    }
    try {
      const saved = localStorage.getItem(WATCHLIST_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          setWatchlist(parsed.filter((n): n is number => Number.isInteger(n)));
        }
      }
      const savedAi = localStorage.getItem(AI_ENABLED_STORAGE_KEY);
      if (savedAi === 'true') {
        setAiEnabled(true);
      }
    } catch {
      // Ignore storage read errors
    }
    setAlerts(loadPriceAlerts());
    setWebhookUrl(loadDiscordWebhook());
    setIgnoredIds(loadIgnoredItemIds());
    setAlertsHydrated(true);

    // Check auth status once on mount (enables graceful public mode with zero 401 console spam)
    const authController = new AbortController();
    fetch('/api/auth', { cache: 'no-store', signal: authController.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then(async (data) => {
        if (authController.signal.aborted) return;
        const nextStatus = {
          checked: true,
          authenticated: Boolean(data?.authenticated),
          authRequired: Boolean(data?.authEnabled || data?.failClosedProduction),
        };
        authStatusRef.current = nextStatus;
        setAuthStatus(nextStatus);
        if (nextStatus.authenticated) {
          try {
            const ledgerRes = await fetch('/api/bookkeeping/matches', {
              cache: 'no-store',
              signal: authController.signal,
            });
            if (ledgerRes.ok && !authController.signal.aborted) {
              const ledgerJson = (await ledgerRes.json()) as BookkeepingMatchesResponse;
              setLedgerData(ledgerJson);
            }
          } catch {
            // ignore transient ledger fetch errors
          }
        }
      })
      .catch(() => {
        if (authController.signal.aborted) return;
        const fallback = { checked: true, authenticated: true, authRequired: false };
        authStatusRef.current = fallback;
        setAuthStatus(fallback);
      });

    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      authController.abort();
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleSavePinnedScreeners = useCallback((nextPinned: WikiListId[]) => {
    const clean: WikiListId[] = [
      'all',
      ...Array.from(new Set(nextPinned.filter((id) => id !== 'all'))),
    ];
    setPinnedScreeners(clean);
    try {
      localStorage.setItem(PINNED_SCREENERS_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleAlertsChange = useCallback((next: PriceAlert[]) => {
    setAlerts(next);
    savePriceAlerts(next);
  }, []);

  const handleWebhookChange = useCallback((nextUrl: string) => {
    setWebhookUrl(nextUrl);
    saveDiscordWebhook(nextUrl);
  }, []);

  const handleIgnoredIdsChange = useCallback((next: number[]) => {
    const unique = Array.from(
      new Set(next.filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0))
    );
    setIgnoredIds(unique);
    saveIgnoredItemIds(unique);
  }, []);

  // Evaluate active price alerts globally across ALL tabs on every market snapshot update
  useEffect(() => {
    if (!alertsHydrated || !snapshot || snapshot.items.length === 0 || alerts.length === 0) return;
    const newlyTriggered = evaluateAlerts(alerts, snapshot.items);
    if (newlyTriggered.length === 0) return;

    const triggeredSet = new Set(newlyTriggered.map((a) => a.id));
    const nowIso = new Date().toISOString();
    const updated = alerts.map((alert) =>
      triggeredSet.has(alert.id) ? { ...alert, triggeredAt: nowIso } : alert
    );
    setAlerts(updated);
    savePriceAlerts(updated);

    const byId = new Map(snapshot.items.map((it) => [it.id, it]));
    for (const alert of newlyTriggered) {
      const liveItem = byId.get(alert.itemId);
      const livePrice =
        alert.direction === 'BELOW' ? liveItem?.buyPrice ?? 0 : liveItem?.sellPrice ?? 0;
      const msg = `GE Terminal Alert: ${alert.itemName} hit ${alert.direction} ${formatGp(
        alert.targetPrice
      )} (live: ${formatGp(livePrice)})`;

      if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        window.Notification.permission === 'granted'
      ) {
        try {
          new window.Notification('GE Terminal Price Alert', { body: msg });
        } catch {
          // ignore notification constructor errors
        }
      }

      if (webhookUrl.trim()) {
        void sendDiscordAlert(webhookUrl, msg);
      }
    }
  }, [alertsHydrated, snapshot, alerts, webhookUrl]);

  const toggleAiAdvisor = useCallback(() => {
    setAiEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AI_ENABLED_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  }, []);

  const toggleWatchlist = useCallback((itemId: number) => {
    setWatchlist((prev) => {
      const next = prev.includes(itemId)
        ? prev.filter((id) => id !== itemId)
        : [...prev, itemId];
      try {
        localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  }, []);

  const loadSnapshot = useCallback(async (isManual = false) => {
    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;

    if (isManual) setRefreshing(true);
    try {
      const canFetchLedger =
        authStatusRef.current.checked && authStatusRef.current.authenticated;
      const [marketRes, ledgerRes] = await Promise.all([
        fetch('/api/market', { cache: 'no-store', signal: controller.signal }),
        canFetchLedger
          ? fetch('/api/bookkeeping/matches', {
              cache: 'no-store',
              signal: controller.signal,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (seq !== loadSeqRef.current) return;

      const marketText = await marketRes.text();
      if (seq !== loadSeqRef.current) return;

      let data: (MarketSnapshotResponse & { error?: string; message?: string }) | null = null;
      try {
        data = JSON.parse(marketText) as MarketSnapshotResponse & {
          error?: string;
          message?: string;
        };
      } catch {
        data = null;
      }

      if (!marketRes.ok || !data || !Array.isArray(data.items)) {
        const msg =
          data?.message ??
          data?.error ??
          `Live market API returned HTTP ${marketRes.status} — click Retry to reload`;
        if (!isManual && marketRes.status >= 500 && !autoRetryDoneRef.current) {
          autoRetryDoneRef.current = true;
          if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
          retryTimerRef.current = setTimeout(() => {
            void loadSnapshot(false);
          }, 1500);
        }
        throw new Error(msg);
      }

      autoRetryDoneRef.current = false;
      lastLoadedAtRef.current = Date.now();
      setSnapshot(data);
      setError(null);

      if (ledgerRes && ledgerRes.ok) {
        try {
          const ledgerJson = (await ledgerRes.json()) as BookkeepingMatchesResponse;
          if (seq === loadSeqRef.current) {
            setLedgerData(ledgerJson);
          }
        } catch {
          // Ignore transient non-JSON ledger responses
        }
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load live OSRS market');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    loadSnapshot(false);
    return () => {
      loadAbortRef.current?.abort();
    };
  }, [loadSnapshot]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadSnapshot(false);
    }, 60_000);
    const handleVisibility = () => {
      if (!document.hidden && Date.now() - lastLoadedAtRef.current >= 60_000) {
        loadSnapshot(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [autoRefresh, loadSnapshot]);

  const watchlistSet = useMemo(() => new Set(watchlist), [watchlist]);
  const ignoredIdSet = useMemo(() => new Set(ignoredIds), [ignoredIds]);

  // Apply deep-linked ?item=<id> once initial snapshot loads
  useEffect(() => {
    if (!snapshot || pendingUrlItemIdRef.current === null) return;
    const targetId = pendingUrlItemIdRef.current;
    pendingUrlItemIdRef.current = null;
    const found = snapshot.items.find((it) => it.id === targetId);
    if (!found) return;
    setActiveTab('market');
    setDeskItemId(found.id);
    setShowDesk(true);
    if (!matchesWikiList(found, preset, watchlistSet)) {
      userSelectedPresetRef.current = true;
      setPreset('all');
    }
  }, [snapshot, preset, watchlistSet]);

  // Keep ?item=<id> URL query tidy when desk item changes
  const selectDeskItem = useCallback((itemId: number | null, expand = true) => {
    setDeskItemId(itemId);
    if (expand && itemId !== null) {
      setShowDesk(true);
    }
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        if (itemId !== null) {
          url.searchParams.set('item', String(itemId));
        } else {
          url.searchParams.delete('item');
        }
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      } catch {
        // ignore history API errors
      }
    }
  }, []);

  // One-time fallback from default 'top_picks' to 'all' if top_picks has no matching items
  useEffect(() => {
    if (!snapshot || userSelectedPresetRef.current || preset !== 'top_picks') return;
    const hasTopPicks = snapshot.items.some((item) =>
      matchesWikiList(item, 'top_picks', watchlistSet)
    );
    if (!hasTopPicks) {
      setPreset('all');
    }
  }, [snapshot, preset, watchlistSet]);

  const drawerItem = useMemo(() => {
    if (!snapshot || drawerItemId === null) return null;
    return snapshot.items.find((item) => item.id === drawerItemId) ?? null;
  }, [snapshot, drawerItemId]);

  const wikiListCounts = useMemo<Record<WikiListId, number>>(() => {
    const counts = Object.fromEntries(
      WIKI_LIST_DEFS.map((def) => [def.id, 0])
    ) as Record<WikiListId, number>;
    if (!snapshot) return counts;

    for (const item of snapshot.items) {
      if (cashStackCap !== null && item.buyPrice > cashStackCap) continue;
      if (filters.members === 'members' && !item.members) continue;
      if (filters.members === 'f2p' && item.members) continue;

      const isIgnored = ignoredIdSet.has(item.id);
      for (const def of WIKI_LIST_DEFS) {
        if (isIgnored && def.id !== 'watchlist') continue;
        if (matchesWikiList(item, def.id, watchlistSet)) {
          counts[def.id] += 1;
        }
      }
    }

    return counts;
  }, [snapshot, cashStackCap, filters.members, watchlistSet, ignoredIdSet]);

  const filteredItems = useMemo(() => {
    if (!snapshot) return [];

    const query = search.trim().toLowerCase();
    const minPrice = parseOptionalNumber(filters.minPrice);
    const maxPrice = parseOptionalNumber(filters.maxPrice);
    const minMargin = parseOptionalNumber(filters.minMargin);
    const minRoi = parseOptionalNumber(filters.minRoi);
    const minVol1h = parseOptionalNumber(filters.minVol1h);
    const activeIndexIdSet = activeIndex ? new Set(activeIndex.itemIds) : null;

    const result = snapshot.items.filter((item) => {
      if (ignoredIdSet.has(item.id) && preset !== 'watchlist') {
        return false;
      }
      if (activeIndexIdSet && !activeIndexIdSet.has(item.id)) {
        return false;
      }
      if (query && !item.name.toLowerCase().includes(query) && String(item.id) !== query) {
        return false;
      }

      if (cashStackCap !== null && item.buyPrice > cashStackCap) return false;
      if (filters.members === 'members' && !item.members) return false;
      if (filters.members === 'f2p' && item.members) return false;

      if (minPrice !== null && item.buyPrice < minPrice) return false;
      if (maxPrice !== null && item.buyPrice > maxPrice) return false;
      if (minMargin !== null && item.netMargin < minMargin) return false;
      if (minRoi !== null && item.roiPct < minRoi) return false;
      if (minVol1h !== null && item.volume1h < minVol1h) return false;

      return matchesWikiList(item, preset, watchlistSet);
    });

    const dir = filters.sortDir === 'asc' ? 1 : -1;
    result.sort((a, b) => {
      const getValue = (it: MarketItem): number | null => {
        switch (filters.sortBy) {
          case 'netMargin':
            return it.netMargin;
          case 'roiPct':
            return it.roiPct;
          case 'potential4hProfit':
            return it.potential4hProfit;
          case 'volume1h':
            return it.volume1h;
          case 'volume24h':
            return it.volume24h;
          case 'marginTimesVolume':
            return it.netMargin * it.volume1h;
          case 'buyPrice':
            return it.buyPrice;
          case 'alchProfit':
            return it.alchProfit ?? (it.highAlch !== null ? it.highAlch - it.buyPrice - 100 : null);
          case 'change24hPct':
            return it.change24hPct;
          case 'score':
          default:
            return it.score;
        }
      };

      const valA = getValue(a);
      const valB = getValue(b);
      if (valA === null && valB !== null) return 1;
      if (valA !== null && valB === null) return -1;
      if (valA !== null && valB !== null) {
        const diff = valA - valB;
        if (diff !== 0) return diff * dir;
      }
      return (b.volume1h - a.volume1h) * (dir === 1 ? -1 : 1);
    });

    return result;
  }, [snapshot, search, cashStackCap, activeIndex, preset, filters, watchlistSet, ignoredIdSet]);

  const activeDeskItem = useMemo(() => {
    if (!snapshot) return null;
    if (deskItemId !== null) {
      const found = snapshot.items.find((it) => it.id === deskItemId);
      if (found) return found;
    }
    return filteredItems[0] ?? snapshot.topPicks[0] ?? snapshot.items[0] ?? null;
  }, [snapshot, deskItemId, filteredItems]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredItems.slice(start, start + PAGE_SIZE);
  }, [filteredItems, safePage]);

  useEffect(() => {
    setPage(1);
  }, [search, cashStackCap, activeIndex, preset, filters]);

  const handleSortColumn = (field: SortField) => {
    setFilters((prev) => ({
      ...prev,
      sortBy: field,
      sortDir: prev.sortBy === field && prev.sortDir === 'desc' ? 'asc' : 'desc',
    }));
  };

  const handlePresetChange = (nextPreset: ScannerPreset) => {
    userSelectedPresetRef.current = true;
    setActiveTab('market');
    setPreset(nextPreset);
    const def = getWikiListDef(nextPreset);
    setFilters((prev) => ({
      ...prev,
      sortBy: def.defaultSortBy,
      sortDir: def.defaultSortDir,
    }));
  };

  const copyItemName = async (e: React.MouseEvent, item: MarketItem) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(item.name);
      setCopiedId(item.id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(
        () => setCopiedId((prev) => (prev === item.id ? null : prev)),
        1300
      );
    } catch {
      // Ignore clipboard failures
    }
  };

  const activeFilterCount = [
    filters.minPrice,
    filters.maxPrice,
    filters.minMargin,
    filters.minRoi,
    filters.minVol1h,
    filters.members !== 'all' ? '1' : '',
  ].filter(Boolean).length;

  const sortArrow = (field: SortField) => {
    if (filters.sortBy !== field) return null;
    return <span className="ml-1 text-[var(--text)]">{filters.sortDir === 'desc' ? '↓' : '↑'}</span>;
  };

  const sortHeaderClass = (field: SortField) =>
    `inline-flex items-center justify-end transition ${
      filters.sortBy === field ? 'text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--accent)]'
    }`;

  const activeCashOption = CASH_STACK_OPTIONS.find((opt) => opt.value === cashStackCap);
  const isScannerNav = activeTab === 'market' && preset !== 'watchlist';
  const isWatchlistNav = activeTab === 'market' && preset === 'watchlist';
  const isArbitrageNav = activeTab === 'arbitrage';
  const isFlipsNav = activeTab === 'flips';
  const isChatNav = activeTab === 'chat';
  const isEvidenceNav = activeTab === 'evidence';
  const isAlertsNav = activeTab === 'alerts';
  const isSettingsNav = activeTab === 'settings';
  const isSignedOutPublic =
    authStatus.checked && authStatus.authRequired && !authStatus.authenticated;

  const displayedScreenerDefs = useMemo(() => {
    const ids: WikiListId[] = [...pinnedScreeners];
    if (preset !== 'watchlist' && !ids.includes(preset)) {
      ids.push(preset);
    }
    return ids.map((id) => getWikiListDef(id));
  }, [pinnedScreeners, preset]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
        return;
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag !== 'INPUT' &&
          tag !== 'TEXTAREA' &&
          tag !== 'SELECT' &&
          !target?.isContentEditable
        ) {
          e.preventDefault();
          setCmdOpen(true);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const totalSummary = ledgerData?.totalSummary ?? null;
  const accountSummaries = useMemo(
    () => ledgerData?.accountSummaries ?? [],
    [ledgerData?.accountSummaries]
  );
  const activeSummary = useMemo(() => {
    if (!totalSummary) return null;
    if (accountFilter === 'all') return totalSummary;
    return accountSummaries.find((acc) => acc.accountName === accountFilter) ?? null;
  }, [accountFilter, accountSummaries, totalSummary]);

  useEffect(() => {
    if (!resizingSidebar) return;
    const handleMove = (e: PointerEvent) => {
      const next = Math.max(180, Math.min(420, Math.round(e.clientX)));
      sidebarWidthRef.current = next;
      setSidebarWidth(next);
    };
    const handleUp = () => {
      setResizingSidebar(false);
      try {
        localStorage.setItem('osrs_ge_sidebar_width_v1', String(sidebarWidthRef.current));
      } catch {}
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [resizingSidebar]);

  const activeAlertsCount = alerts.filter((a) => a.triggeredAt === null).length;
  const triggeredAlertsCount = alerts.length - activeAlertsCount;

  const totalNeedsReviewCount = totalSummary?.needsReviewCount ?? 0;
  const scopedNeedsReviewCount = activeSummary?.needsReviewCount ?? 0;

  return (
    <div
      className={`min-h-screen bg-[var(--bg)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] text-[var(--text)] ${
        isCleanMode ? 'flex flex-col' : 'md:flex'
      } ${resizingSidebar ? 'select-none' : ''}`}
    >
      {isCleanMode && (
        <CleanTopNav
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onOpenSearch={() => setCmdOpen(true)}
          mode={uiPrefs.mode}
          theme={uiPrefs.theme}
          onToggleMode={handleToggleMode}
          onTogglePolarity={handleToggleCleanPolarity}
          isSignedOutPublic={isSignedOutPublic}
          needsReviewCount={scopedNeedsReviewCount}
          alertsActiveCount={activeAlertsCount}
        />
      )}

      {/* Desktop Sidebar (visible in Bloomberg Terminal mode at md+) */}
      {!isCleanMode &&
        (sidebarCollapsed ? (
        <div className="hidden md:sticky md:top-0 md:flex md:h-screen md:w-12 md:shrink-0 md:flex-col md:items-center md:gap-2 md:border-r md:border-[var(--border)] md:bg-[var(--surface)] md:py-3" style={{ paddingTop: 'calc(0.75rem + env(safe-area-inset-top))' }}>
          <button
            type="button"
            onClick={() => {
              setSidebarCollapsed(false);
              try {
                localStorage.setItem('osrs_ge_sidebar_collapsed_v1', '0');
              } catch {}
            }}
            title="Expand sidebar"
            className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)] transition hover:opacity-90"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => handleToggleMode('clean')}
            title="Switch to Modern Clean View"
            aria-label="Switch to Modern Clean view"
            className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] text-[var(--accent)] transition hover:border-[var(--accent)]"
          >
            <Sparkles className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <aside
          style={{ width: `${sidebarWidth}px`, paddingTop: 'env(safe-area-inset-top)' }}
          className="relative hidden md:sticky md:top-0 md:flex md:h-screen md:shrink-0 md:flex-col md:border-r md:border-[var(--border)] md:bg-[var(--surface)]"
        >
          {/* Draggable right-edge resize handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            title="Drag to resize sidebar"
            onPointerDown={(e) => {
              e.preventDefault();
              setResizingSidebar(true);
            }}
            className={`absolute top-0 right-0 z-20 h-full w-1.5 cursor-col-resize transition ${
              resizingSidebar ? 'bg-[var(--accent)]' : 'bg-transparent hover:bg-[var(--accent)]/60'
            }`}
          />
          {/* Brand */}
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3.5 py-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] text-[var(--text)]">
                <TrendingUp className="h-4 w-4" />
              </div>
              <div className="text-xs font-bold tracking-wider text-[var(--text)]">GE TERMINAL</div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleToggleMode('clean')}
                title="Switch to Modern Clean View"
                className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                <Sparkles className="h-3 w-3" />
                <span>Clean</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSidebarCollapsed(true);
                  try {
                    localStorage.setItem('osrs_ge_sidebar_collapsed_v1', '1');
                  } catch {}
                }}
                title="Collapse sidebar for full-width view"
                className="rounded-[var(--radius-btn)] p-1 text-[var(--muted)] transition hover:bg-[var(--canvas)] hover:text-[var(--text)]"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            </div>
          </div>

        {/* Navigation + Cash Stack + Wiki Lists */}
        <div className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3.5">
          {/* Workspace Nav */}
          <div>
            <div className="mb-1.5 px-1.5 text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
              Nav
            </div>
            <nav className="space-y-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('market');
                  if (preset === 'watchlist') handlePresetChange('all');
                }}
                title="Live GE market scanner, interactive chart desk, and flip finder"
                className={`flex w-full items-center gap-2 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                  isScannerNav
                    ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                    : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>Desk</span>
              </button>

              <button
                type="button"
                onClick={() => handlePresetChange('watchlist')}
                title="View items you starred to track closely"
                className={`flex w-full items-center justify-between rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                  isWatchlistNav
                    ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                    : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Star className={`h-3.5 w-3.5 ${isWatchlistNav ? 'fill-[var(--accent)]' : ''}`} />
                  <span>Watchlist</span>
                </span>
                <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[10px] text-[var(--accent)] tabular-nums">
                  {watchlist.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('arbitrage')}
                title="Unified Arbitrage Engine — Armour Sets (Box/Unpack), Potion Decanting, and Crafting Recipes"
                className={`flex w-full items-center gap-2 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                  isArbitrageNav
                    ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                    : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                }`}
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>Arbitrage</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('flips')}
                title="Personal Portfolio Overview, FIFO flip ledger, realized P&L, tax paid, and unmatched sells"
                className={`flex w-full items-center justify-between rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                  isFlipsNav
                    ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                    : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>Portfolio</span>
                </span>
                {totalNeedsReviewCount > 0 && (
                  <span className="rounded-[var(--radius-btn)] border border-[var(--red)] bg-[var(--canvas)] px-1.5 py-0.5 text-[10px] text-[var(--red)] tabular-nums">
                    {totalNeedsReviewCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('chat')}
                title="Conversational Flipbot Chat powered by Gemini + live post-tax OSRS Wiki prices"
                className={`flex w-full items-center gap-2 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                  isChatNav
                    ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                    : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>Flipbot Chat</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('evidence')}
                title="Deterministic Evidence-Based OSRS Flipper — triages open GE offers and sizes survival-gated buys"
                className={`flex w-full items-center gap-2 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                  isEvidenceNav
                    ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                    : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>Evidence Bot</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('alerts')}
                title="Price alerts (ABOVE/BELOW), Discord webhook notifications, and personal gear ignore list"
                className={`flex w-full items-center justify-between rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                  isAlertsNav
                    ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                    : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Bell className="h-3.5 w-3.5" />
                  <span>Alerts</span>
                </span>
                {triggeredAlertsCount > 0 ? (
                  <span
                    title={`${triggeredAlertsCount} triggered alert${triggeredAlertsCount === 1 ? '' : 's'}`}
                    className="rounded-[var(--radius-btn)] border border-[var(--red)] bg-[var(--red-bg)] px-1.5 py-0.5 text-[10px] text-[var(--red)] tabular-nums"
                  >
                    {triggeredAlertsCount}
                  </span>
                ) : activeAlertsCount > 0 ? (
                  <span
                    title={`${activeAlertsCount} active alert${activeAlertsCount === 1 ? '' : 's'}`}
                    className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[10px] text-[var(--accent)] tabular-nums"
                  >
                    {activeAlertsCount}
                  </span>
                ) : null}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('settings')}
                title="Customize terminal theme, layout feel (Soft Glass Depth / Fluid / Crisp), and item icon size"
                className={`flex w-full items-center gap-2 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                  isSettingsNav
                    ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                    : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                }`}
              >
                <Settings className="h-3.5 w-3.5" />
                <span>Settings</span>
              </button>
            </nav>
          </div>

          {/* Cash Stack */}
          <div>
            <div className="mb-1.5 flex items-center justify-between px-1.5">
              <span className="text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
                Cash Stack
              </span>
              {cashStackCap !== null && (
                <button
                  type="button"
                  onClick={() => setCashStackCap(null)}
                  className="text-[10px] text-[var(--muted)] hover:text-[var(--text)]"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {CASH_STACK_OPTIONS.map((opt) => {
                const selected = cashStackCap === opt.value;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => {
                      setActiveTab('market');
                      setCashStackCap(opt.value);
                    }}
                    title={
                      opt.value === null
                        ? 'Show items at any GP price'
                        : `Filter scanner to items with buy price ≤ ${opt.label} GP`
                    }
                    className={`rounded-[var(--radius-btn)] border px-1.5 py-1 text-[11px] font-bold transition ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Wiki Lists */}
          <div>
            <button
              type="button"
              onClick={() => {
                setSidebarListsCollapsed((prev) => {
                  const next = !prev;
                  try {
                    localStorage.setItem('osrs_ge_sidebar_lists_collapsed_v1', next ? '1' : '0');
                  } catch {}
                  return next;
                });
              }}
              title={sidebarListsCollapsed ? 'Expand Wiki Lists' : 'Collapse Wiki Lists'}
              className="mb-1.5 flex w-full items-center justify-between gap-1.5 rounded-[var(--radius-btn)] px-1.5 py-0.5 text-left transition hover:bg-[var(--hover-surface)]"
            >
              <span className="inline-flex items-center gap-1 text-[10px] font-bold tracking-wider text-[var(--dim)] uppercase">
                {sidebarListsCollapsed ? (
                  <ChevronRight className="h-3 w-3 text-[var(--accent)]" />
                ) : (
                  <ChevronDown className="h-3 w-3 text-[var(--accent)]" />
                )}
                <span>Wiki Lists</span>
              </span>
              {sidebarListsCollapsed && (
                <span className="truncate text-[10px] font-semibold text-[var(--accent)]">
                  {SIDEBAR_WIKI_LISTS.find((d) => d.id === preset)?.label ?? 'Watchlist'}
                </span>
              )}
            </button>
            {!sidebarListsCollapsed && (
              <div className="space-y-0.5 text-xs">
                {SIDEBAR_WIKI_LISTS.map((def) => {
                  const Icon = WIKI_LIST_ICONS[def.id];
                  const active = activeTab === 'market' && preset === def.id;
                  return (
                    <button
                      key={def.id}
                      type="button"
                      onClick={() => handlePresetChange(def.id)}
                      title={def.description}
                      className={`flex w-full items-center justify-between gap-2 rounded-[var(--radius-btn)] border px-2 py-1.5 text-left transition ${
                        active
                          ? 'border-[var(--border)] bg-[var(--subtle)] font-bold text-[var(--text)]'
                          : 'border-transparent text-[var(--muted)] hover:border-[var(--border)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon
                          className={`h-3.5 w-3.5 shrink-0 ${
                            active ? 'text-[var(--text)]' : 'text-[var(--dim)]'
                          }`}
                        />
                        <span className="truncate">{def.label}</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--dim)] tabular-nums">
                        {snapshot ? wikiListCounts[def.id] : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Sidebar Footer */}
        <div className="mt-auto space-y-2 border-t border-[var(--border)] bg-[var(--canvas)] p-2.5 text-[11px]">
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={toggleAiAdvisor}
              className={`inline-flex items-center justify-center gap-1 rounded-[var(--radius-btn)] border px-2 py-1 font-bold transition ${
                aiEnabled
                  ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
              }`}
              title="Toggle AI Advisor"
            >
              <Sparkles className="h-3 w-3" />
              <span>AI {aiEnabled ? 'On' : 'Off'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center justify-center gap-1 rounded-[var(--radius-btn)] border px-2 py-1 font-bold transition ${
                autoRefresh
                  ? 'border-[var(--green)] bg-[var(--green-bg)] text-[var(--green)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
              }`}
              title="Toggle 60s auto-refresh"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  autoRefresh ? 'bg-[var(--green)]' : 'bg-[var(--dim)]'
                }`}
              />
              <span>{autoRefresh ? 'Live 60s' : 'Paused'}</span>
            </button>
          </div>

          {snapshot && (
            <div className="flex items-center justify-between px-0.5 text-[10px] text-[var(--dim)]">
              <span>Updated</span>
              <span className="text-[var(--muted)] tabular-nums">
                {new Date(snapshot.updatedAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
            </div>
          )}
        </div>
      </aside>
      ))}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col overflow-x-hidden">
        {/* Mobile Header (Bloomberg mode only; Clean mode uses CleanTopNav) */}
        {!isCleanMode && (
        <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)] pt-[env(safe-area-inset-top)] md:hidden">
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] text-[var(--text)]">
                <TrendingUp className="h-3.5 w-3.5" />
              </div>
              <span className="truncate text-xs font-bold tracking-wider text-[var(--text)]">
                GE TERMINAL
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => handleToggleMode('clean')}
                title="Switch to Modern Clean View"
                className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-[10px] font-bold text-[var(--accent)]"
              >
                Clean
              </button>
              {isSignedOutPublic && (
                <a
                  href="/login?next=/"
                  className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2 py-1 text-[11px] font-bold text-[var(--accent-text)]"
                >
                  <LogIn className="h-3 w-3" />
                  <span>Sign In</span>
                </a>
              )}
              <button
                type="button"
                onClick={toggleAiAdvisor}
                className={`rounded-[var(--radius-btn)] border p-1.5 ${
                  aiEnabled
                    ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                    : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)]'
                }`}
                aria-label="Toggle AI Advisor"
              >
                <Sparkles className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => loadSnapshot(true)}
                disabled={refreshing}
                className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1.5 text-[var(--accent)]"
                aria-label="Refresh market"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <nav
            aria-label="Primary navigation"
            className="flex items-center gap-1 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px]"
          >
            <button
              type="button"
              onClick={() => {
                setActiveTab('market');
                if (preset === 'watchlist') handlePresetChange('all');
              }}
              className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold whitespace-nowrap ${
                isScannerNav ? 'bg-[var(--subtle)] text-[var(--text)]' : 'text-[var(--muted)]'
              }`}
            >
              Desk
            </button>
            <button
              type="button"
              onClick={() => handlePresetChange('watchlist')}
              className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold whitespace-nowrap ${
                isWatchlistNav ? 'bg-[var(--subtle)] text-[var(--text)]' : 'text-[var(--muted)]'
              }`}
            >
              Watchlist ({watchlist.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('arbitrage')}
              title="Sets, Decanting & Recipes Arbitrage"
              className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold whitespace-nowrap ${
                isArbitrageNav
                  ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              Arb
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('flips')}
              className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold whitespace-nowrap ${
                isFlipsNav ? 'bg-[var(--subtle)] text-[var(--text)]' : 'text-[var(--muted)]'
              }`}
            >
              Portfolio{totalNeedsReviewCount > 0 ? ` (${totalNeedsReviewCount})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              title="Conversational Flipbot Chat"
              className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold whitespace-nowrap ${
                isChatNav
                  ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              Flipbot
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('evidence')}
              title="Deterministic Evidence-Based OSRS Flipper"
              className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold whitespace-nowrap ${
                isEvidenceNav
                  ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              Evidence
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('alerts')}
              title="Price alerts and personal gear ignore list"
              className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold whitespace-nowrap ${
                isAlertsNav
                  ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              Alerts
              {triggeredAlertsCount > 0
                ? ` (${triggeredAlertsCount}!)`
                : activeAlertsCount > 0
                  ? ` (${activeAlertsCount})`
                  : ''}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              title="Customize theme, layout feel, and icon size"
              className={`shrink-0 rounded-[var(--radius-btn)] px-2.5 py-1 font-bold whitespace-nowrap ${
                isSettingsNav
                  ? 'bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                  : 'text-[var(--muted)]'
              }`}
            >
              Settings
            </button>
          </nav>

          {activeTab === 'market' && (
            <div className="flex items-center gap-1 overflow-x-auto border-t border-[var(--border-subtle)] px-3 py-1.5 text-[10px]">
              {CASH_STACK_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setCashStackCap(opt.value)}
                  className={`shrink-0 rounded-[var(--radius-btn)] border px-2 py-0.5 font-bold ${
                    cashStackCap === opt.value
                      ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                      : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)]'
                  }`}
                >
                  {opt.label === 'Any' ? 'Any' : `≤${opt.label}`}
                </button>
              ))}
            </div>
          )}
        </header>
        )}

        {/* Desktop Command Bar (Bloomberg mode only) */}
        {!isCleanMode && (
        <header className="sticky top-0 z-20 hidden items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 lg:flex">
          {activeTab === 'market' ? (
            <>
              <div className="relative max-w-md flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search items..."
                  className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] py-1.5 pr-3 pl-8 text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setCmdOpen(true)}
                  title="Open Command Palette (Ctrl+K / ⌘K or /)"
                  className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1.5 font-mono text-[11px] font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]"
                >
                  <span>⌘K</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowFilters((v) => !v)}
                  title="Toggle advanced price, margin, ROI, volume, and P2P/F2P filters"
                  className={`inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                    showFilters || activeFilterCount > 0
                      ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                      : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
                </button>

                <select
                  value={filters.sortBy}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, sortBy: e.target.value as SortField }))
                  }
                  aria-label="Sort items by"
                  title="Sort scanner table by score, margin, ROI %, 4h max, margin×volume, volume, price, alch profit, or 24h change"
                  className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1.5 text-[11px] font-bold text-[var(--accent)] focus:border-[var(--accent)] focus:outline-none"
                >
                  {SCREENER_SORT_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setShowDesk((v) => !v)}
                  title="Show or hide the interactive Live Desk chart and order ticket panel"
                  className={`inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                    showDesk
                      ? 'border-[var(--green)] bg-[var(--green-bg)] text-[var(--green)]'
                      : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                  }`}
                >
                  <Monitor className="h-3.5 w-3.5" />
                  <span>Desk {showDesk ? 'On' : 'Off'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowPulse((v) => !v)}
                  aria-pressed={showPulse}
                  title="Toggle Market Pulse strip — shows Top Picks, Top Gainers, and Top Losers (24h)"
                  className={`inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border px-2.5 py-1.5 font-bold transition ${
                    showPulse
                      ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
                      : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                  }`}
                >
                  <BarChart3 className="h-3.5 w-3.5" />
                  <span>Pulse</span>
                </button>

                <button
                  type="button"
                  onClick={() => loadSnapshot(true)}
                  disabled={refreshing}
                  title="Refresh live OSRS Wiki market prices and ledger summary now"
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--accent)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>Sync</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleToggleMode('clean')}
                  title="Switch to Modern Clean aesthetic"
                  className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--accent)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Clean</span>
                </button>

                {isSignedOutPublic && (
                  <a
                    href="/login?next=/"
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2.5 py-1.5 font-bold text-[var(--accent-text)] transition hover:opacity-90"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </a>
                )}
              </div>
            </>
          ) : activeTab === 'chat' ? (
            <div className="flex w-full items-center justify-between text-xs">
              <div className="font-bold tracking-wider text-[var(--text)]">
                Flipbot Chat — Live OSRS GE Assistant
              </div>
              <div className="flex items-center gap-2">
                {isSignedOutPublic && (
                  <a
                    href="/login?next=/"
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2.5 py-1.5 font-bold text-[var(--accent-text)] hover:opacity-90"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab('settings')}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                >
                  <Settings className="h-3.5 w-3.5" />
                  <span>Gem Persona</span>
                </button>
              </div>
            </div>
          ) : activeTab === 'settings' ? (
            <div className="flex w-full items-center justify-between text-xs">
              <div className="font-bold tracking-wider text-[var(--text)]">
                Settings — Theme, Bridge, Sync &amp; Gem Persona
              </div>
              <div className="flex items-center gap-2">
                {isSignedOutPublic && (
                  <a
                    href="/login?next=/"
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2.5 py-1.5 font-bold text-[var(--accent-text)] hover:opacity-90"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab('market')}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--accent)] hover:border-[var(--accent)]"
                >
                  <span>Back to Desk</span>
                </button>
              </div>
            </div>
          ) : activeTab === 'arbitrage' ? (
            <div className="flex w-full items-center justify-between text-xs">
              <div className="font-bold tracking-wider text-[var(--text)]">
                Arbitrage — Sets, Decanting &amp; Recipes
              </div>
              <div className="flex items-center gap-2">
                {isSignedOutPublic && (
                  <a
                    href="/login?next=/"
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2.5 py-1.5 font-bold text-[var(--accent-text)] hover:opacity-90"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => loadSnapshot(true)}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--accent)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>Refresh Market</span>
                </button>
              </div>
            </div>
          ) : activeTab === 'alerts' ? (
            <div className="flex w-full items-center justify-between text-xs">
              <div className="font-bold tracking-wider text-[var(--text)]">
                Alerts — Price Triggers, Discord Webhook &amp; Ignored Gear
              </div>
              <div className="flex items-center gap-2">
                {isSignedOutPublic && (
                  <a
                    href="/login?next=/"
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2.5 py-1.5 font-bold text-[var(--accent-text)] hover:opacity-90"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => loadSnapshot(true)}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--accent)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>Refresh Market</span>
                </button>
              </div>
            </div>
          ) : activeTab === 'evidence' ? (
            <div className="flex w-full items-center justify-between text-xs">
              <div className="font-bold tracking-wider text-[var(--text)]">
                Evidence Bot — Deterministic Planner
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('chat')}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-2.5 py-1.5 font-bold text-[var(--accent-fg)] hover:opacity-90"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>Chat with Flipbot</span>
                </button>
                <button
                  type="button"
                  onClick={() => loadSnapshot(true)}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--accent)] hover:border-[var(--accent)]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>Refresh Market</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex w-full items-center justify-between text-xs">
              <div className="font-bold tracking-wider text-[var(--text)]">
                Portfolio &amp; Ledger
              </div>
              <div className="flex items-center gap-2">
                {isSignedOutPublic && (
                  <a
                    href="/login?next=/"
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-2.5 py-1.5 font-bold text-[var(--accent-text)] hover:opacity-90"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => loadSnapshot(true)}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 font-bold text-[var(--accent)] hover:border-[var(--accent)]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>
          )}
        </header>
        )}

        {/* Main Workspace Body */}
        <main
          className={
            isCleanMode
              ? 'mx-auto w-full max-w-[1280px] min-w-0 flex-1 space-y-5 overflow-x-hidden px-4 pt-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:px-8'
              : 'w-full min-w-0 flex-1 space-y-3 overflow-x-hidden px-3.5 pt-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] sm:px-5'
          }
        >
          {activeTab === 'settings' ? (
            <SettingsPanel
              authenticated={!isSignedOutPublic}
              authRequired={authStatus.authRequired}
            />
          ) : activeTab === 'chat' ? (
            <FlipbotChatPanel
              cashStackCap={cashStackCap}
              membersFilter={filters.members}
              accountName={accountFilter}
              authenticated={!isSignedOutPublic}
              onSelectItemId={(id) => {
                setActiveTab('market');
                selectDeskItem(id, true);
              }}
              onOpenSettings={() => setActiveTab('settings')}
            />
          ) : activeTab === 'alerts' ? (
            <PriceAlertsPanel
              items={snapshot?.items ?? []}
              alerts={alerts}
              webhookUrl={webhookUrl}
              ignoredIds={ignoredIds}
              onAlertsChange={handleAlertsChange}
              onWebhookChange={handleWebhookChange}
              onIgnoredIdsChange={handleIgnoredIdsChange}
              onSelectItemId={(id) => {
                setActiveTab('market');
                selectDeskItem(id, true);
              }}
            />
          ) : activeTab === 'arbitrage' ? (
            <ArbitragePanel
              items={snapshot?.items ?? []}
              ignoredIds={ignoredIdSet}
              onSelectItemId={(id) => {
                setActiveTab('market');
                selectDeskItem(id, true);
              }}
            />
          ) : activeTab === 'flips' ? (
            isSignedOutPublic ? (
              <section className="glass-card mx-auto max-w-2xl rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6 text-center shadow-lg">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[var(--radius-card)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
                  <Lock className="h-5 w-5" />
                </div>
                <h2 className="mt-3 text-base font-bold text-[var(--text)]">
                  Personal Portfolio &amp; Ledger is Locked
                </h2>
                <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[var(--muted)]">
                  Sign in with your access passcode to view your private Supabase flip history,
                  cumulative profit analytics, open positions, and Flipping Utilities imports.
                </p>
                <div className="mt-4">
                  <a
                    href="/login?next=/"
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In with Passcode</span>
                  </a>
                </div>
              </section>
            ) : (
              <MyFlipsView
                marketItems={snapshot?.items ?? []}
                accountFilter={accountFilter}
                onAccountFilterChange={setAccountFilter}
              />
            )
          ) : activeTab === 'evidence' ? (
            <div className="space-y-3">
              {/* Prominent shortcut to conversational Flipbot Chat */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--accent)] bg-[var(--accent-bg)] px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <Bot className="h-5 w-5 shrink-0 text-[var(--accent)]" />
                  <div>
                    <div className="text-xs font-bold text-[var(--text)]">
                      Want to type &amp; talk directly to Flipbot?
                    </div>
                    <div className="text-[11px] text-[var(--muted)]">
                      Ask about live GE spreads, dumps, starter flips, or your flip history in
                      conversational chat.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('chat')}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-3.5 py-1.5 font-mono text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>Chat with Flipbot</span>
                </button>
              </div>

              {isSignedOutPublic ? (
                <section className="glass-card mx-auto max-w-2xl rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
                  <Lock className="mx-auto h-6 w-6 text-[var(--accent)]" />
                  <h2 className="mt-2 text-sm font-bold text-[var(--text)]">
                    Evidence Bot Requires Sign-In
                  </h2>
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    Sign in with your passcode to run the deterministic local Evidence Bot planner.
                  </p>
                  <a
                    href="/login?next=/"
                    className="mt-3 inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[var(--accent-text)] hover:opacity-90"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>Sign In</span>
                  </a>
                </section>
              ) : (
                <EvidencePlannerPanel
                  marketItems={snapshot?.items ?? []}
                  onSelectItemId={(id) => setDrawerItemId(id)}
                />
              )}
            </div>
          ) : (
            <>
              {error && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
                  <span>Market error: {error}</span>
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => loadSnapshot(true)}
                    className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--canvas)] px-2.5 py-1 font-bold text-[var(--red)] transition hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
                    <span>{refreshing ? 'Retrying...' : 'Retry'}</span>
                  </button>
                </div>
              )}

              {/* Top Session & Ledger Strip (signed-in users only) */}
              {!isSignedOutPublic && (
              <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-3 py-1.5 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold tracking-wider text-[var(--accent)] uppercase">
                      Session &amp; Ledger
                    </span>
                    {totalSummary && (
                      <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 text-[10px] font-bold tabular-nums">
                        <span className="text-[var(--muted)]">TOTAL</span>
                        <span
                          className={
                            totalSummary.realizedProfit >= 0
                              ? 'text-[var(--green)]'
                              : 'text-[var(--red)]'
                          }
                        >
                          {formatSignedGp(totalSummary.realizedProfit)}
                        </span>
                        <span
                          className={
                            totalSummary.profitMarginPct >= 0
                              ? 'text-[var(--green)]'
                              : 'text-[var(--red)]'
                          }
                        >
                          ({formatPercent(totalSummary.profitMarginPct)})
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      value={accountFilter}
                      onChange={(e) => setAccountFilter(e.target.value)}
                      aria-label="Filter ledger by account"
                      className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-[11px] font-bold text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      <option value="all">All Accounts (Total)</option>
                      {accountSummaries.map((acc) => (
                        <option key={acc.accountName} value={acc.accountName}>
                          {acc.accountName} ({formatSignedGp(acc.realizedProfit)} ·{' '}
                          {formatPercent(acc.profitMarginPct)})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 p-2 sm:grid-cols-3 lg:grid-cols-5">
                  <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted)]">NET P&amp;L</div>
                    <div
                      className={`mt-0.5 text-sm font-bold tabular-nums ${
                        (activeSummary?.realizedProfit ?? 0) >= 0
                          ? 'text-[var(--green)]'
                          : 'text-[var(--red)]'
                      }`}
                    >
                      {activeSummary ? formatSignedGp(activeSummary.realizedProfit) : '—'}
                    </div>
                  </div>

                  <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted)]">PROFIT MARGIN</div>
                    <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums">
                      <span
                        className={`text-sm font-bold ${
                          (activeSummary?.profitMarginPct ?? 0) >= 0
                            ? 'text-[var(--green)]'
                            : 'text-[var(--red)]'
                        }`}
                      >
                        {activeSummary ? formatPercent(activeSummary.profitMarginPct) : '—'}
                      </span>
                      {activeSummary && activeSummary.matchedFlipsCount > 0 && (
                        <span className="text-[10px] text-[var(--muted)]">
                          {activeSummary.winRatePct.toFixed(0)}% win
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted)]">TAX PAID</div>
                    <div className="mt-0.5 text-sm font-bold text-[var(--accent)] tabular-nums">
                      {activeSummary ? formatGp(activeSummary.totalTaxPaid) : '—'}
                    </div>
                  </div>

                  <div className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5">
                    <div className="text-[10px] text-[var(--muted)]">FLIPS</div>
                    <div className="mt-0.5 text-sm font-bold text-[var(--text)] tabular-nums">
                      {activeSummary
                        ? activeSummary.matchedFlipsCount.toLocaleString('en-US')
                        : '—'}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setActiveTab('flips')}
                    title="Open Ledger to review unmatched sells that need a buy price or lot link"
                    className={`col-span-2 rounded-[var(--radius-btn)] border px-2.5 py-1.5 text-left transition sm:col-span-1 ${
                      scopedNeedsReviewCount > 0
                        ? 'border-[var(--red)] bg-[var(--subtle)] hover:border-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--canvas)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <div className="text-[10px] text-[var(--muted)]">REVIEW</div>
                    <div
                      className={`mt-0.5 text-sm font-bold tabular-nums ${
                        scopedNeedsReviewCount > 0 ? 'text-[var(--red)]' : 'text-[var(--green)]'
                      }`}
                    >
                      {activeSummary ? scopedNeedsReviewCount : '—'}
                    </div>
                  </button>
                </div>

                {/* Compact Per-Account Segregator Pill Row (when 2+ accounts exist) */}
                {accountSummaries.length >= 2 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--canvas)] px-2.5 py-1.5 text-[10px]">
                    {accountFilter !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setAccountFilter('all')}
                        className="shrink-0 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                      >
                        All
                      </button>
                    )}
                    {accountSummaries.map((acc) => {
                      const selected = accountFilter === acc.accountName;
                      return (
                        <button
                          key={acc.accountName}
                          type="button"
                          onClick={() =>
                            setAccountFilter(selected ? 'all' : acc.accountName)
                          }
                          className={`inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] border px-2 py-0.5 font-bold tabular-nums transition ${
                            selected
                              ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                              : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--accent)] hover:border-[var(--accent)] hover:bg-[var(--hover-surface)]'
                          }`}
                        >
                          <span>{acc.accountName}</span>
                          <span
                            className={
                              acc.realizedProfit >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                            }
                          >
                            {formatSignedGp(acc.realizedProfit)}
                          </span>
                          <span className="text-[var(--muted)]">
                            {formatPercent(acc.profitMarginPct)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
              )}

              {/* Next Suggestion Card */}
              <NextSuggestionCard
                items={snapshot?.items ?? []}
                cashStackCap={cashStackCap}
                membersFilter={filters.members}
                ignoredIds={ignoredIdSet}
                activeItemId={activeDeskItem?.id ?? null}
                onTelemetryChange={setEnrichedTelemetry}
                onSelectItem={(item) => {
                  selectDeskItem(item.id, true);
                }}
              />

              {/* Mobile Search & Controls */}
              <div className="flex flex-col gap-2 lg:hidden">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search items..."
                    className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] py-1.5 pr-3 pl-8 text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setShowDesk((v) => !v)}
                    className={`rounded-[var(--radius-btn)] border px-2 py-1 font-bold ${
                      showDesk
                        ? 'border-[var(--green)] bg-[var(--green-bg)] text-[var(--green)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'
                    }`}
                  >
                    Desk {showDesk ? 'On' : 'Off'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowFilters((v) => !v)}
                    className={`rounded-[var(--radius-btn)] border px-2 py-1 font-bold ${
                      showFilters
                        ? 'border-[var(--accent)] bg-[var(--subtle)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'
                    }`}
                  >
                    Filters
                  </button>
                  <select
                    value={filters.sortBy}
                    onChange={(e) =>
                      setFilters((prev) => ({ ...prev, sortBy: e.target.value as SortField }))
                    }
                    className="flex-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-bold text-[var(--accent)]"
                  >
                    {SCREENER_SORT_OPTIONS.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Advanced Filters Drawer */}
              {showFilters && (
                <div className="grid grid-cols-2 gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-3 sm:grid-cols-3 lg:grid-cols-7">
                  <label className="text-[10px] text-[var(--muted)]">
                    Min Buy
                    <FormattedNumberInput
                      value={filters.minPrice}
                      onValueChange={(val) =>
                        setFilters((prev) => ({ ...prev, minPrice: val }))
                      }
                      placeholder="e.g. 1k"
                      className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </label>
                  <label className="text-[10px] text-[var(--muted)]">
                    Max Buy
                    <FormattedNumberInput
                      value={filters.maxPrice}
                      onValueChange={(val) =>
                        setFilters((prev) => ({ ...prev, maxPrice: val }))
                      }
                      placeholder="e.g. 50m"
                      className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </label>
                  <label className="text-[10px] text-[var(--muted)]">
                    Min Margin
                    <FormattedNumberInput
                      value={filters.minMargin}
                      onValueChange={(val) =>
                        setFilters((prev) => ({ ...prev, minMargin: val }))
                      }
                      placeholder="e.g. 5k"
                      className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </label>
                  <label className="text-[10px] text-[var(--muted)]">
                    Min ROI %
                    <FormattedNumberInput
                      allowDecimal
                      value={filters.minRoi}
                      onValueChange={(val) => setFilters((prev) => ({ ...prev, minRoi: val }))}
                      placeholder="1.5"
                      className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </label>
                  <label className="text-[10px] text-[var(--muted)]">
                    Min 1h Vol
                    <FormattedNumberInput
                      value={filters.minVol1h}
                      onValueChange={(val) =>
                        setFilters((prev) => ({ ...prev, minVol1h: val }))
                      }
                      placeholder="e.g. 100"
                      className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </label>
                  <label className="text-[10px] text-[var(--muted)]">
                    Members
                    <select
                      value={filters.members}
                      onChange={(e) =>
                        setFilters((prev) => ({
                          ...prev,
                          members: e.target.value as MembersFilter,
                        }))
                      }
                      className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      <option value="all">All</option>
                      <option value="members">P2P</option>
                      <option value="f2p">F2P</option>
                    </select>
                  </label>
                  <div className="flex items-end">
                    <button
                      type="button"
                      onClick={() => {
                        setFilters(DEFAULT_FILTERS);
                        setCashStackCap(null);
                      }}
                      className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 text-xs font-bold text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}

              {/* Live Desk Panel (fallback at top only when selected item is not on current table page) */}
              {showDesk &&
                activeDeskItem &&
                !pageItems.some((i) => i.id === activeDeskItem.id) && (
                  <div className="min-w-0 w-full overflow-x-hidden">
                    <LiveDeskPanel
                      item={activeDeskItem}
                      isWatchlisted={watchlistSet.has(activeDeskItem.id)}
                      cashStackCap={cashStackCap}
                      onToggleWatchlist={toggleWatchlist}
                      onOpenFullDrawer={() => setDrawerItemId(activeDeskItem.id)}
                    />
                  </div>
                )}

              {/* Optional Market Pulse Strip (Top Picks / Top Gainers / Top Losers) */}
              {showPulse &&
                (snapshot ? (
                  <MarketOverviewCards
                    topGainers={snapshot.topGainers}
                    topLosers={snapshot.topLosers}
                    topPicks={snapshot.topPicks}
                    onSelectItem={(item) => selectDeskItem(item.id, true)}
                  />
                ) : (
                  <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--muted)]">
                    <span>
                      {loading || refreshing
                        ? 'Loading Market Pulse (Top Picks, Top Gainers, Top Losers)...'
                        : 'Market Pulse unavailable until live market snapshot loads.'}
                    </span>
                    <button
                      type="button"
                      disabled={refreshing}
                      onClick={() => loadSnapshot(true)}
                      className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1 font-bold text-[var(--accent)] hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
                      <span>{refreshing ? 'Retrying...' : 'Retry'}</span>
                    </button>
                  </section>
                ))}

              {/* Optional On-Demand AI Advisor (signed-in users only) */}
              {aiEnabled && !isSignedOutPublic && (
                <AiAdvisorPanel
                  membersFilter={filters.members}
                  ignoredIds={ignoredIdSet}
                  sharedTelemetry={enrichedTelemetry}
                  onSelectItemId={(id) => {
                    selectDeskItem(id, true);
                  }}
                />
              )}

              {/* Market Indexes Strip (FlipSmart-inspired economy baskets) */}
              <MarketIndexesStrip
                items={snapshot?.items ?? []}
                activeIndexId={activeIndex?.id ?? null}
                onSelectIndex={setActiveIndex}
              />

              {/* Sleek Screener Presets Bar + Customize Button */}
              <section className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  <span
                    className="mr-1 inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border-subtle)] bg-[var(--canvas)] px-2 py-1 font-mono text-[10px] font-semibold text-[var(--muted)] tabular-nums"
                    title="Live OSRS Wiki 1-minute & 1-hour price feed status"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--green)]" />
                    <span>
                      {snapshot
                        ? `Updated ${new Date(snapshot.updatedAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`
                        : 'Connecting…'}
                    </span>
                  </span>

                  {displayedScreenerDefs.map((def) => {
                    const active = preset === def.id;
                    const count = snapshot ? wikiListCounts[def.id] : null;
                    return (
                      <button
                        key={def.id}
                        type="button"
                        onClick={() => handlePresetChange(def.id)}
                        title={def.description}
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] border px-2.5 py-1 text-[11px] font-bold transition ${
                          active
                            ? 'border-[var(--gold)] bg-[var(--gold-bg)] text-[var(--gold)]'
                            : 'border-[var(--border-subtle)] bg-[var(--canvas)] text-[var(--muted)] hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span>{def.label}</span>
                        <span
                          className={`rounded px-1 py-0.5 font-mono text-[10px] tabular-nums ${
                            active
                              ? 'bg-[var(--canvas)] text-[var(--gold)]'
                              : 'bg-[var(--subtle)] text-[var(--dim)]'
                          }`}
                        >
                          {count !== null ? count.toLocaleString('en-US') : '—'}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => setCustomizeOpen(true)}
                  title="Choose and reorder up to 8 pinned screeners"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1 text-[11px] font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Customize</span>
                </button>
              </section>

              {/* Market Today Regime Banner */}
              <MarketTodayBanner items={snapshot?.items ?? []} ignoredIds={ignoredIdSet} />

              {/* Clean Mode Inline Controls Bar */}
              {isCleanMode && (
                <section className="flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Segmented Flips | Watchlist */}
                    <div
                      role="tablist"
                      aria-label="Market view"
                      className="inline-flex items-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs font-medium"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={preset !== 'watchlist'}
                        onClick={() => {
                          if (preset === 'watchlist') handlePresetChange('all');
                        }}
                        className={`rounded-[6px] px-3 py-1.5 transition ${
                          preset !== 'watchlist'
                            ? 'bg-[var(--subtle)] font-semibold text-[var(--text)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        Flips
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={preset === 'watchlist'}
                        onClick={() => handlePresetChange('watchlist')}
                        className={`inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1.5 transition ${
                          preset === 'watchlist'
                            ? 'bg-[var(--subtle)] font-semibold text-[var(--text)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span>Watchlist</span>
                        <span className="rounded bg-[var(--subtle)] px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--muted)]">
                          {watchlist.length}
                        </span>
                      </button>
                    </div>

                    {/* Search filter */}
                    <div className="relative w-44 sm:w-56">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Filter items..."
                        className="h-8 w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--bg)] pr-2.5 pl-8 text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent-fg)] focus:outline-none"
                      />
                    </div>

                    {/* All 24 Screeners Select */}
                    <select
                      value={preset}
                      onChange={(e) => handlePresetChange(e.target.value as ScannerPreset)}
                      aria-label="Select screener list"
                      className="h-8 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs font-medium text-[var(--text)] focus:border-[var(--accent-fg)] focus:outline-none"
                    >
                      {WIKI_LIST_DEFS.map((def) => {
                        const count = snapshot ? wikiListCounts[def.id] : null;
                        return (
                          <option key={def.id} value={def.id}>
                            {def.label}
                            {count !== null ? ` (${count.toLocaleString('en-US')})` : ''}
                          </option>
                        );
                      })}
                    </select>

                    {/* Budget Preset Select */}
                    <select
                      value={cashStackCap === null ? '' : String(cashStackCap)}
                      onChange={(e) =>
                        setCashStackCap(e.target.value ? Number(e.target.value) : null)
                      }
                      aria-label="Budget cap"
                      className="h-8 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs font-medium text-[var(--text)] focus:border-[var(--accent-fg)] focus:outline-none"
                    >
                      {CASH_STACK_OPTIONS.map((opt) => (
                        <option key={opt.label} value={opt.value === null ? '' : String(opt.value)}>
                          Budget: {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setShowFilters((v) => !v)}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-btn)] border px-2.5 font-medium transition ${
                        showFilters || activeFilterCount > 0
                          ? 'border-[var(--accent-fg)] bg-[var(--accent-bg)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent-fg)] hover:text-[var(--text)]'
                      }`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
                    </button>

                    <select
                      value={filters.sortBy}
                      onChange={(e) =>
                        setFilters((prev) => ({ ...prev, sortBy: e.target.value as SortField }))
                      }
                      aria-label="Sort items by"
                      className="h-8 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs font-medium text-[var(--text)] focus:border-[var(--accent-fg)] focus:outline-none"
                    >
                      <option value="score">Sort: Score</option>
                      <option value="netMargin">Sort: Margin</option>
                      <option value="roiPct">Sort: ROI %</option>
                      <option value="potential4hProfit">Sort: 4h Max</option>
                      <option value="volume1h">Sort: 1h Vol</option>
                      <option value="change24hPct">Sort: 24h %</option>
                    </select>

                    <button
                      type="button"
                      onClick={() => setCleanTableCompact((v) => !v)}
                      title="Toggle between clean 5-column and full 8-column table"
                      className="hidden h-8 items-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--bg)] px-2.5 font-medium text-[var(--muted)] transition hover:border-[var(--accent-fg)] hover:text-[var(--text)] lg:inline-flex"
                    >
                      {cleanTableCompact ? '5-Col' : '8-Col'}
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowDesk((v) => !v)}
                      className={`inline-flex h-8 items-center gap-1 rounded-[var(--radius-btn)] border px-2.5 font-medium transition ${
                        showDesk
                          ? 'border-[var(--green-border)] bg-[var(--green-bg)] text-[var(--green)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      <Monitor className="h-3.5 w-3.5" />
                      <span>Desk</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowPulse((v) => !v)}
                      className={`inline-flex h-8 items-center gap-1 rounded-[var(--radius-btn)] border px-2.5 font-medium transition ${
                        showPulse
                          ? 'border-[var(--accent-fg)] bg-[var(--accent-bg)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      <BarChart3 className="h-3.5 w-3.5" />
                      <span>Pulse</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => loadSnapshot(true)}
                      disabled={refreshing}
                      title="Refresh live OSRS Wiki market prices"
                      className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--bg)] px-2.5 font-medium text-[var(--text)] transition hover:border-[var(--accent-fg)] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                </section>
              )}

              {/* Results Bar & Pagination */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
                <div className="flex flex-wrap items-center gap-2 tabular-nums">
                  <span>
                    <strong className="text-[var(--text)]">
                      {filteredItems.length.toLocaleString('en-US')}
                    </strong>
                    {snapshot ? ` / ${snapshot.totalItems.toLocaleString('en-US')}` : ''} items
                  </span>
                  {activeCashOption && activeCashOption.value !== null && (
                    <span
                      title={activeCashOption.hint}
                      className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--text)]"
                    >
                      ≤ {activeCashOption.label}
                    </span>
                  )}
                  {activeIndex && (
                    <button
                      type="button"
                      onClick={() => setActiveIndex(null)}
                      title="Clear Market Index filter"
                      className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent-fg)] transition hover:opacity-85"
                    >
                      <span>Index: {activeIndex.name}</span>
                      <span>×</span>
                    </button>
                  )}
                  {ignoredIds.length > 0 && preset !== 'watchlist' && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('alerts')}
                      title="Manage ignored personal gear in Alerts"
                      className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                    >
                      {ignoredIds.length} ignored
                    </button>
                  )}
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--accent)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="text-[var(--accent)] tabular-nums">
                      {safePage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--accent)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] disabled:opacity-40"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Flip Finder Table */}
              {loading ? (
                <div className="space-y-1.5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-3">
                  {Array.from({ length: 8 }).map((_, idx) => (
                    <div key={idx} className="h-10 animate-pulse bg-[var(--subtle)]" />
                  ))}
                </div>
              ) : pageItems.length === 0 ? (
                <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-4 py-10 text-center text-xs text-[var(--muted)]">
                  {preset === 'watchlist' && watchlist.length === 0
                    ? 'Watchlist is empty.'
                    : 'No items match.'}
                </div>
              ) : (
                <>
                  {/* Desktop Table */}
                  {isCleanMode && cleanTableCompact ? (
                    <div className="hidden overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] lg:block">
                      <table className="w-full border-collapse text-left text-sm">
                        <thead className="border-b border-[var(--border)] bg-[var(--surface)] text-xs font-semibold text-[var(--muted)]">
                          <tr>
                            <th className="px-4 py-3">Item</th>
                            <th className="px-4 py-3 text-right">Offers</th>
                            <th className="px-4 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('netMargin')}
                                className={sortHeaderClass('netMargin')}
                              >
                                Expected profit{sortArrow('netMargin')}
                              </button>
                            </th>
                            <th className="px-4 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('volume1h')}
                                className={sortHeaderClass('volume1h')}
                              >
                                1h vol &amp; 4h cap{sortArrow('volume1h')}
                              </button>
                            </th>
                            <th className="px-4 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('score')}
                                className={sortHeaderClass('score')}
                              >
                                Score{sortArrow('score')}
                              </button>
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {pageItems.map((item) => {
                            const starred = watchlistSet.has(item.id);
                            const isSelected = activeDeskItem?.id === item.id;
                            const isExpanded = showDesk && isSelected;
                            const signals = computeItemSignals(item);
                            return (
                              <Fragment key={item.id}>
                                <tr
                                  onClick={() => {
                                    if (isExpanded) {
                                      setShowDesk(false);
                                    } else {
                                      selectDeskItem(item.id, true);
                                    }
                                  }}
                                  className={`cursor-pointer transition ${
                                    isExpanded
                                      ? 'bg-[var(--subtle)] shadow-[inset_3px_0_0_var(--accent-fg)]'
                                      : isSelected
                                        ? 'bg-[var(--subtle)] hover:bg-[var(--hover-row)]'
                                        : 'hover:bg-[var(--hover-row)]'
                                  }`}
                                >
                                  <td className="px-4 py-3">
                                    <div className="flex items-center gap-3">
                                      <span className="osrs-item-icon-frame flex shrink-0 items-center justify-center rounded-[var(--radius-btn)] border p-1.5">
                                        <img
                                          src={getWikiIconUrl(item.icon)}
                                          alt={item.name}
                                          loading="lazy"
                                          style={{
                                            width: 'var(--item-icon-size)',
                                            height: 'var(--item-icon-size)',
                                          }}
                                          className="osrs-item-icon object-contain"
                                          onError={(e) => {
                                            (e.currentTarget as HTMLImageElement).style.display =
                                              'none';
                                          }}
                                        />
                                      </span>
                                      <div className="min-w-0">
                                        <div className="flex items-center gap-1.5">
                                          <span className="truncate font-semibold text-[var(--text)]">
                                            {item.name}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={(e) => copyItemName(e, item)}
                                            className="rounded-[4px] p-0.5 text-[var(--dim)] hover:text-[var(--text)]"
                                            title="Copy item name"
                                          >
                                            {copiedId === item.id ? (
                                              <Check className="h-3.5 w-3.5 text-[var(--green)]" />
                                            ) : (
                                              <Copy className="h-3.5 w-3.5" />
                                            )}
                                          </button>
                                        </div>
                                        <div className="mt-0.5 flex items-center gap-2 text-xs text-[var(--muted)]">
                                          <span>
                                            Lim {item.buyLimit ? formatCompactNumber(item.buyLimit) : '—'} ·{' '}
                                            {item.members ? 'P2P' : 'F2P'}
                                          </span>
                                          {signals.badges.slice(0, 1).map((badge) => (
                                            <span
                                              key={badge.id}
                                              title={badge.reason}
                                              className="text-[11px] font-medium text-[var(--dim)]"
                                            >
                                              · {badge.label}
                                            </span>
                                          ))}
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-4 py-3 text-right tabular-nums">
                                    <div className="font-medium text-[var(--text)]">
                                      Buy {formatGp(item.buyPrice)}
                                    </div>
                                    <div className="mt-0.5 text-xs text-[var(--muted)]">
                                      Sell {formatGp(item.sellPrice)}
                                    </div>
                                  </td>
                                  <td className="px-4 py-3 text-right tabular-nums">
                                    <div
                                      className={`font-semibold ${
                                        item.netMargin > 0
                                          ? 'text-[var(--green)]'
                                          : item.netMargin < 0
                                            ? 'text-[var(--red)]'
                                            : 'text-[var(--dim)]'
                                      }`}
                                    >
                                      {formatSignedGp(item.netMargin)}
                                    </div>
                                    <div className="mt-0.5 text-xs text-[var(--muted)]">
                                      ROI {formatPercent(item.roiPct)}
                                    </div>
                                  </td>
                                  <td className="px-4 py-3 text-right tabular-nums">
                                    <div className="font-medium text-[var(--text)]">
                                      {formatCompactNumber(item.volume1h)} / hr
                                    </div>
                                    <div className="mt-0.5 text-xs text-[var(--muted)]">
                                      4h cap {formatGp(item.potential4hProfit)}
                                    </div>
                                  </td>
                                  <td className="px-4 py-3 text-right">
                                    <div className="inline-flex items-center justify-end gap-2">
                                      <span
                                        title={signals.breakdown.factors
                                          .map((f) => `${f.label}: ${f.score}/${f.max} (${f.detail})`)
                                          .join(' • ')}
                                        className={`inline-block cursor-help rounded-[var(--radius-btn)] border px-2 py-0.5 text-xs font-semibold tabular-nums ${TIER_STYLES[signals.breakdown.tier]}`}
                                      >
                                        {signals.breakdown.total}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleWatchlist(item.id);
                                        }}
                                        aria-label={starred ? 'Remove from watchlist' : 'Star item'}
                                        className="rounded-[4px] p-1 text-[var(--dim)] transition hover:text-[var(--text)]"
                                      >
                                        <Star
                                          className={`h-4 w-4 ${
                                            starred
                                              ? 'fill-[var(--accent-fg)] text-[var(--accent-fg)]'
                                              : ''
                                          }`}
                                        />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setDrawerItemId(item.id);
                                        }}
                                        title="Open full chart"
                                        className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--bg)] p-1.5 text-[var(--muted)] transition hover:border-[var(--accent-fg)] hover:text-[var(--text)]"
                                      >
                                        <Maximize2 className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                                {isExpanded && (
                                  <tr className="bg-[var(--bg)]">
                                    <td colSpan={5} className="p-3">
                                      <LiveDeskPanel
                                        item={item}
                                        isWatchlisted={starred}
                                        cashStackCap={cashStackCap}
                                        onToggleWatchlist={toggleWatchlist}
                                        onOpenFullDrawer={() => setDrawerItemId(item.id)}
                                      />
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                  <div className="hidden overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] lg:block">
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead className="border-b border-[var(--border)] bg-[var(--subtle)] text-[10px] font-bold tracking-wider text-[var(--muted)] uppercase">
                          <tr>
                            <th className="w-8 px-2.5 py-2.5" />
                            <th className="px-2.5 py-2.5">Item</th>
                            <th className="px-2.5 py-2.5 text-right">Buy</th>
                            <th className="px-2.5 py-2.5 text-right">Sell</th>
                            <th className="px-2.5 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('netMargin')}
                                className={sortHeaderClass('netMargin')}
                              >
                                Margin{sortArrow('netMargin')}
                              </button>
                            </th>
                            <th className="px-2.5 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('roiPct')}
                                className={sortHeaderClass('roiPct')}
                              >
                                ROI{sortArrow('roiPct')}
                              </button>
                            </th>
                            <th className="hidden px-2.5 py-2.5 text-right xl:table-cell">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('potential4hProfit')}
                                className={sortHeaderClass('potential4hProfit')}
                              >
                                4h Max{sortArrow('potential4hProfit')}
                              </button>
                            </th>
                            <th className="px-2.5 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('volume1h')}
                                className={sortHeaderClass('volume1h')}
                              >
                                1h Vol{sortArrow('volume1h')}
                              </button>
                            </th>
                            <th className="hidden px-2.5 py-2.5 text-right xl:table-cell">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('change24hPct')}
                                className={sortHeaderClass('change24hPct')}
                              >
                                24h %{sortArrow('change24hPct')}
                              </button>
                            </th>
                            <th className="px-2.5 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => handleSortColumn('score')}
                                className={sortHeaderClass('score')}
                              >
                                Score{sortArrow('score')}
                              </button>
                            </th>
                            <th className="w-8 px-2 py-2.5" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {pageItems.map((item) => {
                            const starred = watchlistSet.has(item.id);
                            const isSelected = activeDeskItem?.id === item.id;
                            const isExpanded = showDesk && isSelected;
                            const signals = computeItemSignals(item);
                            return (
                              <Fragment key={item.id}>
                                <tr
                                  onClick={() => {
                                    if (isExpanded) {
                                      setShowDesk(false);
                                    } else {
                                      selectDeskItem(item.id, true);
                                    }
                                  }}
                                  className={`cursor-pointer transition ${
                                    isExpanded
                                      ? 'bg-[var(--accent-bg)] shadow-[inset_3px_0_0_var(--accent)]'
                                      : isSelected
                                        ? 'bg-[var(--subtle)] shadow-[inset_2px_0_0_var(--accent)] hover:bg-[var(--hover-row)]'
                                        : 'odd:bg-[var(--surface)] even:bg-[var(--subtle)] hover:bg-[var(--hover-row)] hover:shadow-[inset_2px_0_0_var(--accent)]'
                                  }`}
                                >
                                <td
                                  className="px-2.5 py-2"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleWatchlist(item.id);
                                  }}
                                >
                                  <button
                                    type="button"
                                    className="text-[var(--dim)] hover:text-[var(--text)]"
                                    aria-label={starred ? 'Remove from watchlist' : 'Star item'}
                                  >
                                    <Star
                                      className={`h-3.5 w-3.5 ${
                                        starred ? 'fill-[var(--accent)] text-[var(--accent)]' : ''
                                      }`}
                                    />
                                  </button>
                                </td>
                                <td className="px-2.5 py-2">
                                  <div className="flex items-center gap-2">
                                    <span className="osrs-item-icon-frame flex shrink-0 items-center justify-center rounded-[var(--radius-btn)] border p-1">
                                      <img
                                        src={getWikiIconUrl(item.icon)}
                                        alt={item.name}
                                        loading="lazy"
                                        style={{
                                          width: 'var(--item-icon-size)',
                                          height: 'var(--item-icon-size)',
                                        }}
                                        className="osrs-item-icon object-contain"
                                        onError={(e) => {
                                          (e.currentTarget as HTMLImageElement).style.display =
                                            'none';
                                        }}
                                      />
                                    </span>
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="truncate font-bold text-[var(--text)]">
                                          {item.name}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={(e) => copyItemName(e, item)}
                                          className="rounded-[var(--radius-btn)] p-0.5 text-[var(--dim)] hover:text-[var(--text)]"
                                          title="Copy item name"
                                        >
                                          {copiedId === item.id ? (
                                            <Check className="h-3 w-3 text-[var(--green)]" />
                                          ) : (
                                            <Copy className="h-3 w-3" />
                                          )}
                                        </button>
                                      </div>
                                      <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-[var(--muted)]">
                                        <span>
                                          Lim {item.buyLimit ? formatCompactNumber(item.buyLimit) : '—'}{' '}
                                          · {item.members ? 'P2P' : 'F2P'}
                                        </span>
                                        {signals.badges.map((badge) => (
                                          <span
                                            key={badge.id}
                                            title={badge.reason}
                                            className={`rounded-[4px] border px-1 py-px font-mono text-[9px] font-bold leading-tight ${SIGNAL_BADGE_CLASSES[badge.tone]}`}
                                          >
                                            {badge.label}
                                          </span>
                                        ))}
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-2.5 py-2 text-right font-bold text-[var(--buy)] tabular-nums">
                                  {formatGp(item.buyPrice)}
                                </td>
                                <td className="px-2.5 py-2 text-right font-bold text-[var(--sell)] tabular-nums">
                                  {formatGp(item.sellPrice)}
                                </td>
                                <td
                                  className={`px-2.5 py-2 text-right font-bold tabular-nums ${
                                    item.netMargin > 0
                                      ? 'text-[var(--green)]'
                                      : item.netMargin < 0
                                        ? 'text-[var(--red)]'
                                        : 'text-[var(--dim)]'
                                  }`}
                                >
                                  {formatSignedGp(item.netMargin)}
                                </td>
                                <td
                                  className={`px-2.5 py-2 text-right tabular-nums ${
                                    item.roiPct > 0
                                      ? 'text-[var(--green)]'
                                      : item.roiPct < 0
                                        ? 'text-[var(--red)]'
                                        : 'text-[var(--dim)]'
                                  }`}
                                >
                                  {formatPercent(item.roiPct)}
                                </td>
                                <td className="hidden px-2.5 py-2 text-right text-[var(--accent)] tabular-nums xl:table-cell">
                                  {formatGp(item.potential4hProfit)}
                                </td>
                                <td className="px-2.5 py-2 text-right text-[var(--muted)] tabular-nums">
                                  {formatCompactNumber(item.volume1h)}
                                </td>
                                <td
                                  className={`hidden px-2.5 py-2 text-right tabular-nums xl:table-cell ${
                                    (item.change24hPct ?? 0) > 0
                                      ? 'text-[var(--green)]'
                                      : (item.change24hPct ?? 0) < 0
                                        ? 'text-[var(--red)]'
                                        : 'text-[var(--dim)]'
                                  }`}
                                >
                                  {formatPercent(item.change24hPct)}
                                </td>
                                <td className="px-2.5 py-2 text-right">
                                  <span
                                    title={signals.breakdown.factors
                                      .map((f) => `${f.label}: ${f.score}/${f.max} (${f.detail})`)
                                      .join(' • ')}
                                    className={`inline-block cursor-help rounded-[var(--radius-btn)] border px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${TIER_STYLES[signals.breakdown.tier]}`}
                                  >
                                    {signals.breakdown.total}
                                  </span>
                                </td>
                                <td
                                  className="px-2 py-2 text-right"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDrawerItemId(item.id);
                                  }}
                                >
                                  <button
                                    type="button"
                                    className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1 text-[var(--muted)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)] hover:text-[var(--text)]"
                                    title="Open chart"
                                  >
                                    <Maximize2 className="h-3 w-3" />
                                  </button>
                                </td>
                                </tr>
                                {isExpanded && (
                                  <tr className="bg-[var(--canvas)]">
                                    <td colSpan={11} className="p-2.5">
                                      <LiveDeskPanel
                                        item={item}
                                        isWatchlisted={starred}
                                        cashStackCap={cashStackCap}
                                        onToggleWatchlist={toggleWatchlist}
                                        onOpenFullDrawer={() => setDrawerItemId(item.id)}
                                      />
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  )}

                  {/* Mobile Cards */}
                  <div className="space-y-2 lg:hidden">
                    {pageItems.map((item) => {
                      const starred = watchlistSet.has(item.id);
                      const isSelected = activeDeskItem?.id === item.id;
                      const isExpanded = showDesk && isSelected;
                      const signals = computeItemSignals(item);
                      return (
                        <div key={item.id} className="space-y-2">
                          <div
                            onClick={() => {
                              if (isExpanded) {
                                setShowDesk(false);
                              } else {
                                selectDeskItem(item.id, true);
                              }
                            }}
                            className={`cursor-pointer rounded-[var(--radius-card)] border p-3 transition active:bg-[var(--subtle)] ${
                              isExpanded
                                ? 'border-[var(--accent)] bg-[var(--subtle)]'
                                : 'border-[var(--border)] bg-[var(--surface)]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="osrs-item-icon-frame flex shrink-0 items-center justify-center rounded-[var(--radius-btn)] border p-1">
                                  <img
                                    src={getWikiIconUrl(item.icon)}
                                    alt={item.name}
                                    loading="lazy"
                                    style={{
                                      width: 'var(--item-icon-size)',
                                      height: 'var(--item-icon-size)',
                                    }}
                                    className="osrs-item-icon object-contain"
                                    onError={(e) => {
                                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                                    }}
                                  />
                                </span>
                                <div className="min-w-0">
                                  <div className="truncate text-xs font-bold text-[var(--text)]">
                                    {item.name}
                                  </div>
                                  <div className="text-[10px] text-[var(--muted)]">
                                    Vol {formatCompactNumber(item.volume1h)} · Lim{' '}
                                    {item.buyLimit ? formatCompactNumber(item.buyLimit) : '—'}
                                  </div>
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <span
                                  className={`rounded-[var(--radius-btn)] border px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${TIER_STYLES[signals.breakdown.tier]}`}
                                >
                                  {signals.breakdown.total}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleWatchlist(item.id);
                                  }}
                                  aria-label={starred ? 'Remove from watchlist' : 'Star item'}
                                  className="p-1 text-[var(--dim)]"
                                >
                                  <Star
                                    className={`h-3.5 w-3.5 ${
                                      starred ? 'fill-[var(--accent)] text-[var(--accent)]' : ''
                                    }`}
                                  />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDrawerItemId(item.id);
                                  }}
                                  aria-label="Open full chart drawer"
                                  title="Open full chart drawer"
                                  className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1 text-[var(--muted)]"
                                >
                                  <Maximize2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>

                            {signals.badges.length > 0 && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                {signals.badges.map((badge) => (
                                  <span
                                    key={badge.id}
                                    title={badge.reason}
                                    className={`rounded-[4px] border px-1 py-px font-mono text-[9px] font-bold leading-tight ${SIGNAL_BADGE_CLASSES[badge.tone]}`}
                                  >
                                    {badge.label}
                                  </span>
                                ))}
                              </div>
                            )}

                            <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-[var(--border-subtle)] pt-2 text-[11px]">
                              <div>
                                <div className="text-[9px] text-[var(--muted)]">BUY / SELL</div>
                                <div className="tabular-nums">
                                  <span className="text-[var(--green)]">
                                    {formatGp(item.buyPrice)}
                                  </span>{' '}
                                  /{' '}
                                  <span className="text-[var(--text)]">
                                    {formatGp(item.sellPrice)}
                                  </span>
                                </div>
                              </div>
                              <div>
                                <div className="text-[9px] text-[var(--muted)]">MARGIN</div>
                                <div
                                  className={`font-bold tabular-nums ${
                                    item.netMargin >= 0
                                      ? 'text-[var(--green)]'
                                      : 'text-[var(--red)]'
                                  }`}
                                >
                                  {formatSignedGp(item.netMargin)}
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="text-[9px] text-[var(--muted)]">ROI</div>
                                <div className="font-bold text-[var(--accent)] tabular-nums">
                                  {formatPercent(item.roiPct)}
                                </div>
                              </div>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="min-w-0 w-full overflow-x-hidden">
                              <LiveDeskPanel
                                item={item}
                                isWatchlisted={starred}
                                cashStackCap={cashStackCap}
                                onToggleWatchlist={toggleWatchlist}
                                onOpenFullDrawer={() => setDrawerItemId(item.id)}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}
        </main>
      </div>

      <ItemDetailDrawer
        item={drawerItem}
        isWatchlisted={drawerItem ? watchlistSet.has(drawerItem.id) : false}
        onToggleWatchlist={toggleWatchlist}
        onClose={() => setDrawerItemId(null)}
      />

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        items={snapshot?.items ?? []}
        accounts={accountSummaries.map((acc) => acc.accountName)}
        onSelectItem={(item) => {
          setActiveTab('market');
          selectDeskItem(item.id, true);
        }}
        onNavigateTab={(tab) => setActiveTab(tab)}
        onSelectAccount={(account) => setAccountFilter(account)}
      />

      <CustomizeScreenersModal
        open={customizeOpen}
        pinnedIds={pinnedScreeners}
        onClose={() => setCustomizeOpen(false)}
        onSave={handleSavePinnedScreeners}
      />
    </div>
  );
}
