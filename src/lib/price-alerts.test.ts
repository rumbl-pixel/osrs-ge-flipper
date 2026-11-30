import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAlerts, type PriceAlert } from './price-alerts.ts';

function makeAlert(overrides: Partial<PriceAlert> = {}): PriceAlert {
  return {
    id: 'alert-1',
    itemId: 4151,
    itemName: 'Abyssal whip',
    direction: 'BELOW',
    targetPrice: 1_500_000,
    createdAt: '2026-01-01T00:00:00.000Z',
    triggeredAt: null,
    ...overrides,
  };
}

test('evaluateAlerts triggers BELOW alert when buyPrice <= targetPrice', () => {
  const alerts: PriceAlert[] = [
    makeAlert({ id: 'a1', direction: 'BELOW', targetPrice: 1_500_000 }),
    makeAlert({ id: 'a2', direction: 'BELOW', targetPrice: 1_400_000 }),
  ];

  const triggered = evaluateAlerts(alerts, [
    { id: 4151, buyPrice: 1_450_000, sellPrice: 1_520_000 },
  ]);

  assert.deepEqual(
    triggered.map((a) => a.id),
    ['a1']
  );
});

test('evaluateAlerts triggers ABOVE alert when sellPrice >= targetPrice', () => {
  const alerts: PriceAlert[] = [
    makeAlert({ id: 'a1', direction: 'ABOVE', targetPrice: 1_520_000 }),
    makeAlert({ id: 'a2', direction: 'ABOVE', targetPrice: 1_600_000 }),
  ];

  const triggered = evaluateAlerts(alerts, [
    { id: 4151, buyPrice: 1_450_000, sellPrice: 1_520_000 },
  ]);

  assert.deepEqual(
    triggered.map((a) => a.id),
    ['a1']
  );
});

test('evaluateAlerts skips alerts that are already triggered', () => {
  const alerts: PriceAlert[] = [
    makeAlert({
      id: 'already-fired',
      direction: 'BELOW',
      targetPrice: 2_000_000,
      triggeredAt: '2026-01-02T00:00:00.000Z',
    }),
    makeAlert({
      id: 'active-alert',
      direction: 'ABOVE',
      targetPrice: 1_500_000,
      triggeredAt: null,
    }),
  ];

  const triggered = evaluateAlerts(alerts, [
    { id: 4151, buyPrice: 1_400_000, sellPrice: 1_550_000 },
  ]);

  assert.deepEqual(
    triggered.map((a) => a.id),
    ['active-alert']
  );
});

test('evaluateAlerts ignores alerts for missing items', () => {
  const alerts: PriceAlert[] = [
    makeAlert({ id: 'missing', itemId: 999999, direction: 'BELOW', targetPrice: 1_000_000 }),
  ];

  const triggered = evaluateAlerts(alerts, [
    { id: 4151, buyPrice: 1_400_000, sellPrice: 1_550_000 },
  ]);

  assert.equal(triggered.length, 0);
});
