import { createHash } from 'node:crypto';
import type { NormalizedImportEvent } from './bookkeeping-engine.ts';

export const FLIPPING_UTILITIES_PINNED_VERSION = 'flipping-utilities@1.4.1 (4a3ca1a)';
export const MAX_PG_INT32 = 2_147_483_647;
export const MAX_ACCOUNT_NAME_LEN = 64;
export const MAX_ITEM_NAME_LEN = 128;

const ALLOWED_FU_OFFER_KEYS = new Set([
  'uuid',
  'b',
  'id',
  'itemName',
  'cQIT',
  'tQIT',
  'p',
  't',
  's',
  'st',
  'sQIT',
  'tSP',
  'm',
  'd',
]);

function sanitizeFuOfferPayload(
  offer: Record<string, unknown>,
  parentItemId: number | null,
  parentItemName: string | null
): Record<string, unknown> {
  const clean: Record<string, unknown> = {
    _parentItemId: parentItemId,
    _parentItemName: parentItemName,
  };
  for (const key of ALLOWED_FU_OFFER_KEYS) {
    if (!(key in offer)) continue;
    const val = offer[key];
    if (val === null || typeof val === 'boolean' || typeof val === 'number') {
      clean[key] = val;
    } else if (typeof val === 'string') {
      clean[key] = val.length > 256 ? val.slice(0, 256) : val;
    } else if (
      key === 't' &&
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      typeof (val as Record<string, unknown>).seconds === 'number'
    ) {
      const tObj = val as Record<string, unknown>;
      clean[key] = {
        seconds: tObj.seconds,
        ...(typeof tObj.nanos === 'number' ? { nanos: tObj.nanos } : {}),
      };
    }
  }
  return clean;
}

export interface RawEventInsert {
  external_event_id: string;
  source: 'flipping_utilities';
  account_name: string;
  source_version: string;
  raw_payload: Record<string, unknown>;
}

export interface ParsedFlippingUtilitiesOffer {
  rawEvent: RawEventInsert;
  normalized: NormalizedImportEvent;
}

export interface ParseFlippingUtilitiesResult {
  offers: ParsedFlippingUtilitiesOffer[];
  skippedMalformed: number;
  warnings: string[];
}

export function deriveAccountNameFromFilename(filename: string): string {
  const base = filename
    .trim()
    .replace(/\.backup\.json$/i, '')
    .replace(/\.json$/i, '')
    .trim();
  return base.length > 0 ? base : 'main';
}

/**
 * Parses java.time.Instant values serialized by Gson in Flipping Utilities:
 * ISO-8601 string, { seconds, nanos } object, or numeric epoch seconds/millis.
 */
export function parseFlippingUtilitiesInstant(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    // Values under 1e11 are epoch seconds; above are epoch milliseconds
    const ms = raw < 1e11 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const nanos = typeof obj.nanos === 'number' && Number.isFinite(obj.nanos) ? obj.nanos : 0;
      const ms = obj.seconds * 1000 + Math.floor(nanos / 1_000_000);
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
  }

  return null;
}

