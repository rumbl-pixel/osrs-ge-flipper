import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlanArgs,
  buildSafeSubprocessEnv,
  EvidenceBridgeError,
  parsePlanJson,
  parsePlanMarkdown,
  mergeTsEnginePlan,
  parseSyncOutput,
  validatePlanRequest,
  withEvidenceLock,
  type EvidencePlanRequest,
} from './evidence-bridge.ts';

test('validatePlanRequest normalizes valid inputs and rejects unsafe arguments', () => {
  const valid = validatePlanRequest({
    cashStack: 50_000_000,
    horizon: 'active',
    strategies: ['Patient', 'active', 'time'],
    maxNewSlots: 4,
    writeIntents: true,
    sync: true,
    offerMode: 'auto',
  });

  assert.equal(valid.cashStack, 50_000_000);
  assert.equal(valid.horizon, 'intraday');
  assert.equal(valid.strategies, 'patient,active,time');
  assert.equal(valid.maxNewSlots, 4);
  assert.equal(valid.writeIntents, true);

  const args = buildPlanArgs(valid);
  assert.deepEqual(args, [
    '-m',
    'flipper.plan',
    '--cash',
    '50000000',
    '--horizon',
    'intraday',
    '--strategies',
    'patient,active,time',
    '--max-new-slots',
    '4',
    '--write-intents',
  ]);

  // Shell injection attempt in strategies must be rejected
  assert.throws(
    () =>
      validatePlanRequest({
        cashStack: 10_000_000,
        strategies: 'active; calc.exe',
      }),
    (err: unknown) => err instanceof EvidenceBridgeError && err.code === 'INVALID_STRATEGIES'
  );

  // Overnight + active-only contradiction must be rejected upfront
  assert.throws(
    () =>
      validatePlanRequest({
        cashStack: 25_000_000,
        horizon: 'overnight',
        strategies: 'active',
      }),
    (err: unknown) => err instanceof EvidenceBridgeError && err.code === 'STRATEGY_HORIZON_CONFLICT'
  );

  // Negative cash or out-of-range slots rejected
  assert.throws(
    () => validatePlanRequest({ cashStack: -100 }),
    (err: unknown) => err instanceof EvidenceBridgeError && err.code === 'INVALID_CASH'
  );
  assert.throws(
    () => validatePlanRequest({ cashStack: 5_000_000, maxNewSlots: 9 }),
    (err: unknown) => err instanceof EvidenceBridgeError && err.code === 'INVALID_MAX_SLOTS'
  );

  // Non-object JSON payloads (null, array, primitive) must throw 400 INVALID_BODY
  for (const bad of [null, [], '50000000', 123] as unknown[]) {
    assert.throws(
      () => validatePlanRequest(bad as Partial<EvidencePlanRequest>),
      (err: unknown) =>
        err instanceof EvidenceBridgeError && err.code === 'INVALID_BODY' && err.statusCode === 400
    );
  }
});

test('buildPlanArgs suppresses --write-intents when allowWriteIntents is false', () => {
  const req = validatePlanRequest({
    cashStack: 25_000_000,
    horizon: 'overnight',
    strategies: 'balanced',
    writeIntents: true,
  });

  const args = buildPlanArgs(req, {
    offersOverrideJson: '[]',
    allowWriteIntents: false,
  });

  assert.ok(!args.includes('--write-intents'));
  assert.ok(args.includes('--offers'));
  assert.equal(args[args.indexOf('--offers') + 1], '[]');
});

