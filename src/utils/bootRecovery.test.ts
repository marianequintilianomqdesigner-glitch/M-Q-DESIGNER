import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decideBootRecoveryAction,
  isCriticalAppScriptError,
} from './bootRecovery';

const ORIGIN_PAGE = 'https://m-q-designer.vercel.app/';

test('isCriticalAppScriptError accepts only same-origin /assets/ or /src/ scripts', () => {
  assert.equal(
    isCriticalAppScriptError({
      tagName: 'SCRIPT',
      src: '/assets/index-B3i2-aaD.js',
      pageHref: ORIGIN_PAGE,
    }),
    true,
  );

  assert.equal(
    isCriticalAppScriptError({
      tagName: 'SCRIPT',
      src: '/src/main.tsx',
      pageHref: 'http://localhost:3000/',
    }),
    true,
  );
});

test('isCriticalAppScriptError ignores external scripts and all link tags (fonts, preload, manifest, icons)', () => {
  assert.equal(
    isCriticalAppScriptError({
      tagName: 'LINK',
      src: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans',
      pageHref: ORIGIN_PAGE,
    }),
    false,
  );

  assert.equal(
    isCriticalAppScriptError({
      tagName: 'LINK',
      src: '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg',
      pageHref: ORIGIN_PAGE,
    }),
    false,
  );

  assert.equal(
    isCriticalAppScriptError({
      tagName: 'LINK',
      src: '/manifest.webmanifest',
      pageHref: ORIGIN_PAGE,
    }),
    false,
  );

  assert.equal(
    isCriticalAppScriptError({
      tagName: 'SCRIPT',
      src: 'https://cdn.example.com/analytics.js',
      pageHref: ORIGIN_PAGE,
    }),
    false,
  );
});

test('decideBootRecoveryAction never auto-reloads on slow boot timeout', () => {
  assert.equal(
    decideBootRecoveryAction({
      appMounted: false,
      trigger: 'timeout',
      alreadyTriedAutoReload: false,
      sessionStorageAvailable: true,
    }),
    'show_manual',
  );
});

test('decideBootRecoveryAction auto-reloads once on critical script error and falls back cleanly when storage is blocked', () => {
  assert.equal(
    decideBootRecoveryAction({
      appMounted: false,
      trigger: 'script_error',
      alreadyTriedAutoReload: false,
      sessionStorageAvailable: true,
    }),
    'auto_reload',
  );

  assert.equal(
    decideBootRecoveryAction({
      appMounted: false,
      trigger: 'script_error',
      alreadyTriedAutoReload: true,
      sessionStorageAvailable: true,
    }),
    'show_manual',
  );

  assert.equal(
    decideBootRecoveryAction({
      appMounted: false,
      trigger: 'script_error',
      alreadyTriedAutoReload: false,
      sessionStorageAvailable: false,
    }),
    'show_manual',
  );

  assert.equal(
    decideBootRecoveryAction({
      appMounted: true,
      trigger: 'script_error',
      alreadyTriedAutoReload: false,
      sessionStorageAvailable: true,
    }),
    'ignore',
  );
});
