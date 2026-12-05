import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateGeTaxPerItem } from './ge-math.ts';
import {
  buildPlan,
  computeAbsorptionCap,
  computeEntryPrice,
  computeFillProbability,
  computePlanEconomics,
  computeRoundTripMinutes,
  computeSellTarget,
  normalizePlanRequest,
  PlanEngineError,
  type PlanRequest,
} from './plan-engine.ts';
import type { MarketItem } from './types.ts';

function makeItem(overrides: Partial<MarketItem> = {}): MarketItem {
  return {
    id: 1000,
    name: 'Test item',
    icon: '',
    members: true,
    buyLimit: 10_000,
    highAlch: null,
    buyPrice: 1000,
    sellPrice: 1100,
    highTime: null,
    lowTime: null,
    tax: 0,
    netMargin: 78,
    roiPct: 7.8,
    volume1h: 500,
    volume24h: 10_000,
    avgHigh24h: null,
    avgLow24h: null,
    change24hGp: null,
    change24hPct: null,
    potential4hProfit: 780_000,
    score: 70,
    tier: 'Strong',
    ...overrides,
  };
}

test('normalizePlanRequest validates cash, horizon, strategy, and unknown strategies', () => {
  const ok = normalizePlanRequest({ cashStack: 50_000_000 });
  assert.equal(ok.cashStack, 50_000_000);
  assert.equal(ok.horizon, 'intraday');
  assert.equal(ok.strategy, 'balanced');
  assert.equal(ok.intentMode, 'none');

  const active = normalizePlanRequest({ cashStack: 1_000_000, horizon: 'active' });
  assert.equal(active.horizon, 'intraday');

  assert.throws(() => normalizePlanRequest({ cashStack: -5 }), PlanEngineError);
  assert.throws(() => normalizePlanRequest({ cashStack: 1.5 }), PlanEngineError);
  assert.throws(
    () => normalizePlanRequest({ cashStack: 1_000, strategy: 'cowardly' as never }),
    PlanEngineError
  );
  assert.throws(
    () => normalizePlanRequest({ cashStack: 1_000, horizon: 'overnight', strategy: 'active' }),
    (err: unknown) =>
      err instanceof PlanEngineError && err.code === 'STRATEGY_HORIZON_CONFLICT'
  );
  assert.throws(
    () => normalizePlanRequest({ cashStack: 1_000, maxNewSlots: 9 }),
    PlanEngineError
  );
});

test('computeEntryPrice undercuts low but never exceeds the active premium gate', () => {
  const item = { buyPrice: 100, sellPrice: 110 };
  const active = computeEntryPrice(item, 'aggressive', { maxPriceImprovementPct: 0.01 });
  assert.equal(active, 101);
  assert.ok(active >= item.buyPrice);

  const tightBand = computeEntryPrice({ buyPrice: 100, sellPrice: 100 }, 'aggressive', {
    maxPriceImprovementPct: 0.01,
  });
  assert.equal(tightBand, 100, 'flat market resolves to the low');

  const passive = computeEntryPrice(item, 'passive', { maxPriceImprovementPct: 0.01 });
  assert.ok(passive >= item.buyPrice && passive <= item.sellPrice);
});

test('computeSellTarget bleeds below the live high but keeps a profitable exit', () => {
  const target = computeSellTarget(
    { id: 1, buyPrice: 1000, sellPrice: 1100 },
    1001,
    { sellWalkDownPct: 0.01 }
  );
  assert.ok(target <= 1100, 'never asks above the observed high');
  assert.ok(target >= 1001 + calculateGeTaxPerItem(target, 1), 'clears tax + buy price');

  // Thin spread: bleed would erase profit, so the profitable minimum wins.
  const thin = computeSellTarget({ id: 1, buyPrice: 1000, sellPrice: 1005 }, 1001, {
    sellWalkDownPct: 0.01,
  });
  assert.ok(thin > 1001);
  assert.equal(thin <= 1005, true);
});

