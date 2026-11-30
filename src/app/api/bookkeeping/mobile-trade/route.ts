import { NextRequest, NextResponse } from 'next/server';
import { buildTransactionsFromEvents } from '@/lib/bookkeeping-engine';
import { parseMobileQuickLogInput } from '@/lib/mobile-trade';
import { getSupabaseAdmin, recomputeFifoForBuckets } from '@/lib/supabase-fifo';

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

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  let parsed;
  try {
    parsed = parseMobileQuickLogInput(body);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid mobile trade payload';
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const built = buildTransactionsFromEvents([parsed.normalized]);
  const tx = built.transactions[0];
  if (!tx) {
    return NextResponse.json({ error: 'Trade could not be normalized' }, { status: 400 });
  }

  const { data: rawRows, error: rawErr } = await supabase
    .from('raw_events')
    .upsert([parsed.rawEvent], {
      onConflict: 'external_event_id',
      ignoreDuplicates: true,
    })
    .select('id, external_event_id');

  if (rawErr) {
    console.error('mobile raw_events upsert failed:', rawErr.message);
    return NextResponse.json({ error: 'Failed to save raw_events' }, { status: 500 });
  }

  if (!rawRows || rawRows.length === 0) {
    return NextResponse.json({ duplicate: true }, { status: 200 });
  }

  const rawEventId = rawRows[0].id;

  const { error: txErr } = await supabase.from('transactions').insert({
    id: tx.id,
    raw_event_id: rawEventId,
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
  });

  if (txErr) {
    console.error('mobile transactions insert failed:', txErr.message);
    // Roll back newly inserted raw_event so retries are not silently skipped as duplicates
    await supabase.from('raw_events').delete().eq('id', rawEventId);
    return NextResponse.json({ error: 'Failed to save transaction' }, { status: 500 });
  }

  try {
    const fifoSummary = await recomputeFifoForBuckets(supabase, [
      { accountName: tx.accountName, itemId: tx.itemId },
    ]);

    return NextResponse.json(
      {
        duplicate: false,
        transaction: tx,
        fifoSummary,
      },
      { status: 201 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'FIFO recompute failed';
    console.error('mobile recomputeFifoForBuckets failed:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
