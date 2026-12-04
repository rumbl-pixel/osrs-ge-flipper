import { GoogleGenAI } from '@google/genai';
import { evaluateArbitrageRecipes, type EvaluatedArbitrageOpportunity } from './arbitrage.ts';
import { formatGp } from './ge-math.ts';
import {
  computeMarketTodayReading,
  formatOrdinal,
  type MarketTodayReading,
} from './market-readings.ts';
import type {
  MarketItem,
  MarketSnapshotResponse,
  MembersFilter,
  SortField,
} from './types.ts';
import {
  getWikiListDef,
  matchesWikiList,
  WIKI_LIST_DEFS,
  type WikiListId,
} from './wiki-lists.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const FALLBACK_GENERATE_CONTENT_MODEL = 'gemini-3.5-flash-lite';

export const OSRS_TAX_GROUND_TRUTH =
  'OSRS GE Tax: 2% on sells (floored per item), capped at 5,000,000 GP/item, exempt under 50 GP/item, and 0 tax on all 47 official tax-exempt item IDs (e.g., Old school bond). All net margins and ROIs shown are strictly post-tax (Net Margin = Sell - Tax - Buy).';

export const PUBLIC_BRIEF_SCREENERS: readonly WikiListId[] = [
  'top_picks',
  'starter_flips',
  'high_margin',
  'price_dip',
  'dumps_24h',
  'bulk_margin',
  'high_volume',
  'spikes',
  'volume_spike',
  'oversold_dip',
  'f2p',
];

export interface PublicBriefItemRow {
  id: number;
  name: string;
  icon: string;
  members: boolean;
  buyPrice: number;
  sellPrice: number;
  tax: number;
  netMargin: number;
  roiPct: number;
  buyLimit: number | null;
  potential4hProfit: number | null;
  volume1h: number;
  volume24h: number;
  change24hPct: number | null;
  score: number;
  tier: MarketItem['tier'];
}

export interface PublicBriefScreenerSection {
  id: WikiListId;
  label: string;
  description: string;
  totalMatching: number;
  items: PublicBriefItemRow[];
}

export interface PublicBriefArbitrageRow {
  id: string;
  name: string;
  category: EvaluatedArbitrageOpportunity['recipe']['category'];
  inputCost: number;
  outputNet: number;
  outputTax: number;
  netProfit: number;
  roiPct: number;
  bottleneckVol1h: number;
  note: string;
}

export interface PublicMarketBrief {
  generatedAt: string;
  snapshotUpdatedAt: string;
  totalTradeableItems: number;
  taxRule: string;
  filters: {
    cash: number | null;
    query: string | null;
    screener: WikiListId | null;
    limit: number;
  };
  marketToday: MarketTodayReading;
  searchMatches: PublicBriefItemRow[];
  screeners: PublicBriefScreenerSection[];
  topArbitrage: PublicBriefArbitrageRow[];
}

export interface BuildPublicBriefOptions {
  cash?: number | null;
  query?: string | null;
  screener?: WikiListId | null;
  limit?: number;
  screenerIds?: readonly WikiListId[];
}

function toBriefItem(item: MarketItem): PublicBriefItemRow {
  return {
    id: item.id,
    name: item.name,
    icon: item.icon,
    members: item.members,
    buyPrice: item.buyPrice,
    sellPrice: item.sellPrice,
    tax: item.tax,
    netMargin: item.netMargin,
    roiPct: Number(item.roiPct.toFixed(2)),
    buyLimit: item.buyLimit,
    potential4hProfit: item.potential4hProfit,
    volume1h: item.volume1h,
    volume24h: item.volume24h,
    change24hPct: item.change24hPct !== null ? Number(item.change24hPct.toFixed(2)) : null,
    score: item.score,
    tier: item.tier,
  };
}

