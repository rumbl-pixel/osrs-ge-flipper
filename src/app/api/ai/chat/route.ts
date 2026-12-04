import { NextRequest, NextResponse } from 'next/server';
import {
  buildFlipbotChatInput,
  buildFlipbotLightInput,
  buildFlipbotLightSystemInstruction,
  buildFlipbotSystemInstruction,
  buildPublicMarketBrief,
  callGeminiFast,
  classifyFlipbotIntent,
  extractMentionedMarketItems,
  getDefaultGeminiModel,
  parseMarginThreshold,
  pickMarginThresholdMatches,
  selectReferencedItems,
  type FlipbotChatMessage,
  type FlipbotPersonalSummary,
  type PublicBriefItemRow,
} from '@/lib/ai-chat';
import { callKiloStrategist } from '@/lib/ai/kiloRouter';
import {
  applyMemoryCommands,
  buildLearnedPromptBlock,
  buildMemoryPromptBlock,
  extractMemoryCommands,
  hasMemoryCommands,
  loadFlipbotLearnedProfile,
  loadFlipbotMemory,
  saveFlipbotMemory,
} from '@/lib/flipbot-memory';
import {
  checkApiRateLimit,
  enforceSensitiveRouteAuth,
  getClientIp,
} from '@/lib/auth';
import { computeMarketTodayReading } from '@/lib/market-readings';
import { aggregatePersonalFlipHistory, type TradeMatchLearningRow } from '@/lib/suggestion-learning';
import { getSupabaseAdmin } from '@/lib/supabase-fifo';
import { loadFuSyncSettings } from '@/lib/sync-settings';
import type { MarketItem, MembersFilter } from '@/lib/types';
import { fetchMarketSnapshot } from '@/lib/wiki-api';
import type { WikiListId } from '@/lib/wiki-lists';

export const runtime = 'nodejs';
export const maxDuration = 60;

const CHAT_IP_LIMIT = 15;
const CHAT_IP_WINDOW_MS = 10 * 60 * 1000;
const CHAT_GLOBAL_LIMIT = 60;
const CHAT_GLOBAL_WINDOW_MS = 60 * 60 * 1000;
const GEMINI_CHAT_TIMEOUT_MS = 45_000;
const MAX_MESSAGE_CONTENT_LEN = 2000;
const MAX_HISTORY_MESSAGES = 12;

const VALID_MEMBERS = new Set<MembersFilter>(['all', 'members', 'f2p']);

interface ChatRequestBody {
  messages?: unknown;
  cashStack?: number | null;
  members?: MembersFilter;
  accountName?: string;
  agentMode?: boolean;
}

async function loadScopedPersonalSummary(
  accountName: string
): Promise<FlipbotPersonalSummary | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  try {
    let query = supabase
      .from('trade_matches')
      .select(
        'id, account_name, item_id, item_name, quantity, buy_cost_total, sell_net_total, net_profit, status, opened_at, closed_at'
      )
      .in('status', ['matched', 'confirmed'])
      .order('closed_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1000);

    const trimmedAccount = accountName.trim();
    if (trimmedAccount && trimmedAccount.toLowerCase() !== 'all') {
      query = query.eq('account_name', trimmedAccount);
    }

    const { data, error } = await query;
    if (error || !Array.isArray(data) || data.length === 0) {
      return null;
    }

    const rows = data as Array<
      TradeMatchLearningRow & { quantity?: number | string | null; closed_at?: string | null }
    >;
    const profile = aggregatePersonalFlipHistory(rows);

    const topWinners = Object.values(profile.byItemId)
      .sort((a, b) => b.totalRealizedProfit - a.totalRealizedProfit)
      .slice(0, 6)
      .map((s) => ({
        itemName: s.itemName,
        flips: s.flipCount,
        totalProfit: s.totalRealizedProfit,
        winRatePct: s.rawWinRatePct,
      }));

    const recentFlips = rows.slice(0, 8).map((r) => ({
      itemName: r.item_name?.trim() || `Item #${r.item_id}`,
      quantity: Number(r.quantity ?? 0),
      netProfit: Number(r.net_profit ?? 0),
      closedAt: r.closed_at ?? '',
    }));

    const worstItems = Object.values(profile.byItemId)
      .filter((s) => s.totalRealizedProfit < 0)
      .sort((a, b) => a.totalRealizedProfit - b.totalRealizedProfit)
      .slice(0, 3)
      .map((s) => ({
        itemName: s.itemName,
        flips: s.flipCount,
        totalProfit: s.totalRealizedProfit,
        winRatePct: s.rawWinRatePct,
      }));

    return {
      accountScope: trimmedAccount || 'all',
      totalMatches: profile.totalMatchesAnalyzed,
      uniqueItems: profile.uniqueItemsFlipped,
      globalWinRatePct: profile.globalWinRatePct,
      totalRealizedProfit: profile.totalRealizedProfit,
      avgRoiPct: profile.avgRoiPct,
      worstItems,
      topWinners,
      recentFlips,
    };
  } catch {
    return null;
  }
}