test('computePlanEconomics uses exact item-id aware GE tax and ROI', () => {
  const item = makeItem({ id: 13190, buyPrice: 13_800_000, sellPrice: 14_000_000 });
  const econ = computePlanEconomics(item, 13_800_000, 14_000_000);
  assert.equal(econ.taxPerItem, 0, 'Old school bond is tax exempt');
  assert.equal(econ.isTaxExempt, true);
  assert.equal(econ.netMarginPerItem, 200_000);

  const taxed = computePlanEconomics(makeItem(), 100_000, 105_000);
  assert.equal(taxed.taxPerItem, 2_100);
  assert.equal(taxed.netMarginPerItem, 2_900);
  assert.ok(Math.abs(taxed.roiPct - 2.9) < 1e-9);

  const maxCash = computePlanEconomics(makeItem(), 3_450_000_000, 3_500_000_000);
  assert.equal(maxCash.taxPerItem, 5_000_000, 'tax cap applied >2.147B');
  assert.equal(maxCash.netMarginPerItem, 45_000_000);
});

test('computeFillProbability is bounded and rewards liquid two-sided flow', () => {
  const liquid = computeFillProbability({ volume1h: 4000, volume24h: 90_000 }, 'balanced');
  const dead = computeFillProbability({ volume1h: 0, volume24h: 25 }, 'balanced');
  assert.ok(liquid.buyFillProbability > dead.buyFillProbability);
  assert.ok(liquid.successProbability > dead.successProbability);
  assert.ok(dead.successProbability >= 0.05 && dead.successProbability <= 0.98);
  assert.ok(liquid.successProbability <= 0.98);
  assert.ok(liquid.sellPressure > 0);
});

test('computeAbsorptionCap respects buy limits and the horizon', () => {
  const cap = computeAbsorptionCap(
    { volume1h: 5000, volume24h: 100_000, buyLimit: 8 },
    'intraday',
    'balanced'
  );
  assert.ok(cap >= 1 && cap <= 8, 'buy limit caps absorption');

  const liquidCap = computeAbsorptionCap(
    { volume1h: 1000, volume24h: 200_000, buyLimit: 50_000 },
    'intraday',
    'balanced'
  );
  assert.ok(liquidCap > 16, 'liquidity still permits a meaningful size');

  const overnight = computeAbsorptionCap(
    { volume1h: 1000, volume24h: 200_000, buyLimit: 50_000 },
    'overnight',
    'balanced'
  );
  assert.ok(overnight >= liquidCap, 'a longer horizon absorbs at least as much');
});

test('buildPlan allocates across slots within cash, reserve and liquidity', () => {
  const items: MarketItem[] = [
    makeItem({ id: 1, name: 'Liquid flip A', buyPrice: 1000, sellPrice: 1080, volume1h: 800, volume24h: 12_000 }),
    makeItem({ id: 2, name: 'Liquid flip B', buyPrice: 2000, sellPrice: 2150, volume1h: 600, volume24h: 9_000 }),
    makeItem({ id: 3, name: 'Neg margin', buyPrice: 1000, sellPrice: 950, volume1h: 900, volume24h: 15_000 }),
    makeItem({ id: 4, name: 'Dead item', buyPrice: 1000, sellPrice: 1200, volume1h: 0, volume24h: 3 }),
  ];

  const request: Partial<PlanRequest> = {
    cashStack: 5_000_000,
    maxNewSlots: 2,
    intentMode: 'aggressive',
  };
  const plan = buildPlan({ request, items, now: new Date('2026-01-01T00:00:00Z') });

  assert.equal(plan.ok, true);
  assert.equal(plan.engine, 'ts');
  assert.equal(plan.generatedAt, '2026-01-01T00:00:00.000Z');
  assert.ok(plan.recommendations.length <= 2);
  assert.ok(plan.summary.plannedBuyGp <= plan.summary.budgetCap);

  for (const rec of plan.recommendations) {
    assert.ok(rec.qty >= 1);
    assert.ok(rec.buyPrice <= rec.sellTarget);
    assert.ok(rec.expectedProfit >= 0);
    assert.equal(rec.capital, rec.buyPrice * rec.qty);
    assert.ok(rec.expectedProfitPerHour >= 0);
    assert.ok(!plan.recommendations.some((other) => other.itemId === rec.itemId && other !== rec));
  }

  const skippedIds = new Set(plan.skipped.map((s) => s.itemId));
  assert.ok(skippedIds.has(3), 'negative margin is gated out');
  assert.ok(skippedIds.has(4), 'dead liquidity is gated out');
  assert.ok(!plan.recommendations.some((r) => r.itemId === 3 || r.itemId === 4));
});

