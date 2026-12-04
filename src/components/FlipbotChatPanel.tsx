'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, Bot, Lock, Send, Settings, Sparkles, Trash2 } from 'lucide-react';
import { ChatMessageRow, type FlipbotChatMessage as ChatMessage, type ReferencedChatItem } from '@/components/FlipbotChatMessage';
import { formatGp } from '@/lib/ge-math';
import type { MembersFilter } from '@/lib/types';

export type { ReferencedChatItem } from '@/components/FlipbotChatMessage';

export interface FlipbotChatPanelProps {
  cashStackCap: number | null;
  membersFilter: MembersFilter;
  accountName?: string;
  onSelectItemId: (id: number) => void;
  onOpenSettings: () => void;
  authenticated: boolean;
}

const STARTER_PROMPTS: readonly string[] = [
  'Best 4h flips right now?',
  'Starter flips under 500k?',
  'Check dumps & oversold dips',
  'Review my recent r umbl flips',
];


export function FlipbotChatPanel({
  cashStackCap,
  membersFilter,
  accountName,
  onSelectItemId,
  onOpenSettings,
  authenticated,
}: FlipbotChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [marketRegime, setMarketRegime] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, sending]);

  const sendMessage = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || sending || !authenticated) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content: trimmed,
      createdAt: Date.now(),
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setError(null);
    setSending(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const payloadMessages = nextHistory.slice(-16).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          messages: payloadMessages,
          cashStack: cashStackCap,
          members: membersFilter,
          accountName: accountName && accountName !== 'all' ? accountName : undefined,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        model?: string;
        referencedItems?: ReferencedChatItem[];
        marketRegime?: string;
        error?: string;
        message?: string;
      };

      if (!res.ok || !data.reply) {
        throw new Error(
          data.message || data.error || `Flipbot chat failed (HTTP ${res.status})`
        );
      }

      if (data.marketRegime) {
        setMarketRegime(data.marketRegime);
      }

      const botMsg: ChatMessage = {
        id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role: 'assistant',
        content: data.reply,
        model: data.model,
        referencedItems: Array.isArray(data.referencedItems) ? data.referencedItems : [],
        createdAt: Date.now(),
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to reach Flipbot Chat');
    } finally {
      if (abortRef.current === controller) {
        setSending(false);
      }
    }
  };

  const handleClear = () => {
    abortRef.current?.abort();
    setSending(false);
    setMessages([]);
    setError(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage(input);
    }
  };

  if (!authenticated) {
    return (
      <section className="glass-card mx-auto max-w-2xl rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6 text-center shadow-lg">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[var(--radius-card)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
          <Lock className="h-5 w-5" />
        </div>
        <h2 className="mt-3 text-base font-bold text-[var(--text)]">Flipbot Chat is Locked</h2>
        <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[var(--muted)]">
          Sign in with your passcode to use Flipbot Chat &amp; your Gemini API key, ask live
          post-tax OSRS GE questions, and review your personal flip ledger.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <a
            href="/login?next=/"
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90"
          >
            <Lock className="h-3.5 w-3.5" />
            <span>Sign In with Passcode</span>
          </a>
          <a
            href="/bot"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-2 text-xs font-semibold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
          >
            <span>Open Public /bot Feed</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </div>
      </section>
    );
  }

  return (
    <section className="flex h-[calc(100vh-11rem)] min-h-[480px] flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--subtle)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
            <Bot className="h-4 w-4" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-mono text-xs font-bold tracking-wider text-[var(--text)] uppercase">
                Flipbot Chat
              </h2>
              {marketRegime && (
                <span className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]">
                  Market: {marketRegime}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted)]">
              <span>Live OSRS Wiki prices · 2% GE tax aware</span>
              <span>·</span>
              <span>Cash: {cashStackCap ? `≤ ${formatGp(cashStackCap)}` : 'Any'}</span>
              <span>·</span>
              <span>{membersFilter === 'f2p' ? 'F2P' : membersFilter === 'members' ? 'P2P' : 'All items'}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1 text-[11px] font-semibold text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
            title="Customize your Flipbot Gem persona instructions in Settings"
          >
            <Settings className="h-3 w-3" />
            <span>Edit Gem Persona</span>
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-1 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1 text-[11px] font-semibold text-[var(--muted)] transition hover:border-[var(--red)] hover:text-[var(--red)]"
              title="Clear conversation"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Messages Viewport */}
      <div className="flex-1 space-y-3 overflow-y-auto bg-[var(--canvas)] p-4">
        {messages.length === 0 ? (
          <div className="mx-auto flex max-w-xl flex-col items-center justify-center py-8 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
              <Sparkles className="h-5 w-5" />
            </span>
            <h3 className="mt-3 text-sm font-bold text-[var(--text)]">
              Ask Flipbot anything about live OSRS GE flips
            </h3>
            <p className="mt-1 max-w-md text-xs text-[var(--muted)]">
              Grounded in real-time Wiki prices, exact 2% GE tax math (5M cap &amp; 47 exempt IDs),
              your active cash cap, and your personal flip ledger.
            </p>

            <div className="mt-5 grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendMessage(prompt)}
                  className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left text-xs font-semibold text-[var(--text)] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)]"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <ChatMessageRow key={msg.id} message={msg} onSelectItemId={onSelectItemId} />
          ))
        )}

        {sending && (
          <div className="flex items-start gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
              <Bot className="h-3.5 w-3.5 animate-pulse" />
            </span>
            <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--muted)]">
              Analyzing live GE prices &amp; spreads…
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-[var(--radius-btn)] border border-[var(--red-border)] bg-[var(--red-bg)] px-3 py-2 text-xs text-[var(--red)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex-1">{error}</span>
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage(input);
        }}
        className="border-t border-[var(--border)] bg-[var(--subtle)] p-3"
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={sending}
            placeholder="Ask Flipbot about any item, margin, dump, or your flip history… (Enter to send, Shift+Enter for newline)"
            className="max-h-36 min-h-[44px] flex-1 resize-y rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex h-[44px] shrink-0 items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-text)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            <span>Send</span>
          </button>
        </div>
      </form>
    </section>
  );
}
