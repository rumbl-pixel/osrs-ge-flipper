import { NextRequest, NextResponse } from 'next/server';
import { enforceSensitiveRouteAuth } from '@/lib/auth';
import { buildTransactionsFromEvents } from '@/lib/bookkeeping-engine';
import {
  deriveAccountNameFromFilename,
  FLIPPING_UTILITIES_PINNED_VERSION,
  parseFlippingUtilitiesAccountJson,
} from '@/lib/flipping-utilities-parser';
import {
  chunkArray,
  getSupabaseAdmin,
  recomputeFifoForBuckets,
} from '@/lib/supabase-fifo';
import { isAccountAllowedForSync, loadFuSyncSettings } from '@/lib/sync-settings';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Stay cleanly below Vercel's 4.5 MB serverless request payload cap
const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
const MAX_IMPORT_OFFERS = 15_000;

export async function POST(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth(
    { method: req.method, headers: req.headers },
    { allowTradesBearer: true }
  );
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_IMPORT_BYTES) {
      return NextResponse.json(
        {
          error: 'PAYLOAD_TOO_LARGE',
          message:
            'Upload exceeds the 4 MB serverless import limit (Vercel hard cap is 4.5 MB). Split large Flipping Utilities exports into smaller files or sync via the local watcher.',
        },
        { status: 413 }
      );
    }
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      {
        error: 'SUPABASE_NOT_CONFIGURED',
        message: 'Supabase server environment variables are not configured.',
      },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  let accountName = 'main';
  let rawJson: unknown;

  const contentType = req.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ error: 'Missing JSON file upload' }, { status: 400 });
      }
      if (file.size > MAX_IMPORT_BYTES) {
        return NextResponse.json(
          {
            error: 'PAYLOAD_TOO_LARGE',
            message:
              'JSON file exceeds the 4 MB serverless import limit (Vercel hard cap is 4.5 MB). Split into smaller batches and retry.',
          },
          { status: 413 }
        );
      }
      const providedAccount = formData.get('accountName');
      accountName =
        typeof providedAccount === 'string' && providedAccount.trim().length > 0
          ? providedAccount.trim().slice(0, 64)
          : deriveAccountNameFromFilename(file.name).slice(0, 64);
      const text = await file.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_IMPORT_BYTES) {
        return NextResponse.json(
          {
            error: 'PAYLOAD_TOO_LARGE',
            message: 'JSON file exceeds the 4 MB serverless import limit.',
          },
          { status: 413 }
        );
      }
      rawJson = JSON.parse(text);
    } else {
      const rawText = await req.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_IMPORT_BYTES) {
        return NextResponse.json(
          {
            error: 'PAYLOAD_TOO_LARGE',
            message:
              'Request body exceeds the 4 MB serverless import limit (Vercel hard cap is 4.5 MB). Split into smaller batches.',
          },
          { status: 413 }
        );
      }
      const rawBody: unknown = JSON.parse(rawText);
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        return NextResponse.json(
          { error: 'Request body must be a JSON object' },
          { status: 400 }
        );
      }
      const body = rawBody as { accountName?: string; data?: unknown };
      if (typeof body.accountName === 'string' && body.accountName.trim().length > 0) {
        accountName = body.accountName.trim().slice(0, 64);
      }
      rawJson = 'data' in body ? body.data : body;
    }
  } catch {
    return NextResponse.json({ error: 'Could not parse uploaded JSON file' }, { status: 400 });
  }

  // For automated bearer-token watcher syncs, enforce Settings toggle & allowedAccounts (e.g. "r umbl")
  if (auth.mode === 'bearer') {
    const syncSettings = await loadFuSyncSettings(supabase);
    if (!syncSettings.autoSyncEnabled) {
      return NextResponse.json(
        {
          ok: true,
          skipped: true,
          reason: 'AUTO_SYNC_PAUSED',
          accountName,
          rawEventsInserted: 0,
          transactionsCreated: 0,
          matchesCreated: 0,
          needsReviewCount: 0,
        },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    if (!isAccountAllowedForSync(accountName, syncSettings.allowedAccounts)) {
      return NextResponse.json(
        {
          ok: true,
          skipped: true,
          reason: 'ACCOUNT_FILTERED',
          accountName,
          allowedAccounts: syncSettings.allowedAccounts,
          rawEventsInserted: 0,
          transactionsCreated: 0,
          matchesCreated: 0,
          needsReviewCount: 0,
        },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
  }

  let parsed;
  try {
    parsed = parseFlippingUtilitiesAccountJson(rawJson, { accountName });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid Flipping Utilities JSON';
    return NextResponse.json({ error: message }, { status: 400 });
  }

  if (parsed.offers.length > MAX_IMPORT_OFFERS) {
    return NextResponse.json(
      {
        error: 'PAYLOAD_TOO_LARGE',
        message: `Import contains ${parsed.offers.length} offers (max ${MAX_IMPORT_OFFERS} per request). Split the export into smaller batches.`,
      },
      { status: 413 }
    );
  }

  if (parsed.offers.length === 0) {
    return NextResponse.json({
      accountName,
      sourceVersion: FLIPPING_UTILITIES_PINNED_VERSION,
      totalOffersFound: 0,
      rawEventsInserted: 0,
      duplicatesSkipped: 0,
      ignoredNonTerminal: 0,
      transactionsCreated: 0,
      matchesCreated: 0,
      needsReviewCount: 0,
      realizedProfit: 0,
      totalTaxPaid: 0,
      skippedMalformed: parsed.skippedMalformed,
      warnings: parsed.warnings,
    });
  }

  const uniqueByExternalId = new Map(
    parsed.offers.map((o) => [o.rawEvent.external_event_id, o])
  );
  const uniqueOffers = Array.from(uniqueByExternalId.values());
  const inFileDuplicates = parsed.offers.length - uniqueOffers.length;

  const insertedRawMap = new Map<string, string>();
  const rollbackInsertedRawEvents = async () => {
    const insertedIds = Array.from(insertedRawMap.values());
    for (const idChunk of chunkArray(insertedIds)) {
      const { error: delErr } = await supabase.from('raw_events').delete().in('id', idChunk);
      if (delErr) {
        console.error('flipping-utilities raw_events rollback failed:', delErr.message);
      }
    }
  };

  for (const chunk of chunkArray(uniqueOffers.map((o) => o.rawEvent))) {
    const { data, error } = await supabase
      .from('raw_events')
      .upsert(chunk, { onConflict: 'external_event_id', ignoreDuplicates: true })
      .select('id, external_event_id');

    if (error) {
      console.error('raw_events upsert failed:', error.message);
      // Roll back any earlier chunks so retries are not silently deduped
      await rollbackInsertedRawEvents();
      return NextResponse.json({ error: 'Failed to save raw_events' }, { status: 500 });
    }
    for (const row of data ?? []) {
      insertedRawMap.set(row.external_event_id, row.id);
    }
  }

  const dbDuplicates = uniqueOffers.length - insertedRawMap.size;
  const duplicatesSkipped = inFileDuplicates + dbDuplicates;

  const newOffers = uniqueOffers.filter((o) =>
    insertedRawMap.has(o.rawEvent.external_event_id)
  );
  const built = buildTransactionsFromEvents(newOffers.map((o) => o.normalized));

  const txInsertRows = built.transactions.map((tx) => ({
    id: tx.id,
    raw_event_id: insertedRawMap.get(tx.externalEventId)!,
    source: tx.source,
    account_name: tx.accountName,
    side: tx.side,
    offer_state: tx.offerState,
    slot: tx.slot,
    item_id: tx.itemId,
    item_name: tx.itemName,
    quantity: tx.quantity,
    total_offer_qty: tx.totalOfferQty,
    unit_price: tx.unitPrice,
    gross_total: tx.grossTotal,
    tax_total: tx.taxTotal,
    net_total: tx.netTotal,
    remaining_qty: tx.remainingQty,
    occurred_at: tx.occurredAt,
  }));

  for (const chunk of chunkArray(txInsertRows)) {
    const { error } = await supabase.from('transactions').insert(chunk);
    if (error) {
      console.error('transactions insert failed:', error.message);
      await rollbackInsertedRawEvents();
      return NextResponse.json({ error: 'Failed to save transactions' }, { status: 500 });
    }
  }

  try {
    const fifoSummary = await recomputeFifoForBuckets(
      supabase,
      built.transactions.map((tx) => ({ accountName: tx.accountName, itemId: tx.itemId }))
    );

    return NextResponse.json(
      {
        accountName,
        sourceVersion: FLIPPING_UTILITIES_PINNED_VERSION,
        totalOffersFound: parsed.offers.length,
        rawEventsInserted: insertedRawMap.size,
        duplicatesSkipped,
        ignoredNonTerminal: built.ignoredCount,
        transactionsCreated: built.transactions.length,
        matchesCreated: fifoSummary.matchesCreated,
        needsReviewCount: fifoSummary.needsReviewCount,
        realizedProfit: fifoSummary.realizedProfit,
        totalTaxPaid: fifoSummary.totalTaxPaid,
        skippedMalformed: parsed.skippedMalformed,
        warnings: parsed.warnings,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'FIFO recompute failed';
    console.error('recomputeFifoForBuckets failed:', message);
    await rollbackInsertedRawEvents();
    return NextResponse.json(
      { error: 'FIFO recompute failed; import batch rolled back for safe retry' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
