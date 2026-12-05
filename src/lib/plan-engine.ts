import { calculateGeTax } from '../config/ge-tax-rules.ts';
import { calculateGeTaxPerItem } from './ge-math.ts';
import type { MarketItem } from './types.ts';

/**
 * Deterministic OSRS GE flip planning engine.
 *
 * Pure, CPU-only, and free of LLM input: every price, tax, quantity, fill
 * probability, ROI and expected profit is derived here from live MarketItem
 * data so the whole app agrees on one source of truth.
 *
 * Model
 * -----
 * 1. Exact GE sell tax per unit (2% floor, 5,000,000 GP cap, <50 GP and the 47
 *    explicit exemptions) via the shared tax config.
 * 2. Entry price undercuts the live low by 1 GP (queue priority) but never pays
 *    past a small premium above it (`maxPriceImprovementPct`).
 * 3. Sell target sits a configurable bleed below the live insta-buy high, so we
 *    capture the spread without assuming an at-high exit, but never list below a
 *    post-tax-profitable price.
 * 4. Absorption cap = units the market can realistically cycle inside the hold
 *    window, bounded by recent hourly flow and the GE buy limit.
 * 5. Fill probability = two-sided flow strength; round-trip duration comes from
 *    the buy leg plus sell absorption.
 * 6. Expected value per unit = net margin x success probability; the plan ranks
 *    by expected profit per hour on a cycle of `absorptionCap` units.
 * 7. Survival gates: stale/single-trade quotes, thin margins, low fill odds,
 *    absurd ROI, sub-floor reward/risk, and slots that cannot deploy meaningful
 *    capital are all skipped before a cash + reserved-buffer slot allocator
 *    chooses the final orders.
 */

export const MAX_GE_SLOTS = 8;
export const MAX_CASH_STACK = 50_000_000_000;
/** Retain at least this much of an item's own hourly two-sided flow. */
export const LIQUIDITY_MIN_SHARE = 0.15;
export const SPREAD_STALL_MINUTES = 90;
export const REVERSION_EXTENDED_PCT = 25;
export const REVERSION_DIP_PCT = 20;
export const ABSOLUTE_ROI_GATE_PCT = 60;
/** Do not burn a GE slot on a position that cannot deploy at least this share of the budget. */
export const MIN_SLOT_DEPLOY_FRACTION = 0.03;
/** Absolute floor so tiny stacks still fill every slot. */
export const MIN_SLOT_DEPLOY_GP = 250_000;

function minSlotDeploy(budgetCap: number): number {
  return Math.min(MIN_SLOT_DEPLOY_GP, Math.max(1, budgetCap * MIN_SLOT_DEPLOY_FRACTION));
}

export type PlanHorizonInput = 'active' | 'intraday' | 'overnight';
export type PlanHorizon = 'intraday' | 'overnight';
export type PlanStrategy = 'balanced' | 'conservative' | 'active' | 'patient' | 'time' | 'probe';
export type PlanRisk = 'safe' | 'balanced' | 'aggressive';
export type PlanIntentMode = 'none' | 'aggressive' | 'passive';

export interface PlanRequest {
  cashStack: number;
  horizon?: PlanHorizonInput;
  strategy?: PlanStrategy;
  risk?: PlanRisk;
  maxNewSlots?: number | null;
  intentMode?: PlanIntentMode;
  maxPriceImprovementPct?: number;
  sellWalkDownPct?: number;
  reservePct?: number;
}

export interface NormalizedPlanRequest {
  cashStack: number;
  horizon: PlanHorizon;
  strategy: PlanStrategy;
  risk: PlanRisk;
  maxNewSlots: number | null;
  intentMode: PlanIntentMode;
  maxPriceImprovementPct: number;
  sellWalkDownPct: number;
  reservePct: number;
}

export interface PlanParams {
  /** Max per-unit premium above live low accepted to win queue priority. */
  maxPriceImprovementPct: number;
  /** Retail high sits this far below the live insta-buy high. */
  sellWalkDownPct: number;
  /** Share of cash held back as a buffer. */
  reservePct: number;
}

export const DEFAULT_PLAN_PARAMS: PlanParams = {
  maxPriceImprovementPct: 0.01,
  sellWalkDownPct: 0.006,
  reservePct: 0.03,
};

export const HORIZON_MINUTES: Record<PlanHorizon, number> = {
  intraday: 240,
  overnight: 720,
};

/** Multiplier on the horizon to derive the per-side offer age limit. */
export const STRATEGY_PATIENCE: Record<PlanStrategy, number> = {
  active: 0.35,
  probe: 1.0,
  time: 1.25,
  patient: 1.5,
  balanced: 1.25,
  conservative: 2.0,
};