test('parsePlanJson extracts offer triage, sell fills, new buys, deployment summary, and markdown', () => {
  const sampleJson = JSON.stringify({
    generated_at: '2026-11-28T06:45:00+00:00',
    inputs: {
      spendable_gp: 50_000_000,
      deployable_gp: 55_000_000,
      open_offers: 2,
      horizon: 'intraday',
      strategies: ['active', 'patient', 'probe', 'time'],
      max_new_slots: 5,
    },
    offer_triage: [
      {
        id: 9193,
        slot: 0,
        name: 'Dragon bolt tips',
        side: 'sell',
        qty: 5212,
        filled_qty: 0,
        price: 323,
        new_price: 315,
        live_low: 300,
        live_high: 315,
        age_hours: 7.5,
        state: 'ACTIVE',
        verdict: 'reprice',
        note: 'no fills for 7.5h — clear remaining units at market 315',
        untracked: true,
      },
      {
        id: 19582,
        slot: 7,
        name: 'Dragon javelin heads',
        side: 'buy',
        qty: 40000,
        filled_qty: 0,
        price: 794,
        live_low: 790,
        live_high: 825,
        age_hours: 1.2,
        state: 'ACTIVE',
        verdict: 'hold',
        note: 'inside band (target 794)',
      },
    ],
    sell_fills: [
      {
        id: 4151,
        name: 'Abyssal whip',
        action: 'sell',
        bucket: 'sell-fill',
        strategy: 'active-margin',
        qty: 2,
        price: 1_540_000,
        sell_target: 1_540_000,
        live_low: 1_500_000,
        live_high: 1_545_000,
        horizon: '0-12h',
        deadline: '2026-11-28T18:45+00:00',
        reason: 'sell 2 filled unit(s) after cancelling the buy remainder',
      },
    ],
    projection: {
      free_slots: 4,
      released_buy_gp: 5_000_000,
      released_sell_gp: 0,
      locked_buy_gp: 31_760_000,
    },
    buys: [
      {
        id: 21140,
        name: 'Topaz amulet (u)',
        action: 'buy',
        bucket: 'flip',
        strategy: 'patient-band',
        qty: 439,
        price: 3153,
        sell_target: 3293,
        live_low: 3153,
        live_high: 3300,
        horizon: '0-12h',
        deadline: '2026-11-28T18:45+00:00',
        expected_profit: 29_852,
        reason: 'live low entry @ 3153 within 20th-pctile band',
      },
    ],
    patient_probes: [],
    time_buys: [],
    active_buys: [
      {
        id: 4153,
        name: 'Granite maul',
        action: 'buy',
        bucket: 'flip-active',
        strategy: 'active-margin',
        qty: 4,
        price: 149_001,
        sell_target: 156_500,
        live_low: 149_000,
        live_high: 156_501,
        horizon: '0-90m',
        deadline: '2026-11-28T08:15+00:00',
        expected_profit: 12_856,
        reason: 'active margin probe: fresh two-sided prints',
      },
    ],
    slots: {
      max: 8,
      open_offers: 2,
      retained_open_offers: 2,
      new_buys: 1,
      patient_probes: 0,
      active_buys: 1,
      time_buys: 0,
      free: 3,
      new_slot_cap: 5,
    },
    deployment: {
      planned_buy_gp: 1_980_171,
      held_buy_gp: 31_760_000,
      unspent_gp: 53_019_829,
      utilization_pct: 3.6,
      constraint: 'GE buy limits and flow on the 2 qualifying items',
    },
    skipped: [{ id: 1 }, { id: 2 }],
    active_skipped: [{ id: 3 }],
    time_skipped: [],
    intent_queue: { path: 'state/intents/test.json' },
  });

  const parsed = parsePlanJson(sampleJson);
  assert.equal(parsed.summary.deployableGp, 55_000_000);
  assert.equal(parsed.summary.releasedBuyGp, 5_000_000);
  assert.equal(parsed.summary.utilizationPct, 3.6);
  assert.equal(parsed.intentsWritten, true);

  assert.equal(parsed.offerActions.length, 2);
  assert.equal(parsed.offerActions[0].verdict, 'reprice');
  assert.equal(parsed.offerActions[0].action, 'reprice sell');
  assert.equal(parsed.offerActions[0].effectivePrice, 315);
  assert.equal(parsed.offerActions[0].untracked, true);

  assert.equal(parsed.sellFills.length, 1);
  assert.equal(parsed.sellFills[0].itemId, 4151);

  assert.equal(parsed.recommendations.length, 2);
  assert.equal(parsed.recommendations[0].item, 'Topaz amulet (u)');
  assert.equal(parsed.recommendations[0].capital, 1_384_167);
  assert.equal(parsed.recommendations[1].strategy, 'active');
  assert.equal(parsed.recommendations[1].expectedProfit, 12_856);

  assert.equal(parsed.skippedCounts.patient, 2);
  assert.equal(parsed.skippedCounts.active, 1);
  assert.match(parsed.rawMarkdown, /\| \*\*reprice sell\*\* \| Dragon bolt tips \|/);
  assert.match(parsed.rawMarkdown, /\| \*\*buy\*\* \| Granite maul \| 4 \| 149,001 \|/);
});