function sortMarketItems(
  items: MarketItem[],
  sortBy: SortField,
  sortDir: 'desc' | 'asc'
): MarketItem[] {
  const dir = sortDir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    let va: number;
    let vb: number;
    switch (sortBy) {
      case 'netMargin':
        va = a.netMargin;
        vb = b.netMargin;
        break;
      case 'roiPct':
        va = a.roiPct;
        vb = b.roiPct;
        break;
      case 'volume1h':
        va = a.volume1h;
        vb = b.volume1h;
        break;
      case 'change24hPct':
        va = a.change24hPct ?? (dir === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
        vb = b.change24hPct ?? (dir === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
        break;
      case 'potential4hProfit':
        va = a.potential4hProfit ?? -1;
        vb = b.potential4hProfit ?? -1;
        break;
      case 'score':
      default:
        va = a.score;
        vb = b.score;
        break;
    }
    if (va !== vb) return (va - vb) * dir;
    return b.volume1h - a.volume1h;
  });
}

export function parsePublicScreenerId(raw: string | null | undefined): WikiListId | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase() as WikiListId;
  if (normalized === 'watchlist') return null;
  const exists = WIKI_LIST_DEFS.some((d) => d.id === normalized);
  return exists ? normalized : null;
}

export function buildPublicMarketBrief(
  snapshot: MarketSnapshotResponse,
  opts?: BuildPublicBriefOptions
): PublicMarketBrief {
  const cash =
    typeof opts?.cash === 'number' && Number.isSafeInteger(opts.cash) && opts.cash > 0
      ? opts.cash
      : null;
  const query = opts?.query?.trim() ? opts.query.trim().slice(0, 80) : null;
  const screener = opts?.screener ?? null;
  const limit = Math.max(1, Math.min(50, Math.floor(opts?.limit ?? (screener || query ? 25 : 10))));

  const marketToday = computeMarketTodayReading(snapshot.items);
  const cashFiltered =
    cash !== null ? snapshot.items.filter((item) => item.buyPrice <= cash) : snapshot.items;

  // Optional item lookup (?q=)
  let searchMatches: PublicBriefItemRow[] = [];
  if (query) {
    const qLower = query.toLowerCase();
    const numericId = /^\d+$/.test(qLower) ? Number(qLower) : null;
    const matched = cashFiltered.filter(
      (item) =>
        (numericId !== null && item.id === numericId) ||
        item.name.toLowerCase().includes(qLower)
    );
    matched.sort((a, b) => {
      const aExact = a.name.toLowerCase() === qLower ? 1 : 0;
      const bExact = b.name.toLowerCase() === qLower ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      const aStarts = a.name.toLowerCase().startsWith(qLower) ? 1 : 0;
      const bStarts = b.name.toLowerCase().startsWith(qLower) ? 1 : 0;
      if (aStarts !== bStarts) return bStarts - aStarts;
      return b.volume24h - a.volume24h || b.score - a.score;
    });
    searchMatches = matched.slice(0, limit).map(toBriefItem);
  }

  const emptyWatchlist = new Set<number>();
  const targetScreenerIds = screener
    ? [screener]
    : opts?.screenerIds ?? PUBLIC_BRIEF_SCREENERS;

  const screeners: PublicBriefScreenerSection[] = targetScreenerIds.map((listId) => {
    const def = getWikiListDef(listId);
    const matching = cashFiltered.filter((item) => matchesWikiList(item, listId, emptyWatchlist));
    const sorted = sortMarketItems(matching, def.defaultSortBy, def.defaultSortDir);
    return {
      id: def.id,
      label: def.label,
      description: def.description,
      totalMatching: matching.length,
      items: sorted.slice(0, limit).map(toBriefItem),
    };
  });

  const arbAll = evaluateArbitrageRecipes(snapshot.items).filter(
    (opp) =>
      opp.netProfit > 0 &&
      opp.bottleneckVol1h >= 5 &&
      (cash === null || opp.inputCost <= cash)
  );
  const topArbitrage: PublicBriefArbitrageRow[] = arbAll
    .slice(0, Math.min(limit, 12))
    .map((opp) => ({
      id: opp.recipe.id,
      name: opp.recipe.name,
      category: opp.recipe.category,
      inputCost: opp.inputCost,
      outputNet: opp.outputNet,
      outputTax: opp.outputTax,
      netProfit: opp.netProfit,
      roiPct: Number(opp.roiPct.toFixed(2)),
      bottleneckVol1h: opp.bottleneckVol1h,
      note: opp.recipe.note,
    }));

  return {
    generatedAt: new Date().toISOString(),
    snapshotUpdatedAt: snapshot.updatedAt,
    totalTradeableItems: snapshot.totalItems,
    taxRule: OSRS_TAX_GROUND_TRUTH,
    filters: {
      cash,
      query,
      screener,
      limit,
    },
    marketToday,
    searchMatches,
    screeners,
    topArbitrage,
  };
}

