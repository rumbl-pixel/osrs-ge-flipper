import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampToLatest,
  CONTEXT_TIMESTEP,
  isPinnedToLatest,
  mergeChartHistory,
  pinnedLogicalRange,
  pinnedVisibleBars,
  refreshDueSeconds,
  WINDOW_CONTEXT_SECONDS,
} from './chart-history.ts';
import type { TimeseriesPoint } from './types.ts';

function pt(timestamp: number, high: number | null, low: number | null): TimeseriesPoint {
  return {
    timestamp,
    avgHighPrice: high,
    avgLowPrice: low,
    highPriceVolume: high ? 10 : 0,
    lowPriceVolume: low ? 10 : 0,
  };
}

test('mergeChartHistory keeps window points and fills earlier gaps with context', () => {
  const windowPoints = [pt(400, 105, 100), pt(600, 107, 102)];
  const contextPoints = [
    pt(60, 90, 85),
    pt(120, 92, 88),
    pt(400, 999, 999), // collision: window wins
    pt(300, 130, 125), // genuine gap between window candles
    pt(700, 160, 155), // newer than last window candle: not mixed in
  ];

  const merged = mergeChartHistory({
    windowPoints,
    contextPoints,
    windowStepSeconds: 200,
    contextStepSeconds: 60,
  });

  assert.deepEqual(
    merged.map((p) => p.timestamp),
    [60, 120, 300, 400, 600]
  );
  const collision = merged.find((p) => p.timestamp === 400);
  assert.equal(collision?.avgHighPrice, 105, 'window point should win on collision');
});

test('mergeChartHistory normalises invalid points and returns context when window empty', () => {
  const merged = mergeChartHistory({
    windowPoints: [pt(300, null, null), pt(360, 10, 9)],
    contextPoints: [pt(60, 5, 4), pt(120, null, null)],
    windowStepSeconds: 60,
    contextStepSeconds: 60,
  });
  assert.deepEqual(merged.map((p) => p.timestamp), [60, 360]);

  const onlyContext = mergeChartHistory({
    windowPoints: [],
    contextPoints: [pt(60, 5, 4)],
    windowStepSeconds: 60,
    contextStepSeconds: 60,
  });
  assert.equal(onlyContext.length, 1);
});

test('pinned range hugs the newest candle and visible bar count is bounded', () => {
  assert.deepEqual(pinnedLogicalRange(99, 40), { from: 60, to: 100 });
  assert.deepEqual(pinnedLogicalRange(5, 240), { from: 0, to: 6 });
  assert.deepEqual(pinnedLogicalRange(-1, 40), { from: 0, to: 40 });

  assert.equal(pinnedVisibleBars({ containerWidth: 800, barSpacing: 8 }), 100);
  assert.equal(pinnedVisibleBars({ containerWidth: 40, barSpacing: 8 }), 12);
  assert.equal(pinnedVisibleBars({ containerWidth: 100_000, barSpacing: 2 }), 240);
  assert.equal(pinnedVisibleBars({ containerWidth: 800, barSpacing: 0 }), 12);
});

test('clampToLatest blocks forward scrolling past the latest candle', () => {
  assert.equal(clampToLatest({ range: { from: 10, to: 50 }, lastBarIndex: 99 }), null);

  const dragged = clampToLatest({ range: { from: 120, to: 160 }, lastBarIndex: 99 });
  assert.deepEqual(dragged, { from: 60, to: 100 });

  const overscrollLeft = clampToLatest({ range: { from: -40, to: 20 }, lastBarIndex: 99 });
  assert.deepEqual(overscrollLeft, { from: 0, to: 60 });

  assert.equal(clampToLatest({ range: { from: Number.NaN, to: 10 }, lastBarIndex: 99 }), null);
});

test('isPinnedToLatest detects right-edge lock', () => {
  assert.equal(isPinnedToLatest({ range: { from: 60, to: 100 }, lastBarIndex: 99 }), true);
  assert.equal(isPinnedToLatest({ range: { from: 40, to: 80 }, lastBarIndex: 99 }), false);
  assert.equal(isPinnedToLatest({ range: null, lastBarIndex: 99 }), false);
});

test('window context and refresh cadence tables are sane', () => {
  assert.equal(WINDOW_CONTEXT_SECONDS['6h'], 6 * 3600);
  assert.equal(WINDOW_CONTEXT_SECONDS.all, 0);
  assert.equal(CONTEXT_TIMESTEP['5m'], null);
  assert.equal(CONTEXT_TIMESTEP['1h'], '5m');
  assert.equal(refreshDueSeconds('5m'), 15);
  assert.ok(refreshDueSeconds('24h') >= refreshDueSeconds('5m'));
});