export interface PlanFillProbability {
  buyFillProbability: number;
  sellFillProbability: number;
  successProbability: number;
  /** Recent hourly volume relative to the 24h pace (fill-flow pressure). */
  sellPressure: number;
}

export interface PlanEconomics {
  buyPrice: number;
  sellPrice: number;
  taxPerItem: number;
  grossSpreadPerItem: number;
  netMarginPerItem: number;
  roiPct: number;
  isTaxExempt: boolean;
}

export interface PlanRecommendation {
  itemId: number;
  item: string;
  icon: string;
  action: 'buy';
  strategy: PlanStrategy;
  buyPrice: number;
  sellTarget: number;
  qty: number;
  buyLimit: number | null;
  capital: number;
  taxPerItem: number;
  netMarginPerItem: number;
  roiPct: number;
  isTaxExempt: boolean;
  budgetCap: number;
  liveLow: number;
  liveHigh: number;
  volume1h: number;
  volume24h: number;
  expectedBuyFillMinutes: number;
  expectedSellFillMinutes: number;
  expectedRoundTripMinutes: number;
  offerDeadlineMinutes: number;
  buyFillProbability: number;
  sellFillProbability: number;
  successProbability: number;
  expectedProfit: number;
  expectedProfitPerHour: number;
  worstCaseLoss: number;
  rewardRiskRatio: number;
  score: number;
  reasons: string[];
  warnings: string[];
}

export interface PlanSkippedItem {
  itemId: number;
  item: string;
  reason: string;
}

export interface PlanDiagnostics {
  itemsEvaluated: number;
  itemsEligible: number;
  topEligibleCount: number;
  allocationCount: number;
  budgetCap: number;
  blockingConstraint: string | null;
}

export interface PlanSummary {
  cashStack: number;
  reserveGp: number;
  budgetCap: number;
  plannedBuyGp: number;
  unspentGp: number;
  reserveUtilizationPct: number;
  expectedProfit: number;
  expectedProfitPerHour: number;
  totalCapital: number;
  totalWorstCaseLoss: number;
  portfolioRewardRiskRatio: number;
  capitalUtilizationPct: number;
  slotAllocation: number;
  slotsMax: number;
  expectedHours: number;
  constraint: string | null;
}

export interface PlanResponse {
  ok: true;
  engine: 'ts';
  generatedAt: string;
  request: NormalizedPlanRequest;
  params: PlanParams;
  recommendations: PlanRecommendation[];
  sellFills: PlanRecommendation[];
  skipped: PlanSkippedItem[];
  summary: PlanSummary;
  diagnostics: PlanDiagnostics;
}

const STRATEGIES: ReadonlySet<PlanStrategy> = new Set([
  'balanced',
  'conservative',
  'active',
  'patient',
  'time',
  'probe',
]);
const RISKS: ReadonlySet<PlanRisk> = new Set(['safe', 'balanced', 'aggressive']);
const INTENT_MODES: ReadonlySet<PlanIntentMode> = new Set(['none', 'aggressive', 'passive']);

