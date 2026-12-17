import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearSmartDataCache,
  computeChangedDomainsFromVersions,
  getSmartCacheEntry,
  hasSmartCacheLoaded,
  invalidateSmartCacheByTable,
  mapVersionDomainsToCachePrefixes,
  setSmartCache,
  setSmartCacheUserScope,
  subscribeSmartCache,
  type SmartCacheEvent,
} from './smartDataCache';
import { toCanonicalPushDeviceType } from '../utils/pushNotifications';

describe('smartDataCache', () => {
  beforeEach(() => {
    clearSmartDataCache({ includePublic: true });
    setSmartCacheUserScope('user-a');
  });

  it('armazena e devolve dados sincronamente sem recarregar na 2a visita', () => {
    setSmartCache('admin:dashboard:summary', { totalAppointments: 14 });
    assert.equal(hasSmartCacheLoaded('admin:dashboard:summary'), true);

    const entry = getSmartCacheEntry<{ totalAppointments: number }>(
      'admin:dashboard:summary',
    );
    assert.ok(entry);
    assert.equal(entry.data.totalAppointments, 14);
    assert.equal(entry.stale, false);
    assert.equal(entry.userId, 'user-a');
  });

  it('isola cache privado ao trocar de conta mantendo catalogo publico', () => {
    setSmartCache('public:catalog:services', [{ id: 'svc-1' }], {
      scope: 'public',
    });
    setSmartCache('client:appointments', [{ id: 'apt-a' }]);

    setSmartCacheUserScope('user-b');

    assert.equal(getSmartCacheEntry('client:appointments'), null);
    const pub = getSmartCacheEntry<Array<{ id: string }>>(
      'public:catalog:services',
    );
    assert.ok(pub);
    assert.equal(pub.data[0]?.id, 'svc-1');
  });

  it('limpa todos os dados privados no signOut com clearSmartDataCache', () => {
    setSmartCache('admin:cash', { balance: 1200 });
    setSmartCache('public:catalog', [{ id: 'svc-2' }], { scope: 'public' });

    clearSmartDataCache({ includePublic: false });
    assert.equal(getSmartCacheEntry('admin:cash'), null);
    assert.ok(getSmartCacheEntry('public:catalog'));

    clearSmartDataCache({ includePublic: true });
    assert.equal(getSmartCacheEntry('public:catalog'), null);
  });

  it('marca dominios como stale via Realtime sem apagar os dados da tela', () => {
    setSmartCache('admin:agenda:2026-12', [{ id: 'apt-1' }]);
    const events: SmartCacheEvent[] = [];
    const unsubscribe = subscribeSmartCache('admin:agenda:2026-12', (ev) => {
      events.push(ev);
    });

    const affected = invalidateSmartCacheByTable('appointments');
    unsubscribe();

    assert.ok(affected.includes('admin:agenda:2026-12'));
    const entry = getSmartCacheEntry<Array<{ id: string }>>(
      'admin:agenda:2026-12',
    );
    assert.ok(entry);
    assert.equal(entry.stale, true);
    assert.deepEqual(entry.data, [{ id: 'apt-1' }]);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, 'invalidated');
    assert.equal(events[0]?.backgroundRefresh, true);
  });

  it('detecta apenas os dominios alterados em get_app_data_versions()', () => {
    const prev = {
      ok: true,
      role: 'owner',
      checked_at: '2026-12-17T10:00:00Z',
      appointments: 'v1',
      cash: 'v1',
      services: 'v1',
    };
    const next = {
      ok: true,
      role: 'owner',
      checked_at: '2026-12-17T10:05:00Z',
      appointments: 'v2',
      cash: 'v1',
      services: 'v3',
    };

    const changed = computeChangedDomainsFromVersions(prev, next);
    assert.deepEqual(changed.sort(), ['appointments', 'services']);

    const prefixes = mapVersionDomainsToCachePrefixes(changed);
    assert.ok(prefixes.includes('admin:agenda'));
    assert.ok(prefixes.includes('admin:services'));
    assert.equal(prefixes.includes('admin:cash'), false);
  });
});

describe('toCanonicalPushDeviceType', () => {
  it('mapeia corretamente Android, iOS, Tablet e Desktop para os valores canonicos do banco', () => {
    assert.equal(
      toCanonicalPushDeviceType(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
      ),
      'mobile_android',
    );
    assert.equal(
      toCanonicalPushDeviceType(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      ),
      'mobile_ios',
    );
    assert.equal(
      toCanonicalPushDeviceType(
        'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      ),
      'tablet',
    );
    assert.equal(
      toCanonicalPushDeviceType(
        'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 Safari/537.36',
      ),
      'tablet',
    );
    assert.equal(
      toCanonicalPushDeviceType(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      ),
      'desktop',
    );
  });
});
