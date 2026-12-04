/**
 * Parser for the RuneLite Plugin Hub "Exchange Logger" (istid, BSD-2-Clause).
 *
 * The plugin writes one line per GE slot state change to:
 *   %USERPROFILE%\.runelite\exchange-logger\exchange.<log|csv|json>
 *
 * Supported formats:
 *  - text  (default)  "2026-08-24 23:44:11 state: BOUGHT slot: 0 item: 2351 (Iron bar) qty: 1 worth: 153 tax: 0"
 *  - csv              date,time,state,slot,item,qty,worth,max,offer,"itemName",tax
 *  - json             one JSON object per line (same field names)
 *
 * Important: `qty`, `worth` and `tax` are CUMULATIVE for the current offer in that
 * slot. They are not deltas - see exchange-logger-reducer.ts.
 */

export type ExchangeLoggerFormat = 'text' | 'csv' | 'json';

export type ExchangeLoggerOfferState =
  | 'BUYING'
  | 'BUY'
  | 'BOUGHT'
  | 'SELLING'
  | 'SELL'
  | 'SOLD'
  | 'CANCELLED_BUY'
  | 'CANCELLED_SELL'
  | 'EMPTY';

export interface ExchangeLoggerSnapshot {
  date: string;
  time: string;
  state: ExchangeLoggerOfferState;
  slot: number;
  /** 0 for EMPTY (slot cleared) lines. */
  itemId: number;
  /** Empty when the log format did not include a name (older CSV files). */
  itemName: string;
  /** Cumulative quantity filled for the current offer. */
  qty: number;
  /** Total offer quantity, when the line carries it. */
  max: number | null;
  /** Listed price per item, when the line carries it. */
  offer: number | null;
  /** Cumulative gp; NET of tax on sells (the plugin subtracts it before writing). */
  worth: number;
  /** Cumulative tax withheld (0 for buys). */
  tax: number;
}

export interface ExchangeLoggerParseWarning {
  lineNumber: number;
  reason: string;
  raw: string;
}

export interface ParseExchangeLoggerResult {
  format: ExchangeLoggerFormat;
  snapshots: ExchangeLoggerSnapshot[];
  warnings: ExchangeLoggerParseWarning[];
}

const STATE_VALUES = new Set<string>([
  'BUYING',
  'BUY',
  'BOUGHT',
  'SELLING',
  'SELL',
  'SOLD',
  'CANCELLED_BUY',
  'CANCELLED_SELL',
  'EMPTY',
]);

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2}):(\d{2})$/;

