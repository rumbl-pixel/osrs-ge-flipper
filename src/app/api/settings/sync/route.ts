import { NextRequest, NextResponse } from 'next/server';
import { enforceSensitiveRouteAuth } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase-fifo';
import {
  DEFAULT_FU_SYNC_SETTINGS,
  loadFuSyncSettings,
  MAX_FLIPBOT_SYSTEM_PROMPT_LEN,
  normalizeAllowedAccounts,
  normalizeFlipbotSystemPrompt,
  saveFuSyncSettings,
} from '@/lib/sync-settings';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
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

  const supabase = getSupabaseAdmin();
  const settings = await loadFuSyncSettings(supabase);

  return NextResponse.json(
    { ok: true, configured: Boolean(supabase), settings },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

export async function PUT(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth(
    { method: req.method, headers: req.headers },
    { allowTradesBearer: false }
  );
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      {
        error: 'SUPABASE_NOT_CONFIGURED',
        message: 'Supabase is not configured on the server.',
        settings: DEFAULT_FU_SYNC_SETTINGS,
      },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Expected JSON object' }, { status: 400 });
  }

  const record = body as Record<string, unknown>;
  const current = await loadFuSyncSettings(supabase);

  const autoSyncEnabled =
    typeof record.autoSyncEnabled === 'boolean'
      ? record.autoSyncEnabled
      : current.autoSyncEnabled;

  const allowedAccounts =
    Array.isArray(record.allowedAccounts)
      ? normalizeAllowedAccounts(record.allowedAccounts)
      : typeof record.allowedAccounts === 'string'
      ? normalizeAllowedAccounts(record.allowedAccounts.split(','))
      : current.allowedAccounts;

  let flipbotSystemPrompt = current.flipbotSystemPrompt;
  if ('flipbotSystemPrompt' in record) {
    if (record.flipbotSystemPrompt === null) {
      flipbotSystemPrompt = '';
    } else if (typeof record.flipbotSystemPrompt === 'string') {
      if (record.flipbotSystemPrompt.length > MAX_FLIPBOT_SYSTEM_PROMPT_LEN + 200) {
        return NextResponse.json(
          {
            error: 'PROMPT_TOO_LONG',
            message: `flipbotSystemPrompt must be at most ${MAX_FLIPBOT_SYSTEM_PROMPT_LEN} characters.`,
          },
          { status: 400 }
        );
      }
      flipbotSystemPrompt = normalizeFlipbotSystemPrompt(record.flipbotSystemPrompt);
    } else {
      return NextResponse.json(
        { error: 'flipbotSystemPrompt must be a string' },
        { status: 400 }
      );
    }
  }

  try {
    const saved = await saveFuSyncSettings(supabase, {
      autoSyncEnabled,
      allowedAccounts,
      flipbotSystemPrompt,
    });
    return NextResponse.json(
      { ok: true, settings: saved },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: 'SAVE_FAILED',
        message: err instanceof Error ? err.message : 'Failed to save settings',
      },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
