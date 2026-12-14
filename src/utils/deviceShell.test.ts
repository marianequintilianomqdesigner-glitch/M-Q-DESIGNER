import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPhysicalPhone, resolveAdaptiveDeviceShell } from './deviceShell';

test('PWA standalone on physical phone ALWAYS forces MobileShell even when viewport is inflated', () => {
  const decision = resolveAdaptiveDeviceShell({
    innerWidth: 1120,
    screenWidth: 390,
    screenHeight: 844,
    isStandalone: true,
    pointerCoarse: true,
    pointerFine: false,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Mobile) Chrome/126.0',
  });

  assert.equal(decision.isPhysicalPhone, true);
  assert.equal(decision.shell, 'mobile');
  assert.equal(decision.forceMobileViewportMeta, true);
});

test('Chrome Android "Para computador" in normal browser allows DesktopShell without affecting standalone PWA', () => {
  const browserDesktopMode = resolveAdaptiveDeviceShell({
    innerWidth: 1080,
    screenWidth: 390,
    screenHeight: 844,
    isStandalone: false,
    pointerCoarse: true,
    pointerFine: false,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
  });

  assert.equal(browserDesktopMode.shell, 'desktop');
  assert.equal(browserDesktopMode.forceMobileViewportMeta, false);
});

test('Real computer renders DesktopShell in both browser and installed Windows PWA', () => {
  const windowsPwa = resolveAdaptiveDeviceShell({
    innerWidth: 960,
    screenWidth: 1920,
    screenHeight: 1080,
    isStandalone: true,
    pointerCoarse: false,
    pointerFine: true,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0',
  });

  assert.equal(windowsPwa.isPhysicalPhone, false);
  assert.equal(windowsPwa.shell, 'desktop');
  assert.equal(windowsPwa.forceMobileViewportMeta, false);

  const normalMobile = resolveAdaptiveDeviceShell({
    innerWidth: 390,
    screenWidth: 390,
    screenHeight: 844,
    isStandalone: false,
    pointerCoarse: true,
    pointerFine: false,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1',
  });
  assert.equal(detectPhysicalPhone({
    innerWidth: 390,
    screenWidth: 390,
    screenHeight: 844,
    isStandalone: false,
    pointerCoarse: true,
    pointerFine: false,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1',
  }), true);
  assert.equal(normalMobile.shell, 'mobile');
});