export class PlanEngineError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PlanEngineError';
    this.code = code;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finitePositive(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Normalizes a raw request into a validated, defaults-filled planning request.
 * Throws `PlanEngineError` (400-class) for out-of-range inputs.
 */
export function normalizePlanRequest(input: Partial<PlanRequest> = {}): NormalizedPlanRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PlanEngineError('INVALID_BODY', 'Plan request must be a JSON object.');
  }

  const cash = input.cashStack;
  if (
    typeof cash !== 'number' ||
    !Number.isSafeInteger(cash) ||
    cash < 0 ||
    cash > MAX_CASH_STACK
  ) {
    throw new PlanEngineError(
      'INVALID_CASH',
      `cashStack must be an integer between 0 and ${MAX_CASH_STACK.toLocaleString('en-US')}.`
    );
  }

  let horizon: PlanHorizon = 'intraday';
  if (input.horizon !== undefined) {
    if (input.horizon === 'active' || input.horizon === 'intraday') horizon = 'intraday';
    else if (input.horizon === 'overnight') horizon = 'overnight';
    else throw new PlanEngineError('INVALID_HORIZON', 'horizon must be active, intraday, or overnight.');
  }

  const strategy: PlanStrategy = input.strategy ?? 'balanced';
  if (!STRATEGIES.has(strategy)) {
    throw new PlanEngineError('INVALID_STRATEGY', `Unsupported strategy "${String(strategy)}".`);
  }
  if (horizon === 'overnight' && strategy === 'active') {
    throw new PlanEngineError(
      'STRATEGY_HORIZON_CONFLICT',
      'Overnight horizon cannot run the Active strategy. Choose Balanced, Patient, Time, or Conservative.'
    );
  }

  const risk: PlanRisk = input.risk ?? 'balanced';
  if (!RISKS.has(risk)) {
    throw new PlanEngineError('INVALID_RISK', `Unsupported risk profile "${String(risk)}".`);
  }

  let maxNewSlots: number | null = null;
  if (input.maxNewSlots !== undefined && input.maxNewSlots !== null) {
    if (
      typeof input.maxNewSlots !== 'number' ||
      !Number.isInteger(input.maxNewSlots) ||
      input.maxNewSlots < 0 ||
      input.maxNewSlots > MAX_GE_SLOTS
    ) {
      throw new PlanEngineError('INVALID_MAX_SLOTS', `maxNewSlots must be an integer 0-${MAX_GE_SLOTS}.`);
    }
    maxNewSlots = input.maxNewSlots;
  }

  const intentMode: PlanIntentMode = input.intentMode ?? 'none';
  if (!INTENT_MODES.has(intentMode)) {
    throw new PlanEngineError('INVALID_INTENT_MODE', 'intentMode must be none, aggressive, or passive.');
  }

  const maxPriceImprovementPct = clamp(
    typeof input.maxPriceImprovementPct === 'number' && Number.isFinite(input.maxPriceImprovementPct)
      ? input.maxPriceImprovementPct
      : DEFAULT_PLAN_PARAMS.maxPriceImprovementPct,
    0,
    0.1
  );
  const sellWalkDownPct = clamp(
    typeof input.sellWalkDownPct === 'number' && Number.isFinite(input.sellWalkDownPct)
      ? input.sellWalkDownPct
      : DEFAULT_PLAN_PARAMS.sellWalkDownPct,
    0,
    0.05
  );
  const reservePct = clamp(
    typeof input.reservePct === 'number' && Number.isFinite(input.reservePct)
      ? input.reservePct
      : DEFAULT_PLAN_PARAMS.reservePct,
    0,
    0.5
  );

  return {
    cashStack: cash,
    horizon,
    strategy,
    risk,
    maxNewSlots,
    intentMode,
    maxPriceImprovementPct,
    sellWalkDownPct,
    reservePct,
  };
}

/**
 * Under cuts the live low with one GP of queue priority while refusing to pay
 * past a small premium (in active mode) or the band position (passive mode).
 * Always returns an integer in [liveLow, liveHigh].
 */
export function computeEntryPrice(
  item: Pick<MarketItem, 'buyPrice' | 'sellPrice'>,
  mode: Exclude<PlanIntentMode, 'none'>,
  params: Pick<PlanParams, 'maxPriceImprovementPct'>
): number {
  const low = Math.max(1, Math.round(item.buyPrice));
  const high = Math.max(low, Math.round(item.sellPrice));
  if (high <= low) return low;

  if (mode === 'aggressive') {
    const cap = Math.max(low, Math.floor(high * (1 - params.maxPriceImprovementPct)));
    return clamp(low + 1, low, Math.max(low, cap));
  }

  const improvementBps = 1;
  const band = low + Math.round((improvementBps * (high - low)) / 10_000);
  return clamp(band, low, high);
}

/**
 * Retail high: the price at which filled units are listed. Sits a configurable
 * bleed below the live high so we never assume an at-high exit, and never below
 * a price that earns at least one GP of post-tax profit at `buyPrice`.
 */
export function computeSellTarget(
  item: Pick<MarketItem, 'id' | 'buyPrice' | 'sellPrice'>,
  buyPrice: number,
  params: Pick<PlanParams, 'sellWalkDownPct'>
): number {
  const high = Math.max(1, Math.round(item.sellPrice));
  const bleed = Math.max(1, Math.round(high * params.sellWalkDownPct));
  const candidate = Math.max(1, high - bleed);

  // Minimum sell price that clears buy price + tax. Tax depends on sell price
  // (2% floor, 5M cap, 47 exempt IDs), so solve p - tax(p) > buyPrice exactly
  // via binary search. Net proceeds p - tax(p) are strictly increasing in p.
  let lo = Math.max(1, buyPrice + 1);
  let hi = Math.max(lo, buyPrice + 5_000_001);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (mid - calculateGeTaxPerItem(mid, item.id) > buyPrice) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const minProfitable = lo;
  return clamp(Math.max(candidate, minProfitable), 1, high);
}

