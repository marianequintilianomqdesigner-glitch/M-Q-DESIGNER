import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchWithCache,
  invalidateQueryCache,
  peekCachedValue,
  readCachedValue,
  writeCachedValue,
} from './queryCache';

test('queryCache stores, reads, peeks, and expires values by TTL', () => {
  invalidateQueryCache();

  assert.equal(readCachedValue('k1', 1000), undefined);
  assert.equal(peekCachedValue('k1'), undefined);

  writeCachedValue('k1', { count: 42 });
  assert.deepEqual(readCachedValue('k1', 10_000), { count: 42 });
  assert.deepEqual(peekCachedValue('k1'), { count: 42 });

  // Negative maxAge forces immediate staleness while peek still sees stale value
  assert.equal(readCachedValue('k1', -1), undefined);
  assert.deepEqual(peekCachedValue('k1'), { count: 42 });
});

test('fetchWithCache deduplicates concurrent in-flight requests and caches result', async () => {
  invalidateQueryCache();

  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 15));
    return { items: ['a', 'b'], callNumber: calls };
  };

  const [r1, r2, r3] = await Promise.all([
    fetchWithCache('catalog:public', fetcher, { ttlMs: 5000 }),
    fetchWithCache('catalog:public', fetcher, { ttlMs: 5000 }),
    fetchWithCache('catalog:public', fetcher, { ttlMs: 5000 }),
  ]);

  assert.equal(calls, 1);
  assert.deepEqual(r1, r2);
  assert.deepEqual(r2, r3);

  // Subsequent call within TTL returns cached value without invoking fetcher
  const r4 = await fetchWithCache('catalog:public', fetcher, { ttlMs: 5000 });
  assert.equal(calls, 1);
  assert.deepEqual(r4, r1);

  // forceRefresh bypasses cache
  const r5 = await fetchWithCache('catalog:public', fetcher, {
    ttlMs: 5000,
    forceRefresh: true,
  });
  assert.equal(calls, 2);
  assert.equal(r5.callNumber, 2);
});

test('invalidateQueryCache clears only matching prefix or all entries', () => {
  invalidateQueryCache();

  writeCachedValue('appointments:admin', [1]);
  writeCachedValue('appointments:client', [2]);
  writeCachedValue('catalog:public', [3]);

  invalidateQueryCache('appointments:');
  assert.equal(peekCachedValue('appointments:admin'), undefined);
  assert.equal(peekCachedValue('appointments:client'), undefined);
  assert.deepEqual(peekCachedValue('catalog:public'), [3]);

  invalidateQueryCache();
  assert.equal(peekCachedValue('catalog:public'), undefined);
});
