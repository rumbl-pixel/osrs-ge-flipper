import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWikiSnapshotRows,
  roundToMinuteIso,
  type WikiAggregateMap,
  type WikiLatestMap,
  type WikiMappingItem,
} from './price-snapshot.ts';

test('roundToMinuteIso truncates seconds and milliseconds cleanly', () => {
  const iso = roundToMinuteIso(new Date('2026-11-27T15:05:42.789Z'));
  assert.equal(iso, '2026-11-27T15:05:00.000Z');
});

test('buildWikiSnapshotRows joins mapping/latest/5m/1h, filters illiquid items, and preserves >2.147B prices', () => {
  const mapping: WikiMappingItem[] = [
    { id: 20997, name: 'Twisted bow', members: true, limit: 8, highalch: 2_400_000, icon: 'Twisted bow.png' },
    { id: 565, name: 'Blood rune', members: true, limit: 25_000, highalch: 240, icon: 'Blood rune.png' },
    { id: 9999, name: 'Dead illiquid item', members: false, limit: 100, icon: 'Dead.png' },
    { id: 9998, name: 'Zero price item', members: false, limit: 100, icon: 'Zero.png' },
  ];

  const latest: WikiLatestMap = {
    '20997': { high: 3_500_000_001, highTime: 1795780000, low: 3_450_000_001, lowTime: 1795779990 },
    '565': { high: 230, highTime: 1795780010, low: 222, lowTime: 1795780005 },
    '9999': { high: 500, highTime: 1795700000, low: 400, lowTime: 1795700000 },
    '9998': { high: 0, highTime: null, low: null, lowTime: null },
  };

  const fiveMin: WikiAggregateMap = {
    '20997': { avgHighPrice: 3_499_000_000, highPriceVolume: 2, avgLowPrice: 3_455_000_000, lowPriceVolume: 1 },
    // Blood rune missing from 5m -> handled gracefully
  };

  const oneHour: WikiAggregateMap = {
    '565': { avgHighPrice: 229, highPriceVolume: 5000, avgLowPrice: 221, lowPriceVolume: 4800 },
    '9999': { avgHighPrice: 500, highPriceVolume: 1, avgLowPrice: 400, lowPriceVolume: 0 }, // below minVol1h=10 and minVol5m=2
  };

  const capturedAt = new Date('2026-11-27T15:05:33.123Z');
  const { capturedAtIso, catalogRows, snapshotRows } = buildWikiSnapshotRows({
    mapping,
    latest,
    fiveMin,
    oneHour,
    capturedAt,
  });

  assert.equal(capturedAtIso, '2026-11-27T15:05:00.000Z');
  // Catalog includes active snapshot items only (20997 and 565)
  assert.equal(catalogRows.length, 2);
  assert.equal(snapshotRows.length, 2);

  const tbow = snapshotRows.find((r) => r.item_id === 20997)!;
  assert.equal(tbow.latest_high, 3_500_000_001);
  assert.equal(tbow.latest_low, 3_450_000_001);
  assert.equal(tbow.vol_high_5m, 2);
  assert.equal(tbow.vol_low_5m, 1);
  assert.equal(tbow.avg_high_1h, null);
  assert.equal(tbow.vol_high_1h, 0);

  const blood = snapshotRows.find((r) => r.item_id === 565)!;
  assert.equal(blood.avg_high_5m, null);
  assert.equal(blood.vol_high_5m, 0);
  assert.equal(blood.vol_high_1h, 5000);
  assert.equal(blood.vol_low_1h, 4800);
});
