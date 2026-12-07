import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEntryLayoutGeometry,
  computeSplashProgress,
  resolveEntrySplashDurationMs,
  shouldShowEntrySplash,
} from './entryAnimation';

test('shouldShowEntrySplash exibe na raiz em toda abertura e ignora rotas ocultas ou skip', () => {
  assert.equal(shouldShowEntrySplash({ pathname: '/', search: '' }), true);
  assert.equal(
    shouldShowEntrySplash({ pathname: '/index.html', search: '' }),
    true,
  );
  assert.equal(
    shouldShowEntrySplash({ pathname: '/', search: '?autostart=1' }),
    false,
  );
  assert.equal(
    shouldShowEntrySplash({ pathname: '/', search: '?skipIntro=1' }),
    false,
  );
  assert.equal(
    shouldShowEntrySplash({ pathname: '/', search: '?replayIntro=1' }),
    true,
  );
  assert.equal(
    shouldShowEntrySplash({ pathname: '/rota-interna-oculta', search: '' }),
    false,
  );
});

test('computeSplashProgress progride suavemente até 100% e segura em 92% enquanto app não está pronto', () => {
  assert.equal(computeSplashProgress(0, 2000, true), 0);
  const mid = computeSplashProgress(1000, 2000, true);
  assert.ok(mid > 50 && mid < 100);
  assert.equal(computeSplashProgress(2000, 2000, false), 92);
  assert.equal(computeSplashProgress(2000, 2000, true), 100);
});

test('resolveEntrySplashDurationMs mantém entrada rápida e adapta para movimento reduzido', () => {
  const normal = resolveEntrySplashDurationMs(false);
  const reduced = resolveEntrySplashDurationMs(true);
  assert.ok(normal >= 1800 && normal <= 2800);
  assert.ok(reduced < normal && reduced <= 1000);
});

test('computeEntryLayoutGeometry adapta proporções do medalhão e do carregamento entre mobile, tablet e desktop', () => {
  const mobile = computeEntryLayoutGeometry(390);
  const tablet = computeEntryLayoutGeometry(834);
  const desktop = computeEntryLayoutGeometry(1440);

  assert.equal(mobile.mode, 'mobile');
  assert.equal(mobile.showSideSilkRibbons, false);
  assert.equal(tablet.mode, 'tablet');
  assert.equal(desktop.mode, 'desktop');
  assert.equal(desktop.showSideSilkRibbons, true);
  assert.ok(mobile.emblemPx < tablet.emblemPx && tablet.emblemPx < desktop.emblemPx);
  assert.ok(mobile.loaderWidthPx < desktop.loaderWidthPx);
});
