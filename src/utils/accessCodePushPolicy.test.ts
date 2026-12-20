import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isIosBrowserUserAgent,
  shouldUseGmailAccessCodeFallback,
} from './accessCodePushPolicy';

test('Safari iOS usa Gmail quando Web Push não está disponível', () => {
  const userAgent =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
  assert.equal(isIosBrowserUserAgent(userAgent), true);
  assert.equal(
    shouldUseGmailAccessCodeFallback({ userAgent, pushSupported: false }),
    true,
  );
});

test('iPadOS desktop pode informar o ambiente explicitamente', () => {
  assert.equal(
    shouldUseGmailAccessCodeFallback({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      isIosBrowser: true,
      pushSupported: false,
    }),
    true,
  );
});

test('navegador sem Push usa o fallback mesmo sem User-Agent iOS', () => {
  assert.equal(
    shouldUseGmailAccessCodeFallback({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/128.0',
      pushSupported: false,
    }),
    true,
  );
});

test('PWA iOS com Push confirmado não é confundida com Safari no navegador', () => {
  const userAgent =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
  assert.equal(
    shouldUseGmailAccessCodeFallback({
      userAgent,
      pushSupported: true,
      isIosBrowser: false,
    }),
    false,
  );
});

test('owner e admin nunca usam o fallback de cliente', () => {
  assert.equal(
    shouldUseGmailAccessCodeFallback({
      role: 'owner',
      pushSupported: false,
      isIosBrowser: true,
    }),
    false,
  );
  assert.equal(
    shouldUseGmailAccessCodeFallback({ role: 'admin', pushSupported: false }),
    false,
  );
});

test('navegador com Push continua exigindo inscrição quando o Sinal não indica fallback', () => {
  assert.equal(
    shouldUseGmailAccessCodeFallback({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0',
      pushSupported: true,
    }),
    false,
  );
  assert.equal(shouldUseGmailAccessCodeFallback({}), false);
});
