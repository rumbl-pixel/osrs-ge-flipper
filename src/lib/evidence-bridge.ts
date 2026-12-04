import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_PLAN_PARAMS,
  scorePlanItem,
  type PlanHorizon,
  type PlanStrategy,
} from './plan-engine.ts';
import type { MarketItem } from './types.ts';
import { fetchMarketSnapshot } from './wiki-api.ts';

const execFileAsync = promisify(execFile);

const SAFE_SUBPROCESS_ENV_KEYS = [
  'PATH',
  'Path',
  'PATHEXT',
  'SYSTEMROOT',
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'ComSpec',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'VIRTUAL_ENV',
  'CONDA_PREFIX',
  'PYTHONPATH',
] as const;

/**
 * Builds a minimal, secret-free environment for local Python subprocesses so
 * Supabase, Gemini, ingest, and session secrets are never exposed to child code.
 */
export function buildSafeSubprocessEnv(
  sourceEnv: Record<string, string | undefined> = process.env
): NodeJS.ProcessEnv {
  const safe: Record<string, string | undefined> = {
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  for (const key of SAFE_SUBPROCESS_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === 'string' && val.length > 0) {
      safe[key] = val;
    }
  }
  return safe as NodeJS.ProcessEnv;
}

let evidenceMutexTail: Promise<void> = Promise.resolve();

/**
 * In-process async mutex serializing local evidence state reads/writes and Python runs.
 */
export async function withEvidenceLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = evidenceMutexTail;
  let release!: () => void;
  evidenceMutexTail = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

export const SYNC_TIMEOUT_MS = 20_000;
export const PLAN_TIMEOUT_MS = 120_000;
export const MAX_BUFFER_BYTES = 10 * 1024 * 1024;
export const MAX_CASH_STACK = 50_000_000_000;
export const MAX_GE_SLOTS = 8;
export const SNAPSHOT_FRESH_MINUTES = 6;

export const ALLOWED_STRATEGIES = new Set([
  'all',
  'balanced',
  'conservative',
  'none',
  'triage',
  'patient',
  'patient-band',
  'probe',
  'patient-probe',
  'time',
  'time-of-day',
  'active',
  'active-margin',
]);

export type EvidenceHorizonInput = 'active' | 'intraday' | 'overnight';
export type EvidenceHorizonCli = 'intraday' | 'overnight';
export type EvidenceOfferMode = 'auto' | 'live' | 'cached' | 'empty';
export type EvidenceOfferSource = 'live_runelite' | 'cached_state' | 'empty';
export type EvidenceOfferVerdict = 'hold' | 'cancel' | 'collect' | 'reprice';

export interface EvidencePlanRequest {
  cashStack: number;
  horizon?: EvidenceHorizonInput;
  strategies?: string | string[];
  maxNewSlots?: number | null;
  writeIntents?: boolean;
  sync?: boolean;
  offerMode?: EvidenceOfferMode;
}

export interface ValidatedPlanRequest {
  cashStack: number;
  horizon: EvidenceHorizonCli;
  strategies: string | null;
  maxNewSlots: number | null;
  writeIntents: boolean;
  sync: boolean;
  offerMode: EvidenceOfferMode;
}

export interface EvidenceOfferAction {
  slot: number | null;
  itemId: number | null;
  item: string;
  side: 'buy' | 'sell';
  verdict: EvidenceOfferVerdict;
  action: string;
  qty: number;
  filledQty: number | null;
  price: number | null;
  newPrice: number | null;
  effectivePrice: number | null;
  liveLow: number | null;
  liveHigh: number | null;
  ageHours: number | null;
  state: string | null;
  note: string;
  basis: string;
  untracked: boolean;
  costFloor: boolean;
  priceIsProvisional: boolean;
  returnedQty: number | null;
  relistPrice: number | null;
  isStaleOffer?: boolean;
  medianFillMinutes?: number | null;
  staleThresholdMinutes?: number | null;
}

export interface EvidenceRecommendation {
  itemId: number | null;
  action: 'buy' | 'sell';
  strategy: string;
  bucket: string;
  item: string;
  qty: number;
  price: number;
  capital: number | null;
  expectedProfit: number | null;
  liveLow: number | null;
  liveHigh: number | null;
  sellTarget: number | null;
  deadline: string;
  horizon: string;
  basis: string;
  reason: string;
}

export interface EvidencePlanSummary {
  generatedAt: string;
  spendableGp: number;
  deployableGp: number;
  plannedBuyGp: number;
  heldBuyGp: number;
  unspentGp: number;
  utilizationPct: number;
  releasedBuyGp: number;
  releasedSellGp: number;
  slotsMax: number;
  slotsOpenOffers: number;
  slotsRetained: number;
  slotsNewBuys: number;
  slotsSellFills: number;
  slotsFree: number;
  constraint: string | null;
  horizon: EvidenceHorizonCli;
  strategies: string[];
  maxNewSlots: number | null;
}

export interface EvidenceSyncResult {
  ran: boolean;
  ok: boolean;
  syncedAt: string | null;
  flippingCount: number | null;
  flippingStatus: string | null;
  profileCount: number | null;
  profileStatus: string | null;
  rawOutput: string | null;
  error: string | null;
}

export interface EvidenceStatus {
  available: boolean;
  repoReady: boolean;
  pythonReady: boolean;
  rsn: string | null;
  slotSource: string | null;
  observedAt: string | null;
  syncedAt: string | null;
  cachedOfferCount: number;
  snapshotAgeMinutes: number | null;
  isFresh: boolean;
  intentQueueCount: number;
}

export interface ParsedEvidencePlan {
  summary: EvidencePlanSummary;
  offerActions: EvidenceOfferAction[];
  sellFills: EvidenceRecommendation[];
  recommendations: EvidenceRecommendation[];
  skippedCounts: {
    patient: number;
    active: number;
    time: number;
  };
  intentsWritten: boolean;
  rawMarkdown: string;
}

export interface EvidencePlanResponse extends ParsedEvidencePlan {
  ok: true;
  generatedAt: string;
  offerSource: EvidenceOfferSource;
  warning: string | null;
  sync: EvidenceSyncResult | null;
  status: EvidenceStatus;
}

