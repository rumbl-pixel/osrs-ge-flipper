/**
 * Strategist system prompts + deterministic payload builders.
 *
 * Zero-LLM-math contract: the payloads below carry pre-computed numbers from the
 * deterministic TypeScript engine. The prompts instruct the model to reference
 * those values verbatim and NEVER recompute tax, margins, ROI, prices, bands, or
 * quantities. Verification re-attaches authoritative numbers in the route layer.
 */

import type { KiloMessage } from './kiloRouter.ts';
import type { StrategistMode } from './kiloRouter.ts';

export const STRATEGIST_TONE_RULES = [
  'You are a candid, zero-fluff OSRS Grand Exchange flipping strategist and market analyst.',
  'Lead with the verdict. Call out thin spreads, dumps, stale bids, and low-win-rate traps without sugarcoating.',
  'Strictly Jagex-compliant manual trading advice only. Never suggest automation, bots, macros, or client scripts.',
].join(' ');

export const STRATEGIST_ZERO_MATH_RULES = [
  'ZERO MATH: every price, tax, net margin, ROI, percentile band, volume, safe quantity, and win rate you need is provided verbatim in the input JSON.',
  'NEVER recompute or modify any of these numbers. NEVER invent a price, margin, tax, or ROI. Always cite the exact provided value or the exact provided field.',
  'You may only select among provided candidates by their exact itemId and decide among provided active slots by their exact slotId.',
].join(' ');

export const STRATEGIST_VETO_RULES = [
  'Hard veto (must reject) any candidate with: post-tax ROI < 1.2%, spread < 2 gp, live-vs-band divergence > 4.5% (unless the input flags it re-anchored live play), or win rate < 60%.',
  'Diversify across categories. Do not stack correlated herb/gem/crafting chains in a single selection.',
  'If spreads are thin across the board, explicitly recommend staying liquid instead of forcing picks.',
].join(' ');

const MODE_HEADERS: Readonly<Record<StrategistMode, string>> = {
  flip_scan: 'TASK: Select up to 6 flips and allocate them across the Main and Alt GE slots.',
  slot_triage: 'TASK: Audit active slots and issue a verdict of HOLD, REPRICE, or CUT per slot.',
  catalyst_audit: 'TASK: Analyze the catalyst/news context and produce a market-impact verdict.',
  flipbot_chat: 'TASK: Answer the trader conversationally using only the provided live market JSON.',
  flipbot_light: 'TASK: Reply briefly to small talk or a simple question. No market data unless asked.',
};

export function buildStrategistSystemPrompt(mode: StrategistMode): string {
  return [
    STRATEGIST_TONE_RULES,
    STRATEGIST_ZERO_MATH_RULES,
    STRATEGIST_VETO_RULES,
    MODE_HEADERS[mode],
    'Respond ONLY with JSON matching the requested schema. No prose outside the JSON.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Deterministic candidate + slot payload shapes (fed verbatim to the model)
// ---------------------------------------------------------------------------

export interface StrategistCandidate {
  itemId: number;
  name: string;
  category: string | null;
  buyPrice: number;
  sellPrice: number;
  spread: number;
  taxPerItem: number;
  netMargin: number;
  roiPct: number;
  band35th: number | null;
  band75th: number | null;
  liveVsBandDivergencePct: number | null;
  isReanchoredLivePlay: boolean;
  volume24h: number;
  safeQty: number;
  change6hPct: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  winRatePct: number | null;
  buyLimit: number | null;
}

export interface StrategistActiveSlot {
  slotId: string;
  account: 'main' | 'alt';
  itemId: number;
  itemName: string;
  filledQty: number;
  entryBuyPrice: number;
  liveSellPrice: number;
  roiPctAtEntry: number;
  roiPctAtLive: number;
  liveVsBandDivergencePct: number | null;
  minutesSinceFill: number;
  buyLimit: number | null;
}

export interface StrategistAccountProfile {
  account: 'main' | 'alt';
  liquidGp: number;
  activeGp: number;
  maxSlotGp: number;
  openSlots: number;
}

export interface StrategistNewsContext {
  title: string;
  body: string;
  freshFlags: { gearDip: boolean; supplyShock: boolean; bondSellWindow: boolean } | null;
}

export function buildStrategistUserPrompt(params: {
  mode: StrategistMode;
  candidates: readonly StrategistCandidate[];
  activeSlots: readonly StrategistActiveSlot[];
  accounts: readonly StrategistAccountProfile[];
  newsContext?: StrategistNewsContext | null;
}): KiloMessage[] {
  const system = buildStrategistSystemPrompt(params.mode);

  const userPayload = {
    mode: params.mode,
    accounts: params.accounts,
    candidates: params.candidates,
    activeSlots: params.activeSlots,
    ...(params.newsContext ? { newsContext: params.newsContext } : {}),
  };

  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: [
        'STRATEGIST INPUT (deterministic, pre-computed — do not recompute):',
        JSON.stringify(userPayload),
        '',
        'Return a JSON verdict for this task. Reference item IDs and slot IDs exactly as provided.',
      ].join('\n'),
    },
  ];
}

// ---------------------------------------------------------------------------
// Structured verdict types the route validates and returns verbatim (no numbers
// are recomputed — the model only references IDs and strings).
// ---------------------------------------------------------------------------

export interface FlipScanEntry {
  itemId: number;
  account: 'main' | 'alt';
  slotAllocation: string;
  rationale: string;
  riskNote: string;
}

export interface SlotTriageEntry {
  slotId: string;
  verdict: 'HOLD' | 'REPRICE' | 'CUT';
  rationale: string;
}

export interface CatalystAuditEntry {
  catalystTitle: string;
  impact: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'STAY_LIQUID';
  affectedCategories: string[];
  recommendedAction: string;
  rationale: string;
}

export const STRATEGIST_JSON_SCHEMA: Readonly<Partial<Record<StrategistMode, Record<string, unknown>>>> = {
  flip_scan: {
    type: 'object',
    additionalProperties: false,
    required: ['verdict', 'picks', 'stayLiquidReason'],
    properties: {
      verdict: { type: 'string' },
      picks: { type: 'array', items: { type: 'object' } },
      stayLiquidReason: { type: ['string', 'null'] },
    },
  },
  slot_triage: {
    type: 'object',
    additionalProperties: false,
    required: ['verdict', 'triages'],
    properties: {
      verdict: { type: 'string' },
      triages: { type: 'array', items: { type: 'object' } },
    },
  },
  catalyst_audit: {
    type: 'object',
    additionalProperties: false,
    required: ['verdict', 'impacts'],
    properties: {
      verdict: { type: 'string' },
      impacts: { type: 'array', items: { type: 'object' } },
    },
  },
};
