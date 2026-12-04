import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectExchangeLoggerFormat,
  exchangeLoggerSnapshotToIso,
  parseExchangeLoggerCsvLine,
  parseExchangeLoggerJsonLine,
  parseExchangeLoggerText,
  parseExchangeLoggerTextLine,
} from './exchange-logger-parser.ts';

test('parses the plain-text offer placement line (BUY/SELL use max + offer)', () => {
  const snapshot = parseExchangeLoggerTextLine(
    '2026-08-24 23:44:10 state: BUY slot: 0 item: 2351 (Iron bar) max: 1 offer: 164'
  );
  assert.deepEqual(snapshot, {
    date: '2026-08-24',
    time: '23:44:10',
    state: 'BUY',
    slot: 0,
    itemId: 2351,
    itemName: 'Iron bar',
    qty: 0,
    max: 1,
    offer: 164,
    worth: 0,
    tax: 0,
  });
});

test('parses BOUGHT and SOLD lines with qty/worth/tax', () => {
  const bought = parseExchangeLoggerTextLine(
    '2026-08-24 23:44:11 state: BOUGHT slot: 0 item: 2351 (Iron bar) qty: 1 worth: 153 tax: 0'
  );
  assert.equal(bought?.state, 'BOUGHT');
  assert.equal(bought?.qty, 1);
  assert.equal(bought?.worth, 153);
  assert.equal(bought?.max, null);

  const sold = parseExchangeLoggerTextLine(
    '2026-08-24 23:44:35 state: SOLD slot: 0 item: 2351 (Iron bar) qty: 1 worth: 149 tax: 3'
  );
  assert.equal(sold?.state, 'SOLD');
  assert.equal(sold?.worth, 149);
  assert.equal(sold?.tax, 3);
});

test('parses EMPTY slot-cleared lines without an item', () => {
  const snapshot = parseExchangeLoggerTextLine(
    '2026-08-25 00:02:00 state: EMPTY slot: 3'
  );
  assert.deepEqual(snapshot, {
    date: '2026-08-25',
    time: '00:02:00',
    state: 'EMPTY',
    slot: 3,
    itemId: 0,
    itemName: '',
    qty: 0,
    max: null,
    offer: null,
    worth: 0,
    tax: 0,
  });
});

test('keeps parentheses inside item names', () => {
  const snapshot = parseExchangeLoggerTextLine(
    '2026-08-24 23:44:10 state: BUY slot: 1 item: 2677 (Clue scroll (easy)) max: 10 offer: 1000'
  );
  assert.equal(snapshot?.itemName, 'Clue scroll (easy)');
  assert.equal(snapshot?.itemId, 2677);
  assert.equal(snapshot?.max, 10);
});

test('parses tabular CSV with a quoted item name and trailing tax column', () => {
  const snapshot = parseExchangeLoggerCsvLine(
    '2026-08-24,23:44:35,SOLD,0,2351,1,149,1,143,"Iron bar",3'
  );
  assert.equal(snapshot?.state, 'SOLD');
  assert.equal(snapshot?.itemId, 2351);
  assert.equal(snapshot?.itemName, 'Iron bar');
  assert.equal(snapshot?.worth, 149);
  assert.equal(snapshot?.tax, 3);
  assert.equal(snapshot?.offer, 143);
  assert.equal(snapshot?.max, 1);
});

test('parses JSONL snapshots emitted by the plugin', () => {
  const line = JSON.stringify({
    date: '2026-08-24',
    time: '23:44:35',
    state: 'SOLD',
    slot: 0,
    item: 2351,
    qty: 1,
    worth: 149,
    max: 1,
    offer: 143,
    itemName: 'Iron bar',
    tax: 3,
  });
  const snapshot = parseExchangeLoggerJsonLine(line);
  assert.equal(snapshot?.state, 'SOLD');
  assert.equal(snapshot?.itemName, 'Iron bar');
  assert.equal(snapshot?.tax, 3);
  assert.equal(snapshot?.worth, 149);
});

test('detects format from extension, then content', () => {
  assert.equal(detectExchangeLoggerFormat('exchange_2026-08-24.csv'), 'csv');
  assert.equal(detectExchangeLoggerFormat('exchange.json'), 'json');
  assert.equal(detectExchangeLoggerFormat('exchange.log'), 'text');
  assert.equal(detectExchangeLoggerFormat(null, '{"date":"2026-08-24"}'), 'json');
  assert.equal(
    detectExchangeLoggerFormat(null, '2026-08-24 23:44:10 state: BUY slot: 0'),
    'text'
  );
  assert.equal(
    detectExchangeLoggerFormat(null, '2026-08-24,23:44:10,BUY,0,1,0,0,1,164,x,0'),
    'csv'
  );
});

test('parses a whole file and skips non-log lines silently', () => {
  const content = [
    '2026-08-24 23:44:10 state: BUY slot: 0 item: 2351 (Iron bar) max: 1 offer: 164',
    'not a log line',
    '2026-08-24 23:44:11 state: BOUGHT slot: 0 item: 2351 (Iron bar) qty: 1 worth: 153 tax: 0',
    '',
  ].join('\n');

  const result = parseExchangeLoggerText(content, { filename: 'exchange.log' });
  assert.equal(result.format, 'text');
  assert.equal(result.snapshots.length, 2);
  assert.equal(result.warnings.length, 0);
});

test('warns when a timestamped line cannot be parsed', () => {
  const result = parseExchangeLoggerText(
    '2026-08-24 23:44:11 state: WAT slot: 0 item: 2351 (Iron bar)',
    { format: 'text' }
  );
  assert.equal(result.snapshots.length, 0);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0].reason, /Could not parse/);
});

test('converts local wall-clock time to ISO using the supplied offset', () => {
  assert.equal(
    exchangeLoggerSnapshotToIso(
      { date: '2026-08-24', time: '23:44:11' },
      480
    ),
    '2026-08-24T15:44:11.000Z'
  );
  assert.equal(
    exchangeLoggerSnapshotToIso(
      { date: '2026-08-24', time: '23:44:11' },
      0
    ),
    '2026-08-24T23:44:11.000Z'
  );
  assert.equal(
    exchangeLoggerSnapshotToIso({ date: '2026-13-01', time: '00:00:00' }, 0),
    null
  );
});