interface RawStateOffer {
  item_id?: number;
  side?: string;
  qty?: number;
  filled_qty?: number;
  price?: number | null;
  price_source?: string;
  placed_ms?: number;
  age_is_floor?: boolean;
  last_fill_ms?: number | null;
  intent?: {
    intent_id?: string;
    strategy?: string;
    hard_exit_at?: string;
  } | null;
}

interface RawGeStateFile {
  rsn?: string;
  slot_source?: string;
  observed_at?: string;
  synced_at?: string;
  offers?: Record<string, RawStateOffer>;
}

interface RawPlanOfferTriage {
  id?: number;
  slot?: number;
  name?: string | null;
  side?: string;
  qty?: number;
  price?: number | null;
  new_price?: number | null;
  live_low?: number | null;
  live_high?: number | null;
  age_hours?: number | null;
  filled_qty?: number | null;
  state?: string | null;
  verdict?: string;
  note?: string | null;
  cost_floor?: boolean;
  untracked?: boolean;
  price_is_provisional?: boolean;
  returned_qty?: number | null;
  relist_price?: number | null;
  is_stale_offer?: boolean;
  median_fill_minutes?: number | null;
  stale_threshold_minutes?: number | null;
}

interface RawPlanOrderRow {
  id?: number;
  name?: string | null;
  action?: string;
  bucket?: string;
  strategy?: string;
  qty?: number;
  price?: number;
  sell_target?: number | null;
  live_low?: number | null;
  live_high?: number | null;
  horizon?: string;
  reason?: string;
  deadline?: string;
  hard_exit_at?: string;
  expected_profit?: number | null;
}

interface RawPlanJson {
  generated_at?: string;
  inputs?: {
    spendable_gp?: number;
    deployable_gp?: number;
    open_offers?: number;
    horizon?: string;
    strategies?: string[];
    max_new_slots?: number | null;
  };
  offer_triage?: RawPlanOfferTriage[];
  sell_fills?: RawPlanOrderRow[];
  projection?: {
    free_slots?: number;
    released_buy_gp?: number;
    released_sell_gp?: number;
    locked_buy_gp?: number;
  };
  buys?: RawPlanOrderRow[];
  patient_probes?: RawPlanOrderRow[];
  active_buys?: RawPlanOrderRow[];
  time_buys?: RawPlanOrderRow[];
  slots?: {
    max?: number;
    open_offers?: number;
    retained_open_offers?: number;
    new_buys?: number;
    patient_probes?: number;
    active_buys?: number;
    time_buys?: number;
    free?: number;
    new_slot_cap?: number | null;
  };
  deployment?: {
    planned_buy_gp?: number;
    held_buy_gp?: number;
    unspent_gp?: number;
    utilization_pct?: number;
    constraint?: string | null;
  };
  skipped?: unknown[];
  active_skipped?: unknown[];
  time_skipped?: unknown[];
  intent_queue?: { path?: string };
}

export class EvidenceBridgeError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 500) {
    super(message);
    this.name = 'EvidenceBridgeError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function resolveEvidenceRepoDir(overrideDir?: string): string {
  const configured = overrideDir?.trim() || process.env.EVIDENCE_FLIPPER_DIR?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.resolve(process.cwd(), '..', 'evidence-based-osrs-flipper');
}

export function resolveEvidencePythonBin(repoDir: string, overrideBin?: string): string {
  const configured = overrideBin?.trim() || process.env.EVIDENCE_PYTHON_BIN?.trim();
  if (configured) {
    return configured;
  }
  const winVenv = path.join(repoDir, '.venv', 'Scripts', 'python.exe');
  if (existsSync(winVenv)) {
    return winVenv;
  }
  const posixVenv = path.join(repoDir, '.venv', 'bin', 'python');
  if (existsSync(posixVenv)) {
    return posixVenv;
  }
  return 'python';
}

export function validatePlanRequest(input: Partial<EvidencePlanRequest>): ValidatedPlanRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new EvidenceBridgeError(
      'INVALID_BODY',
      'Plan request payload must be a JSON object.',
      400
    );
  }

  const cashRaw = input.cashStack;
  if (
    typeof cashRaw !== 'number' ||
    !Number.isSafeInteger(cashRaw) ||
    cashRaw < 0 ||
    cashRaw > MAX_CASH_STACK
  ) {
    throw new EvidenceBridgeError(
      'INVALID_CASH',
      `cashStack must be an integer between 0 and ${MAX_CASH_STACK.toLocaleString('en-US')} GP.`,
      400
    );
  }

  let horizon: EvidenceHorizonCli = 'intraday';
  if (input.horizon !== undefined) {
    if (input.horizon === 'active' || input.horizon === 'intraday') {
      horizon = 'intraday';
    } else if (input.horizon === 'overnight') {
      horizon = 'overnight';
    } else {
      throw new EvidenceBridgeError(
        'INVALID_HORIZON',
        "horizon must be 'active', 'intraday', or 'overnight'.",
        400
      );
    }
  }

  let normalizedStrategies: string | null = null;
  if (input.strategies !== undefined) {
    const rawList = Array.isArray(input.strategies)
      ? input.strategies
      : typeof input.strategies === 'string'
        ? input.strategies.split(',')
        : null;

    if (!rawList) {
      throw new EvidenceBridgeError(
        'INVALID_STRATEGIES',
        'strategies must be a comma-separated string or string array.',
        400
      );
    }

    const cleaned: string[] = [];
    for (const token of rawList) {
      if (typeof token !== 'string') {
        throw new EvidenceBridgeError('INVALID_STRATEGIES', 'Each strategy must be a string.', 400);
      }
      const key = token.trim().toLowerCase();
      if (!key) continue;
      if (!ALLOWED_STRATEGIES.has(key)) {
        throw new EvidenceBridgeError(
          'INVALID_STRATEGIES',
          `Unsupported strategy "${token.trim()}".`,
          400
        );
      }
      if (!cleaned.includes(key)) {
        cleaned.push(key);
      }
    }

    if (cleaned.length > 0) {
      normalizedStrategies = cleaned.join(',');
    }
  }

  if (
    horizon === 'overnight' &&
    normalizedStrategies &&
    normalizedStrategies.split(',').every((s) => s === 'active' || s === 'active-margin')
  ) {
    throw new EvidenceBridgeError(
      'STRATEGY_HORIZON_CONFLICT',
      'Overnight horizon cannot run with active-only strategy (active flips require 30m management). Include Patient, Time, or Balanced.',
      400
    );
  }

  let maxNewSlots: number | null = null;
  if (input.maxNewSlots !== undefined && input.maxNewSlots !== null) {
    if (
      typeof input.maxNewSlots !== 'number' ||
      !Number.isInteger(input.maxNewSlots) ||
      input.maxNewSlots < 0 ||
      input.maxNewSlots > MAX_GE_SLOTS
    ) {
      throw new EvidenceBridgeError(
        'INVALID_MAX_SLOTS',
        `maxNewSlots must be an integer between 0 and ${MAX_GE_SLOTS}.`,
        400
      );
    }
    maxNewSlots = input.maxNewSlots;
  }

  const offerMode: EvidenceOfferMode = input.offerMode ?? 'auto';
  if (!['auto', 'live', 'cached', 'empty'].includes(offerMode)) {
    throw new EvidenceBridgeError(
      'INVALID_OFFER_MODE',
      "offerMode must be 'auto', 'live', 'cached', or 'empty'.",
      400
    );
  }

  return {
    cashStack: cashRaw,
    horizon,
    strategies: normalizedStrategies,
    maxNewSlots,
    writeIntents: Boolean(input.writeIntents),
    sync: input.sync !== undefined ? Boolean(input.sync) : true,
    offerMode,
  };
}

