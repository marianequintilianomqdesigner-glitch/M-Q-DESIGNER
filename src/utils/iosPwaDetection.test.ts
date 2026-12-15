import test from 'node:test';
import assert from 'node:assert/strict';
import { detectIosPwaEnvironment } from './iosPwaDetection';

test('detectIosPwaEnvironment detects iPhone Safari browser (non-standalone)', () => {
  const env = detectIosPwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    standaloneMediaMatch: false,
    navigatorStandalone: false,
  });

  assert.equal(env.isIos, true);
  assert.equal(env.isStandalone, false);
  assert.equal(env.isIosBrowser, true);
  assert.equal(env.isIosStandalone, false);
});

test('detectIosPwaEnvironment detects iPhone PWA standalone mode and hides browser guide', () => {
  const env = detectIosPwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15',
    standaloneMediaMatch: true,
    navigatorStandalone: true,
  });

  assert.equal(env.isIos, true);
  assert.equal(env.isStandalone, true);
  assert.equal(env.isIosBrowser, false);
  assert.equal(env.isIosStandalone, true);
});

test('detectIosPwaEnvironment detects modern iPadOS reporting MacIntel with touch points', () => {
  const env = detectIosPwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 5,
    standaloneMediaMatch: false,
  });

  assert.equal(env.isIos, true);
  assert.equal(env.isIosBrowser, true);
});

test('detectIosPwaEnvironment treats Android and Desktop as non-iOS unless previewIos=1 is present', () => {
  const desktop = detectIosPwaEnvironment({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
    maxTouchPoints: 0,
  });
  assert.equal(desktop.isIos, false);
  assert.equal(desktop.isIosBrowser, false);

  const preview = detectIosPwaEnvironment({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
    search: '?previewIos=1',
  });
  assert.equal(preview.isIos, true);
  assert.equal(preview.isIosBrowser, true);
  assert.equal(preview.isPreviewOverride, true);
});