test('buildPlan sorts by expected profit per hour and reserves cash', () => {
  const items: MarketItem[] = [
    makeItem({ id: 10, name: 'High ROI', buyPrice: 4000, sellPrice: 4600, volume1h: 600, volume24h: 20_000 }),
    makeItem({ id: 11, name: 'Low ROI', buyPrice: 4000, sellPrice: 4080, volume1h: 600, volume24h: 20_000 }),
  ];
  const plan = buildPlan({
    request: { cashStack: 2_000_000, intentMode: 'aggressive', reservePct: 0.1 },
    items,
  });
  assert.equal(plan.summary.reserveGp, 200_000);
  assert.equal(plan.summary.budgetCap, 1_800_000);
  assert.ok(plan.recommendations.length >= 1);
  if (plan.recommendations.length >= 2) {
    assert.ok(
      plan.recommendations[0].expectedProfitPerHour >= plan.recommendations[1].expectedProfitPerHour
    );
  }
});

test('buildPlan handles zero cash and empty universe without throwing', () => {
  const empty = buildPlan({ request: { cashStack: 0 }, items: [] });
  assert.equal(empty.recommendations.length, 0);
  assert.equal(empty.summary.plannedBuyGp, 0);
  assert.equal(empty.summary.constraint, 'no-eligible');

  const emptyZero = buildPlan({ request: { cashStack: 0 }, items: [makeItem()] });
  assert.equal(emptyZero.recommendations.length, 0);
});

test('buildPlan on a big cash stack never exceeds 8 slots', () => {  const items = Array.from({ length: 20 }, (_, i) =>
    makeItem({
      id: 100 + i,
      name: `Item ${i}`,
      buyPrice: 1000 + i,
      sellPrice: 1100 + i,
      volume1h: 400,
      volume24h: 5000,
    })
  );
  const plan = buildPlan({ request: { cashStack: 500_000_000, intentMode: 'aggressive' }, items });
  assert.ok(plan.recommendations.length <= 8);
  assert.equal(plan.summary.slotsMax, 8);
});

test('buildPlan never burns a GE slot on positions that cannot deploy meaningfully', () => {
  const items: MarketItem[] = [
    // Trivial price: max deployable is tiny vs the budget, wastes a slot.
    makeItem({ id: 50, name: 'Feather tier', buyPrice: 2, sellPrice: 4, volume1h: 4000, volume24h: 400_000 }),
    // Liquid and meaningful: should claim a slot.
    makeItem({ id: 51, name: 'Real flip', buyPrice: 5000, sellPrice: 5600, volume1h: 2000, volume24h: 90_000 }),
  ];
  const plan = buildPlan({
    request: { cashStack: 100_000_000, intentMode: 'aggressive', reservePct: 0 },
    items,
  });
  assert.ok(!plan.recommendations.some((r) => r.itemId === 50));
  assert.ok(plan.recommendations.some((r) => r.itemId === 51));
});

test('buildPlan rejects absurd ROI quotes beyond the sanity gate', () => {
  const items: MarketItem[] = [
    makeItem({ id: 60, name: 'Stale 900%', buyPrice: 100, sellPrice: 1000, volume1h: 500, volume24h: 12_000 }),
  ];
  const plan = buildPlan({ request: { cashStack: 10_000_000, intentMode: 'aggressive' }, items });
  assert.ok(!plan.recommendations.some((r) => r.itemId === 60));
  assert.ok(plan.skipped.some((s) => s.itemId === 60 && /sanity gate/.test(s.reason)));
});

