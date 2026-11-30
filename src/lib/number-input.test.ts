import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatNumberWithCommas,
  parseShorthandNumber,
  processNumericInputChange,
} from './number-input.ts';

test('parseShorthandNumber expands k, m, b, t suffixes case-insensitively', () => {
  assert.equal(parseShorthandNumber('1k'), 1_000);
  assert.equal(parseShorthandNumber('500K'), 500_000);
  assert.equal(parseShorthandNumber('1m'), 1_000_000);
  assert.equal(parseShorthandNumber('2.5M'), 2_500_000);
  assert.equal(parseShorthandNumber('1b'), 1_000_000_000);
  assert.equal(parseShorthandNumber('1.25B'), 1_250_000_000);
  assert.equal(parseShorthandNumber('1t'), 1_000_000_000_000);
});

test('formatNumberWithCommas formats numbers with thousands commas', () => {
  assert.equal(formatNumberWithCommas('1000000'), '1,000,000');
  assert.equal(formatNumberWithCommas(2500), '2,500');
  assert.equal(formatNumberWithCommas('1000.'), '1,000.');
  assert.equal(formatNumberWithCommas('1.5', { allowDecimal: true }), '1.5');
  assert.equal(formatNumberWithCommas(''), '');
});

test('processNumericInputChange auto-generates comma-formatted values for shorthand', () => {
  assert.deepEqual(processNumericInputChange('1m'), {
    display: '1,000,000',
    rawNumeric: '1000000',
  });
  assert.deepEqual(processNumericInputChange('2.5k'), {
    display: '2,500',
    rawNumeric: '2500',
  });
  assert.deepEqual(processNumericInputChange('1.5b'), {
    display: '1,500,000,000',
    rawNumeric: '1500000000',
  });
});

test('processNumericInputChange preserves intermediate decimal input for 1.5m', () => {
  assert.deepEqual(processNumericInputChange('1.'), {
    display: '1.',
    rawNumeric: '1',
  });
  assert.deepEqual(processNumericInputChange('1.5'), {
    display: '1.5',
    rawNumeric: '1.5',
  });
  assert.deepEqual(processNumericInputChange('1.5m'), {
    display: '1,500,000',
    rawNumeric: '1500000',
  });
});

test('processNumericInputChange formats plain typed digits with commas', () => {
  assert.deepEqual(processNumericInputChange('1000000'), {
    display: '1,000,000',
    rawNumeric: '1000000',
  });
});
