import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTransactionsFromEvents,
  matchTransactionsFifo,
} from './bookkeeping-engine.ts';
import {
  deriveAccountNameFromFilename,
  FLIPPING_UTILITIES_PINNED_VERSION,
  parseFlippingUtilitiesAccountJson,
  parseFlippingUtilitiesInstant,
} from './flipping-utilities-parser.ts';

test('deriveAccountNameFromFilename and parseFlippingUtilitiesInstant handle real formats', () => {
  assert.equal(deriveAccountNameFromFilename('Zezima.json'), 'Zezima');
  assert.equal(deriveAccountNameFromFilename('My_Alt.backup.json'), 'My_Alt');
  assert.equal(deriveAccountNameFromFilename(''), 'main');

  // ISO string
  assert.equal(
    parseFlippingUtilitiesInstant('2026-01-01T00:00:00Z'),
    '2026-01-01T00:00:00.000Z'
  );
  // Gson serialized java.time.Instant { seconds, nanos }
  assert.equal(
    parseFlippingUtilitiesInstant({ seconds: 1767225600, nanos: 0 }),
    '2026-01-01T00:00:00.000Z'
  );
  // Epoch seconds vs epoch ms
  assert.equal(parseFlippingUtilitiesInstant(1767225600), '2026-01-01T00:00:00.000Z');
  assert.equal(parseFlippingUtilitiesInstant(1767225600000), '2026-01-01T00:00:00.000Z');
});

test('parseFlippingUtilitiesAccountJson parses pinned v1.4.1 schema and feeds FIFO engine accurately', () => {
  const sampleAccountJson = {
    version: 1,
    trades: [
      {
        id: 20997,
        name: 'Twisted bow',
        tGL: 8,
        fB: 'MainAcc',
        h: {
          sO: [
            // Complete buy (> 2.147B Platinum-token scale) with ISO timestamp
            {
              uuid: 'buy-tbow-1',
              b: true,
              id: 20997,
              cQIT: 1,
              tQIT: 1,
              p: 3_000_000_001,
              t: '2026-01-01T00:00:00Z',
              s: 0,
              st: 'BOUGHT',
            },
            // Complete sell (> 2.147B) with Gson { seconds, nanos } timestamp -> 5M tax cap
            {
              uuid: 'sell-tbow-1',
              b: false,
              id: 20997,
              cQIT: 1,
              tQIT: 1,
              p: 5_000_000_001,
              t: { seconds: 1767225660, nanos: 0 },
              s: 0,
              st: 'SOLD',
            },
          ],
        },
      },
      {
        id: 4151,
        name: 'Abyssal whip',
        tGL: 70,
        h: {
          sO: [
            // Non-terminal BUYING -> ignored by engine
            {
              uuid: 'whip-buying-1',
              b: true,
              id: 4151,
              cQIT: 0,
              tQIT: 10,
              p: 1_500_000,
              t: '2026-01-01T01:00:00Z',
              s: 1,
              st: 'BUYING',
            },
            // Cancelled 0 qty -> ignored by engine
            {
              uuid: 'whip-cancel-0',
              b: true,
              id: 4151,
              cQIT: 0,
              tQIT: 10,
              p: 1_500_000,
              t: '2026-01-01T01:01:00Z',
              s: 1,
              st: 'CANCELLED_BUY',
            },
            // Partial cancelled buy (5 filled out of 10)
            {
              uuid: 'whip-cancel-5',
              b: true,
              id: 4151,
              cQIT: 5,
              tQIT: 10,
              p: 1_500_000,
              t: '2026-01-01T01:02:00Z',
              s: 1,
              st: 'CANCELLED_BUY',
            },
            // Sell 7 whips -> 5 matched, 2 routed to needs_review
            {
              uuid: 'whip-sell-7',
              b: false,
              id: 4151,
              cQIT: 7,
              tQIT: 7,
              p: 1_600_000,
              t: '2026-01-01T01:10:00Z',
              s: 2,
              st: 'SOLD',
            },
          ],
        },
      },
    ],
  };

  const parsed = parseFlippingUtilitiesAccountJson(sampleAccountJson, {
    accountName: 'MainAcc',
  });

  assert.equal(parsed.offers.length, 6);
  assert.equal(parsed.skippedMalformed, 0);
  assert.equal(parsed.offers[0].rawEvent.source_version, FLIPPING_UTILITIES_PINNED_VERSION);
  assert.equal(parsed.offers[0].rawEvent.external_event_id, 'fu:MainAcc:buy-tbow-1');

  // Feed into Item 2 engine
  const ingested = buildTransactionsFromEvents(parsed.offers.map((o) => o.normalized));
  assert.equal(ingested.ignoredCount, 2); // BUYING + CANCELLED_BUY(0)
  assert.equal(ingested.transactions.length, 4);

  const matched = matchTransactionsFifo(ingested.transactions);
  // Tbow (1 matched) + Whip (5 matched) + Whip (2 needs_review)
  assert.equal(matched.summary.matchedCount, 2);
  assert.equal(matched.summary.needsReviewCount, 1);

  // Tbow profit: (5_000_000_001 - 5_000_000) - 3_000_000_001 = 1_995_000_000
  // Whip 5 matched profit: 5 * ((1_600_000 - 32_000) - 1_500_000) = 5 * 68_000 = 340_000
  assert.equal(matched.summary.realizedProfit, 1_995_000_000 + 340_000);

  // Duplicate re-import yields 0 new transactions
  const existingIds = new Set(parsed.offers.map((o) => o.rawEvent.external_event_id));
  const reimport = buildTransactionsFromEvents(
    parsed.offers.map((o) => o.normalized),
    { existingExternalIds: existingIds }
  );
  assert.equal(reimport.duplicateCount, 6);
  assert.equal(reimport.transactions.length, 0);
});