test('buildPlan skips stale quotes when timestamps are old', () => {
  const old = Math.floor(Date.now() / 1000) - 6 * 3600;
  const items: MarketItem[] = [
    makeItem({ id: 70, name: 'Old quote', buyPrice: 1000, sellPrice: 1100, sellTime: old, highTime: old, lowTime: old }),
  ];
  const plan = buildPlan({ request: { cashStack: 10_000_000, intentMode: 'aggressive' }, items });
  assert.ok(!plan.recommendations.some((r) => r.itemId === 70));
  assert.ok(plan.skipped.some((s) => s.itemId === 70 && /Stale/.test(s.reason)));
});

test('computeEntryPrice passive band sits above low but within [low, high]', () => {
  const wide = computeEntryPrice({ buyPrice: 1000, sellPrice: 2000 }, 'passive', {
    maxPriceImprovementPct: 0.01,
  });
  assert.ok(wide >= 1000 && wide <= 2000, 'passive entry stays inside [low, high]');

  const tight = computeEntryPrice({ buyPrice: 1000, sellPrice: 1001 }, 'passive', {
    maxPriceImprovementPct: 0.01,
  });
  assert.ok(tight >= 1000 && tight <= 1001, 'thin spread stays within [low, high]');
});

test('computeSellTarget keeps at least 1 GP net profit after tax on every sell price', () => {
  const target = computeSellTarget(
    { id: 1, buyPrice: 1000, sellPrice: 2000 },
    1001,
    { sellWalkDownPct: 0.5 }
  );
  const net = target - calculateGeTaxPerItem(target, 1);
  assert.ok(net > 1000, `sell target ${target} nets ${net} after tax`);
});

test('computeSellTarget nets profit for tax-cap and exempt items', () => {
  // Exempt item: tax == 0, net = target > buyPrice
  const exempt = computeSellTarget(
    { id: 13190, buyPrice: 13_800_000, sellPrice: 14_000_000 },
    13_800_001,
    { sellWalkDownPct: 0 }
  );
  assert.ok(exempt - calculateGeTaxPerItem(exempt, 13190) > 13_800_001, 'exempt nets profit');

  // Taxed item near the 5M cap: break-even is buyPrice + ceil(tax) + 1
  const taxed = computeSellTarget(
    { id: 1, buyPrice: 250_000_000, sellPrice: 260_000_000 },
    250_000_001,
    { sellWalkDownPct: 0 }
  );
  const net = taxed - calculateGeTaxPerItem(taxed, 1);
  assert.ok(net > 250_000_000, `cap-era sell target ${taxed} nets ${net}`);
});

test('computeRoundTripMinutes scales with liquidity and fill probability', () => {
  const liquid = computeRoundTripMinutes(
    60,
    { buyFillProbability: 0.9, sellFillProbability: 0.9, successProbability: 0.81, sellPressure: 1.5 },
    'intraday',
    'balanced'
  );
  const thin = computeRoundTripMinutes(
    0.25,
    { buyFillProbability: 0.9, sellFillProbability: 0.9, successProbability: 0.81, sellPressure: 0.05 },
    'intraday',
    'balanced'
  );
  assert.ok(liquid.roundTripMinutes < thin.roundTripMinutes, `liquid ${liquid.roundTripMinutes}min should be shorter than thin ${thin.roundTripMinutes}min`);

  const lowFill = computeRoundTripMinutes(
    60,
    { buyFillProbability: 0.9, sellFillProbability: 0.1, successProbability: 0.09, sellPressure: 1.5 },
    'intraday',
    'balanced'
  );
  assert.ok(lowFill.roundTripMinutes > liquid.roundTripMinutes, `low fill ${lowFill.roundTripMinutes}min should exceed 90% fill ${liquid.roundTripMinutes}min`);
});