export function buildPlanArgs(
  req: ValidatedPlanRequest,
  options?: { offersOverrideJson?: string | null; allowWriteIntents?: boolean; markdown?: boolean }
): string[] {
  const args = ['-m', 'flipper.plan', '--cash', String(req.cashStack), '--horizon', req.horizon];

  if (req.strategies) {
    args.push('--strategies', req.strategies);
  }
  if (req.maxNewSlots !== null) {
    args.push('--max-new-slots', String(req.maxNewSlots));
  }
  if (options?.offersOverrideJson !== undefined && options.offersOverrideJson !== null) {
    args.push('--offers', options.offersOverrideJson);
  }
  const canWriteIntents = options?.allowWriteIntents ?? true;
  if (req.writeIntents && canWriteIntents) {
    args.push('--write-intents');
  }
  if (options?.markdown) {
    args.push('--markdown');
  }
  return args;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').trim();
    if (!cleaned || cleaned === '-' || cleaned === '—') return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function fmtInt(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '';
  return Math.round(val).toLocaleString('en-US');
}

function fmtLivePair(low: number | null, high: number | null): string {
  if (low === null && high === null) return '';
  if (high === null) return `${fmtInt(low)}/-`;
  if (low === null) return `-/${fmtInt(high)}`;
  return `${fmtInt(low)}/${fmtInt(high)}`;
}

function basisForBuyStrategy(strategy: string): string {
  switch (strategy) {
    case 'patient':
    case 'patient-band':
      return 'patient, cancel zero-fill after 4h';
    case 'probe':
    case 'patient-probe':
      return 'probe, cancel zero-fill after 4h';
    case 'time':
    case 'time-of-day':
      return 'time-of-day, cancel zero-fill after 6h';
    case 'active':
    case 'active-margin':
      return 'active, cancel unfilled after 30m';
    default:
      return strategy;
  }
}

export function formatPlanMarkdown(plan: Omit<ParsedEvidencePlan, 'rawMarkdown'>): string {
  const { summary, offerActions, sellFills, recommendations } = plan;
  const newOffers = summary.slotsNewBuys + summary.slotsSellFills;
  const lines: string[] = [
    `# Plan — ${summary.generatedAt}`,
    `deployable ${fmtInt(summary.deployableGp)}gp · slots ${newOffers}+${summary.slotsRetained} used / ${summary.slotsMax}`,
    `deployment ${summary.utilizationPct.toFixed(1)}% (${fmtInt(summary.unspentGp)}gp unspent${
      summary.heldBuyGp > 0 ? ` · ${fmtInt(summary.heldBuyGp)}gp already escrowed in held buys` : ''
    })${summary.constraint ? ` — limited by ${summary.constraint}` : ''}`,
  ];

  if (summary.releasedBuyGp > 0 || summary.releasedSellGp > 0) {
    const sources: string[] = [];
    if (summary.releasedBuyGp > 0) {
      sources.push(`${fmtInt(summary.releasedBuyGp)}gp buy escrow refunded`);
    }
    if (summary.releasedSellGp > 0) {
      sources.push(`${fmtInt(summary.releasedSellGp)}gp sale proceeds collected`);
    }
    lines.push(`released this run: ${sources.join(' · ')} — included in deployable GP`);
  }

  const hasRows = offerActions.length > 0 || sellFills.length > 0 || recommendations.length > 0;
  if (hasRows) {
    lines.push(
      '',
      '## Actions',
      '| action | item | qty | price | capital | exp. profit | live lo/hi | sell target | deadline | basis |',
      '|---|---|---:|---:|---:|---:|---:|---:|---|---|'
    );

    for (const o of offerActions) {
      lines.push(
        `| **${o.action}** | ${o.item} | ${fmtInt(o.qty)} | ${fmtInt(o.effectivePrice)} |  |  | ${fmtLivePair(
          o.liveLow,
          o.liveHigh
        )} |  |  | ${o.basis} |`
      );
    }
    for (const s of [...sellFills, ...recommendations]) {
      lines.push(
        `| **${s.action}** | ${s.item} | ${fmtInt(s.qty)} | ${fmtInt(s.price)} | ${fmtInt(
          s.capital
        )} | ${fmtInt(s.expectedProfit)} | ${fmtLivePair(s.liveLow, s.liveHigh)} | ${fmtInt(
          s.sellTarget
        )} | ${s.deadline} | ${s.basis} |`
      );
    }
  }

  return lines.join('\n');
}

function normalizeVerdict(raw: unknown): EvidenceOfferVerdict {
  const s = String(raw ?? 'hold').toLowerCase().trim();
  if (s === 'cancel' || s === 'collect' || s === 'reprice' || s === 'hold') {
    return s;
  }
  return 'hold';
}

export function parsePlanJson(rawStdout: string): ParsedEvidencePlan {
  let raw: RawPlanJson;
  try {
    raw = JSON.parse(rawStdout) as RawPlanJson;
  } catch (err) {
    throw new EvidenceBridgeError(
      'PLAN_PARSE_ERROR',
      `Failed to parse JSON output from flipper.plan: ${
        err instanceof Error ? err.message : 'invalid JSON'
      }`,
      502
    );
  }

  if (!raw || typeof raw !== 'object') {
    throw new EvidenceBridgeError('PLAN_PARSE_ERROR', 'flipper.plan returned empty payload.', 502);
  }

  const offerActions: EvidenceOfferAction[] = (raw.offer_triage ?? []).map((o) => {
    const verdict = normalizeVerdict(o.verdict);
    const side: 'buy' | 'sell' = o.side === 'sell' ? 'sell' : 'buy';
    const price = toFiniteNumber(o.price);
    const newPrice = toFiniteNumber(o.new_price);
    const effectivePrice = verdict === 'reprice' && newPrice !== null ? newPrice : price;
    const actionLabel = verdict === 'collect' ? 'collect' : `${verdict} ${side}`;
    return {
      slot: toFiniteNumber(o.slot),
      itemId: toFiniteNumber(o.id),
      item: o.name?.trim() || (o.id ? `Item #${o.id}` : 'Unknown item'),
      side,
      verdict,
      action: actionLabel,
      qty: Math.max(0, Math.round(toFiniteNumber(o.qty) ?? 0)),
      filledQty: toFiniteNumber(o.filled_qty),
      price,
      newPrice,
      effectivePrice,
      liveLow: toFiniteNumber(o.live_low),
      liveHigh: toFiniteNumber(o.live_high),
      ageHours: toFiniteNumber(o.age_hours),
      state: o.state ?? null,
      note: o.note?.trim() ?? '',
      basis: `open offer, ${verdict}`,
      untracked: Boolean(o.untracked),
      costFloor: Boolean(o.cost_floor),
      priceIsProvisional: Boolean(o.price_is_provisional),
      returnedQty: toFiniteNumber(o.returned_qty),
      relistPrice: toFiniteNumber(o.relist_price),
      isStaleOffer: Boolean(o.is_stale_offer),
      medianFillMinutes: toFiniteNumber(o.median_fill_minutes),
      staleThresholdMinutes: toFiniteNumber(o.stale_threshold_minutes),
    };
  });

  const sellFills: EvidenceRecommendation[] = (raw.sell_fills ?? []).map((s) => {
    const qty = Math.max(0, Math.round(toFiniteNumber(s.qty) ?? 0));
    const price = Math.max(0, Math.round(toFiniteNumber(s.price) ?? 0));
    return {
      itemId: toFiniteNumber(s.id),
      action: 'sell',
      strategy: s.strategy || 'sell-fill',
      bucket: s.bucket || 'sell-fill',
      item: s.name?.trim() || (s.id ? `Item #${s.id}` : 'Unknown item'),
      qty,
      price,
      capital: null,
      expectedProfit: null,
      liveLow: toFiniteNumber(s.live_low),
      liveHigh: toFiniteNumber(s.live_high),
      sellTarget: toFiniteNumber(s.sell_target) ?? price,
      deadline: s.hard_exit_at || s.deadline || '',
      horizon: s.horizon || '0-12h',
      basis:
        s.bucket === 'sell-return'
          ? 'returned sell, relist unsold units'
          : 'sell fill, list filled units',
      reason: s.reason?.trim() || '',
    };
  });

  const buyGroups: Array<{ rows: RawPlanOrderRow[] | undefined; strategy: string }> = [
    { rows: raw.buys, strategy: 'patient' },
    { rows: raw.patient_probes, strategy: 'probe' },
    { rows: raw.time_buys, strategy: 'time-of-day' },
    { rows: raw.active_buys, strategy: 'active' },
  ];

  const recommendations: EvidenceRecommendation[] = [];
  for (const group of buyGroups) {
    for (const b of group.rows ?? []) {
      const qty = Math.max(0, Math.round(toFiniteNumber(b.qty) ?? 0));
      const price = Math.max(0, Math.round(toFiniteNumber(b.price) ?? 0));
      const capital = qty > 0 && price > 0 ? qty * price : null;
      recommendations.push({
        itemId: toFiniteNumber(b.id),
        action: 'buy',
        strategy: group.strategy,
        bucket: b.bucket || group.strategy,
        item: b.name?.trim() || (b.id ? `Item #${b.id}` : 'Unknown item'),
        qty,
        price,
        capital,
        expectedProfit: toFiniteNumber(b.expected_profit),
        liveLow: toFiniteNumber(b.live_low),
        liveHigh: toFiniteNumber(b.live_high),
        sellTarget: toFiniteNumber(b.sell_target),
        deadline: b.hard_exit_at || b.deadline || '',
        horizon: b.horizon || '',
        basis: basisForBuyStrategy(group.strategy),
        reason: b.reason?.trim() || '',
      });
    }
  }

  const generatedAt = raw.generated_at || new Date().toISOString();
  const spendableGp = Math.round(toFiniteNumber(raw.inputs?.spendable_gp) ?? 0);
  const deployableGp = Math.round(toFiniteNumber(raw.inputs?.deployable_gp) ?? spendableGp);
  const plannedBuyGp = Math.round(
    toFiniteNumber(raw.deployment?.planned_buy_gp) ??
      recommendations.reduce((acc, row) => acc + (row.capital ?? 0), 0)
  );
  const heldBuyGp = Math.round(
    toFiniteNumber(raw.deployment?.held_buy_gp) ?? toFiniteNumber(raw.projection?.locked_buy_gp) ?? 0
  );
  const unspentGp = Math.round(
    toFiniteNumber(raw.deployment?.unspent_gp) ?? Math.max(0, deployableGp - plannedBuyGp)
  );
  const utilizationPct =
    toFiniteNumber(raw.deployment?.utilization_pct) ??
    (deployableGp > 0 ? Math.round((plannedBuyGp / deployableGp) * 1000) / 10 : 0);

  const summary: EvidencePlanSummary = {
    generatedAt,
    spendableGp,
    deployableGp,
    plannedBuyGp,
    heldBuyGp,
    unspentGp,
    utilizationPct,
    releasedBuyGp: Math.round(toFiniteNumber(raw.projection?.released_buy_gp) ?? 0),
    releasedSellGp: Math.round(toFiniteNumber(raw.projection?.released_sell_gp) ?? 0),
    slotsMax: Math.round(toFiniteNumber(raw.slots?.max) ?? MAX_GE_SLOTS),
    slotsOpenOffers: Math.round(toFiniteNumber(raw.slots?.open_offers) ?? offerActions.length),
    slotsRetained: Math.round(
      toFiniteNumber(raw.slots?.retained_open_offers) ??
        offerActions.filter((o) => o.verdict === 'hold' || o.verdict === 'reprice').length
    ),
    slotsNewBuys: recommendations.length,
    slotsSellFills: sellFills.length,
    slotsFree: Math.round(toFiniteNumber(raw.slots?.free) ?? 0),
    constraint: raw.deployment?.constraint ?? null,
    horizon: raw.inputs?.horizon === 'overnight' ? 'overnight' : 'intraday',
    strategies: Array.isArray(raw.inputs?.strategies) ? raw.inputs.strategies : [],
    maxNewSlots:
      raw.inputs?.max_new_slots !== undefined ? raw.inputs.max_new_slots : null,
  };

  const base = {
    summary,
    offerActions,
    sellFills,
    recommendations,
    skippedCounts: {
      patient: Array.isArray(raw.skipped) ? raw.skipped.length : 0,
      active: Array.isArray(raw.active_skipped) ? raw.active_skipped.length : 0,
      time: Array.isArray(raw.time_skipped) ? raw.time_skipped.length : 0,
    },
    intentsWritten: Boolean(raw.intent_queue?.path),
  };

  return {
    ...base,
    rawMarkdown: formatPlanMarkdown(base),
  };
}

/**
 * Fallback parser for `flipper.plan --markdown` stdout output.
 */
export function parsePlanMarkdown(markdown: string): ParsedEvidencePlan {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let generatedAt = new Date().toISOString();
  let deployableGp = 0;
  let slotsRetained = 0;
  let slotsMax = MAX_GE_SLOTS;
  let utilizationPct = 0;
  let unspentGp = 0;
  let heldBuyGp = 0;
  let constraint: string | null = null;
  let releasedBuyGp = 0;
  let releasedSellGp = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    const headerMatch = /^#\s+Plan\s+[—-]\s+(.+)$/.exec(trimmed);
    if (headerMatch) {
      generatedAt = headerMatch[1].trim();
      continue;
    }
    const deployableMatch =
      /^deployable\s+([\d,]+)gp\s+·\s+slots\s+\d+\+(\d+)\s+used\s+\/\s+(\d+)/i.exec(trimmed);
    if (deployableMatch) {
      deployableGp = toFiniteNumber(deployableMatch[1]) ?? 0;
      slotsRetained = toFiniteNumber(deployableMatch[2]) ?? 0;
      slotsMax = toFiniteNumber(deployableMatch[3]) ?? MAX_GE_SLOTS;
      continue;
    }
    const utilMatch =
      /^deployment\s+([\d.]+)%\s+\(([\d,]+)gp\s+unspent(?:\s+·\s+([\d,]+)gp[^)]*)?\)(?:\s+[—-]\s+limited by\s+(.+))?$/i.exec(
        trimmed
      );
    if (utilMatch) {
      utilizationPct = toFiniteNumber(utilMatch[1]) ?? 0;
      unspentGp = toFiniteNumber(utilMatch[2]) ?? 0;
      heldBuyGp = toFiniteNumber(utilMatch[3]) ?? 0;
      constraint = utilMatch[4]?.trim() || null;
      continue;
    }
    if (trimmed.toLowerCase().startsWith('released this run:')) {
      const buyRef = /([\d,]+)gp\s+buy escrow refunded/i.exec(trimmed);
      const sellRef = /([\d,]+)gp\s+sale proceeds collected/i.exec(trimmed);
      if (buyRef) releasedBuyGp = toFiniteNumber(buyRef[1]) ?? 0;
      if (sellRef) releasedSellGp = toFiniteNumber(sellRef[1]) ?? 0;
    }
  }

  const offerActions: EvidenceOfferAction[] = [];
  const sellFills: EvidenceRecommendation[] = [];
  const recommendations: EvidenceRecommendation[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue;
    const cells = trimmed
      .slice(1, -1)
      .split('|')
      .map((c) => c.trim());
    if (cells.length < 10) continue;
    const rawAction = cells[0].replace(/\*\*/g, '').trim().toLowerCase();
    if (!rawAction || rawAction === 'action' || rawAction.startsWith('---')) continue;

    const item = cells[1];
    const qty = Math.max(0, Math.round(toFiniteNumber(cells[2]) ?? 0));
    const price = toFiniteNumber(cells[3]);
    const capital = toFiniteNumber(cells[4]);
    const expectedProfit = toFiniteNumber(cells[5]);
    const liveParts = cells[6].split('/');
    const liveLow = liveParts.length >= 1 ? toFiniteNumber(liveParts[0]) : null;
    const liveHigh = liveParts.length >= 2 ? toFiniteNumber(liveParts[1]) : null;
    const sellTarget = toFiniteNumber(cells[7]);
    const deadline = cells[8] || '';
    const basis = cells[9] || '';

    if (rawAction === 'buy') {
      const strategy = basis.toLowerCase().startsWith('active')
        ? 'active'
        : basis.toLowerCase().startsWith('time-of-day')
          ? 'time-of-day'
          : basis.toLowerCase().startsWith('probe')
            ? 'probe'
            : 'patient';
      recommendations.push({
        itemId: null,
        action: 'buy',
        strategy,
        bucket: strategy,
        item,
        qty,
        price: Math.round(price ?? 0),
        capital: capital !== null ? Math.round(capital) : qty * Math.round(price ?? 0),
        expectedProfit: expectedProfit !== null ? Math.round(expectedProfit) : null,
        liveLow,
        liveHigh,
        sellTarget,
        deadline,
        horizon: '',
        basis,
        reason: basis,
      });
    } else if (rawAction === 'sell') {
      sellFills.push({
        itemId: null,
        action: 'sell',
        strategy: 'sell-fill',
        bucket: 'sell-fill',
        item,
        qty,
        price: Math.round(price ?? 0),
        capital: null,
        expectedProfit: null,
        liveLow,
        liveHigh,
        sellTarget: sellTarget ?? price,
        deadline,
        horizon: '0-12h',
        basis,
        reason: basis,
      });
    } else {
      const parts = rawAction.split(/\s+/);
      const verdict = normalizeVerdict(parts[0]);
      const side: 'buy' | 'sell' = parts[1] === 'sell' ? 'sell' : 'buy';
      offerActions.push({
        slot: null,
        itemId: null,
        item,
        side,
        verdict,
        action: rawAction,
        qty,
        filledQty: null,
        price: verdict === 'reprice' ? null : price,
        newPrice: verdict === 'reprice' ? price : null,
        effectivePrice: price,
        liveLow,
        liveHigh,
        ageHours: null,
        state: null,
        note: basis,
        basis,
        untracked: false,
        costFloor: false,
        priceIsProvisional: false,
        returnedQty: null,
        relistPrice: null,
      });
    }
  }

  const plannedBuyGp = recommendations.reduce((sum, r) => sum + (r.capital ?? 0), 0);
  const usedSlots = slotsRetained + sellFills.length + recommendations.length;

  return {
    summary: {
      generatedAt,
      spendableGp: Math.max(0, deployableGp - releasedBuyGp - releasedSellGp),
      deployableGp,
      plannedBuyGp,
      heldBuyGp,
      unspentGp,
      utilizationPct,
      releasedBuyGp,
      releasedSellGp,
      slotsMax,
      slotsOpenOffers: offerActions.length,
      slotsRetained,
      slotsNewBuys: recommendations.length,
      slotsSellFills: sellFills.length,
      slotsFree: Math.max(0, slotsMax - usedSlots),
      constraint,
      horizon: 'intraday',
      strategies: [],
      maxNewSlots: null,
    },
    offerActions,
    sellFills,
    recommendations,
    skippedCounts: { patient: 0, active: 0, time: 0 },
    intentsWritten: false,
    rawMarkdown: markdown,
  };
}