export function detectExchangeLoggerFormat(
  filename?: string | null,
  content?: string
): ExchangeLoggerFormat {
  const lower = (filename ?? '').toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.jsonl')) return 'json';
  if (lower.endsWith('.csv')) return 'csv';

  const firstLine = (content ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return 'text';
  if (firstLine.startsWith('{')) return 'json';
  if (firstLine.includes('state:') && firstLine.includes('slot:')) return 'text';
  if (firstLine.split(',').length >= 9) return 'csv';
  return 'text';
}

function toInt(value: string | undefined): number | null {
  if (value === undefined || value === null || value.trim() === '') return null;
  if (!/^\d+$/.test(value.trim())) return null;
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : null;
}

function normalizeState(raw: string): ExchangeLoggerOfferState | null {
  const state = raw.trim().toUpperCase();
  if (!STATE_VALUES.has(state)) return null;
  return state as ExchangeLoggerOfferState;
}

function readField(line: string, key: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${key}:\\s*([^\\s]+)`).exec(line);
  return match?.[1];
}

function parseItemField(
  line: string
): { itemId: number; itemName: string } | null {
  const match = /(?:^|\s)item:\s*(\d+)(?:\s*\(([\s\S]*?)\))?(?=\s+(?:max|qty|worth|tax|offer|state):|$)/.exec(
    line
  );
  if (!match) return null;
  const itemId = Number(match[1]);
  if (!Number.isSafeInteger(itemId) || itemId <= 0) return null;
  return { itemId, itemName: (match[2] ?? '').trim() };
}

function parseDateTime(date: string | undefined, time: string | undefined): boolean {
  return Boolean(date && time && DATE_RE.test(date) && TIME_RE.test(time));
}

function buildSnapshot(params: {
  date: string;
  time: string;
  state: ExchangeLoggerOfferState;
  slot: number;
  itemId: number;
  itemName: string;
  qty: number;
  max: number | null;
  offer: number | null;
  worth: number;
  tax: number;
}): ExchangeLoggerSnapshot {
  if (params.state === 'EMPTY') {
    return {
      ...params,
      itemId: 0,
      itemName: '',
      qty: 0,
      max: null,
      offer: null,
      worth: 0,
      tax: 0,
    };
  }
  return params;
}

export function parseExchangeLoggerTextLine(
  line: string
): ExchangeLoggerSnapshot | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  const dateTime = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\s|$)/.exec(trimmed);
  if (!dateTime) return null;
  const [, date, time] = dateTime;

  const stateRaw = readField(trimmed, 'state');
  const slotRaw = readField(trimmed, 'slot');
  if (!stateRaw || !slotRaw) return null;

  const state = normalizeState(stateRaw);
  const slot = toInt(slotRaw);
  if (!state || slot === null || slot < 0 || slot > 7) return null;

  const item = parseItemField(trimmed);
  if (state !== 'EMPTY' && !item) return null;

  const qty = toInt(readField(trimmed, 'qty')) ?? 0;
  const worth = toInt(readField(trimmed, 'worth')) ?? 0;
  const tax = toInt(readField(trimmed, 'tax')) ?? 0;
  const max = toInt(readField(trimmed, 'max'));
  const offer = toInt(readField(trimmed, 'offer'));

  return buildSnapshot({
    date,
    time,
    state,
    slot,
    itemId: item?.itemId ?? 0,
    itemName: item?.itemName ?? '',
    qty,
    max,
    offer,
    worth,
    tax,
  });
}

/** Minimal RFC-4180-ish splitter: handles quoted fields and doubled quotes. */
function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      fields.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

export function parseExchangeLoggerCsvLine(
  line: string
): ExchangeLoggerSnapshot | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  const fields = splitCsvLine(trimmed);
  if (fields.length < 9) return null;

  const [date, time, stateRaw, slotRaw, itemRaw, qtyRaw, worthRaw, maxRaw, offerRaw] =
    fields;
  const itemName = (fields[9] ?? '').trim();
  const taxRaw = fields[10];

  if (!parseDateTime(date, time)) return null;

  const state = normalizeState(stateRaw);
  const slot = toInt(slotRaw);
  if (!state || slot === null || slot < 0 || slot > 7) return null;

  const itemId = toInt(itemRaw) ?? 0;
  if (state !== 'EMPTY' && itemId <= 0) return null;

  return buildSnapshot({
    date,
    time,
    state,
    slot,
    itemId,
    itemName,
    qty: toInt(qtyRaw) ?? 0,
    max: toInt(maxRaw),
    offer: toInt(offerRaw),
    worth: toInt(worthRaw) ?? 0,
    tax: toInt(taxRaw) ?? 0,
  });
}

export function parseExchangeLoggerJsonLine(
  line: string
): ExchangeLoggerSnapshot | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const obj = raw as Record<string, unknown>;
  const date = typeof obj.date === 'string' ? obj.date.trim() : '';
  const time = typeof obj.time === 'string' ? obj.time.trim() : '';
  if (!parseDateTime(date, time)) return null;

  const stateRaw = typeof obj.state === 'string' ? obj.state : '';
  const state = normalizeState(stateRaw);
  if (!state) return null;

  const slot = typeof obj.slot === 'number' ? obj.slot : Number(obj.slot);
  if (!Number.isSafeInteger(slot) || slot < 0 || slot > 7) return null;

  const toNum = (value: unknown): number => {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
      return value;
    }
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      const parsed = Number(value);
      return Number.isSafeInteger(parsed) ? parsed : 0;
    }
    return 0;
  };
  const toNullableNum = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = toNum(value);
    return parsed > 0 ? parsed : null;
  };

  const itemId = toNum(obj.item);
  if (state !== 'EMPTY' && itemId <= 0) return null;

  return buildSnapshot({
    date,
    time,
    state,
    slot,
    itemId,
    itemName: typeof obj.itemName === 'string' ? obj.itemName.trim() : '',
    qty: toNum(obj.qty),
    max: toNullableNum(obj.max),
    offer: toNullableNum(obj.offer),
    worth: toNum(obj.worth),
    tax: toNum(obj.tax),
  });
}

export function parseExchangeLoggerLine(
  line: string,
  format: ExchangeLoggerFormat
): ExchangeLoggerSnapshot | null {
  if (format === 'json') return parseExchangeLoggerJsonLine(line);
  if (format === 'csv') return parseExchangeLoggerCsvLine(line);
  return parseExchangeLoggerTextLine(line);
}

export function parseExchangeLoggerText(
  content: string,
  options?: { format?: ExchangeLoggerFormat; filename?: string | null }
): ParseExchangeLoggerResult {
  const format =
    options?.format ?? detectExchangeLoggerFormat(options?.filename, content);
  const snapshots: ExchangeLoggerSnapshot[] = [];
  const warnings: ExchangeLoggerParseWarning[] = [];

  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const snapshot = parseExchangeLoggerLine(line, format);
    if (snapshot) {
      snapshots.push(snapshot);
      return;
    }
    // A malformed line is only worth a warning when it looked like real data.
    const looksLikeData =
      format === 'json'
        ? line.trim().startsWith('{')
        : /\d{4}-\d{2}-\d{2}/.test(line);
    if (looksLikeData) {
      warnings.push({
        lineNumber: index + 1,
        reason: 'Could not parse Exchange Logger line',
        raw: line.trim().slice(0, 240),
      });
    }
  });

  return { format, snapshots, warnings };
}

export function exchangeLoggerSnapshotToIso(
  snapshot: Pick<ExchangeLoggerSnapshot, 'date' | 'time'>,
  tzOffsetMinutes: number = -new Date().getTimezoneOffset()
): string | null {
  const dateMatch = DATE_RE.exec(snapshot.date);
  const timeMatch = TIME_RE.exec(snapshot.time);
  if (!dateMatch || !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3]);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 60
  ) {
    return null;
  }

  const utcMs =
    Date.UTC(year, month - 1, day, hour, minute, second) -
    tzOffsetMinutes * 60_000;
  if (!Number.isFinite(utcMs)) return null;
  return new Date(utcMs).toISOString();
}
