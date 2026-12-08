import { useEffect, useState } from 'react';
import type { DeviceMode } from '../types/layout';
import {
  resolveAdaptiveDeviceShell,
  type AdaptiveShellDecision,
  type AdaptiveShellSignals,
} from '../utils/deviceShell';

interface NavigatorWithStandalone extends Navigator {
  readonly standalone?: boolean;
}

function readLiveShellSignals(): AdaptiveShellSignals {
  if (typeof window === 'undefined') {
    return {
      innerWidth: 1440,
      screenWidth: 1440,
      screenHeight: 900,
      isStandalone: false,
      pointerCoarse: false,
      pointerFine: true,
      userAgent: '',
    };
  }

  const nav = window.navigator as NavigatorWithStandalone;
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    nav.standalone === true;
  const pointerCoarse = window.matchMedia('(pointer: coarse)').matches;
  const pointerFine = window.matchMedia('(pointer: fine)').matches;

  return {
    innerWidth: window.innerWidth,
    screenWidth: window.screen?.width ?? window.innerWidth,
    screenHeight: window.screen?.height ?? window.innerHeight,
    isStandalone,
    pointerCoarse,
    pointerFine,
    userAgent: window.navigator.userAgent ?? '',
  };
}

export interface AdaptiveDeviceShellState extends AdaptiveShellDecision {
  readonly width: number;
  readonly height: number;
  readonly shellMode: DeviceMode;
}

const MOBILE_FORCED_VIEWPORT =
  'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover';

/**
 * Isolamento total de layout entre PWA instalado e navegador comum:
 * - Nunca lê nem persiste escolha de layout em localStorage.
 * - PWA instalado (standalone) em celular físico -> sempre força MobileShell + meta viewport móvel.
 * - Navegador comum -> respeita window.innerWidth >= 1024 ? 'desktop' : 'mobile'.
 * - Computadores reais -> sempre DesktopShell (navegador ou PWA Windows/macOS/Linux).
 */
export function useAdaptiveDeviceShell(): AdaptiveDeviceShellState {
  const [state, setState] = useState<AdaptiveDeviceShellState>(() => {
    const signals = readLiveShellSignals();
    const decision = resolveAdaptiveDeviceShell(signals);
    return {
      ...decision,
      width: signals.innerWidth,
      height: typeof window === 'undefined' ? 900 : window.innerHeight,
      shellMode: decision.shell,
    };
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const update = () => {
      const signals = readLiveShellSignals();
      const decision = resolveAdaptiveDeviceShell(signals);
      setState({
        ...decision,
        width: signals.innerWidth,
        height: window.innerHeight,
        shellMode: decision.shell,
      });
    };

    const standaloneMql = window.matchMedia('(display-mode: standalone)');
    const pointerCoarseMql = window.matchMedia('(pointer: coarse)');
    const pointerFineMql = window.matchMedia('(pointer: fine)');

    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    if (typeof standaloneMql.addEventListener === 'function') {
      standaloneMql.addEventListener('change', update);
      pointerCoarseMql.addEventListener('change', update);
      pointerFineMql.addEventListener('change', update);
    }

    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      if (typeof standaloneMql.removeEventListener === 'function') {
        standaloneMql.removeEventListener('change', update);
        pointerCoarseMql.removeEventListener('change', update);
        pointerFineMql.removeEventListener('change', update);
      }
    };
  }, []);

  // No PWA standalone em smartphone físico, garante viewport móvel nativo
  useEffect(() => {
    if (typeof document === 'undefined' || !state.forceMobileViewportMeta) {
      return;
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (meta && meta.content !== MOBILE_FORCED_VIEWPORT) {
      meta.content = MOBILE_FORCED_VIEWPORT;
    }
  }, [state.forceMobileViewportMeta]);

  return state;
}
