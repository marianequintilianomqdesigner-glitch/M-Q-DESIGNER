import { BREAKPOINTS } from '../styles/tokens';
import type { Breakpoint, DeviceMode, ViewportMetrics } from '../types/layout';

/**
 * Resolve o breakpoint responsivo ativo com base na largura da viewport em pixels.
 */
export function resolveBreakpoint(width: number): Breakpoint {
  const safeWidth = Number.isFinite(width) && width >= 0 ? width : 0;

  if (safeWidth >= BREAKPOINTS.wide) {
    return 'wide';
  }
  if (safeWidth >= BREAKPOINTS.desktop) {
    return 'desktop';
  }
  if (safeWidth >= BREAKPOINTS.tablet) {
    return 'tablet';
  }
  return 'mobile';
}

/**
 * Classifica a experiência principal entre layout mobile (drawer) e desktop (sidebar fixa).
 */
export function getDeviceMode(width: number): DeviceMode {
  return resolveBreakpoint(width) === 'mobile' || resolveBreakpoint(width) === 'tablet'
    ? 'mobile'
    : 'desktop';
}

/**
 * Retorna as métricas de grid alinhadas aos frames padrão do Figma (4 / 8 / 12 colunas).
 */
export function getViewportMetrics(width: number): ViewportMetrics {
  const breakpoint = resolveBreakpoint(width);
  const deviceMode = getDeviceMode(width);

  switch (breakpoint) {
    case 'mobile':
      return {
        width,
        breakpoint,
        deviceMode,
        columns: 4,
        gutterPx: 12,
        marginPx: 16,
        maxContainerWidthPx: null,
      };
    case 'tablet':
      return {
        width,
        breakpoint,
        deviceMode,
        columns: 8,
        gutterPx: 16,
        marginPx: 24,
        maxContainerWidthPx: 960,
      };
    case 'desktop':
      return {
        width,
        breakpoint,
        deviceMode,
        columns: 12,
        gutterPx: 24,
        marginPx: 32,
        maxContainerWidthPx: 1120,
      };
    case 'wide':
      return {
        width,
        breakpoint,
        deviceMode,
        columns: 12,
        gutterPx: 24,
        marginPx: 32,
        maxContainerWidthPx: 1200,
      };
  }
}
