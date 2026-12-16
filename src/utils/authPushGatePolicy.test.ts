import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearPushDeviceVerified,
  markPushDeviceVerified,
  MQ_PUSH_DEVICE_VERIFIED_STORAGE_KEY,
  readPushDeviceCache,
  resolveClientGateAfterRpc,
  resolveInitialClientGateState,
  resolveSyncPushGateStatus,
  type StorageLike,
} from './authPushGatePolicy';

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

test('markPushDeviceVerified persists and readPushDeviceCache restores device flag once per device', () => {
  const storage = createMemoryStorage();
  assert.equal(readPushDeviceCache(storage), null);

  const saved = markPushDeviceVerified(
    'https://fcm.googleapis.com/fcm/send/example-endpoint-1234567890',
    storage,
  );
  assert.equal(saved.verified, true);
  assert.ok(storage.getItem(MQ_PUSH_DEVICE_VERIFIED_STORAGE_KEY));

  const restored = readPushDeviceCache(storage);
  assert.equal(restored?.verified, true);
  assert.equal(restored?.endpointHint, 'ample-endpoint-1234567890'.slice(-24));

  clearPushDeviceVerified(storage);
  assert.equal(readPushDeviceCache(storage), null);
});

test('resolveSyncPushGateStatus returns ready immediately when device is cached and permission is granted', () => {
  const storage = createMemoryStorage();
  const cache = markPushDeviceVerified('https://push.example/abc', storage);

  assert.equal(
    resolveSyncPushGateStatus({
      isIosBrowser: false,
      hasNotificationApi: true,
      hasServiceWorker: true,
      hasPushManager: true,
      permission: 'granted',
      deviceCache: cache,
    }),
    'ready',
  );
});

test('resolveSyncPushGateStatus blocks immediately when browser permission is revoked or default even if cached', () => {
  const storage = createMemoryStorage();
  const cache = markPushDeviceVerified('https://push.example/abc', storage);

  assert.equal(
    resolveSyncPushGateStatus({
      isIosBrowser: false,
      hasNotificationApi: true,
      hasServiceWorker: true,
      hasPushManager: true,
      permission: 'denied',
      deviceCache: cache,
    }),
    'denied',
  );

  assert.equal(
    resolveSyncPushGateStatus({
      isIosBrowser: false,
      hasNotificationApi: true,
      hasServiceWorker: true,
      hasPushManager: true,
      permission: 'default',
      deviceCache: cache,
    }),
    'prompt',
  );
});

test('resolveInitialClientGateState jumps directly to verified or needs_code without black-screen checking', () => {
  assert.equal(
    resolveInitialClientGateState({
      isStaff: true,
      hasSupabaseClient: true,
      isDevPreviewGate: false,
      initialAccessCodeVerified: false,
    }),
    'verified',
  );

  assert.equal(
    resolveInitialClientGateState({
      isStaff: false,
      hasSupabaseClient: true,
      isDevPreviewGate: false,
      initialAccessCodeVerified: true,
    }),
    'verified',
  );

  assert.equal(
    resolveInitialClientGateState({
      isStaff: false,
      hasSupabaseClient: true,
      isDevPreviewGate: false,
      initialAccessCodeVerified: false,
    }),
    'needs_code',
  );

  assert.equal(
    resolveInitialClientGateState({
      isStaff: false,
      hasSupabaseClient: true,
      isDevPreviewGate: false,
      initialAccessCodeVerified: undefined,
    }),
    'checking',
  );
});

test('resolveClientGateAfterRpc is strictly fail-closed on RPC errors or unverified accounts', () => {
  assert.equal(
    resolveClientGateAfterRpc({
      error: true,
      role: 'client',
      accessCodeVerified: true,
    }),
    'verification_error',
  );

  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: false,
    }),
    'needs_code',
  );

  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: null,
    }),
    'needs_code',
  );

  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: true,
    }),
    'verified',
  );
});