function buildFallbackOfferFingerprint(
  accountName: string,
  itemId: number,
  side: 'buy' | 'sell',
  qty: number,
  price: number,
  occurredAt: string,
  slot: number | null,
  state: string
): string {
  const raw = [
    'fu',
    accountName,
    itemId,
    side,
    qty,
    price,
    occurredAt,
    slot ?? 'null',
    state,
  ].join('|');
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Parses an AccountData JSON export from Flipping Utilities v1.4.1 (`{displayName}.json`).
 * Confirmed fields from AccountData.java, FlippingItem.java, HistoryManager.java, OfferEvent.java:
 * - root.trades[] -> { id, name, fB?, h: { sO: OfferEvent[] } }
 * - OfferEvent -> { uuid?, b, id, cQIT, tQIT?, p, t, s?, st }
 */
export function parseFlippingUtilitiesAccountJson(
  json: unknown,
  options: { accountName: string }
): ParseFlippingUtilitiesResult {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('Flipping Utilities JSON root must be an object');
  }

  const root = json as Record<string, unknown>;
  if (!Array.isArray(root.trades)) {
    throw new Error('Invalid Flipping Utilities file: missing "trades" array');
  }

  const fallbackAccount = (options.accountName.trim() || 'main').slice(0, MAX_ACCOUNT_NAME_LEN);
  const offers: ParsedFlippingUtilitiesOffer[] = [];
  const warnings: string[] = [];
  let skippedMalformed = 0;

  if (root.version !== undefined && root.version !== 1) {
    warnings.push(
      `AccountData version is ${String(root.version)} (pinned to version 1 / v1.4.1); parsed best-effort.`
    );
  }

  for (const rawItem of root.trades) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      skippedMalformed += 1;
      continue;
    }

    const item = rawItem as Record<string, unknown>;
    const parentItemId =
      typeof item.id === 'number' &&
      Number.isSafeInteger(item.id) &&
      item.id > 0 &&
      item.id <= MAX_PG_INT32
        ? item.id
        : null;
    const parentItemName =
      typeof item.name === 'string' && item.name.trim().length > 0
        ? item.name.trim().slice(0, MAX_ITEM_NAME_LEN)
        : parentItemId
        ? `Item #${parentItemId}`
        : null;
    const itemAccount =
      typeof item.fB === 'string' && item.fB.trim().length > 0 && item.fB !== 'dummy'
        ? item.fB.trim().slice(0, MAX_ACCOUNT_NAME_LEN)
        : fallbackAccount;

    const history = item.h;
    if (!history || typeof history !== 'object' || Array.isArray(history)) {
      continue;
    }

    const offerEvents = (history as Record<string, unknown>).sO;
    if (!Array.isArray(offerEvents)) {
      continue;
    }

    for (const rawOffer of offerEvents) {
      if (!rawOffer || typeof rawOffer !== 'object' || Array.isArray(rawOffer)) {
        skippedMalformed += 1;
        continue;
      }

      const offer = rawOffer as Record<string, unknown>;
      const hasExplicitOfferId = offer.id !== undefined && offer.id !== null;
      const validOfferId =
        typeof offer.id === 'number' &&
        Number.isSafeInteger(offer.id) &&
        offer.id > 0 &&
        offer.id <= MAX_PG_INT32
          ? offer.id
          : null;
      const itemId = hasExplicitOfferId ? validOfferId : parentItemId;
      const itemName =
        typeof offer.itemName === 'string' && offer.itemName.trim().length > 0
          ? offer.itemName.trim().slice(0, MAX_ITEM_NAME_LEN)
          : parentItemName;

      const isBuy = typeof offer.b === 'boolean' ? offer.b : null;
      const qty =
        typeof offer.cQIT === 'number' && Number.isSafeInteger(offer.cQIT) && offer.cQIT >= 0
          ? offer.cQIT
          : null;
      const totalOfferQty =
        typeof offer.tQIT === 'number' && Number.isSafeInteger(offer.tQIT) && offer.tQIT >= 0
          ? offer.tQIT
          : null;
      const unitPrice =
        typeof offer.p === 'number' && Number.isSafeInteger(offer.p) && offer.p >= 0
          ? offer.p
          : null;
      const occurredAt = parseFlippingUtilitiesInstant(offer.t);
      const slot =
        typeof offer.s === 'number' &&
        Number.isInteger(offer.s) &&
        offer.s >= 0 &&
        offer.s <= 7
          ? offer.s
          : null;
      const offerState =
        typeof offer.st === 'string' && offer.st.trim().length > 0
          ? offer.st.trim()
          : null;

      if (
        itemId === null ||
        itemName === null ||
        isBuy === null ||
        qty === null ||
        unitPrice === null ||
        !Number.isSafeInteger(qty * unitPrice) ||
        occurredAt === null ||
        offerState === null
      ) {
        skippedMalformed += 1;
        continue;
      }

      const side: 'buy' | 'sell' = isBuy ? 'buy' : 'sell';
      const uuid =
        typeof offer.uuid === 'string' && offer.uuid.trim().length > 0
          ? offer.uuid.trim()
          : null;

      const externalEventId = uuid
        ? `fu:${itemAccount}:${uuid}`
        : `fu:${itemAccount}:hash:${buildFallbackOfferFingerprint(
            itemAccount,
            itemId,
            side,
            qty,
            unitPrice,
            occurredAt,
            slot,
            offerState
          )}`;

      const normalizedTotalOfferQty =
        totalOfferQty !== null && totalOfferQty >= qty ? totalOfferQty : null;

      offers.push({
        rawEvent: {
          external_event_id: externalEventId,
          source: 'flipping_utilities',
          account_name: itemAccount,
          source_version: FLIPPING_UTILITIES_PINNED_VERSION,
          raw_payload: sanitizeFuOfferPayload(offer, parentItemId, parentItemName),
        },
        normalized: {
          externalEventId,
          source: 'flipping_utilities',
          accountName: itemAccount,
          side,
          offerState,
          slot,
          itemId,
          itemName,
          quantity: qty,
          totalOfferQty: normalizedTotalOfferQty,
          unitPrice,
          occurredAt,
        },
      });
    }
  }

  return { offers, skippedMalformed, warnings };
}