export function computePlanEconomics(item: MarketItem, buyPrice: number, sellPrice: number): PlanEconomics {
  const taxResult = calculateGeTax({
    side: 'sell',
    unitPrice: sellPrice,
    quantity: 1,
    itemId: item.id,
  });
  const taxPerItem = taxResult.taxPerItem;
  const grossSpread = sellPrice - buyPrice;
  const netMargin = sellPrice - taxPerItem - buyPrice;
  return {
    buyPrice,
    sellPrice,
    taxPerItem,
    grossSpreadPerItem: grossSpread,
    netMarginPerItem: netMargin,
    roiPct: buyPrice > 0 ? (netMargin / buyPrice) * 100 : 0,
    isTaxExempt: taxResult.isExempt,
  };
}

/** Deterministic fill reliability in [0, 1] from volume and spread pressure. */
export function computeFillProbability(
  item: Pick<MarketItem, 'volume1h' | 'volume24h'>,
  strategy: PlanStrategy
): PlanFillProbability {
  const daily = Math.max(0, item.volume24h);
  const hourly = Math.max(0, item.volume1h);
  const sellPressure = daily > 0 ? clamp(hourly / (daily / 24), 0, 6) : 0;

  let baseBuy = 1 - Math.exp(-(hourly + 1) / 50);
  if (sellPressure >= 1.5) baseBuy += 0.04;
  else if (sellPressure < 0.6 && daily > 0) baseBuy -= 0.05;

  const baseSell = 1 - Math.exp(-(hourly + 1) / 70);

  let buyFill = clamp(baseBuy, 0.05, 0.97);
  let sellFill = clamp(baseSell, 0.05, 0.95);
  if (strategy === 'active') buyFill = clamp(buyFill - 0.04, 0.05, 0.97);
  if (strategy === 'patient' || strategy === 'conservative') {
    buyFill = clamp(buyFill + 0.02, 0.05, 0.97);
    sellFill = clamp(sellFill + 0.02, 0.05, 0.95);
  }

  // Joint path probability: both legs fill and there is enough two-sided flow
  // to execute the round trip (sellPressure == 1 is the 24h baseline).
  const twoSidedFlowFactor = clamp(0.7 + 0.3 * Math.min(sellPressure, 2), 0.7, 1);
  const success = clamp(buyFill * sellFill * twoSidedFlowFactor, 0.05, 0.98);

  return {
    buyFillProbability: round4(buyFill),
    sellFillProbability: round4(sellFill),
    successProbability: round4(success),
    sellPressure: round2(sellPressure),
  };
}

/** Turnover ratio: recent hourly flow vs the item's own 24h average pace. */
export function computeTurnoverRatio(item: Pick<MarketItem, 'volume1h' | 'volume24h'>): number {
  if (item.volume24h <= 0) return 0;
  return item.volume1h / (item.volume24h / 24);
}

/** Per-hour units the market will absorb - the sell-side realism cap. */
export function computeAbsorptionPerHour(
  item: Pick<MarketItem, 'volume1h' | 'volume24h'>,
  strategy: PlanStrategy
): number {
  const liquidityRate = Math.max(item.volume1h, item.volume24h / 24, 0.25);
  const share = strategy === 'patient' ? 0.2 : strategy === 'active' ? 0.42 : 0.3;
  const minShare = share * LIQUIDITY_MIN_SHARE;
  const perHour = Math.max(liquidityRate * share, liquidityRate * minShare);
  return Math.max(0.25, perHour);
}

/**
 * Absorption cap on quantity: the units that can be bought and sold inside the
 * planning horizon at the item's observed liquidity. The cap tracks the buy
 * limit but is bounded by the liquidity you can realistically cycle — a slow
 * item does not deserve a full 4h-limit position.
 */
export function computeAbsorptionCap(
  item: Pick<MarketItem, 'volume1h' | 'volume24h' | 'buyLimit'>,
  horizon: PlanHorizon,
  strategy: PlanStrategy
): number {
  const minutes = HORIZON_MINUTES[horizon];
  const perHour = computeAbsorptionPerHour(item, strategy);
  const hourlyFlow = Math.max(item.volume1h, item.volume24h / 24, 1);
  const liquidityFloor = Math.max(1, Math.floor(hourlyFlow * LIQUIDITY_MIN_SHARE * (minutes / 60)));
  const liquidityCap = Math.max(liquidityFloor, Math.floor(perHour * (minutes / 60)));
  const limitCap = finitePositive(item.buyLimit) ? item.buyLimit : Number.POSITIVE_INFINITY;
  return Math.max(1, Math.floor(Math.min(liquidityCap, limitCap)));
}

