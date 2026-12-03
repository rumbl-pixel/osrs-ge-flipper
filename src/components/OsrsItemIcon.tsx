'use client';

import { useEffect, useState } from 'react';
import { getWikiIconUrl } from '@/lib/ge-math';

export interface OsrsItemIconProps {
  icon?: string | null;
  name: string;
  /** Fixed pixel width/height or 'var' to follow CSS `--item-icon-size`. Default: 18. */
  size?: number | 'var';
  /** Render inside the themed `.osrs-item-icon-frame` box. */
  framed?: boolean;
  /** Optional scale multiplier when `size="var"` (e.g. 0.7). */
  varScale?: number;
  className?: string;
}

function resolveIconFile(icon: string | null | undefined, name: string): string | null {
  if (icon && icon.trim().length > 0) return icon.trim();
  const trimmed = name.trim();
  if (!trimmed || /^Item #\d+$/i.test(trimmed)) return null;
  return `${trimmed.replace(/ /g, '_')}.png`;
}

function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '??';
  if (/^Item #\d+$/i.test(trimmed)) return '#';
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function OsrsItemIcon({
  icon,
  name,
  size = 18,
  framed = false,
  varScale,
  className = '',
}: OsrsItemIconProps) {
  const iconFile = resolveIconFile(icon, name);
  const src = iconFile ? getWikiIconUrl(iconFile) : null;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const dimStyle: React.CSSProperties =
    size === 'var'
      ? varScale && varScale !== 1
        ? {
            width: `calc(var(--item-icon-size) * ${varScale})`,
            height: `calc(var(--item-icon-size) * ${varScale})`,
          }
        : {
            width: 'var(--item-icon-size)',
            height: 'var(--item-icon-size)',
          }
      : { width: `${size}px`, height: `${size}px` };

  const content =
    src && !failed ? (
      <img
        src={src}
        alt={name}
        loading="lazy"
        style={dimStyle}
        className={`osrs-item-icon shrink-0 object-contain ${framed ? '' : className}`}
        onError={() => setFailed(true)}
      />
    ) : (
      <span
        aria-hidden="true"
        style={dimStyle}
        className={`inline-flex shrink-0 items-center justify-center rounded-[4px] border border-[var(--border)] bg-[var(--subtle)] font-mono text-[9px] font-bold leading-none text-[var(--muted)] ${
          framed ? '' : className
        }`}
      >
        {getInitials(name)}
      </span>
    );

  if (!framed) return content;

  return (
    <span
      className={`osrs-item-icon-frame inline-flex shrink-0 items-center justify-center rounded-[var(--radius-btn)] border p-1 ${className}`}
    >
      {content}
    </span>
  );
}