test('parseFlippingUtilitiesAccountJson falls back to deterministic hash when uuid is absent and rejects invalid roots', () => {
  assert.throws(
    () => parseFlippingUtilitiesAccountJson({ nope: true }, { accountName: 'main' }),
    /trades/i
  );

  const noUuidJson = {
    trades: [
      {
        id: 565,
        name: 'Blood rune',
        h: {
          sO: [
            {
              b: true,
              id: 565,
              cQIT: 100,
              tQIT: 100,
              p: 200,
              t: '2026-01-01T00:00:00Z',
              s: 0,
              st: 'BOUGHT',
            },
          ],
        },
      },
    ],
  };

  const first = parseFlippingUtilitiesAccountJson(noUuidJson, { accountName: 'main' });
  const second = parseFlippingUtilitiesAccountJson(noUuidJson, { accountName: 'main' });
  assert.equal(first.offers.length, 1);
  assert.ok(first.offers[0].rawEvent.external_event_id.startsWith('fu:main:hash:'));
  assert.equal(
    first.offers[0].rawEvent.external_event_id,
    second.offers[0].rawEvent.external_event_id
  );
});

test('parseFlippingUtilitiesAccountJson rejects >32-bit itemId and sanitizes raw_payload', () => {
  const parsed = parseFlippingUtilitiesAccountJson(
    {
      trades: [
        {
          id: 4151,
          name: 'Abyssal whip',
          h: {
            sO: [
              {
                uuid: 'overflow-offer',
                b: true,
                id: 2_147_483_648,
                cQIT: 1,
                tQIT: 1,
                p: 100,
                t: '2026-01-01T00:00:00Z',
                s: 0,
                st: 'BOUGHT',
              },
              {
                uuid: 'clean-offer',
                b: true,
                id: 4151,
                cQIT: 1,
                tQIT: 1,
                p: 1_500_000,
                t: '2026-01-01T00:00:00Z',
                s: 0,
                st: 'BOUGHT',
                unwantedLargeField: 'z'.repeat(10_000),
              },
            ],
          },
        },
      ],
    },
    { accountName: 'main' }
  );

  assert.equal(parsed.offers.length, 1);
  assert.equal(parsed.skippedMalformed, 1);
  assert.equal('unwantedLargeField' in parsed.offers[0].rawEvent.raw_payload, false);
});