function formatPctSigned(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(1)}%`;
}

function formatItemsMarkdownTable(items: readonly PublicBriefItemRow[]): string[] {
  if (items.length === 0) return ['_No items matched current filters._'];
  const lines = [
    '| Item | ID | Buy (GP) | Sell (GP) | 2% Tax | Net Margin | ROI | 4h Limit | 1h Vol | 24h Vol | 24h Chg | Score |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const it of items) {
    lines.push(
      `| ${it.name} | ${it.id} | ${it.buyPrice.toLocaleString('en-US')} | ${it.sellPrice.toLocaleString('en-US')} | ${it.tax.toLocaleString('en-US')} | ${it.netMargin >= 0 ? '+' : ''}${it.netMargin.toLocaleString('en-US')} | ${it.roiPct.toFixed(2)}% | ${it.buyLimit !== null ? it.buyLimit.toLocaleString('en-US') : '—'} | ${it.volume1h.toLocaleString('en-US')} | ${it.volume24h.toLocaleString('en-US')} | ${formatPctSigned(it.change24hPct)} | ${it.score} (${it.tier}) |`
    );
  }
  return lines;
}

export function formatPublicBriefMarkdown(brief: PublicMarketBrief): string {
  const mt = brief.marketToday;
  const lines: string[] = [
    '# OSRS Grand Exchange Live Market Brief (GE Terminal)',
    `- **Snapshot Updated:** ${brief.snapshotUpdatedAt}`,
    `- **Tradeable Items Tracked:** ${brief.totalTradeableItems.toLocaleString('en-US')}`,
    `- **Ground Truth Tax Rule:** ${brief.taxRule}`,
  ];

  if (brief.filters.cash !== null) {
    lines.push(`- **Cash Stack Filter:** <= ${formatGp(brief.filters.cash)} GP (${brief.filters.cash.toLocaleString('en-US')} GP)`);
  }
  if (brief.filters.query) {
    lines.push(`- **Item Lookup Query:** \`${brief.filters.query}\``);
  }
  if (brief.filters.screener) {
    lines.push(`- **Screener Filter:** \`${brief.filters.screener}\``);
  }

  lines.push(
    '',
    '## Market Today',
    `- **Regime:** **${mt.regime}** (${mt.deltaVsUsualPct >= 0 ? '+' : ''}${mt.deltaVsUsualPct}% vs usual, ${formatOrdinal(mt.percentile14d)} percentile)`,
    `- **Top-25 1-Cycle Profit:** ${formatGp(mt.top25CycleProfit)} GP (usual ${formatGp(mt.usualCycleProfit)} GP) · **Typical ROI:** ${mt.typicalRoiPct.toFixed(2)}%`,
    `- **Summary:** ${mt.summary}`
  );

  if (brief.filters.query) {
    lines.push('', `## Item Search Results for "${brief.filters.query}" (${brief.searchMatches.length})`);
    lines.push(...formatItemsMarkdownTable(brief.searchMatches));
  }

  for (const sec of brief.screeners) {
    lines.push(
      '',
      `## ${sec.label} (\`${sec.id}\`) — ${sec.totalMatching.toLocaleString('en-US')} matching`,
      `_${sec.description}_`,
      ...formatItemsMarkdownTable(sec.items)
    );
  }

  lines.push('', `## Top Post-Tax Arbitrage / Conversions (${brief.topArbitrage.length})`);
  if (brief.topArbitrage.length === 0) {
    lines.push('_No positive-profit arbitrage recipes matched current filters._');
  } else {
    lines.push(
      '| Recipe | Category | Input Cost | Output Net | Tax | Net Profit | ROI | Bottleneck 1h Vol |',
      '|---|---|---:|---:|---:|---:|---:|---:|'
    );
    for (const arb of brief.topArbitrage) {
      lines.push(
        `| ${arb.name} | ${arb.category} | ${arb.inputCost.toLocaleString('en-US')} | ${arb.outputNet.toLocaleString('en-US')} | ${arb.outputTax.toLocaleString('en-US')} | +${arb.netProfit.toLocaleString('en-US')} | ${arb.roiPct.toFixed(2)}% | ${arb.bottleneckVol1h.toLocaleString('en-US')} |`
      );
    }
  }

  lines.push(
    '',
    '---',
    '_Query parameters supported: `?format=md|json`, `?cash=<gp>`, `?q=<item-name-or-id>`, `?screener=<id>`, `?limit=<1..50>`._'
  );

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Fast Gemini Execution Helper (Interactions API + automatic generateContent fallback)
// ---------------------------------------------------------------------------

