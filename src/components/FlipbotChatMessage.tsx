'use client';

import { Fragment } from 'react';
import { ArrowUpRight, Bot, User } from 'lucide-react';
import { OsrsItemIcon } from '@/components/OsrsItemIcon';
import { formatPercent, formatSignedGp } from '@/lib/ge-math';

export interface ReferencedChatItem {
  id: number;
  name: string;
  icon?: string;
  buyPrice: number;
  sellPrice: number;
  netMargin: number;
  roiPct: number;
  score: number;
}

export interface FlipbotChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  referencedItems?: ReferencedChatItem[];
  createdAt: number;
}

export function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-bold text-[var(--text)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded border border-[var(--border-subtle)] bg-[var(--canvas)] px-1 py-0.5 font-mono text-[11px] text-[var(--accent)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

/**
 * Renders a best-effort markdown subset (bold, code, bullets, ordered lists,
 * headings, paragraphs) safely as React nodes — no dangerouslySetInnerHTML.
 */
export function renderFormattedContent(content: string): React.ReactNode {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];
  let listOrdered = false;

  const flushList = (keyPrefix: string) => {
    if (listItems.length === 0) return;
    const items = listItems;
    listItems = [];
    if (listOrdered) {
      blocks.push(
        <ol key={`${keyPrefix}-ol`} className="my-1.5 list-decimal space-y-1 pl-5">
          {items.map((item, i) => (
            <li key={i} className="leading-relaxed">
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ol>
      );
    } else {
      blocks.push(
        <ul key={`${keyPrefix}-ul`} className="my-1.5 list-disc space-y-1 pl-5">
          {items.map((item, i) => (
            <li key={i} className="leading-relaxed">
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ul>
      );
    }
  };

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList(`b-${idx}`);
      return;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      if (listItems.length > 0 && listOrdered) flushList(`b-${idx}`);
      listOrdered = false;
      listItems.push(bulletMatch[1]);
      return;
    }

    const numMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (numMatch) {
      if (listItems.length > 0 && !listOrdered) flushList(`b-${idx}`);
      listOrdered = true;
      listItems.push(numMatch[1]);
      return;
    }

    flushList(`b-${idx}`);

    const headingMatch = trimmed.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      blocks.push(
        <div
          key={`h-${idx}`}
          className="mt-2 mb-1 font-mono text-xs font-bold tracking-wide text-[var(--accent)]"
        >
          {renderInlineMarkdown(headingMatch[1])}
        </div>
      );
      return;
    }

    blocks.push(
      <p key={`p-${idx}`} className="my-1 leading-relaxed">
        {renderInlineMarkdown(trimmed)}
      </p>
    );
  });

  flushList('end');
  return blocks;
}

export function ChatMessageRow({
  message,
  onSelectItemId,
}: {
  message: FlipbotChatMessage;
  onSelectItemId: (id: number) => void;
}) {
  const isUser = message.role === 'user';
  return (
    <div className={`flex gap-2.5 ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && (
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]">
          <Bot className="h-3.5 w-3.5" />
        </span>
      )}

      <div className={`max-w-[85%] min-w-0 space-y-2 sm:max-w-[78%] ${isUser ? 'items-end' : 'items-start'}`}>
        <div
          className={`min-w-0 rounded-[var(--radius-card)] border px-3.5 py-2.5 text-xs break-words [overflow-wrap:anywhere] ${
            isUser
              ? 'border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--text)]'
              : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)]'
          }`}
        >
          {isUser ? (
            <p className="whitespace-pre-wrap leading-relaxed break-words [overflow-wrap:anywhere]">{message.content}</p>
          ) : (
            <div className="space-y-1">{renderFormattedContent(message.content)}</div>
          )}
        </div>

        {!isUser && message.referencedItems && message.referencedItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {message.referencedItems.map((refItem) => (
              <button
                key={refItem.id}
                type="button"
                onClick={() => onSelectItemId(refItem.id)}
                title={`Inspect ${refItem.name} on the Desk`}
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] transition hover:border-[var(--accent)] hover:bg-[var(--hover-surface)]"
              >
                <OsrsItemIcon icon={refItem.icon} name={refItem.name} size={16} />
                <span className="font-bold text-[var(--text)]">{refItem.name}</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    refItem.netMargin >= 0 ? 'text-[var(--green)]' : 'text-[var(--red)]'
                  }`}
                >
                  {formatSignedGp(refItem.netMargin)}
                </span>
                <span className="font-mono text-[10px] text-[var(--muted)] tabular-nums">
                  {formatPercent(refItem.roiPct)}
                </span>
                <ArrowUpRight className="h-3 w-3 text-[var(--muted)]" />
              </button>
            ))}
          </div>
        )}

        {!isUser && message.model && (
          <div className="px-1 font-mono text-[10px] text-[var(--dim)]">{message.model}</div>
        )}
      </div>

      {isUser && (
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--subtle)] text-[var(--muted)]">
          <User className="h-3.5 w-3.5" />
        </span>
      )}
    </div>
  );
}