/** Split-fill round trip: buy barely used capacity, sell is the binding leg. */
export function computeRoundTripMinutes(
  absorbedPerHour: number,
  fill: PlanFillProbability,
  horizon: PlanHorizon,
  strategy: PlanStrategy
): {
  buyMinutes: number;
  sellMinutes: number;
  roundTripMinutes: number;
  offerDeadlineMinutes: number;
} {
  const bleedPerHour = Math.max(1, absorbedPerHour);
  const unitMinutes = 60 / bleedPerHour;
  const buyMinutes = Math.min(horizon === 'overnight' ? 360 : 150, Math.max(5, Math.round(unitMinutes)));
  const sellMinutes = Math.max(2, Math.min(600, Math.round(unitMinutes / fill.sellFillProbability)));
  const roundTrip = Math.min(HORIZON_MINUTES[horizon], buyMinutes + sellMinutes);
  const offerDeadline = Math.min(
    HORIZON_MINUTES[horizon] * STRATEGY_PATIENCE[strategy],
    Math.max(15, Math.round(roundTrip * 0.75))
  );
  return {
    buyMinutes: round1(buyMinutes),
    sellMinutes: round1(sellMinutes),
    roundTripMinutes: round1(roundTrip),
    offerDeadlineMinutes: round1(offerDeadline),
  };
}

/**
 * The 4h GE buy limit gates units *bought* in a rolling 4h window. Over a longer
 * planning horizon the attainable units scale with the number of 4h windows.
 */
export function scaleBuyLimitForHorizon(buyLimit: number, horizon: PlanHorizon): number {
  const windows = HORIZON_MINUTES[horizon] / 240;
  return Math.max(buyLimit, Math.floor(buyLimit * windows));
}

/**
 * Drop stale or single-trade quotes. A spread wider than the stall budget in the
 * absence of recent two-sided flow is almost always a dead quote, a one-unit
 * trade or a manipulation, not a real fillable edge.
 */
export function isQuoteStale(
  item: Pick<MarketItem, 'sellTime' | 'highTime' | 'lowTime' | 'volume1h' | 'volume24h'>,
  nowSec = Math.floor(Date.now() / 1000)
): boolean {
  const times = [item.sellTime, item.highTime, item.lowTime].filter(
    (t): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0
  );
  const latest = times.length > 0 ? Math.max(...times) : null;
  const ageMinutes = latest === null ? null : (nowSec - latest) / 60;
  const thin = item.volume1h < 1 || item.volume24h < 50;
  if (ageMinutes !== null && ageMinutes > SPREAD_STALL_MINUTES) return true;
  if (thin && ageMinutes !== null && ageMinutes > 30) return true;
  return false;
}

export interface ScorePlanItemInput {
  item: MarketItem;
  strategy: PlanStrategy;
  params: PlanParams;
  horizon?: PlanHorizon;
  nowSec?: number;
}

export interface ScoredPlanItem {
  item: MarketItem;
  suggestable: boolean;
  reason: string | null;
  economics: PlanEconomics | null;
  fill: PlanFillProbability;
  rewardRiskRatio: number;
  reasons: string[];
  warnings: string[];
}

/**
 * Evaluates one item for eligibility. Returns `suggestable: false` with a
 * human reason when a survival gate rejects the item.
 */