export function getDefaultGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export function stripMarkdownJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface CallGeminiFastOptions {
  apiKey: string;
  model?: string;
  systemInstruction: string;
  input: string;
  responseJsonSchema?: Record<string, unknown>;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export interface CallGeminiFastResult {
  text: string;
  modelUsed: string;
  usedFallback: boolean;
}

function shouldTryFallbackModel(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('not found') ||
    msg.includes('404') ||
    msg.includes('not supported') ||
    msg.includes('invalid argument') ||
    msg.includes('unsupported') ||
    msg.includes('unknown model') ||
    msg.includes('permission') ||
    msg.includes('403')
  );
}

/**
 * Invokes Gemini with low thinking depth and bounded output tokens for fast Vercel serverless
 * latency. Falls back cleanly to `client.models.generateContent` if `interactions.create`
 * fails on Vertex / AQ / AI Studio keys or unsupported endpoints.
 */
export async function callGeminiFast(opts: CallGeminiFastOptions): Promise<CallGeminiFastResult> {
  const model = opts.model?.trim() || getDefaultGeminiModel();
  const maxOutputTokens = opts.maxOutputTokens ?? 2048;
  const totalBudgetMs = opts.timeoutMs ?? 45_000;
  const startedAt = Date.now();
  const client = new GoogleGenAI({ apiKey: opts.apiKey });

  // 1. Primary path: Interactions API with low thinking_level for fast responses
  const interactionsBudgetMs = Math.min(32_000, Math.max(15_000, totalBudgetMs - 12_000));
  try {
    const interaction = await withTimeout(
      client.interactions.create(
        {
          model,
          system_instruction: opts.systemInstruction,
          input: opts.input,
          store: false,
          generation_config: {
            thinking_level: 'low',
            thinking_summaries: 'none',
            max_output_tokens: maxOutputTokens,
          },
          ...(opts.responseJsonSchema
            ? {
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: opts.responseJsonSchema,
                },
              }
            : {}),
        },
        { timeout_ms: Math.max(5_000, interactionsBudgetMs - 1_000) }
      ),
      interactionsBudgetMs,
      'Gemini interactions.create'
    );

    const text = interaction.output_text?.trim();
    if (text) {
      return { text, modelUsed: model, usedFallback: false };
    }
    throw new Error('Gemini interactions.create returned empty output_text');
  } catch (primaryErr) {
    const primaryMsg =
      primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    console.warn(
      `Gemini interactions.create (${model}) failed; trying models.generateContent fallback:`,
      primaryMsg
    );

    const remainingMs = totalBudgetMs - (Date.now() - startedAt);
    if (remainingMs < 4_000) {
      throw primaryErr;
    }

    // 2. Fallback path: models.generateContent with configured model, then the lite fallback
    const fallbackModels =
      model === FALLBACK_GENERATE_CONTENT_MODEL
        ? [FALLBACK_GENERATE_CONTENT_MODEL]
        : [model, FALLBACK_GENERATE_CONTENT_MODEL];

    let lastErr: unknown = primaryErr;
    for (const candidateModel of fallbackModels) {
      const timeLeft = totalBudgetMs - (Date.now() - startedAt);
      if (timeLeft < 3_500) break;

      try {
        const res = await withTimeout(
          client.models.generateContent({
            model: candidateModel,
            contents: opts.input,
            config: {
              systemInstruction: opts.systemInstruction,
              maxOutputTokens,
              ...(opts.responseJsonSchema
                ? {
                    responseMimeType: 'application/json',
                    responseJsonSchema: opts.responseJsonSchema,
                  }
                : {}),
              abortSignal: AbortSignal.timeout(Math.max(3_000, timeLeft - 500)),
            },
          }),
          timeLeft,
          `Gemini models.generateContent (${candidateModel})`
        );

        const text = res.text?.trim();
        if (text) {
          return { text, modelUsed: candidateModel, usedFallback: true };
        }
        throw new Error(`Gemini models.generateContent (${candidateModel}) returned empty text`);
      } catch (fbErr) {
        lastErr = fbErr;
        const fbMsg = fbErr instanceof Error ? fbErr.message : String(fbErr);
        console.warn(`Gemini models.generateContent (${candidateModel}) failed:`, fbMsg);
        if (!shouldTryFallbackModel(fbErr) && candidateModel === model) {
          // If it's a timeout or transient error on the primary model, still allow trying the lite fallback if time permits
          if (!fbMsg.includes('timed out')) {
            continue;
          }
        }
      }
    }

    throw lastErr;
  }
}

