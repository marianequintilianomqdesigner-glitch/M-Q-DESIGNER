import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseClampedInteger,
  parseLocalizedNumber,
  sanitizeDecimalInput,
  sanitizeIntegerInput,
} from './numericInput';

test('sanitizeIntegerInput strips non-digits and respects maxDigits', () => {
  assert.equal(sanitizeIntegerInput('120min'), '120');
  assert.equal(sanitizeIntegerInput('-45.8'), '458');
  assert.equal(sanitizeIntegerInput('123456', 3), '123');
});

test('sanitizeDecimalInput accepts single comma or dot and max 2 decimals', () => {
  assert.equal(sanitizeDecimalInput('150,99'), '150,99');
  assert.equal(sanitizeDecimalInput('150.995'), '150.99');
  assert.equal(sanitizeDecimalInput('R$ 220,5,8'), '220,58');
  assert.equal(sanitizeDecimalInput('abc'), '');
});

test('parseLocalizedNumber parses comma and dot formats safely', () => {
  assert.equal(parseLocalizedNumber('185,50'), 185.5);
  assert.equal(parseLocalizedNumber('185.50'), 185.5);
  assert.equal(parseLocalizedNumber(''), 0);
  assert.equal(parseLocalizedNumber('invalid', 10), 10);
});

test('parseClampedInteger parses and clamps bounds', () => {
  assert.equal(parseClampedInteger('25', { min: 0, max: 180 }), 25);
  assert.equal(parseClampedInteger('999', { min: 0, max: 180 }), 180);
  assert.equal(parseClampedInteger('', { min: 5, max: 60, fallback: 15 }), 15);
});