test('parsePlanMarkdown parses fallback --markdown CLI output cleanly', () => {
  const sampleMd = [
    '# Plan — 2026-11-28T06:50:00+00:00',
    'deployable 50,000,000gp · slots 2+1 used / 8',
    'deployment 4.0% (48,019,829gp unspent · 10,000,000gp already escrowed in held buys) — limited by GE buy limits',
    'released this run: 1,250,000gp buy escrow refunded · 500,000gp sale proceeds collected — included in deployable GP',
    '',
    '## Actions',
    '| action | item | qty | price | capital | exp. profit | live lo/hi | sell target | deadline | basis |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|---|',
    '| **cancel buy** | Old item | 100 | 5,000 |  |  | 4,900/5,100 |  |  | open offer, cancel |',
    '| **buy** | Topaz amulet (u) | 439 | 3,153 | 1,384,167 | 29,852 | 3,153/3,300 | 3,293 | 19:43 UTC | time-of-day, cancel zero-fill after 6h |',
    '| **buy** | Granite maul | 4 | 149,001 | 596,004 | 12,856 | 149,000/156,501 | 156,500 | 21:13 UTC | active, cancel unfilled after 30m |',
  ].join('\n');

  const parsed = parsePlanMarkdown(sampleMd);
  assert.equal(parsed.summary.deployableGp, 50_000_000);
  assert.equal(parsed.summary.heldBuyGp, 10_000_000);
  assert.equal(parsed.summary.releasedBuyGp, 1_250_000);
  assert.equal(parsed.summary.releasedSellGp, 500_000);
  assert.equal(parsed.summary.constraint, 'GE buy limits');
  assert.equal(parsed.offerActions.length, 1);
  assert.equal(parsed.offerActions[0].verdict, 'cancel');
  assert.equal(parsed.offerActions[0].side, 'buy');
  assert.equal(parsed.recommendations.length, 2);
  assert.equal(parsed.recommendations[0].strategy, 'time-of-day');
  assert.equal(parsed.recommendations[0].liveLow, 3153);
  assert.equal(parsed.recommendations[0].liveHigh, 3300);
  assert.equal(parsed.recommendations[1].strategy, 'active');
  assert.equal(parsed.recommendations[1].sellTarget, 156_500);
});

test('parseSyncOutput extracts sync counts and status lines', () => {
  const stdout = [
    'runelite-sync 2026-11-28T06:42:12Z',
    'source C:\\Users\\Test\\.runelite',
    'flipping 2 file(s), synced',
    'runelite 1 profile(s), synced',
    'destination C:\\repo\\data\\incoming',
  ].join('\n');

  const parsed = parseSyncOutput(stdout);
  assert.equal(parsed.syncedAt, '2026-11-28T06:42:12Z');
  assert.equal(parsed.flippingCount, 2);
  assert.equal(parsed.flippingStatus, 'synced');
  assert.equal(parsed.profileCount, 1);
  assert.equal(parsed.profileStatus, 'synced');
  assert.ok(parsed.rawOutput && !parsed.rawOutput.includes('C:\\Users'));
  assert.ok(!parsed.rawOutput.includes('destination '));
});