function pickRelevantScreenersForQuery(latestUserMessage: string): WikiListId[] {
  const lower = latestUserMessage.toLowerCase();
  const extra: WikiListId[] = [];
  if (/starter|50k|500k|beginner|small stack|low cash/.test(lower)) {
    extra.push('starter_flips');
  }
  if (/dump|crash|oversold|dip|lows|drop|discount/.test(lower)) {
    extra.push('dumps_24h', 'oversold_dip', 'price_dip');
  }
  if (/high margin|big margin|wide|whale|high ticket/.test(lower)) {
    extra.push('high_margin');
  }
  if (/bulk|high vol|volume|fast|consumable|rune|arrow/.test(lower)) {
    extra.push('bulk_margin', 'high_volume');
  }
  if (/spike|surge|pump|momentum|bounce|recover/.test(lower)) {
    extra.push('spikes', 'volume_spike', 'momentum_recovery');
  }
  if (/f2p|free to play/.test(lower)) {
    extra.push('f2p');
  }
  if (/overnight|sleep|8h|12h|stable|safe/.test(lower)) {
    extra.push('stable_flips', 'overnight');
  }
  return Array.from(new Set(extra)).slice(0, 3);
}

export async function POST(req: NextRequest) {
  const auth = await enforceSensitiveRouteAuth({ method: req.method, headers: req.headers });
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, message: auth.message },
      { status: auth.status, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const clientIp = getClientIp(req.headers);
  const ipRate = checkApiRateLimit('ai-chat-ip', clientIp, {
    limit: CHAT_IP_LIMIT,
    windowMs: CHAT_IP_WINDOW_MS,
  });
  if (!ipRate.allowed) {
    return NextResponse.json(
      {
        error: 'RATE_LIMITED',
        message: 'Too many Flipbot messages. Please wait a couple of minutes.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(ipRate.retryAfterSeconds),
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  const globalRate = checkApiRateLimit('ai-chat-global', 'global', {
    limit: CHAT_GLOBAL_LIMIT,
    windowMs: CHAT_GLOBAL_WINDOW_MS,
  });
  if (!globalRate.allowed) {
    return NextResponse.json(
      {
        error: 'RATE_LIMITED',
        message: 'Hourly Flipbot quota ceiling reached. Please try again shortly.',
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(globalRate.retryAfterSeconds),
          'Cache-Control': 'private, no-store',
        },
      }
    );
  }

  const kiloKey = process.env.KILO_API_KEY?.trim() || '';
  const geminiKey = process.env.GEMINI_API_KEY?.trim() || '';
  if (!kiloKey && !geminiKey) {
    return NextResponse.json(
      {
        error: 'AI_PROVIDER_NOT_CONFIGURED',
        message: 'Set KILO_API_KEY (preferred) or GEMINI_API_KEY on the server.',
      },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  let body: ChatRequestBody;
  try {
    const raw: unknown = await req.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
    }
    body = raw as ChatRequestBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return NextResponse.json({ error: 'messages must be a non-empty array' }, { status: 400 });
  }

  const messages: FlipbotChatMessage[] = [];
  for (const entry of body.messages.slice(-MAX_HISTORY_MESSAGES)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return NextResponse.json({ error: 'Invalid message entry' }, { status: 400 });
    }
    const rec = entry as Record<string, unknown>;
    if (rec.role !== 'user' && rec.role !== 'assistant') {
      return NextResponse.json({ error: 'Message role must be "user" or "assistant"' }, { status: 400 });
    }
    if (typeof rec.content !== 'string' || !rec.content.trim()) {
      return NextResponse.json({ error: 'Message content must be a non-empty string' }, { status: 400 });
    }
    messages.push({
      role: rec.role,
      content: rec.content.trim().slice(0, MAX_MESSAGE_CONTENT_LEN),
    });
  }

  if (messages[messages.length - 1]?.role !== 'user') {
    return NextResponse.json({ error: 'Latest message must be from role "user"' }, { status: 400 });
  }

  let cashStack: number | null = null;
  if (body.cashStack !== undefined && body.cashStack !== null) {
    if (
      typeof body.cashStack !== 'number' ||
      !Number.isSafeInteger(body.cashStack) ||
      body.cashStack <= 0
    ) {
      return NextResponse.json(
        { error: 'cashStack must be a positive safe integer or null' },
        { status: 400 }
      );
    }
    cashStack = body.cashStack;
  }

  const members: MembersFilter = body.members ?? 'all';
  if (!VALID_MEMBERS.has(members)) {
    return NextResponse.json({ error: 'members must be all, members, or f2p' }, { status: 400 });
  }

  const requestedAccount =
    typeof body.accountName === 'string' && body.accountName.trim()
      ? body.accountName.trim().slice(0, 64)
      : '';

  try {
    const supabase = getSupabaseAdmin();
    const [snapshot, syncSettings, storedMemory, learnedProfile] = await Promise.all([
      fetchMarketSnapshot(),
      loadFuSyncSettings(supabase),
      loadFlipbotMemory(supabase),
      loadFlipbotLearnedProfile(supabase),
    ]);

    const effectiveAccount =
      requestedAccount || syncSettings.allowedAccounts[0] || 'r umbl';
    const personalSummary = await loadScopedPersonalSummary(effectiveAccount);

    const latestUserMsg = messages[messages.length - 1].content;

    let activeMemory = storedMemory;
    let memoryAck: string | null = null;
    const memoryCommands = extractMemoryCommands(latestUserMsg);
    if (hasMemoryCommands(memoryCommands)) {
      const applied = applyMemoryCommands(storedMemory, memoryCommands, new Date().toISOString());
      activeMemory = applied.memory;
      if (applied.changed && supabase) {
        try {
          await saveFlipbotMemory(supabase, applied.memory);
        } catch (memErr) {
          console.warn(
            'Flipbot memory save failed:',
            memErr instanceof Error ? memErr.message : 'unknown error'
          );
        }
      }
      if (memoryCommands.rest.trim().length === 0) {
        if (applied.cleared) {
          memoryAck = 'Memory cleared.';
        } else {
          const parts: string[] = [];
          if (applied.added.length > 0) parts.push(`Noted: ${applied.added.join('; ')}.`);
          if (applied.removed.length > 0) parts.push(`Forgotten: ${applied.removed.join('; ')}.`);
          memoryAck = parts.length > 0 ? parts.join(' ') : null;
        }
      }
    }
    const memoryBlock = buildMemoryPromptBlock(activeMemory);
    const learnedBlock = buildLearnedPromptBlock(learnedProfile);
    const marketToday = computeMarketTodayReading(snapshot.items);

    const memberFiltered = snapshot.items.filter((item) => {
      if (members === 'members' && !item.members) return false;
      if (members === 'f2p' && item.members) return false;
      return true;
    });

    const mentionedItems = extractMentionedMarketItems(latestUserMsg, snapshot.items, 8);

    const topPicks: MarketItem[] = memberFiltered
      .filter(
        (item) =>
          item.netMargin > 0 &&
          item.volume1h >= 10 &&
          (cashStack === null || item.buyPrice <= cashStack)
      )
      .slice(0, 15);

    const extraScreenerIds = pickRelevantScreenersForQuery(latestUserMsg);
    const wantsArb = /arb|set|decant|recipe|convert|unpack|box/.test(latestUserMsg.toLowerCase());
    const screenerExtras: Record<string, readonly PublicBriefItemRow[]> = {};
    const extraMarketItems: MarketItem[] = [];
    const byId = new Map(snapshot.items.map((i) => [i.id, i]));

    let topArbitrage;
    if (extraScreenerIds.length > 0 || wantsArb) {
      const brief = buildPublicMarketBrief(
        { ...snapshot, items: memberFiltered },
        {
          cash: cashStack,
          limit: 8,
          screenerIds: extraScreenerIds,
        }
      );
      for (const sec of brief.screeners) {
        screenerExtras[sec.id] = sec.items;
        for (const row of sec.items) {
          const full = byId.get(row.id);
          if (full) extraMarketItems.push(full);
        }
      }
      if (wantsArb) {
        topArbitrage = brief.topArbitrage.slice(0, 6);
      }
    }

    const systemInstruction = [
      buildFlipbotSystemInstruction(syncSettings.flipbotSystemPrompt),
      learnedBlock,
      memoryBlock,
    ]
      .filter(Boolean)
      .join('\n\n');
    const intent =
      body.agentMode === true ? 'deep' : classifyFlipbotIntent(latestUserMsg);
    const marginThreshold = parseMarginThreshold(latestUserMsg);
    const thresholdPicks = marginThreshold !== null
      ? pickMarginThresholdMatches(memberFiltered, marginThreshold, cashStack)
      : null;
    const promptInput = buildFlipbotChatInput({
      messages,
      snapshot,
      marketToday,
      mentionedItems,
      topPicks,
      screenerExtras,
      topArbitrage,
      personalSummary,
      cashStack,
      members,
      thresholdPicks,
    });

    let reply: string | null = memoryAck;
    let replyModel = '';
    const lightSystem = [buildFlipbotLightSystemInstruction(), learnedBlock, memoryBlock]
      .filter(Boolean)
      .join('\n\n');
    const lightInput = buildFlipbotLightInput(messages);

    if (reply === null && kiloKey) {
      try {
        const kiloRes = await callKiloStrategist({
          mode: intent === 'light' ? 'flipbot_light' : 'flipbot_chat',
          apiKey: kiloKey,
          messages:
            intent === 'light'
              ? [
                  { role: 'system', content: lightSystem },
                  { role: 'user', content: lightInput },
                ]
              : [
                  { role: 'system', content: systemInstruction },
                  { role: 'user', content: promptInput },
                ],
          timeoutMs: GEMINI_CHAT_TIMEOUT_MS,
        });
        reply = kiloRes.text;
        replyModel = kiloRes.model;
      } catch (kiloErr) {
        const kiloMsg = kiloErr instanceof Error ? kiloErr.message : 'Kilo gateway failed';
        console.warn('Flipbot Kilo gateway failed, trying Gemini fallback:', kiloMsg);
        if (!geminiKey) throw kiloErr;
      }
    }

    if (reply === null) {
      const geminiRes = await callGeminiFast({
        apiKey: geminiKey,
        model: getDefaultGeminiModel(),
        systemInstruction: intent === 'light' ? lightSystem : systemInstruction,
        input: intent === 'light' ? lightInput : promptInput,
        maxOutputTokens: intent === 'light' ? 300 : 1600,
        timeoutMs: GEMINI_CHAT_TIMEOUT_MS,
      });
      reply = geminiRes.text;
      replyModel = geminiRes.modelUsed;
    }

    const referencedItems = selectReferencedItems(
      reply,
      mentionedItems,
      topPicks,
      extraMarketItems,
      8
    );

    return NextResponse.json(
      {
        reply,
        model: replyModel,
        referencedItems,
        marketRegime: marketToday.regime,
      },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Flipbot chat failed';
    console.error('POST /api/ai/chat failed:', rawMsg);
    const timedOut = rawMsg.includes('timed out') || rawMsg.includes('TimeoutError');
    return NextResponse.json(
      {
        error: timedOut ? 'AI_CHAT_TIMEOUT' : 'AI_CHAT_FAILED',
        message: timedOut
          ? 'Flipbot timed out waiting for the AI provider. Please retry.'
          : 'Could not generate a Flipbot reply. Check KILO_API_KEY/GEMINI_API_KEY and try again.',
      },
      { status: timedOut ? 504 : 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
