import { createHash } from 'node:crypto';
import type { NormalizedImportEvent } from './bookkeeping-engine.ts';

export const FLIPPING_UTILITIES_PINNED_VERSION = 'flipping-utilities@1.4.1 (4a3ca1a)';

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

  const fallbackAccount = options.accountName.trim() || 'main';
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
      typeof item.id === 'number' && Number.isInteger(item.id) && item.id > 0 ? item.id : null;
    const parentItemName =
      typeof item.name === 'string' && item.name.trim().length > 0
        ? item.name.trim()
        : parentItemId
        ? `Item #${parentItemId}`
        : null;
    const itemAccount =
      typeof item.fB === 'string' && item.fB.trim().length > 0 && item.fB !== 'dummy'
        ? item.fB.trim()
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
      const itemId =
        typeof offer.id === 'number' && Number.isInteger(offer.id) && offer.id > 0
          ? offer.id
          : parentItemId;
      const itemName =
        typeof offer.itemName === 'string' && offer.itemName.trim().length > 0
          ? offer.itemName.trim()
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
          raw_payload: {
            ...offer,
            _parentItemId: parentItemId,
            _parentItemName: parentItemName,
          },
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