test('buildSafeSubprocessEnv strips secret env vars and withEvidenceLock serializes concurrent runs', async () => {
  const safeEnv = buildSafeSubprocessEnv({
    PATH: '/usr/bin',
    TEMP: '/tmp',
    SUPABASE_SERVICE_ROLE_KEY: 'secret-service-role',
    GEMINI_API_KEY: 'secret-gemini-key',
    TRADES_INGEST_TOKEN: 'secret-ingest-token',
    APP_ACCESS_KEY: 'secret-passcode',
    APP_SESSION_SECRET: 'secret-hmac',
  });

  assert.equal(safeEnv.PATH, '/usr/bin');
  assert.equal(safeEnv.TEMP, '/tmp');
  assert.equal(safeEnv.PYTHONUTF8, '1');
  assert.equal(safeEnv.PYTHONIOENCODING, 'utf-8');
  assert.equal('SUPABASE_SERVICE_ROLE_KEY' in safeEnv, false);
  assert.equal('GEMINI_API_KEY' in safeEnv, false);
  assert.equal('TRADES_INGEST_TOKEN' in safeEnv, false);
  assert.equal('APP_ACCESS_KEY' in safeEnv, false);
  assert.equal('APP_SESSION_SECRET' in safeEnv, false);

  const events: string[] = [];
  await Promise.all([
    withEvidenceLock(async () => {
      events.push('start-1');
      await new Promise((r) => setTimeout(r, 20));
      events.push('end-1');
    }),
    withEvidenceLock(async () => {
      events.push('start-2');
      events.push('end-2');
    }),
  ]);
  assert.deepEqual(events, ['start-1', 'end-1', 'start-2', 'end-2']);
});

test('mergeTsEnginePlan re-derives exact TS-engine economics for holder recommendations', () => {
  const sample = {
    generated_at: '2026-01-01T00:00:00.000Z',
    inputs: { spendable_gp: 50_000_000, deployable_gp: 50_000_000, horizon: 'intraday', strategies: ['patient'] },
    buys: [
      { id: 1000, name: 'Test item', action: 'buy', bucket: 'patient', strategy: 'patient', qty: 10, price: 1, sell_target: 1, expected_profit: 1 },
    ],
  };
  const parsed = parsePlanJson(JSON.stringify(sample));
  const now = Math.floor(Date.now() / 1000);
  const market = [
    {
      id: 1000,
      name: 'Test item',
      icon: '',
      members: true,
      buyLimit: 10_000,
      highAlch: null,
      buyPrice: 1000,
      sellPrice: 1100,
      highTime: now,
      lowTime: now,
      sellTime: now,
      tax: 0,
      netMargin: 0,
      roiPct: 0,
      volume1h: 500,
      volume24h: 10_000,
      avgHigh24h: null,
      avgLow24h: null,
      change24hGp: null,
      change24hPct: null,
      potential4hProfit: null,
      score: 70,
      tier: 'Strong',
    },
  ];

  const merged = mergeTsEnginePlan(parsed, market as never);
  const row = merged.recommendations[0];
  assert.equal(row.itemId, 1000);
  assert.ok(row.price >= 1000 && row.price <= 1100);
  assert.ok(row.sellTarget !== null && row.sellTarget <= 1100);
  assert.equal(row.capital, row.price * row.qty);
  assert.ok(row.expectedProfit !== null && row.expectedProfit >= 0);
  assert.equal(merged.summary.plannedBuyGp, row.capital);
  assert.match(merged.rawMarkdown, /mergeTsEngine|\| \*\*buy\*\* \| Test item \|/);
});

test('mergeTsEnginePlan leaves unknown items untouched', () => {
  const sample = {
    generated_at: '2026-01-01T00:00:00.000Z',
    inputs: { spendable_gp: 1_000_000, deployable_gp: 1_000_000 },
    buys: [{ id: 999_999, name: 'Ghost item', action: 'buy', strategy: 'patient', qty: 5, price: 42 }],
  };
  const parsed = parsePlanJson(JSON.stringify(sample));
  const merged = mergeTsEnginePlan(parsed, []);
  assert.equal(merged, parsed);
});