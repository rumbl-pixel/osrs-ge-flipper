import type { SupabaseClient } from '@supabase/supabase-js';

export const FLIPBOT_MEMORY_KEY = 'flipbot_memory';
export const MAX_MEMORY_FACTS = 40;
export const MAX_FACT_LEN = 240;
export const MEMORY_PROMPT_FACT_LIMIT = 15;
export const MEMORY_PROMPT_CHAR_LIMIT = 1400;

export interface FlipbotMemoryFact {
  id: string;
  text: string;
  createdAt: string;
}

export interface FlipbotMemory {
  facts: FlipbotMemoryFact[];
  updatedAt: string | null;
}

export const EMPTY_FLIPBOT_MEMORY: FlipbotMemory = { facts: [], updatedAt: null };

export interface MemoryCommands {
  remember: string[];
  forget: string[];
  forgetAll: boolean;
  /** The message with the memory command text removed; empty when pure command. */
  rest: string;
}

const REMEMBER_PATTERNS: RegExp[] = [
  /\bremember(?: that| this)?[:,]?\s+(.+)/i,
  /\bfrom now on[:,]?\s+(.+)/i,
  /\bgoing forward[:,]?\s+(.+)/i,
  /\bnote that\s+(.+)/i,
  /\bmy preference is\s+(.+)/i,
];

const FORGET_ONE_PATTERN = /\bforget(?: that| about)?[:,]?\s+(.+)/i;
const FORGET_ALL_PATTERN = /\bforget (?:everything|all(?: of)? (?:that|it)|all memory)\b/i;

function cleanFact(raw: string): string {
  const firstClause = raw.split(/\?|;|\s+[—–]\s+/)[0] ?? raw;
  return firstClause
    .replace(/\s+/g, ' ')
    .replace(/^that\s+/i, '')
    .replace(/[\s.!?]+$/, '')
    .trim()
    .slice(0, MAX_FACT_LEN);
}

function stripSpans(message: string, spans: readonly string[]): string {
  let rest = message;
  for (const span of spans) {
    if (!span) continue;
    const idx = rest.toLowerCase().indexOf(span.toLowerCase());
    if (idx >= 0) rest = `${rest.slice(0, idx)} ${rest.slice(idx + span.length)}`;
  }
  return rest.replace(/[\s.!?,;:—–-]+/g, ' ').trim();
}

/**
 * Deterministically pulls explicit memory instructions out of a user message.
 * No LLM involved: only literal "remember/from now on/always/forget" phrasings.
 */
export function extractMemoryCommands(message: string): MemoryCommands {
  const empty: MemoryCommands = { remember: [], forget: [], forgetAll: false, rest: message ?? '' };
  if (!message || typeof message !== 'string') return empty;

  const consumed: string[] = [];
  const result: MemoryCommands = { remember: [], forget: [], forgetAll: false, rest: '' };

  const forgetAllMatch = FORGET_ALL_PATTERN.exec(message);
  if (forgetAllMatch) {
    result.forgetAll = true;
    consumed.push(forgetAllMatch[0]);
  } else {
    const forgetMatch = FORGET_ONE_PATTERN.exec(message);
    if (forgetMatch) {
      const fact = cleanFact(forgetMatch[1]);
      if (fact.length >= 3) {
        result.forget.push(fact);
        consumed.push(forgetMatch[0].slice(0, forgetMatch[0].length - forgetMatch[1].length), fact);
      }
    }

    for (const pattern of REMEMBER_PATTERNS) {
      const match = pattern.exec(message);
      if (!match) continue;
      const fact = cleanFact(match[1]);
      if (fact.length >= 3) {
        result.remember.push(fact);
        consumed.push(match[0].slice(0, match[0].length - match[1].length), fact);
      }
      break;
    }
  }

  result.rest = stripSpans(message, consumed);
  return result;
}

export function hasMemoryCommands(commands: MemoryCommands): boolean {
  return commands.forgetAll || commands.remember.length > 0 || commands.forget.length > 0;
}

export function normalizeMemory(raw: unknown): FlipbotMemory {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...EMPTY_FLIPBOT_MEMORY };
  }
  const record = raw as Record<string, unknown>;
  const rawFacts = Array.isArray(record.facts) ? record.facts : [];
  const facts: FlipbotMemoryFact[] = [];
  const seen = new Set<string>();
  for (const entry of rawFacts) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? cleanFact(rec.text) : '';
    if (text.length < 3) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push({
      id: typeof rec.id === 'string' && rec.id ? rec.id : key,
      text,
      createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date(0).toISOString(),
    });
  }
  return {
    facts: facts.slice(-MAX_MEMORY_FACTS),
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null,
  };
}

