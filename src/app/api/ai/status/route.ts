import { NextRequest, NextResponse } from 'next/server';
import {
  AI_PROVIDER_LABELS,
  AI_PROVIDER_ORDER,
  hasAnyAiProvider,
  loadAiProviderSettings,
  providerKeyStatus,
} from '@/lib/ai/aiProviders';
import { enforceSensitiveRouteAuth } from '@/lib/auth';
import { getDefaultGeminiModel } from '@/lib/ai-chat';
import { getSupabaseAdmin } from '@/lib/supabase-fifo';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const settings = await loadAiProviderSettings(getSupabaseAdmin());
  const statuses = providerKeyStatus();
  const preferred = settings.preferredProvider;
  const preferredStatus = statuses[preferred];
  const fallbackProvider = AI_PROVIDER_ORDER.find(
    (id) => id !== preferred && statuses[id].configured
  ) ?? null;

  // `configured`/`model` kept for older clients: they describe the preferred provider.
  const configured = hasAnyAiProvider() && preferredStatus.configured;
  const model = preferred === 'gemini'
    ? getDefaultGeminiModel()
    : process.env.KILO_MODEL_FLIPBOT?.trim() || 'anthropic/claude-opus-5';

  return NextResponse.json(
    {
      configured,
      model,
      preferredProvider: preferred,
      fallbackProvider,
      providers: AI_PROVIDER_ORDER.map((id) => ({
        id,
        label: AI_PROVIDER_LABELS[id],
        configured: statuses[id].configured,
        coolingDown: statuses[id].coolingDown,
        lastError: statuses[id].lastError,
      })),
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}
