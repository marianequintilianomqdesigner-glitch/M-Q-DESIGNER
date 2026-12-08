import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectDevicePlatform,
  evaluateInstallTargetClick,
  formatInstallDateTimeBR,
  shouldTriggerSilentUpdate,
} from './pwa';

test('detectDevicePlatform identifies Android, iOS (including iPadOS), Windows, and other', () => {
  assert.equal(
    detectDevicePlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36', 5),
    'android',
  );
  assert.equal(
    detectDevicePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1', 5),
    'ios',
  );
  assert.equal(
    detectDevicePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', 5),
    'ios',
  );
  assert.equal(
    detectDevicePlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36', 0),
    'windows',
  );
  assert.equal(
    detectDevicePlatform('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36', 0),
    'other',
  );
});

test('evaluateInstallTargetClick returns exact OS mismatch message and compatible action', () => {
  const mismatch = evaluateInstallTargetClick('android', 'ios');
  assert.equal(mismatch.compatible, false);
  if (!mismatch.compatible) {
    assert.equal(
      mismatch.message,
      'Você está acessando em um dispositivo Android. Para instalar a versão iOS, abra este site em um dispositivo iOS.',
    );
  }

  const iosCompatible = evaluateInstallTargetClick('ios', 'ios');
  assert.deepEqual(iosCompatible, { compatible: true, action: 'ios_guide' });

  const windowsCompatible = evaluateInstallTargetClick('windows', 'windows');
  assert.deepEqual(windowsCompatible, { compatible: true, action: 'native_prompt' });
});

test('formatInstallDateTimeBR formats valid ISO timestamp and handles missing/invalid input', () => {
  const dt = new Date(2026, 11, 8, 14, 5, 0);
  assert.equal(formatInstallDateTimeBR(dt.toISOString()), '08/12/2026 às 14:05');
  assert.equal(formatInstallDateTimeBR(null), 'Instalado neste dispositivo');
  assert.equal(formatInstallDateTimeBR('invalid'), 'Instalado neste dispositivo');
});

test('shouldTriggerSilentUpdate detects changed remote version safely', () => {
  assert.equal(shouldTriggerSilentUpdate('1.0.0', '1.0.1'), true);
  assert.equal(shouldTriggerSilentUpdate('1.0.0', '1.0.0'), false);
  assert.equal(shouldTriggerSilentUpdate('1.0.0', ''), false);
  assert.equal(shouldTriggerSilentUpdate('1.0.0', null), false);
});
