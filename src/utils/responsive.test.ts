import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDeviceMode,
  getViewportMetrics,
  resolveBreakpoint,
} from './responsive';
import { resolveSlotByHash } from '../routes/slots';

test('resolveBreakpoint maps mobile, tablet, desktop and wide widths accurately', () => {
  assert.equal(resolveBreakpoint(375), 'mobile');
  assert.equal(resolveBreakpoint(390), 'mobile');
  assert.equal(resolveBreakpoint(767), 'mobile');
  assert.equal(resolveBreakpoint(768), 'tablet');
  assert.equal(resolveBreakpoint(1023), 'tablet');
  assert.equal(resolveBreakpoint(1024), 'desktop');
  assert.equal(resolveBreakpoint(1439), 'desktop');
  assert.equal(resolveBreakpoint(1440), 'wide');
  assert.equal(resolveBreakpoint(-10), 'mobile');
});

test('getDeviceMode switches cleanly between mobile drawer and desktop sidebar', () => {
  assert.equal(getDeviceMode(390), 'mobile');
  assert.equal(getDeviceMode(820), 'mobile');
  assert.equal(getDeviceMode(1024), 'desktop');
  assert.equal(getDeviceMode(1440), 'desktop');
});

test('getViewportMetrics aligns with Figma 4, 8 and 12 column grids', () => {
  const mobile = getViewportMetrics(390);
  assert.equal(mobile.columns, 4);
  assert.equal(mobile.marginPx, 16);
  assert.equal(mobile.gutterPx, 12);

  const tablet = getViewportMetrics(800);
  assert.equal(tablet.columns, 8);
  assert.equal(tablet.marginPx, 24);
  assert.equal(tablet.gutterPx, 16);

  const desktop = getViewportMetrics(1440);
  assert.equal(desktop.columns, 12);
  assert.equal(desktop.marginPx, 32);
  assert.equal(desktop.gutterPx, 24);
  assert.equal(desktop.maxContainerWidthPx, 1200);
});

test('resolveSlotByHash resolves Etapa 0 navigation hashes and falls back safely', () => {
  assert.equal(resolveSlotByHash('#inicio'), 'inicio');
  assert.equal(resolveSlotByHash('#servicos'), 'servicos');
  assert.equal(resolveSlotByHash('#agendar'), 'agendar');
  assert.equal(resolveSlotByHash('#perfil'), 'perfil');
  assert.equal(resolveSlotByHash('#desconhecido'), 'inicio');
  assert.equal(resolveSlotByHash(''), 'inicio');
});
