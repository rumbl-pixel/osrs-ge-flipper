import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_FLIPBOT_MEMORY,
  EMPTY_FLIPBOT_LEARNING,
  MAX_MEMORY_FACTS,
  applyMemoryCommands,
  buildLearnedProfile,
  buildLearnedPromptBlock,
  buildMemoryPromptBlock,
  extractMemoryCommands,
  hasMemoryCommands,
  normalizeLearnedProfile,
  normalizeMemory,
} from './flipbot-memory.ts';

test('extractMemoryCommands reads explicit remember phrasing', () => {
  const c = extractMemoryCommands('remember that I only flip F2P items');
  assert.deepEqual(c.remember, ['I only flip F2P items']);
  assert.equal(c.forgetAll, false);
});

test('extractMemoryCommands reads from-now-on and forget', () => {
  const c = extractMemoryCommands('From now on keep answers under 3 lines');
  assert.deepEqual(c.remember, ['keep answers under 3 lines']);

  const f = extractMemoryCommands('forget that I only flip F2P items');
  assert.deepEqual(f.forget, ['I only flip F2P items']);
});

test('extractMemoryCommands detects forget everything', () => {
  const c = extractMemoryCommands('forget everything');
  assert.equal(c.forgetAll, true);
});

test('extractMemoryCommands ignores normal questions', () => {
  const c = extractMemoryCommands('what is a good 150k margin flip?');
  assert.equal(hasMemoryCommands(c), false);
  assert.match(c.rest, /150k margin flip/);
});

test('extractMemoryCommands leaves the non-command part in rest', () => {
  const mixed = extractMemoryCommands('remember I am F2P — what is the best flip?');
  assert.deepEqual(mixed.remember, ['I am F2P']);
  assert.match(mixed.rest, /best flip/);

  const pure = extractMemoryCommands('remember I only flip F2P items');
  assert.equal(pure.rest, '');
});

test('applyMemoryCommands adds, dedupes, and removes facts', () => {
  const base = { facts: [], updatedAt: null };
  const first = applyMemoryCommands(
    base,
    extractMemoryCommands('remember I avoid high-ticket items'),
    '2026-01-01T00:00:00.000Z'
  );
  assert.equal(first.added.length, 1);
  assert.equal(first.memory.facts.length, 1);

  const dup = applyMemoryCommands(
    first.memory,
    extractMemoryCommands('remember that I avoid high-ticket items'),
    '2026-01-02T00:00:00.000Z'
  );
  assert.equal(dup.changed, false);
  assert.equal(dup.memory.facts.length, 1);

  const removed = applyMemoryCommands(
    dup.memory,
    extractMemoryCommands('forget high-ticket'),
    '2026-01-03T00:00:00.000Z'
  );
  assert.deepEqual(removed.removed, ['I avoid high-ticket items']);
  assert.equal(removed.memory.facts.length, 0);
});

test('applyMemoryCommands caps stored facts', () => {
  let memory = { facts: [], updatedAt: null } as typeof EMPTY_FLIPBOT_MEMORY;
  for (let i = 0; i < MAX_MEMORY_FACTS + 5; i += 1) {
    memory = applyMemoryCommands(
      memory,
      { remember: [`fact number ${i}`], forget: [], forgetAll: false, rest: '' },
      '2026-01-01T00:00:00.000Z'
    ).memory;
  }
  assert.equal(memory.facts.length, MAX_MEMORY_FACTS);
  assert.equal(memory.facts[memory.facts.length - 1].text, `fact number ${MAX_MEMORY_FACTS + 4}`);
});

test('normalizeMemory drops invalid entries and dedupes', () => {
  const memory = normalizeMemory({
    facts: [
      { id: 'a', text: 'prefers F2P', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'b', text: 'PREFERS F2P', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'c', text: 'x', createdAt: '2026-01-01T00:00:00.000Z' },
    ],
  });
  assert.equal(memory.facts.length, 1);
});

test('buildMemoryPromptBlock renders facts and stays quiet when empty', () => {
  assert.equal(buildMemoryPromptBlock(EMPTY_FLIPBOT_MEMORY), '');
  const block = buildMemoryPromptBlock({
    facts: [{ id: 'a', text: 'prefers F2P', createdAt: '2026-01-01T00:00:00.000Z' }],
    updatedAt: null,
  });
  assert.match(block, /PERSISTENT USER MEMORY/);
  assert.match(block, /- prefers F2P/);
});

// ---------------------------------------------------------------------------
// Learned profile ("Learn & Refresh")
// ---------------------------------------------------------------------------