export function parseSyncOutput(stdout: string): Omit<EvidenceSyncResult, 'ran' | 'ok' | 'error'> {
  const lines = stdout.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim());
  let syncedAt: string | null = null;
  let flippingCount: number | null = null;
  let flippingStatus: string | null = null;
  let profileCount: number | null = null;
  let profileStatus: string | null = null;

  for (const line of lines) {
    const syncMatch = /^runelite-sync\s+(\S+)$/.exec(line);
    if (syncMatch) {
      syncedAt = syncMatch[1];
      continue;
    }
    const flipMatch = /^flipping\s+(\d+)\s+file\(s\),\s+(.+)$/.exec(line);
    if (flipMatch) {
      flippingCount = Number(flipMatch[1]);
      flippingStatus = flipMatch[2];
      continue;
    }
    const profMatch = /^runelite\s+(\d+)\s+profile\(s\),\s+(.+)$/.exec(line);
    if (profMatch) {
      profileCount = Number(profMatch[1]);
      profileStatus = profMatch[2];
    }
  }

  return {
    syncedAt,
    flippingCount,
    flippingStatus,
    profileCount,
    profileStatus,
    rawOutput:
      lines
        .filter((line) => line && !/^(source|destination)\s+/i.test(line))
        .join('\n') || null,
  };
}

