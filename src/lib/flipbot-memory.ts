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
