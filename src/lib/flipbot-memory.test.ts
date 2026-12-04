import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_FLIPBOT_MEMORY,
  MAX_MEMORY_FACTS,
  applyMemoryCommands,
  buildMemoryPromptBlock,
  extractMemoryCommands,
  hasMemoryCommands,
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