export interface ApplyMemoryResult {
  memory: FlipbotMemory;
  added: string[];
  removed: string[];
  cleared: boolean;
  changed: boolean;
}

export function applyMemoryCommands(
  memory: FlipbotMemory,
  commands: MemoryCommands,
  nowIso: string
): ApplyMemoryResult {
  if (!hasMemoryCommands(commands)) {
    return { memory, added: [], removed: [], cleared: false, changed: false };
  }
  if (commands.forgetAll) {
    return {
      memory: { facts: [], updatedAt: nowIso },
      added: [],
      removed: memory.facts.map((f) => f.text),
      cleared: true,
      changed: memory.facts.length > 0,
    };
  }

  let facts = [...memory.facts];
  const removed: string[] = [];

  for (const target of commands.forget) {
    const key = target.toLowerCase();
    const matches = facts.filter((f) => f.text.toLowerCase().includes(key));
    if (matches.length === 0) continue;
    for (const m of matches) removed.push(m.text);
    facts = facts.filter((f) => !f.text.toLowerCase().includes(key));
  }

  const added: string[] = [];
  for (const fact of commands.remember) {
    const key = fact.toLowerCase();
    if (facts.some((f) => f.text.toLowerCase() === key)) continue;
    facts.push({
      id: `${Date.now().toString(36)}-${facts.length}-${Math.random().toString(36).slice(2, 6)}`,
      text: fact,
      createdAt: nowIso,
    });
    added.push(fact);
  }

  if (facts.length > MAX_MEMORY_FACTS) {
    facts = facts.slice(-MAX_MEMORY_FACTS);
  }

  const changed = added.length > 0 || removed.length > 0;
  return {
    memory: changed ? { facts, updatedAt: nowIso } : memory,
    added,
    removed,
    cleared: false,
    changed,
  };
}

export function buildMemoryPromptBlock(memory: FlipbotMemory): string {
  if (memory.facts.length === 0) return '';
  const lines: string[] = [];
  let chars = 0;
  const recent = [...memory.facts].reverse();
  for (const fact of recent) {
    if (lines.length >= MEMORY_PROMPT_FACT_LIMIT) break;
    if (chars + fact.text.length > MEMORY_PROMPT_CHAR_LIMIT) break;
    lines.push(`- ${fact.text}`);
    chars += fact.text.length;
  }
  if (lines.length === 0) return '';
  lines.reverse();
  return [
    'PERSISTENT USER MEMORY (stated by the user in earlier sessions; apply unless the current message contradicts it, and do not repeat it back unless relevant):',
    ...lines,
  ].join('\n');
}

export async function loadFlipbotMemory(supabase: SupabaseClient | null): Promise<FlipbotMemory> {
  if (!supabase) return { ...EMPTY_FLIPBOT_MEMORY };
  try {
    const { data, error } = await supabase
      .from('app_settings')
      .select('value, updated_at')
      .eq('key', FLIPBOT_MEMORY_KEY)
      .maybeSingle();
    if (error || !data) return { ...EMPTY_FLIPBOT_MEMORY };
    const memory = normalizeMemory(data.value);
    return {
      ...memory,
      updatedAt:
        typeof data.updated_at === 'string' ? data.updated_at : memory.updatedAt,
    };
  } catch {
    return { ...EMPTY_FLIPBOT_MEMORY };
  }
}

