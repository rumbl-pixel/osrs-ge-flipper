import test from 'node:test';
import assert from 'node:assert/strict';
import { ARBITRAGE_RECIPES, evaluateArbitrageRecipes } from './arbitrage.ts';
import type { MarketItem } from './types.ts';

function makeItem(
  id: number,
  name: string,
  buyPrice: number,
  sellPrice: number,
  volume1h = 500
): MarketItem {
  return {
    id,
    name,
    icon: `${name}.png`,
    members: true,
    buyLimit: 100,
    highAlch: 0,
    buyPrice,
    sellPrice,
    highTime: 1700000000,
    lowTime: 1700000000,
    tax: Math.floor(sellPrice * 0.02),
    netMargin: sellPrice - Math.floor(sellPrice * 0.02) - buyPrice,
    roiPct: 0,
    volume1h,
    volume24h: volume1h * 24,
    avgHigh24h: sellPrice,
    avgLow24h: buyPrice,
    change24hGp: 0,
    change24hPct: 0,
    potential4hProfit: 0,
    score: 50,
    tier: 'Solid',
  };
}

test('ARBITRAGE_RECIPES contains sets (box & unpack), decanting, and crafting recipes', () => {
  const sets = ARBITRAGE_RECIPES.filter((r) => r.category === 'set');
  const decants = ARBITRAGE_RECIPES.filter((r) => r.category === 'decant');
  const recipes = ARBITRAGE_RECIPES.filter((r) => r.category === 'recipe');

  assert.equal(sets.length, 22, '11 armour sets x 2 directions (box + unpack)');
  assert.equal(decants.length, 14, '7 potions x 2 decant ratios');
  assert.ok(recipes.length >= 12, 'cannonballs, battlestaves, unf potions, godswords');
});

test('evaluateArbitrageRecipes computes set box and unpack with exact 2% GE tax', () => {
  // Dharok's pieces: 4716, 4718, 4720, 4722; Set box: 12877
  const items: MarketItem[] = [
    makeItem(4716, "Dharok's helm", 500_000, 520_000, 120),
    makeItem(4718, "Dharok's greataxe", 800_000, 820_000, 90),
    makeItem(4720, "Dharok's platebody", 1_000_000, 1_050_000, 110),
    makeItem(4722, "Dharok's platelegs", 700_000, 740_000, 85),
    makeItem(12877, "Dharok's armour set", 3_050_000, 3_200_000, 40),
  ];

  const results = evaluateArbitrageRecipes(items);
  assert.equal(results.length, 2);

  const box = results.find((r) => r.recipe.id === 'set_box_dharoks');
  const unpack = results.find((r) => r.recipe.id === 'set_unpack_dharoks');
  assert.ok(box, 'expected box Dharoks recipe');
  assert.ok(unpack, 'expected unpack Dharoks recipe');

  // Box: buy 4 pieces = 3,000,000; sell set = 3,200,000; tax = 64,000; net = 3,136,000 -> profit +136,000
  assert.equal(box.inputCost, 3_000_000);
  assert.equal(box.outputGross, 3_200_000);
  assert.equal(box.outputTax, 64_000);
  assert.equal(box.outputNet, 3_136_000);
  assert.equal(box.netProfit, 136_000);
  assert.equal(box.bottleneckVol1h, 40);

  // Unpack: buy set = 3,050,000; sell 4 pieces = 3,130,000;
  // tax = floor(520k*0.02)=10400 + floor(820k*0.02)=16400 + floor(1050k*0.02)=21000 + floor(740k*0.02)=14800 = 62,600
  // outputNet = 3,067,400 -> profit +17,400
  assert.equal(unpack.inputCost, 3_050_000);
  assert.equal(unpack.outputGross, 3_130_000);
  assert.equal(unpack.outputTax, 62_600);
  assert.equal(unpack.outputNet, 3_067_400);
  assert.equal(unpack.netProfit, 17_400);

  // Sorted by netProfit descending
  assert.equal(results[0].recipe.id, 'set_box_dharoks');
  assert.equal(results[1].recipe.id, 'set_unpack_dharoks');
});

test('evaluateArbitrageRecipes computes 4x(3) -> 3x(4) decanting math and per-item 2% tax', () => {
  // Prayer potion(3) = 139, Prayer potion(4) = 2434
  // Buy 4 x 7,000 = 28,000
  // Sell 3 x 10,000 = 30,000; tax = 3 * floor(10,000 * 0.02) = 3 * 200 = 600
  // outputNet = 29,400 -> netProfit = 1,400; roiPct = (1400 / 28000) * 100 = 5%
  const items: MarketItem[] = [
    makeItem(139, 'Prayer potion(3)', 7_000, 7_200, 1_500),
    makeItem(2434, 'Prayer potion(4)', 9_800, 10_000, 8_000),
  ];

  const results = evaluateArbitrageRecipes(items);
  assert.equal(results.length, 1);

  const decant = results[0];
  assert.equal(decant.recipe.id, 'decant_3to4_prayer');
  assert.equal(decant.inputCost, 28_000);
  assert.equal(decant.outputGross, 30_000);
  assert.equal(decant.outputTax, 600);
  assert.equal(decant.outputNet, 29_400);
  assert.equal(decant.netProfit, 1_400);
  assert.equal(Number(decant.roiPct.toFixed(2)), 5);
  assert.equal(decant.bottleneckVol1h, 1_500);
});

test('evaluateArbitrageRecipes skips recipes with missing items or zero prices', () => {
  // Only provide Steel bar (2353) without Cannonball (2), and Ranarr weed (257) with 0 price
  const items: MarketItem[] = [
    makeItem(2353, 'Steel bar', 500, 520, 5_000),
    makeItem(257, 'Ranarr weed', 0, 6_000, 2_000),
    makeItem(227, 'Vial of water', 5, 6, 10_000),
    makeItem(99, 'Ranarr potion (unf)', 6_100, 6_300, 1_500),
  ];

  const results = evaluateArbitrageRecipes(items);
  assert.equal(results.length, 0);
});
