import { NextRequest, NextResponse } from 'next/server';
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

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      {
        error: 'SUPABASE_NOT_CONFIGURED',
        message:
          'Add NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to .env.local and restart the dev server.',
      },
      { status: 503 }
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
      const providedAccount = formData.get('accountName');
      accountName =
        typeof providedAccount === 'string' && providedAccount.trim().length > 0
          ? providedAccount.trim()
          : deriveAccountNameFromFilename(file.name);
      const text = await file.text();
      rawJson = JSON.parse(text);
    } else {
      const rawBody: unknown = await req.json();
      if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        return NextResponse.json(
          { error: 'Request body must be a JSON object' },
          { status: 400 }
        );
      }
      const body = rawBody as { accountName?: string; data?: unknown };
      if (typeof body.accountName === 'string' && body.accountName.trim().length > 0) {
        accountName = body.accountName.trim();
      }
      rawJson = 'data' in body ? body.data : body;
    }
  } catch {
    return NextResponse.json({ error: 'Could not parse uploaded JSON file' }, { status: 400 });
  }

  let parsed;
  try {
    parsed = parseFlippingUtilitiesAccountJson(rawJson, { accountName });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid Flipping Utilities JSON';
    return NextResponse.json({ error: message }, { status: 400 });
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
  for (const chunk of chunkArray(uniqueOffers.map((o) => o.rawEvent))) {
    const { data, error } = await supabase
      .from('raw_events')
      .upsert(chunk, { onConflict: 'external_event_id', ignoreDuplicates: true })
      .select('id, external_event_id');

    if (error) {
      console.error('raw_events upsert failed:', error.message);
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
      // Roll back newly inserted raw_events (cascades partial transactions) so retries are not skipped
      const insertedIds = Array.from(insertedRawMap.values());
      for (const idChunk of chunkArray(insertedIds)) {
        await supabase.from('raw_events').delete().in('id', idChunk);
      }
      return NextResponse.json({ error: 'Failed to save transactions' }, { status: 500 });
    }
  }

  try {
    const fifoSummary = await recomputeFifoForBuckets(
      supabase,
      built.transactions.map((tx) => ({ accountName: tx.accountName, itemId: tx.itemId }))
    );

    return NextResponse.json({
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
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'FIFO recompute failed';
    console.error('recomputeFifoForBuckets failed:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
