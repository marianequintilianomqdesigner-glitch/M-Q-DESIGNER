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

test('resolveInitialClientGateState enters verified immediately when already verified and checks Push when unverified', () => {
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

  // Mesmo sabendo que access_code_verified=false, deve validar Push no banco antes de abrir /confirmar-acesso
  assert.equal(
    resolveInitialClientGateState({
      isStaff: false,
      hasSupabaseClient: true,
      isDevPreviewGate: false,
      initialAccessCodeVerified: false,
    }),
    'checking',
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

test('resolveClientGateAfterRpc requires devicePushRegistered and canProceedToCodeConfirmation before needs_code', () => {
  assert.equal(
    resolveClientGateAfterRpc({
      error: true,
      role: 'client',
      accessCodeVerified: true,
      devicePushRegistered: true,
      canProceedToCodeConfirmation: true,
    }),
    'verification_error',
  );

  // Sem Push registrado no dispositivo -> bloqueia em needs_push (NUNCA vai direto para needs_code)
  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: false,
      devicePushRegistered: false,
      canProceedToCodeConfirmation: false,
    }),
    'needs_push',
  );

  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: false,
      devicePushRegistered: true,
      canProceedToCodeConfirmation: false,
    }),
    'needs_push',
  );

  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: null,
      devicePushRegistered: false,
      canProceedToCodeConfirmation: true,
    }),
    'needs_push',
  );

  // Com Push registrado E liberado pelo banco -> avança para tela de código
  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: false,
      devicePushRegistered: true,
      canProceedToCodeConfirmation: true,
    }),
    'needs_code',
  );

  // Já verificado -> entra direto no dashboard
  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: true,
      devicePushRegistered: false,
      canProceedToCodeConfirmation: false,
    }),
    'verified',
  );
});

test('sem Push registrado o cliente fica em needs_push mesmo sem erro', () => {
  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: false,
      devicePushRegistered: false,
      canProceedToCodeConfirmation: false,
    }),
    'needs_push',
  );
  assert.equal(
    resolveClientGateAfterRpc({
      error: true,
      role: 'client',
      devicePushRegistered: false,
      canProceedToCodeConfirmation: false,
    }),
    'verification_error',
  );
  assert.equal(
    resolveClientGateAfterRpc({
      error: false,
      role: 'client',
      accessCodeVerified: true,
      devicePushRegistered: false,
      canProceedToCodeConfirmation: false,
    }),
    'verified',
  );
});
