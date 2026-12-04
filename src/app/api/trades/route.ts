import { NextRequest, NextResponse } from 'next/server';
import { enforceSensitiveRouteAuth } from '@/lib/auth';
import {
  normalizeTradePayload,
  type TradeInsertRow,
} from '@/lib/trade-ingest';
import {
  chunkArray,
  getSupabaseAdmin,
  recomputeFifoForBuckets,
} from '@/lib/supabase-fifo';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_BATCH_SIZE = 200;
const MAX_TRADES_BODY_BYTES = 2 * 1024 * 1024;

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      endpoint: '/api/trades',
      accepts: 'POST',
      authConfigured: Boolean(process.env.TRADES_INGEST_TOKEN?.trim()),
      supabaseConfigured: Boolean(getSupabaseAdmin()),
      message:
        'GE Terminal trade ingest ready. Send POST with Authorization: Bearer <TRADES_INGEST_TOKEN> from the watcher, or POST from a signed-in browser session.',
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

export async function POST(req: NextRequest) {
  // Accept either the server-to-server ingest bearer token (watcher) or a
  // signed-in browser session (manual Exchange Logger import in My Flips).
  const auth = await enforceSensitiveRouteAuth(req, { allowTradesBearer: true });
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_TRADES_BODY_BYTES) {
      return NextResponse.json(
        { error: 'Payload exceeds 2 MB limit for /api/trades' },
        { status: 413 }
      );
    }
  }

  let body: unknown;
  try {
    const rawText = await req.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_TRADES_BODY_BYTES) {
      return NextResponse.json(
        { error: 'Payload exceeds 2 MB limit for /api/trades' },
        { status: 413 }
      );
    }
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const rawItems = Array.isArray(body)
    ? body
    : body &&
        typeof body === 'object' &&
        'trades' in body &&
        Array.isArray((body as { trades: unknown }).trades)
      ? (body as { trades: unknown[] }).trades
      : [body];

  if (rawItems.length === 0 || rawItems.length > MAX_BATCH_SIZE) {
    return NextResponse.json(
      { error: `Provide between 1 and ${MAX_BATCH_SIZE} trade items` },
      { status: 400 }
    );
  }

  const rows: TradeInsertRow[] = [];
  const ignored: Array<{ index: number; reason: string }> = [];
  const errors: Array<{ index: number; error: string }> = [];

  rawItems.forEach((item, index) => {
    const result = normalizeTradePayload(item);
    if (result.kind === 'row') rows.push(result.row);
    else if (result.kind === 'ignored') ignored.push({ index, reason: result.reason });
    else errors.push({ index, error: result.error });
  });

  if (errors.length > 0) {
    return NextResponse.json(
      { error: 'Validation failed', details: errors },
      { status: 400 }
    );
  }

  const dryRunParam = req.nextUrl.searchParams.get('dryRun');
  const isDryRun = dryRunParam === '1' || dryRunParam === 'true';

  if (isDryRun) {
    return NextResponse.json(
      {
        dryRun: true,
        valid: rows.length,
        ignored: ignored.length,
        preview: rows.map((row) => ({
          externalEventId: row.idempotency_key,
          source: row.db_source,
          sourceVersion: row.source_version,
          accountName: row.account_name,
          side: row.side,
          offerState: row.raw_state,
          slot: row.slot,
          itemId: row.item_id,
          itemName: row.item_name,
          quantity: row.quantity,
          totalOfferQty: row.max_quantity,
          unitPrice: row.unit_price,
          grossTotal: row.gross_total,
          taxTotal: row.tax,
          netTotal: row.net_total,
          occurredAt: row.occurred_at,
        })),
      },
      { status: 200 }
    );
  }

  if (rows.length === 0) {
    return NextResponse.json(
      {
        inserted: 0,
        duplicates: 0,
        ignored: ignored.length,
        fifo: {
          matchesCreated: 0,
          needsReviewCount: 0,
          realizedProfit: 0,
          totalTaxPaid: 0,
        },
      },
      { status: 200 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase server environment variables are not configured' },
      { status: 503 }
    );
  }

  // Deduplicate within the same request batch before hitting Postgres
  const uniqueByKey = new Map<string, TradeInsertRow>();
  for (const row of rows) {
    if (!uniqueByKey.has(row.idempotency_key)) {
      uniqueByKey.set(row.idempotency_key, row);
    }
  }
  const uniqueRows = Array.from(uniqueByKey.values());
  const inBatchDuplicates = rows.length - uniqueRows.length;

  // 1. Idempotent insert into raw_events (deduplicated on external_event_id)
  const rawEventPayloads = uniqueRows.map((row) => ({
    external_event_id: row.idempotency_key,
    source: row.db_source,
    account_name: row.account_name,
    source_version: row.source_version,
    raw_payload: row.raw_payload,
  }));

  const insertedRawMap = new Map<string, string>();
  const rollbackInsertedRawEvents = async () => {
    const insertedIds = Array.from(insertedRawMap.values());
    for (const idChunk of chunkArray(insertedIds)) {
      const { error: delErr } = await supabase.from('raw_events').delete().in('id', idChunk);
      if (delErr) {
        console.error('POST /api/trades raw_events rollback failed:', delErr.message);
      }
    }
  };

  for (const chunk of chunkArray(rawEventPayloads)) {
    const { data, error } = await supabase
      .from('raw_events')
      .upsert(chunk, { onConflict: 'external_event_id', ignoreDuplicates: true })
      .select('id, external_event_id');

    if (error) {
      console.error('POST /api/trades raw_events upsert failed:', error.message);
      await rollbackInsertedRawEvents();
      return NextResponse.json({ error: 'Database write failed' }, { status: 500 });
    }
    for (const inserted of data ?? []) {
      insertedRawMap.set(inserted.external_event_id, inserted.id);
    }
  }

  const dbDuplicates = uniqueRows.length - insertedRawMap.size;
  const duplicatesCount = inBatchDuplicates + dbDuplicates;
  const newRows = uniqueRows.filter((row) => insertedRawMap.has(row.idempotency_key));

  if (newRows.length === 0) {
    return NextResponse.json(
      {
        inserted: 0,
        duplicates: duplicatesCount,
        ignored: ignored.length,
        fifo: {
          matchesCreated: 0,
          needsReviewCount: 0,
          realizedProfit: 0,
          totalTaxPaid: 0,
        },
      },
      { status: 200 }
    );
  }

  // 2. Insert cleaned ledger rows into transactions
  const txInsertRows = newRows.map((row) => ({
    raw_event_id: insertedRawMap.get(row.idempotency_key)!,
    source: row.db_source,
    account_name: row.account_name,
    side: row.side,
    offer_state: row.raw_state,
    slot: row.slot,
    item_id: row.item_id,
    item_name: row.item_name,
    quantity: row.quantity,
    total_offer_qty: row.max_quantity,
    unit_price: row.unit_price,
    gross_total: row.gross_total,
    tax_total: row.tax,
    net_total: row.net_total,
    remaining_qty: row.remaining_qty,
    occurred_at: row.occurred_at,
  }));

  for (const chunk of chunkArray(txInsertRows)) {
    const { error } = await supabase.from('transactions').insert(chunk);
    if (error) {
      console.error('POST /api/trades transactions insert failed:', error.message);
      await rollbackInsertedRawEvents();
      return NextResponse.json({ error: 'Database write failed' }, { status: 500 });
    }
  }

  // 3. Recompute FIFO trade_matches atomically per (accountName, itemId) bucket
  try {
    const fifoSummary = await recomputeFifoForBuckets(
      supabase,
      newRows.map((row) => ({ accountName: row.account_name, itemId: row.item_id }))
    );

    return NextResponse.json(
      {
        inserted: newRows.length,
        duplicates: duplicatesCount,
        ignored: ignored.length,
        fifo: fifoSummary,
      },
      { status: 201 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'FIFO recompute failed';
    console.error('POST /api/trades recomputeFifoForBuckets failed:', message);
    // Roll back newly inserted raw_events (cascades transactions) so client retries succeed
    await rollbackInsertedRawEvents();
    return NextResponse.json(
      { error: 'FIFO recompute failed; batch rolled back for safe retry' },
      { status: 500 }
    );
  }
}
