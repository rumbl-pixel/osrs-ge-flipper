import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateFlipScore,
  calculateFlipScoreBreakdown,
  calculateGeTaxPerItem,
  calculateNetMargin,
  calculateRoiPercent,
  formatGp,
  formatSignedGp,
  getWikiIconUrl,
} from './ge-math.ts';

test('calculateGeTaxPerItem handles exemption under 50 GP, 2% floor, and 5M cap', () => {
  assert.equal(calculateGeTaxPerItem(0), 0);
  assert.equal(calculateGeTaxPerItem(1), 0);
  assert.equal(calculateGeTaxPerItem(49), 0);
  assert.equal(calculateGeTaxPerItem(50), 1);
  assert.equal(calculateGeTaxPerItem(100), 2);
  assert.equal(calculateGeTaxPerItem(199), 3);
  assert.equal(calculateGeTaxPerItem(1_000_000), 20_000);
  assert.equal(calculateGeTaxPerItem(250_000_000), 5_000_000);
  assert.equal(calculateGeTaxPerItem(3_500_000_000), 5_000_000);
});

test('calculateNetMargin and calculateRoiPercent handle normal, tax-free, and >2.147B items', () => {
  // Tax-free item
  assert.equal(calculateNetMargin(40, 45), 5);
  assert.equal(Number(calculateRoiPercent(40, 45).toFixed(2)), 12.5);

  // Normal taxed item: buy 100k, sell 105k -> tax 2,100 -> net 2,900
  assert.equal(calculateNetMargin(100_000, 105_000), 2_900);
  assert.equal(Number(calculateRoiPercent(100_000, 105_000).toFixed(2)), 2.9);

  // >2.147B Platinum-token scale flip: buy 3.45B, sell 3.50B -> tax capped at 5M -> net 45M
  assert.equal(calculateNetMargin(3_450_000_000, 3_500_000_000), 45_000_000);

  // Explicitly tax-exempt itemId (13190 = Old school bond): 0 tax even at 14M GP
  assert.equal(calculateGeTaxPerItem(14_000_000, 13190), 0);
  assert.equal(calculateNetMargin(13_800_000, 14_000_000, 13190), 200_000);
  assert.equal(
    Number(calculateRoiPercent(13_800_000, 14_000_000, 13190).toFixed(2)),
    Number(((200_000 / 13_800_000) * 100).toFixed(2))
  );
});

test('formatGp and formatSignedGp format negative, small, k, M, and >2.147B B values', () => {
  assert.equal(formatGp(null), '—');
  assert.equal(formatGp(420), '420');
  assert.equal(formatGp(-9_500), '-9,500');
  assert.equal(formatGp(45_200), '45.2k');
  assert.equal(formatGp(12_340_000), '12.34M');
  assert.equal(formatGp(3_500_000_000), '3.50B');
  assert.equal(formatSignedGp(250_000), '+250.0k');
  assert.equal(formatSignedGp(-250_000), '-250.0k');
});

test('calculateFlipScore penalizes negative/zero-volume items and rewards liquid profitable flips', () => {
  const bad = calculateFlipScore({
    netMargin: -50,
    roiPct: -1,
    volume1h: 500,
    volume24h: 10_000,
    buyLimit: 1000,
    buyPrice: 5000,
  });
  assert.equal(bad.score, 0);
  assert.equal(bad.tier, 'Thin');

  const noVol = calculateFlipScore({
    netMargin: 1000,
    roiPct: 5,
    volume1h: 0,
    volume24h: 0,
    buyLimit: 100,
    buyPrice: 20_000,
  });
  assert.equal(noVol.score, 0);

  const prime = calculateFlipScore({
    netMargin: 180,
    roiPct: 4.5,
    volume1h: 4500,
    volume24h: 95_000,
    buyLimit: 10_000,
    buyPrice: 4000,
  });
  assert.ok(prime.score >= 75, `Expected high score, got ${prime.score}`);

  const breakdown = calculateFlipScoreBreakdown({
    netMargin: 180,
    roiPct: 4.5,
    volume1h: 4500,
    volume24h: 95_000,
    buyLimit: 10_000,
    buyPrice: 4000,
  });
  assert.equal(breakdown.score, prime.score);
  assert.equal(breakdown.tier, prime.tier);
  assert.equal(
    breakdown.liquidityScore + breakdown.roiScore + breakdown.profitScore,
    breakdown.score
  );
});

test('getWikiIconUrl encodes spaces as underscores', () => {
  assert.equal(
    getWikiIconUrl('Abyssal whip.png'),
    'https://oldschool.runescape.wiki/images/Abyssal_whip.png'
  );
});
