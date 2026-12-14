import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyCategoryOptionToggle,
  DEFAULT_PUSH_PREFERENCES,
  detectPushDeviceType,
  getDefaultDeviceLabel,
  getOrCreateDeviceFingerprint,
  getPushCategoryOptionsForRole,
  isCategoryOptionEnabled,
  normalizePushPreferences,
  urlBase64ToUint8Array,
} from './pushNotifications.ts';

test('detectPushDeviceType classifies Android, iOS, and Desktop Web vs PWA accurately', () => {
  assert.equal(
    detectPushDeviceType(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
      true,
    ),
    'android_pwa',
  );
  assert.equal(
    detectPushDeviceType(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
      false,
    ),
    'android_web',
  );
  assert.equal(
    detectPushDeviceType(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
      false,
    ),
    'ios_web',
  );
  assert.equal(
    detectPushDeviceType(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      true,
    ),
    'ios_pwa',
  );
  assert.equal(
    detectPushDeviceType(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
      false,
    ),
    'desktop_web',
  );
  assert.equal(
    detectPushDeviceType(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
      true,
    ),
    'desktop_pwa',
  );
});

test('getDefaultDeviceLabel returns clean Portuguese labels without ampersands', () => {
  const types = [
    'android_pwa',
    'android_web',
    'ios_pwa',
    'ios_web',
    'desktop_pwa',
    'desktop_web',
  ] as const;

  for (const type of types) {
    const label = getDefaultDeviceLabel(type);
    assert.ok(label.length > 4);
    assert.ok(!label.includes('&'));
  }
});

test('urlBase64ToUint8Array decodes URL-safe base64 VAPID keys without padding', () => {
  // "hello!" in base64url -> "aGVsbG8h"
  const bytes = urlBase64ToUint8Array('aGVsbG8h');
  assert.equal(Buffer.from(bytes).toString('utf8'), 'hello!');

  // Includes '-' and '_' characters (base64url for bytes [0xfb, 0xff, 0xfe])
  const special = urlBase64ToUint8Array('-__-');
  assert.deepEqual(Array.from(special), [0xfb, 0xff, 0xfe]);
});

test('normalizePushPreferences preserves explicit false flags and defaults missing keys to true', () => {
  const normalized = normalizePushPreferences({
    new_booking: false,
    payments: 'false',
    reschedules: true,
  });

  assert.equal(normalized.new_booking, false);
  assert.equal(normalized.payments, false);
  assert.equal(normalized.reschedules, true);
  assert.equal(normalized.cancellations, true);
  assert.equal(normalized.reminders, true);
  assert.equal(normalized.verifications, true);
});

test('applyCategoryOptionToggle updates grouped keys consistently for admin and client', () => {
  const adminOptions = getPushCategoryOptionsForRole(true);
  const lateOption = adminOptions.find((o) => o.id === 'late_renewals');
  const verifOption = adminOptions.find((o) => o.id === 'verifications');
  assert.ok(lateOption);
  assert.ok(verifOption);
  assert.equal(isCategoryOptionEnabled(DEFAULT_PUSH_PREFERENCES, lateOption), true);
  assert.equal(isCategoryOptionEnabled(DEFAULT_PUSH_PREFERENCES, verifOption), true);

  const disabled = applyCategoryOptionToggle(
    DEFAULT_PUSH_PREFERENCES,
    lateOption,
    false,
  );
  assert.equal(disabled.late_suspensions, false);
  assert.equal(disabled.renewal_requests, false);
  assert.equal(isCategoryOptionEnabled(disabled, lateOption), false);

  const disabledVerif = applyCategoryOptionToggle(
    DEFAULT_PUSH_PREFERENCES,
    verifOption,
    false,
  );
  assert.equal(disabledVerif.verifications, false);

  for (const opt of [...adminOptions, ...getPushCategoryOptionsForRole(false)]) {
    assert.ok(!opt.label.includes('&'));
    assert.ok(!opt.description.includes('&'));
  }
});

test('getOrCreateDeviceFingerprint persists a stable fingerprint in storage', () => {
  const backing = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
  };

  const first = getOrCreateDeviceFingerprint(fakeStorage);
  const second = getOrCreateDeviceFingerprint(fakeStorage);
  assert.ok(first.startsWith('mqdev-'));
  assert.equal(first, second);
});
