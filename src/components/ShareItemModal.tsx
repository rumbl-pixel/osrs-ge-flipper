'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, Image as ImageIcon, Link2, Share2, X } from 'lucide-react';
import { OsrsItemIcon } from '@/components/OsrsItemIcon';
import {
  formatCompactNumber,
  formatGp,
  formatPercent,
  formatSignedGp,
} from '@/lib/ge-math';
import { computeItemSignals, type BadgeTone } from '@/lib/item-signals';
import type { MarketItem } from '@/lib/types';

interface ShareItemModalProps {
  item: MarketItem;
  isOpen: boolean;
  onClose: () => void;
}

const CARD_WIDTH = 640;
const CARD_HEIGHT = 360;

function readCssVar(styles: CSSStyleDeclaration, name: string, fallback: string): string {
  const val = styles.getPropertyValue(name).trim();
  return val || fallback;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let clipped = text;
  while (clipped.length > 1 && ctx.measureText(`${clipped}…`).width > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return `${clipped}…`;
}

export function ShareItemModal({ item, isOpen, onClose }: ShareItemModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const report = useMemo(() => computeItemSignals(item), [item]);

  const showFeedback = (key: string) => {
    setFeedback(key);
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => setFeedback(null), 1800);
  };

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const styles = getComputedStyle(document.documentElement);
    const colors = {
      canvas: readCssVar(styles, '--canvas', '#090b10'),
      surface: readCssVar(styles, '--surface', '#111622'),
      subtle: readCssVar(styles, '--subtle', '#161c2c'),
      border: readCssVar(styles, '--border', '#263046'),
      text: readCssVar(styles, '--text', '#f3f4f6'),
      muted: readCssVar(styles, '--muted', '#9ca3af'),
      accent: readCssVar(styles, '--accent', '#f59e0b'),
      accentBg: readCssVar(styles, '--accent-bg', 'rgba(245, 158, 11, 0.14)'),
      accentFg: readCssVar(styles, '--accent-fg', '#fbbf24'),
      buyBg: readCssVar(styles, '--buy-bg', 'rgba(16, 185, 129, 0.14)'),
      buyBorder: readCssVar(styles, '--buy-border', 'rgba(16, 185, 129, 0.55)'),
      buyFg: readCssVar(styles, '--buy-fg', '#34d399'),
      sellBg: readCssVar(styles, '--sell-bg', 'rgba(244, 63, 94, 0.14)'),
      sellBorder: readCssVar(styles, '--sell-border', 'rgba(244, 63, 94, 0.55)'),
      sellFg: readCssVar(styles, '--sell-fg', '#fb7185'),
      green: readCssVar(styles, '--green', '#34d399'),
      red: readCssVar(styles, '--red', '#f87171'),
      redBg: readCssVar(styles, '--red-bg', 'rgba(248, 113, 113, 0.14)'),
      redBorder: readCssVar(styles, '--red-border', 'rgba(248, 113, 113, 0.55)'),
    };

    const monoFont = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    const sansFont = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

    // Outer background
    ctx.fillStyle = colors.canvas;
    ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

    // Main card container
    drawRoundedRect(ctx, 12, 12, CARD_WIDTH - 24, CARD_HEIGHT - 24, 14);
    ctx.fillStyle = colors.surface;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = colors.border;
    ctx.stroke();

    // Header strip
    drawRoundedRect(ctx, 13, 13, CARD_WIDTH - 26, 42, 13);
    ctx.fillStyle = colors.subtle;
    ctx.fill();
    ctx.fillRect(13, 38, CARD_WIDTH - 26, 17);

    ctx.beginPath();
    ctx.moveTo(13, 55);
    ctx.lineTo(CARD_WIDTH - 13, 55);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Header Left: Brand
    ctx.fillStyle = colors.accent;
    ctx.font = `800 13px ${monoFont}`;
    ctx.textBaseline = 'middle';
    ctx.fillText('GE TERMINAL', 28, 34);

    ctx.fillStyle = colors.muted;
    ctx.font = `600 11px ${monoFont}`;
    ctx.fillText('· OSRS FLIP CARD', 124, 34);

    // Header Right: Score Pill
    const scoreText = `SCORE ${report.breakdown.total}/100 · ${report.breakdown.tier.toUpperCase()}`;
    ctx.font = `700 11px ${monoFont}`;
    const scoreWidth = ctx.measureText(scoreText).width + 20;
    const scoreX = CARD_WIDTH - 28 - scoreWidth;
    drawRoundedRect(ctx, scoreX, 22, scoreWidth, 24, 6);
    ctx.fillStyle = colors.accentBg;
    ctx.fill();
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = colors.accentFg;
    ctx.fillText(scoreText, scoreX + 10, 34);

    // Item Name + P2P/F2P Tag
    const tagLabel = item.members ? 'P2P' : 'F2P';
    ctx.font = `800 22px ${sansFont}`;
    const maxNameWidth = CARD_WIDTH - 125;
    const displayName = truncateText(ctx, item.name, maxNameWidth);
    ctx.fillStyle = colors.text;
    ctx.textBaseline = 'middle';
    ctx.fillText(displayName, 28, 86);

    const nameWidth = ctx.measureText(displayName).width;
    const tagX = 28 + nameWidth + 10;
    drawRoundedRect(ctx, tagX, 75, 40, 22, 6);
    ctx.fillStyle = item.members ? colors.accentBg : colors.subtle;
    ctx.fill();
    ctx.strokeStyle = item.members ? colors.accent : colors.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = item.members ? colors.accentFg : colors.muted;
    ctx.font = `700 11px ${monoFont}`;
    ctx.fillText(tagLabel, tagX + 9, 86);

    // Target Buy & Target Sell Boxes
    const boxY = 112;
    const boxH = 82;
    const boxGap = 14;
    const boxW = (CARD_WIDTH - 56 - boxGap) / 2;

    // TARGET BUY (Emerald)
    drawRoundedRect(ctx, 28, boxY, boxW, boxH, 10);
    ctx.fillStyle = colors.buyBg;
    ctx.fill();
    ctx.strokeStyle = colors.buyBorder;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = colors.buyFg;
    ctx.font = `800 11px ${monoFont}`;
    ctx.fillText('TARGET BUY', 42, boxY + 22);
    ctx.globalAlpha = 0.78;
    ctx.font = `600 10px ${monoFont}`;
    ctx.fillText('INSTA-SELL', 28 + boxW - 76, boxY + 22);
    ctx.globalAlpha = 1;

    ctx.fillStyle = colors.text;
    ctx.font = `800 24px ${monoFont}`;
    ctx.fillText(formatGp(item.buyPrice), 42, boxY + 56);

    // TARGET SELL (Rose/Amber)
    const sellX = 28 + boxW + boxGap;
    drawRoundedRect(ctx, sellX, boxY, boxW, boxH, 10);
    ctx.fillStyle = colors.sellBg;
    ctx.fill();
    ctx.strokeStyle = colors.sellBorder;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = colors.sellFg;
    ctx.font = `800 11px ${monoFont}`;
    ctx.fillText('TARGET SELL', sellX + 14, boxY + 22);
    ctx.globalAlpha = 0.78;
    ctx.font = `600 10px ${monoFont}`;
    ctx.fillText('INSTA-BUY', sellX + boxW - 72, boxY + 22);
    ctx.globalAlpha = 1;

    ctx.fillStyle = colors.text;
    ctx.font = `800 24px ${monoFont}`;
    ctx.fillText(formatGp(item.sellPrice), sellX + 14, boxY + 56);

    // 3-Column Metrics Row
    const metricY = 208;
    const metricH = 68;
    const metricGap = 12;
    const metricW = (CARD_WIDTH - 56 - metricGap * 2) / 3;

    const metrics = [
      {
        label: 'NET MARGIN / EA',
        value: formatSignedGp(item.netMargin),
        sub: `${formatPercent(item.roiPct)} ROI`,
        valueColor: item.netMargin >= 0 ? colors.green : colors.red,
      },
      {
        label: 'GE TAX / EA',
        value: item.tax > 0 ? `-${formatGp(item.tax)}` : 'EXEMPT',
        sub: item.tax >= 5_000_000 ? '5M CAP' : item.tax > 0 ? '2% SELL TAX' : 'TAX-FREE',
        valueColor: item.tax > 0 ? colors.red : colors.green,
      },
      {
        label: '4H LIMIT PROFIT',
        value:
          item.potential4hProfit !== null ? formatGp(item.potential4hProfit) : '—',
        sub: item.buyLimit ? `LIMIT ${formatCompactNumber(item.buyLimit)}` : 'LIMIT UNKNOWN',
        valueColor: colors.accentFg,
      },
    ];

    metrics.forEach((m, idx) => {
      const mx = 28 + idx * (metricW + metricGap);
      drawRoundedRect(ctx, mx, metricY, metricW, metricH, 8);
      ctx.fillStyle = colors.canvas;
      ctx.fill();
      ctx.strokeStyle = colors.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = colors.muted;
      ctx.font = `700 10px ${monoFont}`;
      ctx.fillText(m.label, mx + 12, metricY + 18);

      ctx.fillStyle = m.valueColor;
      ctx.font = `800 16px ${monoFont}`;
      ctx.fillText(truncateText(ctx, m.value, metricW - 24), mx + 12, metricY + 40);

      ctx.fillStyle = colors.muted;
      ctx.font = `600 10px ${monoFont}`;
      ctx.fillText(m.sub, mx + 12, metricY + 57);
    });

    // Bottom Row: Signal Badges + Volume/Footer
    const footerY = 294;
    let badgeX = 28;
    const badgeStyles = (tone: BadgeTone) => {
      if (tone === 'buy') {
        return { bg: colors.buyBg, border: colors.buyBorder, fg: colors.buyFg };
      }
      if (tone === 'sell') {
        return { bg: colors.sellBg, border: colors.sellBorder, fg: colors.sellFg };
      }
      if (tone === 'danger') {
        return { bg: colors.redBg, border: colors.redBorder, fg: colors.red };
      }
      return { bg: colors.accentBg, border: colors.accent, fg: colors.accentFg };
    };

    if (report.badges.length > 0) {
      for (const badge of report.badges) {
        ctx.font = `700 10px ${monoFont}`;
        const bw = ctx.measureText(badge.label).width + 16;
        if (badgeX + bw > CARD_WIDTH - 190) break;
        const st = badgeStyles(badge.tone);
        drawRoundedRect(ctx, badgeX, footerY, bw, 24, 6);
        ctx.fillStyle = st.bg;
        ctx.fill();
        ctx.strokeStyle = st.border;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = st.fg;
        ctx.fillText(badge.label, badgeX + 8, footerY + 12);
        badgeX += bw + 8;
      }
    } else {
      ctx.fillStyle = colors.muted;
      ctx.font = `600 11px ${monoFont}`;
      ctx.fillText('STANDARD SPREAD', badgeX, footerY + 12);
    }

    // Right footer stats
    const volText = `24H VOL ${formatCompactNumber(item.volume24h)}`;
    ctx.fillStyle = colors.muted;
    ctx.font = `600 11px ${monoFont}`;
    const volW = ctx.measureText(volText).width;
    ctx.fillText(volText, CARD_WIDTH - 28 - volW, footerY + 12);
  }, [isOpen, item, report]);

  if (!isOpen) return null;

  const handleCopyImage = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png')
      );
      if (!blob) throw new Error('PNG generation failed');
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
        showFeedback('img-unsupported');
        return;
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showFeedback('img');
    } catch {
      showFeedback('img-error');
    }
  };

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const slug = item.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const link = document.createElement('a');
    link.download = `ge-terminal-${slug || item.id}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    showFeedback('download');
  };

  const handleCopyCaption = async () => {
    const signalsText =
      report.badges.length > 0
        ? ` | Signals: ${report.badges.map((b) => b.label).join(', ')}`
        : '';
    const profit4h =
      item.potential4hProfit !== null ? formatGp(item.potential4hProfit) : 'N/A';
    const taxText = item.tax > 0 ? `-${formatGp(item.tax)}` : 'EXEMPT';
    const caption = [
      `**${item.name}** (${item.members ? 'P2P' : 'F2P'}) — Score ${report.breakdown.total}/100 (${report.breakdown.tier})`,
      `Target Buy: ${formatGp(item.buyPrice)} | Target Sell: ${formatGp(item.sellPrice)}`,
      `Net Margin: ${formatSignedGp(item.netMargin)} (${formatPercent(item.roiPct)}) | GE Tax: ${taxText} | 4h Limit Profit: ${profit4h}${signalsText}`,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(caption);
      showFeedback('caption');
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleCopyLink = async () => {
    const directUrl = `${window.location.origin}/?item=${item.id}`;
    try {
      await navigator.clipboard.writeText(directUrl);
      showFeedback('link');
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Share ${item.name} flip card`}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--subtle)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Share2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <OsrsItemIcon icon={item.icon} name={item.name} size={20} framed />
            <h3 className="truncate font-mono text-xs font-bold tracking-wider text-[var(--text)] uppercase">
              SHARE FLIP CARD · {item.name}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] p-1 text-[var(--muted)] hover:text-[var(--text)]"
            aria-label="Close share modal"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Live Canvas Preview */}
        <div className="bg-[var(--canvas)] p-4">
          <canvas
            ref={canvasRef}
            width={CARD_WIDTH}
            height={CARD_HEIGHT}
            className="mx-auto block h-auto w-full max-w-[640px] rounded-[var(--radius-btn)] border border-[var(--border)] shadow-lg"
          />
        </div>

        {/* 4 One-Click Actions */}
        <div className="grid grid-cols-2 gap-2 border-t border-[var(--border)] bg-[var(--subtle)] p-4 sm:grid-cols-4">
          <button
            type="button"
            onClick={handleCopyImage}
            className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--accent)] bg-[var(--accent-bg)] px-3 py-2 font-mono text-[11px] font-bold text-[var(--accent-fg)] transition hover:opacity-90"
          >
            {feedback === 'img' ? (
              <Check className="h-3.5 w-3.5 text-[var(--green)]" />
            ) : (
              <ImageIcon className="h-3.5 w-3.5" />
            )}
            <span>
              {feedback === 'img'
                ? 'COPIED PNG'
                : feedback === 'img-unsupported' || feedback === 'img-error'
                  ? 'USE DOWNLOAD'
                  : 'COPY IMAGE'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleDownloadPng}
            className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-[11px] font-bold text-[var(--text)] transition hover:border-[var(--accent)]"
          >
            {feedback === 'download' ? (
              <Check className="h-3.5 w-3.5 text-[var(--green)]" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>{feedback === 'download' ? 'SAVED PNG' : 'DOWNLOAD PNG'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopyCaption}
            className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-[11px] font-bold text-[var(--text)] transition hover:border-[var(--accent)]"
          >
            {feedback === 'caption' ? (
              <Check className="h-3.5 w-3.5 text-[var(--green)]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{feedback === 'caption' ? 'COPIED TEXT' : 'COPY CAPTION'}</span>
          </button>

          <button
            type="button"
            onClick={handleCopyLink}
            className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-btn)] border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono text-[11px] font-bold text-[var(--text)] transition hover:border-[var(--accent)]"
          >
            {feedback === 'link' ? (
              <Check className="h-3.5 w-3.5 text-[var(--green)]" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )}
            <span>{feedback === 'link' ? 'LINK COPIED' : 'COPY LINK'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