export async function saveFlipbotMemory(
  supabase: SupabaseClient,
  memory: FlipbotMemory
): Promise<void> {
  const { error } = await supabase.from('app_settings').upsert(
    {
      key: FLIPBOT_MEMORY_KEY,
      value: {
        facts: memory.facts,
        updatedAt: memory.updatedAt,
      },
      updated_at: memory.updatedAt ?? new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
  if (error) {
    throw new Error(`Failed to save Flipbot memory: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Learned profile ("Learn & Refresh")
// ---------------------------------------------------------------------------

export const FLIPBOT_LEARNING_KEY = 'flipbot_learning';
export const LEARNED_AFFINITY_THRESHOLD = 5;
export const MAX_LEARNED_ITEMS = 20;
export const MAX_LEARNED_SYMBOLS = 8;

/**
 * A deterministic, persisted summary of what the user's own flip history says
 * about how Flipbot should advise them. Built only from aggregate trade stats
 * (win rate, ROI, realized profit) — never from an LLM.
 */
export interface FlipbotLearnedProfile {
  learnedAt: string;
  /** Personal trades analyzed to derive this profile. */
  tradesAnalyzed: number;
  /** How many distinct items contributed a positive/negative signal. */
  itemsLearned: number;
  /** All-time personal win rate across analyzed trades (%). */
  globalWinRatePct: number | null;
  avgRoiPct: number | null;
  totalRealizedProfit: number;
  /** Medians for fill time of the user's wins/losses (minutes). */
  avgFillMinutes: number | null;
  /** Items to bias toward, ranked by positive affinity delta. */
  favorites: FlipbotLearnedItem[];
  /** Items to bias against, ranked by negative affinity delta. */
  avoid: FlipbotLearnedItem[];
  epochs: number;
}

export interface FlipbotLearnedItem {
  itemId: number;
  itemName: string;
  flipCount: number;
  winRatePct: number;
  avgRoiPct: number;
  totalRealizedProfit: number;
  affinity: number;
}

export const EMPTY_FLIPBOT_LEARNING: FlipbotLearnedProfile = {
  learnedAt: '',
  tradesAnalyzed: 0,
  itemsLearned: 0,
  globalWinRatePct: null,
  avgRoiPct: null,
  totalRealizedProfit: 0,
  avgFillMinutes: null,
  favorites: [],
  avoid: [],
  epochs: 0,
};

interface LearnInputItem {
  itemId: number;
  itemName: string;
  flipCount: number;
  rawWinRatePct: number;
  avgRoiPct: number;
  totalRealizedProfit: number;
  affinityScoreDelta: number;
  medianFillMinutes?: number | null;
}

interface LearnInputProfile {
  totalMatchesAnalyzed: number;
  globalWinRatePct: number | null;
  avgRoiPct: number | null;
  totalRealizedProfit: number;
  byItemId: Record<number, LearnInputItem>;
}

/**
 * Derives the learned profile from a personal flip-history aggregate. Pure and
 * deterministic so it is unit-testable and identical on every run for the same
 * history. `epochs` increments each time the user clicks Learn so the UI can
 * tell a fresh learn apart from a stale one.
 */
export function buildLearnedProfile(
  profile: LearnInputProfile,
  previousEpochs = 0,
  nowIso: string = new Date().toISOString()
): FlipbotLearnedProfile {
  const items = Object.values(profile.byItemId);
  const favorites: FlipbotLearnedItem[] = [];
  const avoid: FlipbotLearnedItem[] = [];
  let fillSamples = 0;
  let fillSum = 0;

  for (const item of items) {
    const learned: FlipbotLearnedItem = {
      itemId: item.itemId,
      itemName: item.itemName,
      flipCount: item.flipCount,
      winRatePct: Number(item.rawWinRatePct.toFixed(1)),
      avgRoiPct: Number(item.avgRoiPct.toFixed(2)),
      totalRealizedProfit: item.totalRealizedProfit,
      affinity: Number(item.affinityScoreDelta.toFixed(2)),
    };
    if (item.medianFillMinutes !== null && item.medianFillMinutes !== undefined) {
      fillSum += item.medianFillMinutes;
      fillSamples += 1;
    }
    if (learned.affinity >= LEARNED_AFFINITY_THRESHOLD) favorites.push(learned);
    else if (learned.affinity <= -LEARNED_AFFINITY_THRESHOLD) avoid.push(learned);
  }

  favorites.sort((a, b) => b.affinity - a.affinity || b.totalRealizedProfit - a.totalRealizedProfit);
  avoid.sort((a, b) => a.affinity - b.affinity || a.totalRealizedProfit - b.totalRealizedProfit);

  const topFavorites = favorites.slice(0, MAX_LEARNED_SYMBOLS);
  const topAvoid = avoid.slice(0, MAX_LEARNED_SYMBOLS);

  return {
    learnedAt: nowIso,
    tradesAnalyzed: profile.totalMatchesAnalyzed,
    itemsLearned: items.length,
    globalWinRatePct: profile.globalWinRatePct,
    avgRoiPct: profile.avgRoiPct,
    totalRealizedProfit: profile.totalRealizedProfit,
    avgFillMinutes: fillSamples > 0 ? Math.round(fillSum / fillSamples) : null,
    favorites: topFavorites,
    avoid: topAvoid,
    epochs: items.length > 0 ? previousEpochs + 1 : previousEpochs,
  };
}

export function normalizeLearnedProfile(raw: unknown): FlipbotLearnedProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...EMPTY_FLIPBOT_LEARNING };
  }
  const rec = raw as Record<string, unknown>;
  const readItems = (val: unknown): FlipbotLearnedItem[] => {
    if (!Array.isArray(val)) return [];
    const out: FlipbotLearnedItem[] = [];
    for (const entry of val) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      const itemId = Number(e.itemId);
      if (!Number.isInteger(itemId) || itemId <= 0) continue;
      out.push({
        itemId,
        itemName: typeof e.itemName === 'string' ? e.itemName.slice(0, 120) : `Item #${itemId}`,
        flipCount: Number(e.flipCount) || 0,
        winRatePct: Number(e.winRatePct) || 0,
        avgRoiPct: Number(e.avgRoiPct) || 0,
        totalRealizedProfit: Number(e.totalRealizedProfit) || 0,
        affinity: Number(e.affinity) || 0,
      });
    }
    return out.slice(0, MAX_LEARNED_ITEMS);
  };
  const numOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  return {
    learnedAt: typeof rec.learnedAt === 'string' ? rec.learnedAt : '',
    tradesAnalyzed: Number(rec.tradesAnalyzed) || 0,
    itemsLearned: Number(rec.itemsLearned) || 0,
    globalWinRatePct: numOrNull(rec.globalWinRatePct),
    avgRoiPct: numOrNull(rec.avgRoiPct),
    totalRealizedProfit: Number(rec.totalRealizedProfit) || 0,
    avgFillMinutes: numOrNull(rec.avgFillMinutes),
    favorites: readItems(rec.favorites),
    avoid: readItems(rec.avoid),
    epochs: Number(rec.epochs) || 0,
  };
}