// ---------------------------------------------------------------------------
// Conversational Flipbot Chat Helpers
// ---------------------------------------------------------------------------

export interface FlipbotChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ReferencedMarketItem {
  id: number;
  name: string;
  icon: string;
  buyPrice: number;
  sellPrice: number;
  netMargin: number;
  roiPct: number;
  score: number;
}

export interface FlipbotPersonalSummary {
  accountScope: string;
  totalMatches: number;
  uniqueItems: number;
  globalWinRatePct: number | null;
  totalRealizedProfit: number;
  avgRoiPct?: number | null;
  topWinners: Array<{ itemName: string; flips: number; totalProfit: number; winRatePct: number }>;
  worstItems?: Array<{ itemName: string; flips: number; totalProfit: number; winRatePct: number }>;
  recentFlips: Array<{ itemName: string; quantity: number; netProfit: number; closedAt: string }>;
}

const OSRS_ITEM_ALIASES: ReadonlyArray<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\btbow\b/i, canonical: 'twisted bow' },
  { pattern: /\bfang\b/i, canonical: "osmumten's fang" },
  { pattern: /\bwhip\b/i, canonical: 'abyssal whip' },
  { pattern: /\bdhl\b/i, canonical: 'dragon hunter lance' },
  { pattern: /\bdhcb\b/i, canonical: 'dragon hunter crossbow' },
  { pattern: /\bags\b/i, canonical: 'armadyl godsword' },
  { pattern: /\bbgs\b/i, canonical: 'bandos godsword' },
  { pattern: /\bsgs\b/i, canonical: 'saradomin godsword' },
  { pattern: /\bzgs\b/i, canonical: 'zamorak godsword' },
  { pattern: /\bbcp\b/i, canonical: 'bandos chestplate' },
  { pattern: /\btassets\b/i, canonical: 'bandos tassets' },
  { pattern: /\bbowfa\b|\bbofa\b/i, canonical: 'bow of faerdhinen' },
  { pattern: /\bscythe\b/i, canonical: 'scythe of vitur' },
  { pattern: /\bshadow\b/i, canonical: "tumeken's shadow" },
  { pattern: /\bblowpipe\b|\bbp\b/i, canonical: 'toxic blowpipe' },
  { pattern: /\bbond\b/i, canonical: 'old school bond' },
  { pattern: /\bdwh\b/i, canonical: 'dragon warhammer' },
  { pattern: /\bclaws\b/i, canonical: 'dragon claws' },
  { pattern: /\bvw\b|\bvoidwaker\b/i, canonical: 'voidwaker' },
  { pattern: /\bsgs\b/i, canonical: 'saradomin godsword' },
  { pattern: /\bzenyte\b/i, canonical: 'zenyte shard' },
  { pattern: /\bprimordial\b|\bprims\b/i, canonical: 'primordial boots' },
  { pattern: /\bpegasian\b|\bpegs\b/i, canonical: 'pegasian boots' },
  { pattern: /\beternal boots\b/i, canonical: 'eternal boots' },
  { pattern: /\bdfs\b/i, canonical: 'dragonfire shield' },
  { pattern: /\btob\b/i, canonical: 'avernic defender hilt' },
];

