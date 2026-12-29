import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  AUTO_HEAL_MIN_INTERVAL_MS,
  isChunkLoadFailure,
  PWA_SELF_HEAL_STORAGE_KEY,
  shouldAutoHeal,
  shouldCheckSwUpdate,
  SW_UPDATE_MIN_INTERVAL_MS,
} from './pwaSelfHeal.ts';

const rootDir = process.cwd();

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

test('pwaSelfHeal: reconhece falhas reais de chunk e ignora erros comuns', () => {
  assert.equal(
    isChunkLoadFailure(
      'Failed to fetch dynamically imported module: https://x/assets/index-abc.js',
    ),
    true,
  );
  assert.equal(
    isChunkLoadFailure('Importing a module script failed.'),
    true,
  );
  assert.equal(isChunkLoadFailure('ChunkLoadError: Loading chunk 42 failed.'), true);
  assert.equal(isChunkLoadFailure('TypeError: Cannot read properties of null'), false);
  assert.equal(isChunkLoadFailure(''), false);
});

test('pwaSelfHeal: travas de tempo evitam loop de reload e tráfego excessivo', () => {
  assert.equal(PWA_SELF_HEAL_STORAGE_KEY, 'mq_auto_heal_ts');
  assert.equal(AUTO_HEAL_MIN_INTERVAL_MS, 30_000);
  assert.equal(SW_UPDATE_MIN_INTERVAL_MS, 5 * 60 * 1000);

  assert.equal(shouldAutoHeal(null, 1000), true);
  assert.equal(shouldAutoHeal(1000, 30_999), false);
  assert.equal(shouldAutoHeal(1000, 31_000), true);

  assert.equal(shouldCheckSwUpdate(0, 299_999), false);
  assert.equal(shouldCheckSwUpdate(0, 300_000), true);
});

test('SW anti ERR_FAILED: sem interceptação de fetch e limpeza total no activate', () => {
  const sw = readRepoFile('src/sw.ts');
  assert.ok(sw.includes("const SW_VERSION = 'mq-safe-2026-12-29-v1'"));
  assert.match(sw, /addEventListener\('install'[\s\S]*?skipWaiting\(\)/);
  assert.match(sw, /addEventListener\('activate'[\s\S]*?caches\.keys\(\)/);
  assert.ok(sw.includes('caches.delete(key)'));
  assert.ok(sw.includes('clients.claim()'));
  assert.equal(sw.includes('registerRoute'), false);
  assert.equal(sw.includes('precacheAndRoute'), false);
  assert.equal(sw.includes("addEventListener('fetch'"), false);
  assert.equal(sw.includes('respondWith'), false);
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /addEventListener\('notificationclick'/);
  assert.ok(sw.includes("type: 'SKIP_WAITING'") === false);
  assert.ok(sw.includes("'SKIP_WAITING'"));
});

test('vercel.json: anti-cache em raiz, index e sw.js sem noindex na página pública', () => {
  const parsed = JSON.parse(readRepoFile('vercel.json')) as {
    headers?: Array<{
      source?: string;
      headers?: Array<{ key?: string; value?: string }>;
    }>;
  };
  const blocks = parsed.headers ?? [];
  const bySource = (source: string) =>
    blocks.find((block) => block.source === source);
  const headerValue = (source: string, key: string) =>
    bySource(source)?.headers?.find((header) => header.key === key)?.value;

  assert.equal(
    headerValue('/', 'Cache-Control'),
    'no-cache, no-store, must-revalidate',
  );
  const indexBlock = blocks.find((block) =>
    (block.source ?? '').includes('index\\.html'),
  );
  assert.equal(
    indexBlock?.headers?.find((header) => header.key === 'Cache-Control')?.value,
    'no-cache, no-store, must-revalidate',
  );

  const swBlock = blocks.find((block) =>
    (block.source ?? '').includes('sw\\.js'),
  );
  const swHeaders = new Map(
    (swBlock?.headers ?? []).map((header) => [header.key, header.value]),
  );
  assert.equal(swHeaders.get('Cache-Control'), 'no-cache, no-store, must-revalidate');
  assert.equal(swHeaders.get('Pragma'), 'no-cache');
  assert.equal(swHeaders.get('Expires'), '0');
  assert.equal(swHeaders.get('Service-Worker-Allowed'), '/');

  assert.equal(
    headerValue('/assets/(.*)', 'Cache-Control'),
    'public, max-age=31536000, immutable',
  );

  const catchAllRobots = headerValue('/(.*)', 'X-Robots-Tag');
  assert.notEqual(catchAllRobots, 'noindex, nofollow');
  for (const privateSource of [
    '/api/(.*)',
    '/admin/(.*)',
    '/cliente/(.*)',
    '/auth/(.*)',
  ]) {
    const values = blocks
      .filter((block) => block.source === privateSource)
      .flatMap((block) => block.headers ?? [])
      .filter((header) => header.key === 'X-Robots-Tag')
      .map((header) => header.value);
    assert.ok(values.includes('noindex, nofollow'), privateSource);
  }
});

test('main inicializa self-heal e registros de push usam updateViaCache none', () => {
  const main = readRepoFile('src/main.tsx');
  assert.ok(main.includes("from './utils/pwaSelfHeal.ts'"));
  assert.ok(main.includes('initPwaSelfHeal()'));
  assert.equal(main.includes('virtual:pwa-register'), false);

  const heal = readRepoFile('src/utils/pwaSelfHeal.ts');
  assert.ok(heal.includes("updateViaCache: 'none'"));
  assert.ok(heal.includes("scope: '/'"));
  assert.ok(heal.includes("'vite:preloadError'"));
  assert.ok(heal.includes("'visibilitychange'"));
  assert.ok(heal.includes('registration.update()'));
  assert.ok(heal.includes("postMessage({ type: 'SKIP_WAITING' })"));
  assert.equal(heal.includes('localStorage'), false);

  for (const rel of ['src/services/pushService.ts', 'src/hooks/useMandatoryPushGate.ts']) {
    assert.ok(
      readRepoFile(rel).includes("updateViaCache: 'none'"),
      `${rel} deve registrar o SW sem cache de atualização`,
    );
  }
});