/** Builds the advisor prompt block describing learned behavior. */
export function buildLearnedPromptBlock(profile: FlipbotLearnedProfile): string {
  if (!profile.learnedAt || profile.tradesAnalyzed === 0) return '';
  const lines: string[] = [];
  lines.push(
    `LEARNED FROM ${profile.tradesAnalyzed} PERSONAL TRADES (${profile.itemsLearned} items, learned ${profile.learnedAt.slice(0, 10)}):`
  );
  if (profile.globalWinRatePct !== null) {
    lines.push(`- Overall win rate: ${profile.globalWinRatePct.toFixed(0)}%`);
  }
  if (profile.avgRoiPct !== null) {
    lines.push(`- Avg net ROI per flip: ${profile.avgRoiPct.toFixed(2)}%`);
  }
  if (profile.avgFillMinutes !== null) {
    lines.push(`- Typical fill time: ${profile.avgFillMinutes} min`);
  }
  if (profile.favorites.length > 0) {
    const favs = profile.favorites
      .map((f) => `${f.itemName} (${f.flipCount}x, ${f.winRatePct.toFixed(0)}% win, ${f.avgRoiPct.toFixed(1)}% ROI)`)
      .join('; ');
    lines.push(`- User has historically profited on: ${favs}`);
  }
  if (profile.avoid.length > 0) {
    const av = profile.avoid
      .map((f) => `${f.itemName} (${f.flipCount}x, ${f.winRatePct.toFixed(0)}% win)`)
      .join('; ');
    lines.push(`- User has historically lost on: ${av}`);
  }
  lines.push(
    'Use this to favor the user\'s proven items and warn about repeat losers; do not invent figures beyond these.'
  );
  return lines.join('\n');
}

export async function loadFlipbotLearnedProfile(
  supabase: SupabaseClient | null
): Promise<FlipbotLearnedProfile> {
  if (!supabase) return { ...EMPTY_FLIPBOT_LEARNING };
  try {
    const { data, error } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', FLIPBOT_LEARNING_KEY)
      .maybeSingle();
    if (error || !data) return { ...EMPTY_FLIPBOT_LEARNING };
    return normalizeLearnedProfile(data.value);
  } catch {
    return { ...EMPTY_FLIPBOT_LEARNING };
  }
}

export async function saveFlipbotLearnedProfile(
  supabase: SupabaseClient,
  profile: FlipbotLearnedProfile
): Promise<void> {
  const { error } = await supabase.from('app_settings').upsert(
    {
      key: FLIPBOT_LEARNING_KEY,
      value: profile,
      updated_at: profile.learnedAt || new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
  if (error) {
    throw new Error(`Failed to save Flipbot learned profile: ${error.message}`);
  }
}
