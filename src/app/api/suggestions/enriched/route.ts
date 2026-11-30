import { NextRequest, NextResponse } from 'next/server';
import {
  captureWikiPriceSnapshotToSupabase,
  getEnrichedSuggestions,
} from '@/lib/suggestion-learning';
import type { MembersFilter } from '@/lib/types';

export const runtime = 'nodejs';

const VALID_MEMBERS = new Set<MembersFilter>(['all', 'members', 'f2p']);

function parseCashStackParam(raw: string | null | undefined): {
  value: number | null;
  error?: string;
} {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return { value: null };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isSafeInteger(Math.floor(num)) || num <= 0) {
    return { value: null, error: 'cashStack must be a positive safe integer' };
  }
  return { value: Math.floor(num) };
}

function parseMembersParam(raw: string | null | undefined): {
  value: MembersFilter;
  error?: string;
} {
  const val = (raw?.trim() || 'all') as MembersFilter;
  if (!VALID_MEMBERS.has(val)) {
    return { value: 'all', error: 'members must be one of: all, members, f2p' };
  }
  return { value: val };
}

function parseLimitParam(raw: string | null | undefined): number {
  if (!raw) return 15;
  const num = Number(raw);
  if (!Number.isFinite(num)) return 15;
  return Math.max(1, Math.min(40, Math.floor(num)));
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);

  const cashParsed = parseCashStackParam(searchParams.get('cashStack'));
  if (cashParsed.error) {
    return NextResponse.json({ error: cashParsed.error }, { status: 400 });
  }

  const membersParsed = parseMembersParam(searchParams.get('members'));
  if (membersParsed.error) {
    return NextResponse.json({ error: membersParsed.error }, { status: 400 });
  }

  const limit = parseLimitParam(searchParams.get('limit'));
  const refreshRaw = searchParams.get('refresh')?.trim().toLowerCase();
  const refresh = refreshRaw === '1' || refreshRaw === 'true';

  try {
    const payload = await getEnrichedSuggestions({
      cashStack: cashParsed.value,
      members: membersParsed.value,
      limit,
      refresh,
    });
    return NextResponse.json(payload);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to compute enriched suggestions';
    console.error('GET /api/suggestions/enriched failed:', message);
    return NextResponse.json(
      { error: 'ENRICHED_SUGGESTIONS_FAILED', message },
      { status: 502 }
    );
  }
}

interface EnrichedPostBody {
  action?: 'refresh' | 'capture_snapshot';
  cashStack?: number | null;
  members?: MembersFilter;
  limit?: number;
}

export async function POST(req: NextRequest) {
  let body: EnrichedPostBody = {};
  try {
    const text = await req.text();
    if (text.trim()) {
      const raw: unknown = JSON.parse(text);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
      }
      body = raw as EnrichedPostBody;
    }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const action = body.action ?? 'refresh';
  if (action !== 'refresh' && action !== 'capture_snapshot') {
    return NextResponse.json(
      { error: 'action must be "refresh" or "capture_snapshot"' },
      { status: 400 }
    );
  }

  let cashStack: number | null = null;
  if (body.cashStack !== undefined && body.cashStack !== null) {
    if (
      typeof body.cashStack !== 'number' ||
      !Number.isFinite(body.cashStack) ||
      body.cashStack <= 0
    ) {
      return NextResponse.json(
        { error: 'cashStack must be a positive number or null' },
        { status: 400 }
      );
    }
    cashStack = Math.floor(body.cashStack);
  }

  const members: MembersFilter = body.members ?? 'all';
  if (!VALID_MEMBERS.has(members)) {
    return NextResponse.json(
      { error: 'members must be one of: all, members, f2p' },
      { status: 400 }
    );
  }

  const limit =
    typeof body.limit === 'number' && Number.isFinite(body.limit)
      ? Math.max(1, Math.min(40, Math.floor(body.limit)))
      : 15;

  try {
    const snapshotCapture =
      action === 'capture_snapshot'
        ? await captureWikiPriceSnapshotToSupabase()
        : null;

    const payload = await getEnrichedSuggestions({
      cashStack,
      members,
      limit,
      refresh: true,
    });

    return NextResponse.json({
      ...payload,
      snapshotCapture,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to refresh enriched suggestions';
    console.error('POST /api/suggestions/enriched failed:', message);
    return NextResponse.json(
      { error: 'ENRICHED_SUGGESTIONS_FAILED', message },
      { status: 502 }
    );
  }
}
