'use client';

import { useMemo, useState } from 'react';
import {
  Bell,
  BellRing,
  CheckCircle2,
  EyeOff,
  Plus,
  Search,
  Send,
  ShieldBan,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { FormattedNumberInput } from '@/components/FormattedNumberInput';
import { formatGp, getWikiIconUrl } from '@/lib/ge-math';
import {
  sendDiscordAlert,
  type PriceAlert,
  type PriceAlertDirection,
} from '@/lib/price-alerts';
import type { MarketItem } from '@/lib/types';

export interface PriceAlertsPanelProps {
  items: MarketItem[];
  alerts: PriceAlert[];
  webhookUrl: string;
  ignoredIds: number[];
  onAlertsChange: (next: PriceAlert[]) => void;
  onWebhookChange: (nextUrl: string) => void;
  onIgnoredIdsChange: (next: number[]) => void;
  onSelectItemId: (id: number) => void;
}

export function PriceAlertsPanel({
  items,
  alerts,
  webhookUrl,
  ignoredIds,
  onAlertsChange,
  onWebhookChange,
  onIgnoredIdsChange,
  onSelectItemId,
}: PriceAlertsPanelProps) {
  // New alert form state
  const [itemQuery, setItemQuery] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [direction, setDirection] = useState<PriceAlertDirection>('BELOW');
  const [targetPriceStr, setTargetPriceStr] = useState('');

  // Personal gear / ignore list search
  const [ignoreQuery, setIgnoreQuery] = useState('');

  // Feedback banner for test fire / webhook save
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [testingFire, setTestingFire] = useState(false);

  const itemsById = useMemo(() => {
    const map = new Map<number, MarketItem>();
    for (const item of items) {
      map.set(item.id, item);
    }
    return map;
  }, [items]);

  const alertItemMatches = useMemo(() => {
    const q = itemQuery.trim().toLowerCase();
    if (!q) return [];
    return items.filter((item) => item.name.toLowerCase().includes(q)).slice(0, 8);
  }, [items, itemQuery]);

  const selectedItem = selectedItemId !== null ? itemsById.get(selectedItemId) ?? null : null;

  const ignoreItemMatches = useMemo(() => {
    const q = ignoreQuery.trim().toLowerCase();
    if (!q) return [];
    const ignoredSet = new Set(ignoredIds);
    return items
      .filter((item) => !ignoredSet.has(item.id) && item.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [items, ignoreQuery, ignoredIds]);

  const ignoredItems = useMemo(
    () =>
      ignoredIds.map((id) => ({
        id,
        item: itemsById.get(id) ?? null,
      })),
    [ignoredIds, itemsById]
  );

  const handleAddAlert = () => {
    const targetItem =
      selectedItem ??
      (itemQuery.trim()
        ? items.find((i) => i.name.toLowerCase() === itemQuery.trim().toLowerCase()) ??
          alertItemMatches[0] ??
          null
        : null);

    const parsedTarget = Number(targetPriceStr);
    if (!targetItem || !Number.isFinite(parsedTarget) || parsedTarget <= 0) {
      setStatusMessage('Pick an item and enter a valid target price (e.g. 1.5m).');
      return;
    }

    const nextAlert: PriceAlert = {
      id: `${targetItem.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      itemId: targetItem.id,
      itemName: targetItem.name,
      direction,
      targetPrice: Math.round(parsedTarget),
      createdAt: new Date().toISOString(),
      triggeredAt: null,
    };

    const updated = [nextAlert, ...alerts];
    onAlertsChange(updated);
    setItemQuery('');
    setSelectedItemId(null);
    setTargetPriceStr('');
    setStatusMessage(
      `Alert added: ${targetItem.name} ${direction} ${formatGp(nextAlert.targetPrice)}.`
    );
  };

  const handleDeleteAlert = (id: string) => {
    onAlertsChange(alerts.filter((a) => a.id !== id));
  };

  const handleResetAlert = (id: string) => {
    onAlertsChange(alerts.map((a) => (a.id === id ? { ...a, triggeredAt: null } : a)));
  };

  const handleClearTriggered = () => {
    onAlertsChange(alerts.filter((a) => a.triggeredAt === null));
  };

  const handleClearAllAlerts = () => {
    onAlertsChange([]);
  };

  const handleWebhookChange = (nextUrl: string) => {
    onWebhookChange(nextUrl);
  };

  const handleTestFire = async () => {
    setTestingFire(true);
    setStatusMessage(null);
    const testMessage =
      'GE Terminal Test Alert: Browser notifications & Discord webhook pipeline is active.';

    let browserResult = 'Browser notifications unavailable';
    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        let permission = window.Notification.permission;
        if (permission === 'default') {
          permission = await window.Notification.requestPermission();
        }
        if (permission === 'granted') {
          new window.Notification('GE Terminal — Test Alert', { body: testMessage });
          browserResult = 'Browser notification fired';
        } else {
          browserResult = 'Browser notifications blocked';
        }
      } catch {
        browserResult = 'Browser notification failed';
      }
    }

    let discordResult = 'No Discord webhook configured';
    if (webhookUrl.trim()) {
      const ok = await sendDiscordAlert(webhookUrl, testMessage);
      discordResult = ok ? 'Discord webhook delivered' : 'Discord webhook failed';
    }

    setStatusMessage(`${browserResult} · ${discordResult}`);
    setTestingFire(false);
  };

  const handleAddIgnoredItem = (itemId: number) => {
    if (ignoredIds.includes(itemId)) return;
    onIgnoredIdsChange([itemId, ...ignoredIds]);
    setIgnoreQuery('');
  };

  const handleRemoveIgnoredItem = (itemId: number) => {
    onIgnoredIdsChange(ignoredIds.filter((id) => id !== itemId));
  };

  const activeCount = alerts.filter((a) => a.triggeredAt === null).length;
  const triggeredCount = alerts.length - activeCount;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] text-[var(--accent)]">
            <BellRing className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[var(--text)]">
              Price Alerts &amp; Personal Gear Ignore List
            </h2>
            <p className="text-xs text-[var(--muted)]">
              Get browser &amp; Discord pings on target GP thresholds, and exclude personal gear
              from your flipping workflow.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 font-mono text-[var(--text)]">
            {activeCount} active
          </span>
          <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 font-mono text-[var(--gold)]">
            {triggeredCount} triggered
          </span>
          <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 font-mono text-[var(--muted)]">
            {ignoredIds.length} ignored
          </span>
        </div>
      </div>

      {statusMessage && (
        <div className="flex items-center justify-between gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3 py-2 text-xs text-[var(--text)]">
          <span>{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-[var(--muted)] hover:text-[var(--text)]"
            aria-label="Dismiss status message"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Create Alert + Discord Webhook Grid */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Add Price Alert */}
        <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="mb-3 flex items-center gap-2">
            <Bell className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-sm font-semibold text-[var(--text)]">New Price Alert</h3>
          </div>

          <div className="space-y-3">
            <div className="relative">
              <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">
                Item
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  type="text"
                  value={itemQuery}
                  onChange={(e) => {
                    setItemQuery(e.target.value);
                    setSelectedItemId(null);
                  }}
                  placeholder="Search item (e.g. Abyssal whip, Twisted bow)..."
                  className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] py-2 pr-3 pl-8 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              {alertItemMatches.length > 0 && selectedItemId === null && (
                <div className="mt-1 max-h-48 overflow-y-auto rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] shadow-lg">
                  {alertItemMatches.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedItemId(item.id);
                        setItemQuery(item.name);
                        setTargetPriceStr(
                          String(direction === 'BELOW' ? item.buyPrice : item.sellPrice)
                        );
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-[var(--subtle)]"
                    >
                      <span className="flex items-center gap-2 truncate text-[var(--text)]">
                        <img
                          src={getWikiIconUrl(item.icon)}
                          alt={item.name}
                          className="h-4 w-4 shrink-0 object-contain"
                        />
                        <span className="truncate">{item.name}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--muted)]">
                        Buy {formatGp(item.buyPrice)} · Sell {formatGp(item.sellPrice)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">
                  Trigger When
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDirection('BELOW')}
                    className={`flex items-center justify-center gap-1 rounded-[var(--radius-btn)] border px-2 py-2 text-xs font-medium transition ${
                      direction === 'BELOW'
                        ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                        : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    <TrendingDown className="h-3.5 w-3.5" />
                    BELOW
                  </button>
                  <button
                    type="button"
                    onClick={() => setDirection('ABOVE')}
                    className={`flex items-center justify-center gap-1 rounded-[var(--radius-btn)] border px-2 py-2 text-xs font-medium transition ${
                      direction === 'ABOVE'
                        ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent-fg)]'
                        : 'border-[var(--border)] bg-[var(--canvas)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    <TrendingUp className="h-3.5 w-3.5" />
                    ABOVE
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">
                  Target Price (100k / 50m / 1.5b)
                </label>
                <FormattedNumberInput
                  value={targetPriceStr}
                  onValueChange={setTargetPriceStr}
                  placeholder="e.g. 1.5m"
                  className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={handleAddAlert}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-btn)] bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--accent-text)] transition hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Price Alert
            </button>
          </div>
        </section>

        {/* Discord Webhook & Test Fire */}
        <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="mb-3 flex items-center gap-2">
            <Send className="h-4 w-4 text-[var(--gold)]" />
            <h3 className="text-sm font-semibold text-[var(--text)]">
              Discord Webhook &amp; Notification Test
            </h3>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">
                Optional Discord Webhook URL
              </label>
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => handleWebhookChange(e.target.value)}
                placeholder="https://discord.com/api/webhooks/..."
                className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-[var(--muted)]">
                Stored locally in your browser. Fired automatically whenever an alert triggers.
              </p>
            </div>

            <button
              type="button"
              onClick={() => void handleTestFire()}
              disabled={testingFire}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-3 py-2 text-xs font-semibold text-[var(--text)] transition hover:border-[var(--accent)] disabled:opacity-50"
            >
              <BellRing className="h-3.5 w-3.5 text-[var(--gold)]" />
              {testingFire ? 'Testing...' : 'Test Fire'}
            </button>
          </div>
        </section>
      </div>

      {/* Active & Triggered Alerts List */}
      <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[var(--text)]">
            Configured Alerts ({alerts.length})
          </h3>
          {alerts.length > 0 && (
            <div className="flex items-center gap-2">
              {triggeredCount > 0 && (
                <button
                  type="button"
                  onClick={handleClearTriggered}
                  className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
                >
                  Clear Triggered
                </button>
              )}
              <button
                type="button"
                onClick={handleClearAllAlerts}
                className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
              >
                Clear All
              </button>
            </div>
          )}
        </div>

        {alerts.length === 0 ? (
          <p className="rounded-[var(--radius-btn)] border border-dashed border-[var(--border)] p-6 text-center text-xs text-[var(--muted)]">
            No price alerts configured yet. Add an ABOVE or BELOW threshold above.
          </p>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {alerts.map((alert) => {
              const live = itemsById.get(alert.itemId);
              const isTriggered = alert.triggeredAt !== null;
              return (
                <div
                  key={alert.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    {live && (
                      <img
                        src={getWikiIconUrl(live.icon)}
                        alt={alert.itemName}
                        className="h-5 w-5 shrink-0 object-contain"
                      />
                    )}
                    <div>
                      <button
                        type="button"
                        onClick={() => onSelectItemId(alert.itemId)}
                        className="font-medium text-[var(--text)] hover:text-[var(--accent)] hover:underline"
                      >
                        {alert.itemName}
                      </button>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-[var(--muted)]">
                        <span
                          className={
                            alert.direction === 'BELOW'
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                          }
                        >
                          {alert.direction} {formatGp(alert.targetPrice)}
                        </span>
                        {live && (
                          <span>
                            · Live {alert.direction === 'BELOW' ? 'Buy' : 'Sell'}:{' '}
                            {formatGp(
                              alert.direction === 'BELOW' ? live.buyPrice : live.sellPrice
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {isTriggered ? (
                      <>
                        <span className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" />
                          Triggered
                        </span>
                        <button
                          type="button"
                          onClick={() => handleResetAlert(alert.id)}
                          className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
                        >
                          Re-arm
                        </button>
                      </>
                    ) : (
                      <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
                        Watching
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteAlert(alert.id)}
                      className="rounded-[var(--radius-btn)] p-1 text-[var(--muted)] hover:bg-[var(--subtle)] hover:text-rose-400"
                      aria-label={`Delete alert for ${alert.itemName}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Personal Gear / Ignored Items */}
      <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="mb-3 flex items-center gap-2">
          <ShieldBan className="h-4 w-4 text-[var(--muted)]" />
          <div>
            <h3 className="text-sm font-semibold text-[var(--text)]">
              Personal Gear / Ignored Items
            </h3>
            <p className="text-[11px] text-[var(--muted)]">
              Add raid gear or permanent upgrades you never want flagged as flip candidates.
            </p>
          </div>
        </div>

        <div className="relative mb-3">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
          <input
            type="text"
            value={ignoreQuery}
            onChange={(e) => setIgnoreQuery(e.target.value)}
            placeholder="Search personal gear to ignore (e.g. Tumeken's shadow, Torva)..."
            className="w-full rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] py-2 pr-3 pl-8 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          {ignoreItemMatches.length > 0 && (
            <div className="mt-1 max-h-48 overflow-y-auto rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] shadow-lg">
              {ignoreItemMatches.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleAddIgnoredItem(item.id)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-[var(--subtle)]"
                >
                  <span className="flex items-center gap-2 truncate text-[var(--text)]">
                    <img
                      src={getWikiIconUrl(item.icon)}
                      alt={item.name}
                      className="h-4 w-4 shrink-0 object-contain"
                    />
                    <span className="truncate">{item.name}</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--muted)]">
                    <EyeOff className="h-3 w-3" />
                    Ignore
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {ignoredItems.length === 0 ? (
          <p className="rounded-[var(--radius-btn)] border border-dashed border-[var(--border)] p-4 text-center text-xs text-[var(--muted)]">
            No ignored items. Search above to add personal gear.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {ignoredItems.map(({ id, item }) => (
              <div
                key={id}
                className="inline-flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] px-2.5 py-1 text-xs"
              >
                {item && (
                  <img
                    src={getWikiIconUrl(item.icon)}
                    alt={item.name}
                    className="h-4 w-4 shrink-0 object-contain"
                  />
                )}
                <button
                  type="button"
                  onClick={() => onSelectItemId(id)}
                  className="text-[var(--text)] hover:text-[var(--accent)] hover:underline"
                >
                  {item ? item.name : `Item #${id}`}
                </button>
                <button
                  type="button"
                  onClick={() => handleRemoveIgnoredItem(id)}
                  className="text-[var(--muted)] hover:text-rose-400"
                  aria-label={`Remove ${item ? item.name : `item ${id}`} from ignore list`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