function readCachedStateFile(repoDir: string): RawGeStateFile | null {
  const statePath = path.join(repoDir, 'state', 'ge_state.json');
  if (!existsSync(statePath)) return null;
  try {
    return JSON.parse(readFileSync(statePath, 'utf8')) as RawGeStateFile;
  } catch {
    return null;
  }
}

export function buildCachedOffersOverride(repoDir: string, nowMs = Date.now()): Array<Record<string, unknown>> {
  const state = readCachedStateFile(repoDir);
  if (!state?.offers || typeof state.offers !== 'object') {
    return [];
  }

  const offers: Array<Record<string, unknown>> = [];
  for (const [slotKey, row] of Object.entries(state.offers)) {
    const itemId = toFiniteNumber(row.item_id);
    const qty = toFiniteNumber(row.qty);
    const price = toFiniteNumber(row.price);
    const side = row.side === 'sell' ? 'sell' : row.side === 'buy' ? 'buy' : null;
    if (!itemId || !qty || qty <= 0 || !side || !price || price <= 0) {
      continue;
    }
    const placedMs = toFiniteNumber(row.placed_ms);
    const lastFillMs = toFiniteNumber(row.last_fill_ms);
    const ageHours =
      placedMs !== null ? Math.round((Math.max(0, nowMs - placedMs) / 3_600_000) * 100) / 100 : null;
    const lastFillAgeHours =
      lastFillMs !== null
        ? Math.round((Math.max(0, nowMs - lastFillMs) / 3_600_000) * 100) / 100
        : null;

    offers.push({
      slot: Number(slotKey),
      id: Math.round(itemId),
      side,
      qty: Math.round(qty),
      filled_qty: Math.max(0, Math.round(toFiniteNumber(row.filled_qty) ?? 0)),
      price: Math.round(price),
      price_source: row.price_source || 'runelite',
      age_hours: ageHours,
      age_is_floor: Boolean(row.age_is_floor),
      last_fill_age_hours: lastFillAgeHours,
      state: 'ACTIVE',
      intent_id: row.intent?.intent_id ?? null,
      strategy: row.intent?.strategy ?? null,
      hard_exit_at: row.intent?.hard_exit_at ?? null,
    });
  }

  return offers;
}

