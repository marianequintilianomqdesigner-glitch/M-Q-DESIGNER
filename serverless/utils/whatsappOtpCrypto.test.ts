import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decryptCode,
  encryptCode,
  generateSixDigitCode,
  hashCode,
  safeCompareHash,
} from './whatsappOtpCrypto.ts';

test('generateSixDigitCode produces 6-digit numeric strings within [100000, 999999]', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 40; i += 1) {
    const code = generateSixDigitCode();
    assert.match(code, /^[1-9]\d{5}$/);
    const num = Number(code);
    assert.ok(num >= 100_000 && num <= 999_999);
    seen.add(code);
  }
  assert.ok(seen.size > 10);
});

test('hashCode returns deterministic 64-char SHA-256 hex digest', () => {
  const h1 = hashCode('482910');
  const h2 = hashCode(' 482910 ');
  const h3 = hashCode('482911');

  assert.equal(h1.length, 64);
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test('encryptCode and decryptCode round-trip with AES-256-GCM and unique random IVs', () => {
  const prevPrimary = process.env.WHATSAPP_OTP_ENCRYPTION_SECRET;
  const prevFallback = process.env.ADMIN_LOGIN_CODE_SECRET;

  try {
    process.env.WHATSAPP_OTP_ENCRYPTION_SECRET = 'test-primary-secret-2026';
    delete process.env.ADMIN_LOGIN_CODE_SECRET;

    const c1 = encryptCode('739204');
    const c2 = encryptCode('739204');

    assert.notEqual(c1, c2, 'each encryption must use a fresh random IV');
    assert.ok(c1.startsWith('v1:'));
    assert.equal(decryptCode(c1), '739204');
    assert.equal(decryptCode(c2), '739204');

    // Tampered ciphertext must throw
    const parts = c1.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -1)}${parts[3].endsWith('A') ? 'B' : 'A'}`;
    assert.throws(() => decryptCode(tampered));

    // Wrong secret must throw
    assert.throws(() => decryptCode(c1, 'different-secret-key'));
  } finally {
    if (prevPrimary === undefined) delete process.env.WHATSAPP_OTP_ENCRYPTION_SECRET;
    else process.env.WHATSAPP_OTP_ENCRYPTION_SECRET = prevPrimary;
    if (prevFallback === undefined) delete process.env.ADMIN_LOGIN_CODE_SECRET;
    else process.env.ADMIN_LOGIN_CODE_SECRET = prevFallback;
  }
});

test('encryptCode falls back safely to ADMIN_LOGIN_CODE_SECRET when WHATSAPP_OTP_ENCRYPTION_SECRET is unset', () => {
  const prevPrimary = process.env.WHATSAPP_OTP_ENCRYPTION_SECRET;
  const prevFallback = process.env.ADMIN_LOGIN_CODE_SECRET;

  try {
    delete process.env.WHATSAPP_OTP_ENCRYPTION_SECRET;
    process.env.ADMIN_LOGIN_CODE_SECRET = 'fallback-admin-secret-value';

    const encrypted = encryptCode('519384');
    assert.equal(decryptCode(encrypted), '519384');
  } finally {
    if (prevPrimary === undefined) delete process.env.WHATSAPP_OTP_ENCRYPTION_SECRET;
    else process.env.WHATSAPP_OTP_ENCRYPTION_SECRET = prevPrimary;
    if (prevFallback === undefined) delete process.env.ADMIN_LOGIN_CODE_SECRET;
    else process.env.ADMIN_LOGIN_CODE_SECRET = prevFallback;
  }
});

test('safeCompareHash performs constant-time equality checks safely', () => {
  const expected = hashCode('901234');
  assert.equal(safeCompareHash(expected, hashCode('901234')), true);
  assert.equal(safeCompareHash(expected, hashCode('901235')), false);
  assert.equal(safeCompareHash(expected, 'short'), false);
  assert.equal(safeCompareHash('', ''), false);
});
