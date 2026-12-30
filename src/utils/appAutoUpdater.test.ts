import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  AUTO_UPDATE_MIN_INTERVAL_MS,
  canAttemptAutoUpdate,
  hasNewRemoteBuild,
  isUserActivelyEditingForm,
  parseRemoteVersionManifest,
} from './appAutoUpdater';
import { resolveSyncPushGateStatus } from './authPushGatePolicy';
import { normalizeShowcaseServicesFastPayload } from './showcaseConveyor';

const rootDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../..',
);

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

test('appAutoUpdater: interpreta manifest /version.json e detecta novo buildId ou version', () => {
  const parsed = parseRemoteVersionManifest({
    version: '1.6.5',
    buildId: '1.6.5-abc123',
    builtAt: '2026-12-30T14:00:00.000Z',
  });
  assert.ok(parsed);
  assert.equal(parsed.version, '1.6.5');
  assert.equal(parsed.buildId, '1.6.5-abc123');
  assert.equal(parsed.builtAt, '2026-12-30T14:00:00.000Z');

  // Mesmo build -> sem atualização
  assert.equal(hasNewRemoteBuild('1.6.5-abc123', '1.6.5', parsed), false);

  // Novo buildId mesmo na mesma versão -> dispara atualização
  assert.equal(
    hasNewRemoteBuild('1.6.5-old000', '1.6.5', parsed),
    true,
  );

  // Nova versão -> dispara atualização
  assert.equal(
    hasNewRemoteBuild('1.6.5-abc123', '1.6.4', parsed),
    true,
  );
});

test('appAutoUpdater: trava anti-loop em sessionStorage impede recarregamentos consecutivos (< 45s)', () => {
  const now = 1_700_000_000_000;
  assert.equal(canAttemptAutoUpdate(null, '1.6.5-new', now), true);

  const recentLock = JSON.stringify({
    buildId: '1.6.5-old',
    at: now - 10_000,
  });
  assert.equal(
    canAttemptAutoUpdate(recentLock, '1.6.5-new', now, AUTO_UPDATE_MIN_INTERVAL_MS),
    false,
  );

  const expiredOtherBuildLock = JSON.stringify({
    buildId: '1.6.5-old',
    at: now - (AUTO_UPDATE_MIN_INTERVAL_MS + 5_000),
  });
  assert.equal(
    canAttemptAutoUpdate(
      expiredOtherBuildLock,
      '1.6.5-new',
      now,
      AUTO_UPDATE_MIN_INTERVAL_MS,
    ),
    true,
  );

  // Mesmo buildId bloqueado por 4x o intervalo para não entrar em loop caso CDN atrase
  const sameBuildLock = JSON.stringify({
    buildId: '1.6.5-new',
    at: now - (AUTO_UPDATE_MIN_INTERVAL_MS + 5_000),
  });
  assert.equal(
    canAttemptAutoUpdate(
      sameBuildLock,
      '1.6.5-new',
      now,
      AUTO_UPDATE_MIN_INTERVAL_MS,
    ),
    false,
  );
});

test('appAutoUpdater: detecta usuário editando formulário (INPUT/TEXTAREA/SELECT/dirty) para não interromper digitação', () => {
  const mockInputDoc = {
    activeElement: {
      tagName: 'INPUT',
      type: 'text',
      readOnly: false,
      disabled: false,
      isContentEditable: false,
    },
    querySelector: () => null,
  } as unknown as Document;
  assert.equal(isUserActivelyEditingForm(mockInputDoc), true);

  const mockButtonDoc = {
    activeElement: {
      tagName: 'BUTTON',
      isContentEditable: false,
    },
    querySelector: () => null,
  } as unknown as Document;
  assert.equal(isUserActivelyEditingForm(mockButtonDoc), false);

  const mockDirtyFormDoc = {
    activeElement: null,
    querySelector: () => ({}),
  } as unknown as Document;
  assert.equal(isUserActivelyEditingForm(mockDirtyFormDoc), true);
});

test('appAutoUpdater: contrato estrutural preserva sessão/Push (ZERO unregister) e está ligado ao main.tsx e vite.config.ts', () => {
  const updater = readRepoFile('src/utils/appAutoUpdater.ts');
  const updaterCodeOnly = updater
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.equal(
    updaterCodeOnly.includes('.unregister('),
    false,
    'appAutoUpdater nunca deve desregistrar o Service Worker para não quebrar Push PWA',
  );
  assert.equal(
    updaterCodeOnly.includes('localStorage.clear'),
    false,
    'appAutoUpdater nunca deve apagar localStorage/sessão Supabase',
  );
  assert.ok(updater.includes('SKIP_WAITING'));
  assert.ok(updater.includes('Nova atualização disponível'));
  assert.ok(updater.includes('Atualizar agora'));

  const mainTsx = readRepoFile('src/main.tsx');
  assert.ok(mainTsx.includes('initAppAutoUpdater()'));

  const viteCfg = readRepoFile('vite.config.ts');
  assert.ok(viteCfg.includes('__APP_BUILD_ID__'));
  assert.ok(viteCfg.includes('buildId'));
  assert.ok(viteCfg.includes('builtAt'));

  const pwaManager = readRepoFile('src/hooks/usePwaInstallManager.ts');
  assert.equal(
    pwaManager.includes('registration.unregister('),
    false,
    'usePwaInstallManager não deve conflitar desregistrando SW Push',
  );
});

test('authPushGatePolicy + showcaseConveyor: in_app_browser bloqueado e múltiplas fotos (images[] / gallery_urls[]) hidratadas', () => {
  const inAppStatus = resolveSyncPushGateStatus({
    isIosBrowser: false,
    isInAppBrowser: true,
    hasNotificationApi: true,
    hasServiceWorker: true,
    hasPushManager: true,
    permission: 'default',
    deviceCache: null,
  });
  assert.equal(inAppStatus, 'in_app_browser');

  const services = normalizeShowcaseServicesFastPayload([
    {
      id: 'svc-1',
      name: 'Alongamento em Gel',
      price: 180,
      duration_minutes: 120,
      is_published: true,
      is_featured: true,
      image_url: 'https://cdn.example.com/foto-1.jpg',
      images: [
        'https://cdn.example.com/foto-1.jpg',
        'https://cdn.example.com/foto-2.jpg',
      ],
      gallery_urls: ['https://cdn.example.com/foto-3.jpg'],
    },
  ]);
  assert.equal(services.length, 1);
  assert.equal(services[0]?.media.length, 3);
  assert.deepEqual(
    services[0]?.media.map((m) => m.mediaUrl),
    [
      'https://cdn.example.com/foto-1.jpg',
      'https://cdn.example.com/foto-2.jpg',
      'https://cdn.example.com/foto-3.jpg',
    ],
  );
});