export function readEvidenceStatus(overrideRepoDir?: string): EvidenceStatus {
  const repoDir = resolveEvidenceRepoDir(overrideRepoDir);
  const planPyPath = path.join(repoDir, 'flipper', 'plan.py');
  const repoReady = existsSync(planPyPath);
  const pythonBin = resolveEvidencePythonBin(repoDir);
  const pythonReady = pythonBin === 'python' || existsSync(pythonBin);

  const state = repoReady ? readCachedStateFile(repoDir) : null;
  const cachedOfferCount = state?.offers ? Object.keys(state.offers).length : 0;

  // Also check profiles.json generatedAt if newer than ge_state.json
  let syncedAt: string | null = state?.synced_at ?? null;
  const profilesPath = path.join(repoDir, 'data', 'incoming', 'runelite', 'profiles.json');
  if (repoReady && existsSync(profilesPath)) {
    try {
      const profilesRaw = JSON.parse(readFileSync(profilesPath, 'utf8')) as { generatedAt?: string };
      if (profilesRaw.generatedAt) {
        syncedAt = profilesRaw.generatedAt;
      }
    } catch {
      // ignore malformed profiles snapshot
    }
  }

  const observedAt = state?.observed_at ?? null;
  let snapshotAgeMinutes: number | null = null;
  if (observedAt) {
    const observedMs = Date.parse(observedAt);
    if (Number.isFinite(observedMs)) {
      snapshotAgeMinutes = Math.round(((Date.now() - observedMs) / 60_000) * 10) / 10;
    }
  }

  let intentQueueCount = 0;
  const intentsDir = path.join(repoDir, 'state', 'intents');
  if (repoReady && existsSync(intentsDir)) {
    try {
      for (const file of readdirSync(intentsDir)) {
        if (!file.endsWith('.json')) continue;
        const parsed = JSON.parse(readFileSync(path.join(intentsDir, file), 'utf8')) as unknown;
        if (Array.isArray(parsed)) {
          intentQueueCount += parsed.length;
        }
      }
    } catch {
      // ignore intent read issues
    }
  }

  const isFresh =
    snapshotAgeMinutes !== null &&
    snapshotAgeMinutes >= 0 &&
    snapshotAgeMinutes <= SNAPSHOT_FRESH_MINUTES;

  return {
    available: repoReady && pythonReady,
    repoReady,
    pythonReady,
    rsn: state?.rsn ?? null,
    slotSource: state?.slot_source ?? null,
    observedAt,
    syncedAt,
    cachedOfferCount,
    snapshotAgeMinutes,
    isFresh,
    intentQueueCount,
  };
}

