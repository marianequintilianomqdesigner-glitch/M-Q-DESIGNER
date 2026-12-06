import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSupabaseConfigured,
  isValidHttpUrl,
  parseAppEnv,
} from './env';
import {
  createUnconfiguredResult,
  normalizeServiceError,
} from '../services/base.service';

test('isValidHttpUrl accepts http/https URLs and rejects invalid inputs', () => {
  assert.equal(isValidHttpUrl('https://demo.supabase.co'), true);
  assert.equal(isValidHttpUrl('http://localhost:54321'), true);
  assert.equal(isValidHttpUrl('ftp://example.com'), false);
  assert.equal(isValidHttpUrl('not-a-url'), false);
  assert.equal(isValidHttpUrl(''), false);
});

test('parseAppEnv validates Supabase env vars without crashing when unset', () => {
  const empty = parseAppEnv({});
  assert.equal(empty.appName, 'M&Q DESIGNER');
  assert.equal(empty.supabaseUrl, null);
  assert.equal(empty.supabaseAnonKey, null);
  assert.equal(isSupabaseConfigured(empty), false);

  const invalidUrl = parseAppEnv({
    VITE_SUPABASE_URL: 'invalid',
    VITE_SUPABASE_ANON_KEY: 'anon-key-sample',
  });
  assert.equal(invalidUrl.supabaseUrl, null);
  assert.equal(isSupabaseConfigured(invalidUrl), false);

  const valid = parseAppEnv({
    VITE_SUPABASE_URL: ' https://mqdesigner.supabase.co ',
    VITE_SUPABASE_ANON_KEY: ' sb_publishable_demo_key ',
  });
  assert.equal(valid.supabaseUrl, 'https://mqdesigner.supabase.co');
  assert.equal(valid.supabaseAnonKey, 'sb_publishable_demo_key');
  assert.equal(isSupabaseConfigured(valid), true);
});

test('base service helpers normalize errors and unconfigured states deterministically', () => {
  const unconfigured = createUnconfiguredResult<string[]>();
  assert.equal(unconfigured.ok, false);
  if (!unconfigured.ok) {
    assert.equal(unconfigured.error.code, 'SUPABASE_NOT_CONFIGURED');
  }

  const normalized = normalizeServiceError({
    code: 'PGRST116',
    message: 'Row not found',
  });
  assert.equal(normalized.code, 'PGRST116');
  assert.equal(normalized.message, 'Row not found');

  const fallback = normalizeServiceError('raw failure');
  assert.equal(fallback.code, 'UNKNOWN_ERROR');
});