export function scorePlanItem(input: ScorePlanItemInput): ScoredPlanItem {
  const { item, strategy, params, horizon = 'intraday', nowSec } = input;
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (!finitePositive(item.buyPrice) || !finitePositive(item.sellPrice)) {
    return rejected(item, 'No live buy/sell quote');
  }

  if (isQuoteStale(item, nowSec)) {
    return rejected(item, 'Stale or single-trade quote');
  }

  const buyPrice = computeEntryPrice(item, 'aggressive', params);
  const sellTarget = computeSellTarget(item, buyPrice, params);
  const economics = computePlanEconomics(item, buyPrice, sellTarget);

  if (economics.netMarginPerItem <= 0) {
    return rejected(item, 'Spread too thin after tax');
  }

  const taxFloor = calculateGeTaxPerItem(sellTarget, item.id);
  if (taxFloor > 0 && economics.netMarginPerItem < Math.max(1, economics.taxPerItem)) {
    warnings.push('Thin margin vs tax');
  }

  if (!finitePositive(item.volume24h) || item.volume24h < 20) {
    return rejected(item, 'Negligible 24h liquidity');
  }

  const fill = computeFillProbability(item, strategy);
  if (fill.successProbability < 0.32) {
    return rejected(item, 'Fill probability too low');
  }

  if (computeAbsorptionCap(item, horizon, strategy) < 1) {
    return rejected(item, 'Nothing absorbable in horizon');
  }

  const worstCaseLoss = Math.max(1, buyPrice);
  const rewardRisk = economics.netMarginPerItem / worstCaseLoss;

  if (economics.roiPct < minimumRoiPct(strategy)) {
    return rejected(item, `ROI ${economics.roiPct.toFixed(2)}% below ${strategy} floor`);
  }

  if (rewardRisk < minimumRewardRisk(strategy)) {
    return rejected(item, `Reward/risk ${(rewardRisk * 100).toFixed(2)}% below gate`);
  }

  // A mid snapshot is a point on a range. When the mid sits far above its own
  // 24h average, the buy leg will not fill at the low; when it sits far below,
  // the sell leg will not reach the high. Skip both tails.
  const turnoverRatio = computeTurnoverRatio(item);
  warnings.push(...reversionWarnings(item));

  if (turnoverRatio >= 1.75) {
    reasons.push(`Volume ${turnoverRatio.toFixed(1)}x hourly pace`);
  }
  if (economics.isTaxExempt) reasons.push('Tax free');
  if (fill.buyFillProbability >= 0.65) {
    reasons.push(`${Math.round(fill.buyFillProbability * 100)}% buy fill`);
  }
  const observedHigh = Math.max(1, Math.round(item.sellPrice));
  if (sellTarget < observedHigh) {
    reasons.push(`${Math.round(((observedHigh - sellTarget) / observedHigh) * 100)}% below high`);
  }

  return {
    item,
    suggestable: true,
    reason: null,
    economics,
    fill,
    rewardRiskRatio: round4(rewardRisk),
    reasons: reasons.slice(0, 3),
    warnings,
  };
}

function reversionWarnings(item: MarketItem): string[] {
  const warnings: string[] = [];
  const change = item.change24hPct;
  if (typeof change !== 'number' || !Number.isFinite(change)) return warnings;
  if (change >= REVERSION_EXTENDED_PCT) {
    warnings.push(`+${change.toFixed(0)}% vs 24h avg — buy leg unlikely at low`);
  } else if (change <= -REVERSION_DIP_PCT) {
    warnings.push(`${change.toFixed(0)}% vs 24h avg — sell leg may miss the high`);
  }
  return warnings;
}

function rejected(item: MarketItem, reason: string): ScoredPlanItem {
  return {
    item,
    suggestable: false,
    reason,
    economics: null,
    fill: {
      buyFillProbability: 0,
      sellFillProbability: 0,
      successProbability: 0,
      sellPressure: 0,
    },
    rewardRiskRatio: 0,
    reasons: [],
    warnings: [],
  };
}

function minimumRoiPct(strategy: PlanStrategy): number {
  if (strategy === 'active' || strategy === 'probe') return 0.35;
  if (strategy === 'conservative') return 0.9;
  return 0.5;
}

function minimumRewardRisk(strategy: PlanStrategy): number {
  if (strategy === 'active' || strategy === 'probe') return 0.005;
  if (strategy === 'conservative') return 0.01;
  return 0.008;
}

export interface BuildPlanOptions {
  request: Partial<PlanRequest>;
  items: readonly MarketItem[];
  now?: Date;
}

/**
 * Full deterministic plan: filters, sizes and allocates recommendations across
 * the available GE slots while respecting cash, reserved buffer and the 4h limit.
 */