function isRuneLiteStaleOrMissingError(stderr: string): boolean {
  return /RuneLite (?:snapshot|GE state) is stale|RuneLite GE snapshot is missing|set config\/settings\.json rsn/i.test(
    stderr
  );
}

function extractProcessError(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { stderr?: string; stdout?: string; message?: string; killed?: boolean; signal?: string };
    if (e.killed || e.signal === 'SIGTERM') {
      return 'Evidence planner timed out waiting for market data.';
    }
    const stderr = (e.stderr ?? '').trim();
    if (stderr) {
      const lines = stderr.split(/\r?\n/).filter(Boolean);
      return lines[lines.length - 1] || stderr;
    }
    if (e.message) return e.message;
  }
  return 'Subprocess execution failed';
}

async function runEvidenceSyncUnlocked(overrideRepoDir?: string): Promise<EvidenceSyncResult> {
  const repoDir = resolveEvidenceRepoDir(overrideRepoDir);
  const pythonBin = resolveEvidencePythonBin(repoDir);
  const childEnv = buildSafeSubprocessEnv();

  try {
    const { stdout } = await execFileAsync(pythonBin, ['-m', 'flipper.sync'], {
      cwd: repoDir,
      env: childEnv,
      timeout: SYNC_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER_BYTES,
      windowsHide: true,
    });
    const parsed = parseSyncOutput(stdout);
    return {
      ran: true,
      ok: true,
      ...parsed,
      error: null,
    };
  } catch (err) {
    console.error('runEvidenceSync subprocess failed:', extractProcessError(err));
    return {
      ran: true,
      ok: false,
      syncedAt: null,
      flippingCount: null,
      flippingStatus: null,
      profileCount: null,
      profileStatus: null,
      rawOutput: null,
      error: 'RuneLite local sync failed. Check local server logs.',
    };
  }
}

export async function runEvidenceSync(overrideRepoDir?: string): Promise<EvidenceSyncResult> {
  return withEvidenceLock(() => runEvidenceSyncUnlocked(overrideRepoDir));
}

/**
 * Re-stamps a local-holder plan with the deterministic TS engine economics so
 * every price, tax, target, quantity and profit figure is computed here. The
 * Python holder is trusted only for *what to buy* (which item, which side);
 * sizing, tax, sell target and expected value are re-derived from live data.
 */