const QUERY_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'when', 'where', 'which',
  'best', 'good', 'great', 'right', 'now', 'today', 'flip', 'flips', 'flipping', 'item',
  'items', 'price', 'prices', 'margin', 'margins', 'profit', 'profits', 'under', 'over',
  'above', 'below', 'around', 'about', 'check', 'show', 'give', 'tell', 'review', 'recent',
  'my', 'me', 'our', 'your', 'with', 'stack', 'cash', 'gp', 'buy', 'sell', 'offer', 'offers',
  'starter', 'dumps', 'dump', 'dip', 'dips', 'oversold', 'spike', 'spikes', 'high', 'low',
  'volume', 'bulk', 'safe', 'risky', 'overnight', 'active', 'hour', 'hours', 'should',
  'could', 'would', 'market', 'regime', 'how', 'much', 'worth', 'look', 'looking', 'into',
  'tax', 'limit', 'roi', 'f2p', 'members', 'p2p', 'umbl', 'r', 'main', 'account',
]);

export function extractMentionedMarketItems(
  message: string,
  allItems: readonly MarketItem[],
  limit = 8
): MarketItem[] {
  const lower = message.toLowerCase();
  const matched = new Map<number, { item: MarketItem; priority: number }>();

  const addMatch = (item: MarketItem, priority: number) => {
    const existing = matched.get(item.id);
    if (!existing || priority > existing.priority) {
      matched.set(item.id, { item, priority });
    }
  };

  // 1. Shorthand OSRS aliases
  for (const alias of OSRS_ITEM_ALIASES) {
    if (alias.pattern.test(lower)) {
      for (const item of allItems) {
        const nameLower = item.name.toLowerCase();
        if (nameLower === alias.canonical) {
          addMatch(item, 100);
        } else if (nameLower.startsWith(alias.canonical)) {
          addMatch(item, 90);
        }
      }
    }
  }

  // 2. Direct full item-name substring hits (prioritize longer names & higher volume)
  for (const item of allItems) {
    const nameLower = item.name.toLowerCase();
    if (nameLower.length >= 4 && lower.includes(nameLower)) {
      addMatch(item, 80 + Math.min(15, nameLower.length));
    }
  }

  // 3. Distinctive token fallback if few direct matches found
  if (matched.size < 4) {
    const tokens = Array.from(
      new Set(
        lower
          .replace(/[^a-z0-9'\s-]/g, ' ')
          .split(/\s+/)
          .filter((t) => t.length >= 4 && !QUERY_STOP_WORDS.has(t) && !/^\d+[kmb]?$/i.test(t))
      )
    );

    if (tokens.length > 0) {
      for (const item of allItems) {
        const nameLower = item.name.toLowerCase();
        let hits = 0;
        for (const tok of tokens) {
          if (nameLower.includes(tok)) hits += 1;
        }
        if (hits >= 2 || (hits === 1 && tokens.some((t) => t.length >= 6 && nameLower.includes(t)))) {
          addMatch(item, 40 + hits * 15);
        }
      }
    }
  }

  return Array.from(matched.values())
    .sort((a, b) => b.priority - a.priority || b.item.volume24h - a.item.volume24h || b.item.score - a.item.score)
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function classifyFlipbotIntent(message: string): 'light' | 'deep' {
  const text = message.trim().toLowerCase();
  if (!text) return 'light';
  if (/\d/.test(text) || text.length > 140) return 'deep';
  if (
    /\b(flip|flips|margin|margins|profit|profits|roi|buy|sell|price|prices|pick|picks|risk|risky|safe|dump|dumps|spike|spikes|arb|arbitrage|ledger|portfolio|stack|cash|volume|limit|tax|should|recommend|analy[sz]e|review|compare|best|worth|item|items|market|regime|overnight|bulk|strategy|why)\b/.test(
      text
    )
  ) {
    return 'deep';
  }
  if (OSRS_ITEM_ALIASES.some((a) => a.pattern.test(text))) return 'deep';
  return 'light';
}

export function buildFlipbotLightSystemInstruction(): string {
  return [
    'You are Flipbot, a friendly OSRS Grand Exchange flipping assistant inside GE Terminal.',
    'For small talk and greetings, reply in one short sentence. Do not include market data, verdicts, or lists unless the user asks for them.',
    'Never suggest automation, bots, or macros.',
  ].join(' ');
}

export function buildFlipbotLightInput(messages: readonly FlipbotChatMessage[]): string {
  const history = messages.slice(-6).map((m) => `${m.role === 'user' ? 'User' : 'Flipbot'}: ${m.content}`);
  return ['CONVERSATION:', ...history, '', 'Reply to the latest User message briefly.'].join('\n');
}

export function buildFlipbotSystemInstruction(customPersonaPrompt: string): string {
  const baseRules = [
    'You are Flipbot, an expert Old School RuneScape Grand Exchange flipping assistant inside GE Terminal.',
    'Display, tracking, and analysis ONLY: never suggest automation, bots, macros, or client scripts.',
    OSRS_TAX_GROUND_TRUTH,
    'Answer the user\'s latest message only. Match length to the question: greetings and simple questions get one or two sentences; no market summary unless asked.',
    'Use only numbers from the LIVE MARKET DATA JSON. Never invent prices, volumes, or ROI for items not present in it.',
    'When recommending a flip, cite live Buy GP, Sell GP, post-tax Net Margin, ROI%, 4h Buy Limit, and 1h/24h volume in one compact line per item, plus one risk note.',
    'Lead with the answer in the first line. Give at most 3 item picks, one compact line each, then at most one risk sentence.',
    'Lead with the answer in the first line. Give at most 3 item picks, one compact line each, then at most one risk sentence. No preamble, no summary of the filters you applied.',
    'A requested profit or margin (e.g. "150k") is a per-unit minimum. The engine pre-ranked the closest options in `requestedMarginMatches`; present them directly. If none reach the threshold, say so in a short clause and show the nearest below. Never lecture about market conditions in place of answering.',
    'Do not repeat the market regime, ledger, or filter rules unless the user asks about them.',
    'The personalLedger block is computed by the engine from the user\'s closed trades. When the user asks about their history, preferences, or performance, cite topWinners, worstItems, avgRoiPct, and recentFlips verbatim. Never recompute or invent stats.',
    'Never end a reply mid-sentence. If data is missing, say so in one sentence.',
  ].join(' ');

  const trimmedPersona = customPersonaPrompt.trim();
  if (!trimmedPersona) {
    return baseRules;
  }

  return [
    baseRules,
    '',
    'USER CUSTOM GEM PERSONA & STRATEGY PREFERENCES (apply style, heuristics, and strategy rules below while ALWAYS preserving the factual OSRS 2% GE tax and live-data ground-truth rules above):',
    trimmedPersona,
  ].join('\n');
}

export function parseMarginThreshold(message: string): number | null {
  const lower = message.toLowerCase();
  if (!/\b(margin|profit|make|earn|net)\b/.test(lower)) return null;

  const withUnit = /(\d+(?:[.,]\d+)?)\s*(k|m|million|thousand)\b/.exec(lower);
  if (withUnit) {
    const base = Number(withUnit[1].replace(',', '.'));
    if (!Number.isFinite(base) || base <= 0) return null;
    const unit = withUnit[2];
    const mult = unit === 'k' || unit === 'thousand' ? 1_000 : unit === 'm' || unit === 'million' ? 1_000_000 : 0;
    if (mult === 0) return null;
    return Math.round(base * mult);
  }

  const bare = /(\d{4,7})/.exec(lower.replace(/[,_]/g, ''));
  if (bare) {
    const value = Number(bare[1]);
    if (Number.isFinite(value) && value >= 100) return value;
  }
  return null;
}

export function pickMarginThresholdMatches(
  items: readonly MarketItem[],
  threshold: number,
  cashStack: number | null,
  limit = 6
): { atOrAbove: MarketItem[]; nearestBelow: MarketItem[] } {
  const affordable = items.filter(
    (item) => item.netMargin > 0 && item.volume1h >= 10 && (cashStack === null || item.buyPrice <= cashStack)
  );
  const atOrAbove = affordable
    .filter((item) => item.netMargin >= threshold)
    .sort((a, b) => b.netMargin - a.netMargin || b.volume1h - a.volume1h)
    .slice(0, limit);
  const nearestBelow = atOrAbove.length > 0
    ? []
    : affordable
        .filter((item) => item.netMargin < threshold)
        .sort((a, b) => b.netMargin - a.netMargin)
        .slice(0, 3);
  return { atOrAbove, nearestBelow };
}

export function buildFlipbotChatInput(params: {
  messages: readonly FlipbotChatMessage[];
  snapshot: MarketSnapshotResponse;
  marketToday: MarketTodayReading;
  mentionedItems: readonly MarketItem[];
  topPicks: readonly MarketItem[];
  screenerExtras: Record<string, readonly PublicBriefItemRow[]>;
  topArbitrage?: readonly PublicBriefArbitrageRow[];
  personalSummary: FlipbotPersonalSummary | null;
  cashStack: number | null;
  members: MembersFilter;
  thresholdPicks?: {
    atOrAbove: readonly MarketItem[];
    nearestBelow: readonly MarketItem[];
  } | null;
}): string {
  const latestUser = params.messages[params.messages.length - 1]?.content ?? '';
  const history = params.messages.slice(-10).map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const context = {
    snapshotUpdatedAt: params.snapshot.updatedAt,
    filters: {
      cashStackGp: params.cashStack,
      cashStackFormatted: params.cashStack ? formatGp(params.cashStack) : 'unspecified',
      members: params.members,
    },
    marketToday: {
      regime: params.marketToday.regime,
      deltaVsUsualPct: params.marketToday.deltaVsUsualPct,
      top25CycleProfitGp: params.marketToday.top25CycleProfit,
      typicalRoiPct: Number(params.marketToday.typicalRoiPct.toFixed(2)),
      percentile14d: params.marketToday.percentile14d,
      summary: params.marketToday.summary,
    },
    ...(params.personalSummary
      ? { personalLedger: params.personalSummary }
      : {}),
    ...(params.mentionedItems.length > 0
      ? { mentionedItemsLive: params.mentionedItems.map(toBriefItem) }
      : {}),
    ...(params.thresholdPicks && (params.thresholdPicks.atOrAbove.length > 0 || params.thresholdPicks.nearestBelow.length > 0)
      ? {
          requestedMarginMatches: {
            note: 'Pre-ranked by the deterministic engine against the user\'s requested profit/margin minimum. Present the closest options directly; do not re-rank or lecture.',
            atOrAboveThreshold: params.thresholdPicks.atOrAbove.map(toBriefItem),
            nearestBelowThreshold: params.thresholdPicks.nearestBelow.map(toBriefItem),
          },
        }
      : {}),
    topMarketPicks: params.topPicks.map(toBriefItem),
    ...(Object.keys(params.screenerExtras).length > 0
      ? { relevantScreeners: params.screenerExtras }
      : {}),
    ...(params.topArbitrage && params.topArbitrage.length > 0
      ? { topArbitrage: params.topArbitrage }
      : {}),
  };

  return [
    'LIVE MARKET & PORTFOLIO CONTEXT (JSON):',
    JSON.stringify(context),
    '',
    'CONVERSATION HISTORY:',
    ...history.map((m) => `${m.role === 'user' ? 'User' : 'Flipbot'}: ${m.content}`),
    '',
    `Respond directly to the user's latest message: "${latestUser}"`,
  ].join('\n');
}

export function selectReferencedItems(
  reply: string,
  mentionedItems: readonly MarketItem[],
  topPicks: readonly MarketItem[],
  extraItems: readonly MarketItem[],
  maxItems = 8
): ReferencedMarketItem[] {
  const replyLower = reply.toLowerCase();
  const byId = new Map<number, MarketItem>();

  const toRef = (item: MarketItem): ReferencedMarketItem => ({
    id: item.id,
    name: item.name,
    icon: item.icon,
    buyPrice: item.buyPrice,
    sellPrice: item.sellPrice,
    netMargin: item.netMargin,
    roiPct: Number(item.roiPct.toFixed(2)),
    score: item.score,
  });

  // 1. Items explicitly named in the bot's reply from our candidate pool
  const candidatePool = [...mentionedItems, ...topPicks, ...extraItems];
  const seenPool = new Set<number>();
  for (const item of candidatePool) {
    if (seenPool.has(item.id)) continue;
    seenPool.add(item.id);
    if (replyLower.includes(item.name.toLowerCase())) {
      byId.set(item.id, item);
      if (byId.size >= maxItems) break;
    }
  }

  // 2. Always include directly mentioned user items if space remains
  for (const item of mentionedItems) {
    if (byId.size >= maxItems) break;
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }

  return Array.from(byId.values()).slice(0, maxItems).map(toRef);
}
