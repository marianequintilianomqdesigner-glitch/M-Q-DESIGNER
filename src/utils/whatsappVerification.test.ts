import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyOtpBackspaceAt,
  applyOtpInputAt,
  computeRemainingExpiryLabel,
  EMPTY_OTP_DIGITS,
  formatCooldownLabel,
  formatPhoneDisplayBR,
  formatPhoneMaskInput,
  isOtpComplete,
  joinOtpDigits,
  sanitizePostVerificationRedirect,
} from './whatsappVerification.ts';

test('applyOtpInputAt advances cursor on single digit and fills all 6 boxes on paste', () => {
  const step1 = applyOtpInputAt(EMPTY_OTP_DIGITS, 0, '4');
  assert.deepEqual(step1.digits, ['4', '', '', '', '', '']);
  assert.equal(step1.nextFocusIndex, 1);

  const pasted = applyOtpInputAt(step1.digits, 1, '482-910');
  assert.deepEqual(pasted.digits, ['4', '8', '2', '9', '1', '0']);
  assert.equal(pasted.nextFocusIndex, 5);
  assert.equal(joinOtpDigits(pasted.digits), '482910');
  assert.equal(isOtpComplete(pasted.digits), true);
});

test('applyOtpBackspaceAt clears current box or steps back to previous box when empty', () => {
  const initial = ['1', '2', '3', '', '', ''];
  const backFromEmpty = applyOtpBackspaceAt(initial, 3);
  assert.deepEqual(backFromEmpty.digits, ['1', '2', '', '', '', '']);
  assert.equal(backFromEmpty.nextFocusIndex, 2);

  const backFromFilled = applyOtpBackspaceAt(initial, 2);
  assert.deepEqual(backFromFilled.digits, ['1', '2', '', '', '', '']);
  assert.equal(backFromFilled.nextFocusIndex, 2);
  assert.equal(isOtpComplete(backFromFilled.digits), false);
});

test('formatPhoneDisplayBR and formatPhoneMaskInput format 11-digit BR numbers cleanly', () => {
  assert.equal(formatPhoneDisplayBR('5569993626777'), '(69) 99362-6777');
  assert.equal(formatPhoneDisplayBR('69993626777'), '(69) 99362-6777');
  assert.equal(formatPhoneMaskInput('69993626777'), '(69) 99362-6777');
});

test('formatCooldownLabel and computeRemainingExpiryLabel render clean timers', () => {
  assert.equal(formatCooldownLabel(0), 'Reenviar código');
  assert.equal(formatCooldownLabel(42), 'Reenviar em 42s');

  const now = Date.UTC(2026, 11, 13, 12, 0, 0);
  const future = new Date(now + 14 * 60_000 + 5_000).toISOString();
  const res = computeRemainingExpiryLabel(future, now);
  assert.equal(res.expired, false);
  assert.equal(res.label, 'Expira em 14m 05s');

  const past = new Date(now - 5_000).toISOString();
  assert.equal(computeRemainingExpiryLabel(past, now).expired, true);
});

test('sanitizePostVerificationRedirect keeps internal client paths and blocks loops or external URLs', () => {
  assert.equal(sanitizePostVerificationRedirect('/meus-agendamentos'), '/meus-agendamentos');
  assert.equal(sanitizePostVerificationRedirect('/confirmar-whatsapp'), '/agendar');
  assert.equal(sanitizePostVerificationRedirect('//evil.com'), '/agendar');
  assert.equal(sanitizePostVerificationRedirect('https://evil.com'), '/agendar');
});