export function mergeTsEnginePlan(
  plan: ParsedEvidencePlan,
  items: readonly MarketItem[]
): ParsedEvidencePlan {
  if (items.length === 0 || plan.recommendations.length === 0) {
    return plan;
  }

  const byId = new Map<number, MarketItem>();
  const byName = new Map<string, MarketItem>();
  for (const item of items) {
    byId.set(item.id, item);
    byName.set(item.name.trim().toLowerCase(), item);
  }

  const horizon: PlanHorizon = plan.summary.horizon === 'overnight' ? 'overnight' : 'intraday';
  const strategyMap: Record<string, PlanStrategy> = {
    active: 'active',
    'active-margin': 'active',
    patient: 'patient',
    'patient-band': 'patient',
    'patient-probe': 'probe',
    probe: 'probe',
    time: 'time',
    'time-of-day': 'time',
    balanced: 'balanced',
    conservative: 'conservative',
  };

  const recs: EvidenceRecommendation[] = plan.recommendations.map((row) => {
    const item =
      (row.itemId !== null ? byId.get(row.itemId) : undefined) ??
      byName.get(row.item.trim().toLowerCase());
    if (!item) return row;
    const strategy = strategyMap[row.strategy] ?? 'balanced';
    const scored = scorePlanItem({
      item,
      strategy,
      params: DEFAULT_PLAN_PARAMS,
      horizon,
    });
    if (!scored.suggestable || !scored.economics) return row;

    const qty = Math.max(1, Math.round(row.qty || 1));
    const buyPrice = scored.economics.buyPrice;
    const sellTarget = scored.economics.sellPrice;
    const netMarginPerUnit = scored.economics.netMarginPerItem;
    const expectedProfit = Math.max(0, Math.round(netMarginPerUnit * scored.fill.successProbability * qty));
    return {
      ...row,
      itemId: item.id,
      price: buyPrice,
      capital: qty * buyPrice,
      sellTarget,
      expectedProfit,
      liveLow: Math.round(item.buyPrice),
      liveHigh: Math.round(item.sellPrice),
      strategy,
      reason:
        scored.reasons.length > 0
          ? `${row.reason ? row.reason + ' · ' : ''}${scored.reasons.join(' · ')}`
          : row.reason,
    };
  });

  const plannedBuyGp = recs.reduce((sum, r) => sum + (r.capital ?? 0), 0);
  const deployableGp = plan.summary.deployableGp;
  const summary: EvidencePlanSummary = {
    ...plan.summary,
    plannedBuyGp,
    unspentGp: Math.max(0, deployableGp - plannedBuyGp),
    utilizationPct:
      deployableGp > 0 ? Math.round((plannedBuyGp / deployableGp) * 1000) / 10 : 0,
  };

  const merged: ParsedEvidencePlan = {
    ...plan,
    summary,
    recommendations: recs,
  };
  return {
    ...merged,
    rawMarkdown: formatPlanMarkdown(merged),
  };
}
export async function runEvidencePlan(
  rawInput: Partial<EvidencePlanRequest>,
  overrideRepoDir?: string
): Promise<EvidencePlanResponse> {
  const validated = validatePlanRequest(rawInput);
  const repoDir = resolveEvidenceRepoDir(overrideRepoDir);
  const planPyPath = path.join(repoDir, 'flipper', 'plan.py');

  if (!existsSync(planPyPath)) {
    throw new EvidenceBridgeError(
      'EVIDENCE_REPO_MISSING',
      'Evidence-Based OSRS Flipper repository was not found on disk.',
      503
    );
  }

  return withEvidenceLock(async () => {
    const pythonBin = resolveEvidencePythonBin(repoDir);

    let syncResult: EvidenceSyncResult | null = null;
    if (validated.sync && validated.offerMode !== 'empty') {
      syncResult = await runEvidenceSyncUnlocked(repoDir);
    }

    let offerSource: EvidenceOfferSource = 'live_runelite';
    let warning: string | null = null;
    let stdout = '';

    const childEnv = buildSafeSubprocessEnv();

    const execPlan = async (args: string[]): Promise<string> => {
      const res = await execFileAsync(pythonBin, args, {
        cwd: repoDir,
        env: childEnv,
        timeout: PLAN_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
      });
      return res.stdout;
    };

    if (validated.offerMode === 'empty') {
      offerSource = 'empty';
      warning = 'Planning against 8 open GE slots (live RuneLite offers ignored; intents not written).';
      const args = buildPlanArgs(validated, { offersOverrideJson: '[]', allowWriteIntents: false });
      try {
        stdout = await execPlan(args);
      } catch (err) {
        console.error('flipper.plan (empty) failed:', extractProcessError(err));
        throw new EvidenceBridgeError(
          'PLAN_EXEC_FAILED',
          'Evidence planner execution failed. Check local server logs.',
          502
        );
      }
    } else if (validated.offerMode === 'cached') {
      const cachedOffers = buildCachedOffersOverride(repoDir);
      offerSource = cachedOffers.length > 0 ? 'cached_state' : 'empty';
      warning =
        cachedOffers.length > 0
          ? `Using ${cachedOffers.length} last-cached GE offer(s) from state/ge_state.json (intents not written). Open RuneLite & sync for live slots.`
          : 'No cached GE offers found in state/ge_state.json; planning against 8 empty slots.';
      const args = buildPlanArgs(validated, {
        offersOverrideJson: JSON.stringify(cachedOffers),
        allowWriteIntents: false,
      });
      try {
        stdout = await execPlan(args);
      } catch (err) {
        console.error('flipper.plan (cached) failed:', extractProcessError(err));
        throw new EvidenceBridgeError(
          'PLAN_EXEC_FAILED',
          'Evidence planner execution failed. Check local server logs.',
          502
        );
      }
    } else {
      // 'live' or 'auto'
      const liveArgs = buildPlanArgs(validated, { allowWriteIntents: true });
      try {
        stdout = await execPlan(liveArgs);
        offerSource = 'live_runelite';
      } catch (err) {
        const errMsg = extractProcessError(err);
        if (validated.offerMode === 'auto' && isRuneLiteStaleOrMissingError(errMsg)) {
          const cachedOffers = buildCachedOffersOverride(repoDir);
          offerSource = cachedOffers.length > 0 ? 'cached_state' : 'empty';
          warning =
            cachedOffers.length > 0
              ? `RuneLite GE snapshot is stale or unavailable — fell back to ${cachedOffers.length} last-cached GE offer(s) (intents disabled until RuneLite is live).`
              : 'RuneLite GE snapshot is stale or unavailable — fell back to 8 empty GE slots (intents disabled until RuneLite is live).';
          const fallbackArgs = buildPlanArgs(validated, {
            offersOverrideJson: JSON.stringify(cachedOffers),
            allowWriteIntents: false,
          });
          try {
            stdout = await execPlan(fallbackArgs);
          } catch (fallbackErr) {
            console.error('flipper.plan (auto fallback) failed:', extractProcessError(fallbackErr));
            throw new EvidenceBridgeError(
              'PLAN_EXEC_FAILED',
              'Evidence planner execution failed. Check local server logs.',
              502
            );
          }
        } else {
          console.error('flipper.plan (live) failed:', errMsg);
          const isClientError = /contradiction|unknown strategy|must be/i.test(errMsg);
          throw new EvidenceBridgeError(
            'PLAN_EXEC_FAILED',
            isClientError
              ? 'Invalid planner strategy or parameters.'
              : 'Evidence planner execution failed. Check local server logs.',
            isClientError ? 400 : 502
          );
        }
      }
    }

    const trimmed = stdout.trim();
    const parsed = trimmed.startsWith('{') ? parsePlanJson(trimmed) : parsePlanMarkdown(trimmed);
    let merged = parsed;
    try {
      const snapshot = await fetchMarketSnapshot();
      merged = mergeTsEnginePlan(parsed, snapshot.items);
    } catch (mergeErr) {
      console.warn(
        'Evidence plan TS-engine merge skipped:',
        mergeErr instanceof Error ? mergeErr.message : String(mergeErr)
      );
    }
    const status = readEvidenceStatus(repoDir);

    return {
      ok: true,
      generatedAt: merged.summary.generatedAt,
      offerSource,
      warning,
      sync: syncResult,
      status,
      ...merged,
    };
  });
}
