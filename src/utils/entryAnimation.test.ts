import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEntryLayoutGeometry,
  ENTRY_SPECIALTIES,
  resolveEntrySplashDurationMs,
  shouldShowEntrySplash,
} from './entryAnimation';

test('shouldShowEntrySplash exibe na primeira visita à raiz e respeita sessão e parâmetros', () => {
  assert.equal(
    shouldShowEntrySplash({
      pathname: '/',
      search: '',
      hasSeenInSession: false,
    }),
    true,
  );

  assert.equal(
    shouldShowEntrySplash({
      pathname: '/',
      search: '',
      hasSeenInSession: true,
    }),
    false,
  );

  assert.equal(
    shouldShowEntrySplash({
      pathname: '/',
      search: '?autostart=1',
      hasSeenInSession: false,
    }),
    false,
  );

  assert.equal(
    shouldShowEntrySplash({
      pathname: '/',
      search: '?replayIntro=1',
      hasSeenInSession: true,
    }),
    true,
  );

  assert.equal(
    shouldShowEntrySplash({
      pathname: '/rota-interna-oculta',
      search: '',
      hasSeenInSession: false,
    }),
    false,
  );
});

test('resolveEntrySplashDurationMs mantém entrada rápida e adapta para movimento reduzido', () => {
  const normal = resolveEntrySplashDurationMs(false);
  const reduced = resolveEntrySplashDurationMs(true);
  assert.ok(normal >= 2000 && normal <= 3200);
  assert.ok(reduced < normal && reduced <= 1000);
});

test('computeEntryLayoutGeometry adapta proporções do medalhão entre mobile, tablet e desktop', () => {
  const mobile = computeEntryLayoutGeometry(390);
  const tablet = computeEntryLayoutGeometry(834);
  const desktop = computeEntryLayoutGeometry(1440);

  assert.equal(mobile.mode, 'mobile');
  assert.equal(mobile.showSideSilkRibbons, false);
  assert.equal(tablet.mode, 'tablet');
  assert.equal(desktop.mode, 'desktop');
  assert.equal(desktop.showSideSilkRibbons, true);
  assert.ok(mobile.emblemPx < tablet.emblemPx && tablet.emblemPx < desktop.emblemPx);
  assert.equal(ENTRY_SPECIALTIES.length, 3);
});