function makeProfile(overrides = {}) {
  return {
    totalMatchesAnalyzed: 12,
    globalWinRatePct: 58.3,
    avgRoiPct: 3.4,
    totalRealizedProfit: 1_250_000,
    byItemId: {
      4151: { itemId: 4151, itemName: 'Abyssal whip', flipCount: 4, rawWinRatePct: 75, avgRoiPct: 5.1, totalRealizedProfit: 800_000, affinityScoreDelta: 9.2, medianFillMinutes: 40 },
      590: { itemId: 590, itemName: 'Tinderbox', flipCount: 3, rawWinRatePct: 66.7, avgRoiPct: 2.0, totalRealizedProfit: 120_000, affinityScoreDelta: 6.1, medianFillMinutes: 20 },
      13190: { itemId: 13190, itemName: 'Old school bond', flipCount: 3, rawWinRatePct: 33.3, avgRoiPct: -1.8, totalRealizedProfit: -60_000, affinityScoreDelta: -2.0, medianFillMinutes: 60 },
      2: { itemId: 2, itemName: 'Cannonball', flipCount: 2, rawWinRatePct: 0, avgRoiPct: -4.0, totalRealizedProfit: -30_000, affinityScoreDelta: -8.5, medianFillMinutes: 30 },
    },
    ...overrides,
  };
}

test('buildLearnedProfile splits favorites and avoid by affinity and ranks them', () => {
  const profile = buildLearnedProfile(makeProfile(), 2, '2026-01-02T00:00:00.000Z');
  assert.equal(profile.learnedAt, '2026-01-02T00:00:00.000Z');
  assert.equal(profile.tradesAnalyzed, 12);
  assert.equal(profile.itemsLearned, 4);
  assert.equal(profile.epochs, 3);
  assert.deepEqual(profile.favorites.map((f) => f.itemId), [4151, 590]);
  assert.deepEqual(profile.avoid.map((f) => f.itemId), [2]);
  // Bond affinity (-2.0) is below the 5 threshold, so it is neither favored nor avoided.
  assert.ok(!profile.favorites.some((f) => f.itemId === 13190));
  assert.ok(!profile.avoid.some((f) => f.itemId === 13190));
  assert.equal(profile.favorites[0].winRatePct, 75);
});

test('buildLearnedProfile keeps the epoch steady when there is no history', () => {
  const empty = buildLearnedProfile(
    { totalMatchesAnalyzed: 0, globalWinRatePct: null, avgRoiPct: null, totalRealizedProfit: 0, byItemId: {} },
    5,
    '2026-01-02T00:00:00.000Z'
  );
  assert.equal(empty.epochs, 5);
  assert.equal(empty.tradesAnalyzed, 0);
  assert.equal(empty.favorites.length, 0);
  assert.equal(empty.avgFillMinutes, null);
});

test('buildLearnedProfile averages fill minutes across items', () => {
  const profile = buildLearnedProfile(makeProfile());
  // (40 + 20 + 60 + 30) / 4 = 37.5 -> 38
  assert.equal(profile.avgFillMinutes, 38);
});

test('normalizeLearnedProfile drops invalid items and clamps string length', () => {
  const normalized = normalizeLearnedProfile({
    learnedAt: '2026-01-01T00:00:00.000Z',
    tradesAnalyzed: 'nope',
    favorites: [
      { itemId: 4151, itemName: 'Abyssal whip', flipCount: 4, winRatePct: 75, avgRoiPct: 5, totalRealizedProfit: 1, affinity: 9 },
      { itemId: -3, itemName: 'bad' },
      { itemId: 1.5, itemName: 'bad2' },
      'junk',
    ],
    avoid: 'not-an-array',
    epochs: 2,
  });
  assert.equal(normalized.tradesAnalyzed, 0);
  assert.equal(normalized.favorites.length, 1);
  assert.equal(normalized.favorites[0].itemId, 4151);
  assert.equal(normalized.avoid.length, 0);
  assert.equal(normalized.epochs, 2);
});

test('buildLearnedPromptBlock is empty without learning and rich after', () => {
  assert.equal(buildLearnedPromptBlock({ ...EMPTY_FLIPBOT_LEARNING }), '');
  const block = buildLearnedPromptBlock(buildLearnedProfile(makeProfile(), 0, '2026-01-02T00:00:00.000Z'));
  assert.match(block, /LEARNED FROM 12 PERSONAL TRADES/);
  assert.match(block, /Abyssal whip/);
  assert.match(block, /Cannonball/);
  assert.match(block, /historically profited on/);
  assert.match(block, /historically lost on/);
});