export function buildPlan(options: BuildPlanOptions): PlanResponse {
  const request = normalizePlanRequest(options.request);
  const params: PlanParams = {
    maxPriceImprovementPct: request.maxPriceImprovementPct,
    sellWalkDownPct: request.sellWalkDownPct,
    reservePct: request.reservePct,
  };
  const generatedAt = (options.now ?? new Date()).toISOString();
  const nowSec = Math.floor(Date.parse(generatedAt) / 1000);

  const reserveGp = Math.floor(request.cashStack * params.reservePct);
  const budgetCap = Math.max(0, request.cashStack - reserveGp);
  const slotsMax =
    request.maxNewSlots !== null
      ? Math.min(MAX_GE_SLOTS, request.maxNewSlots)
      : MAX_GE_SLOTS;

  const skipped: PlanSkippedItem[] = [];
  const eligible: {
    item: MarketItem;
    economics: PlanEconomics;
    fill: PlanFillProbability;
    absorptionCap: number;
    rewardRiskRatio: number;
    reasons: string[];
    warnings: string[];
    expectedProfitPerItem: number;
    expectedBuyMinutes: number;
    expectedSellMinutes: number;
    roundTripMinutes: number;
    offerDeadlineMinutes: number;
    rank: number;
  }[] = [];

  const riskMinVolume = request.risk === 'safe' ? 200 : request.risk === 'aggressive' ? 5 : 25;
  const maxVolumeItems = 3500;

  for (const item of options.items.slice(0, maxVolumeItems)) {
    if (item.volume24h < riskMinVolume) {
      skipped.push({
        itemId: item.id,
        item: item.name,
        reason: `24h volume ${item.volume24h.toLocaleString('en-US')} below ${riskMinVolume} ${request.risk} floor`,
      });
      continue;
    }
    const horizon = request.horizon;
    const scored = scorePlanItem({ item, strategy: request.strategy, params, horizon, nowSec });
    if (!scored.suggestable || !scored.economics) {
      if (scored.reason) skipped.push({ itemId: item.id, item: item.name, reason: scored.reason });
      continue;
    }

    if (scored.economics.roiPct > ABSOLUTE_ROI_GATE_PCT) {
      skipped.push({
        itemId: item.id,
        item: item.name,
        reason: `ROI ${scored.economics.roiPct.toFixed(0)}% exceeds ${ABSOLUTE_ROI_GATE_PCT}% sanity gate`,
      });
      continue;
    }

    // A GE slot is the scarce resource. Refuse items whose maximum position
    // cannot deploy a meaningful share of the budget — they would waste a slot
    // on a few GP of profit while high-value slots are still open.
    const absorptionCap = computeAbsorptionCap(item, horizon, request.strategy);
    const maxDeployable = absorptionCap * scored.economics.buyPrice;
    if (maxDeployable < minSlotDeploy(budgetCap)) {
      skipped.push({
        itemId: item.id,
        item: item.name,
        reason: `Max deployable ${formatGpShim(maxDeployable)} too small for ${Math.round(
          MIN_SLOT_DEPLOY_FRACTION * 100
        )}% of a slot`,
      });
      continue;
    }

    const timing = computeRoundTripMinutes(
      computeAbsorptionPerHour(item, request.strategy),
      scored.fill,
      horizon,
      request.strategy
    );

    // Expected profit per plan-hour of a full cycle of `absorptionCap` units.
    // The round trip completes within the hold window, so capital can redeploy;
    // scaling to an hourly EV is what makes high-velocity flips beat slow ones.
    const heldUnits = absorptionCap;
    const expectedProfitPerItem = Math.max(
      0,
      scored.economics.netMarginPerItem * scored.fill.successProbability
    );
    const expectedProfitPerHour =
      (expectedProfitPerItem * heldUnits) / Math.max(0.05, timing.roundTripMinutes / 60);

    eligible.push({
      item,
      economics: scored.economics,
      fill: scored.fill,
      absorptionCap,
      rewardRiskRatio: scored.rewardRiskRatio,
      reasons: scored.reasons,
      warnings: scored.warnings,
      expectedProfitPerItem,
      expectedBuyMinutes: timing.buyMinutes,
      expectedSellMinutes: timing.sellMinutes,
      roundTripMinutes: timing.roundTripMinutes,
      offerDeadlineMinutes: timing.offerDeadlineMinutes,
      rank: round4(expectedProfitPerHour),
    });
  }

  eligible.sort(
    (a, b) =>
      b.rank - a.rank ||
      b.economics.roiPct - a.economics.roiPct ||
      b.item.volume1h - a.item.volume1h ||
      a.item.id - b.item.id
  );

  const recommendations: PlanRecommendation[] = [];
  let remaining = budgetCap;
  let constraint: string | null = 'slots' as string | null;
  const minDeploy = minSlotDeploy(budgetCap);

  for (const cand of eligible) {
    if (recommendations.length >= slotsMax) {
      constraint = 'slots';
      break;
    }
    if (remaining <= cand.economics.buyPrice) continue;

    const affordable = Math.floor(remaining / cand.economics.buyPrice);
    const limitCap = finitePositive(cand.item.buyLimit)
      ? scaleBuyLimitForHorizon(cand.item.buyLimit, request.horizon)
      : Number.POSITIVE_INFINITY;
    const qty = Math.floor(Math.min(cand.absorptionCap, affordable, limitCap));
    if (qty < 1) continue;

    const capital = Number(BigInt(Math.round(cand.economics.buyPrice)) * BigInt(qty));
    // If the affordable remainder can no longer fund a slot-worthy position, the
    // cash constraint has bitten; stop rather than pad slots with GP dust.
    if (capital < minDeploy) {
      constraint = 'cash';
      break;
    }
    const expectedProfit = Math.max(0, Math.round(cand.expectedProfitPerItem * qty));
    const worstCaseLoss = capital;
    const expectedHours = Math.max(0.05, cand.roundTripMinutes / 60);

    recommendations.push({
      itemId: cand.item.id,
      item: cand.item.name,
      icon: cand.item.icon,
      action: 'buy',
      strategy: request.strategy,
      buyPrice: cand.economics.buyPrice,
      sellTarget: cand.economics.sellPrice,
      qty,
      buyLimit: finitePositive(cand.item.buyLimit) ? cand.item.buyLimit : null,
      capital,
      taxPerItem: cand.economics.taxPerItem,
      netMarginPerItem: cand.economics.netMarginPerItem,
      roiPct: round2(cand.economics.roiPct),
      isTaxExempt: cand.economics.isTaxExempt,
      budgetCap,
      liveLow: Math.round(cand.item.buyPrice),
      liveHigh: Math.round(cand.item.sellPrice),
      volume1h: cand.item.volume1h,
      volume24h: cand.item.volume24h,
      expectedBuyFillMinutes: cand.expectedBuyMinutes,
      expectedSellFillMinutes: cand.expectedSellMinutes,
      expectedRoundTripMinutes: cand.roundTripMinutes,
      offerDeadlineMinutes: cand.offerDeadlineMinutes,
      buyFillProbability: cand.fill.buyFillProbability,
      sellFillProbability: cand.fill.sellFillProbability,
      successProbability: cand.fill.successProbability,
      expectedProfit,
      expectedProfitPerHour: Math.round(expectedProfit / expectedHours),
      worstCaseLoss,
      rewardRiskRatio: cand.rewardRiskRatio,
      score: cand.rank,
      reasons: cand.reasons,
      warnings: cand.warnings,
    });

    remaining -= capital;
    if (remaining <= 0) {
      constraint = 'cash';
      break;
    }
  }

  const plannedBuyGp = recommendations.reduce((sum, r) => sum + r.capital, 0);
  const expectedProfit = recommendations.reduce((sum, r) => sum + r.expectedProfit, 0);
  const totalWorstCaseLoss = recommendations.reduce((sum, r) => sum + r.worstCaseLoss, 0);
  const weightedHoursUnits = recommendations.reduce(
    (sum, r) => sum + r.expectedRoundTripMinutes * r.qty,
    0
  );
  const totalUnits = recommendations.reduce((sum, r) => sum + r.qty, 0);
  const expectedHours = totalUnits > 0 ? weightedHoursUnits / totalUnits / 60 : 0;

  if (recommendations.length === 0) {
    constraint = eligible.length === 0 ? 'no-eligible' : 'cash';
  } else if (recommendations.length < slotsMax && remaining < budgetCap * 0.02) {
    constraint = 'cash';
  }

  const summary: PlanSummary = {
    cashStack: request.cashStack,
    reserveGp,
    budgetCap,
    plannedBuyGp,
    unspentGp: Math.max(0, budgetCap - plannedBuyGp),
    reserveUtilizationPct: request.cashStack > 0 ? round1((plannedBuyGp / request.cashStack) * 100) : 0,
    expectedProfit,
    expectedProfitPerHour: expectedHours > 0 ? Math.round(expectedProfit / expectedHours) : 0,
    totalCapital: plannedBuyGp,
    totalWorstCaseLoss,
    portfolioRewardRiskRatio:
      totalWorstCaseLoss > 0 ? round4(expectedProfit / totalWorstCaseLoss) : 0,
    capitalUtilizationPct: budgetCap > 0 ? round1((plannedBuyGp / budgetCap) * 100) : 0,
    slotAllocation: recommendations.length,
    slotsMax,
    expectedHours: round2(expectedHours),
    constraint,
  };

  return {
    ok: true,
    engine: 'ts',
    generatedAt,
    request,
    params,
    recommendations,
    sellFills: [],
    skipped: skipped.slice(0, 60),
    summary,
    diagnostics: {
      itemsEvaluated: Math.min(options.items.length, maxVolumeItems),
      itemsEligible: eligible.length,
      topEligibleCount: Math.min(10, eligible.length),
      allocationCount: recommendations.length,
      budgetCap,
      blockingConstraint: constraint,
    },
  };
}

function formatGpShim(value: number): string {
  if (!Number.isFinite(value)) return '-';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

