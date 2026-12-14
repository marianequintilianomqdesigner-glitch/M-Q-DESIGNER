import type { DeviceMode } from '../types/layout';

export interface AdaptiveShellSignals {
  readonly innerWidth: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly isStandalone: boolean;
  readonly pointerCoarse: boolean;
  readonly pointerFine: boolean;
  readonly userAgent: string;
}

export interface AdaptiveShellDecision {
  readonly shell: DeviceMode;
  readonly isStandalone: boolean;
  readonly isPhysicalPhone: boolean;
  readonly forceMobileViewportMeta: boolean;
}

const MOBILE_PHONE_UA_PATTERN =
  /android.*mobile|iphone|ipod|windows phone|blackberry|opera mini|iemobile/i;

/**
 * Determina se o hardware físico é um smartphone (independente da opção
 * "Para computador" do Chrome Android, que infla innerWidth mas preserva
 * pointer: coarse e/ou tela física reduzida).
 */
export function detectPhysicalPhone(signals: AdaptiveShellSignals): boolean {
  const minPhysicalDimension = Math.min(
    Math.max(0, signals.screenWidth),
    Math.max(0, signals.screenHeight),
  );
  const smallPhysicalScreen = minPhysicalDimension > 0 && minPhysicalDimension <= 600;
  const mobileUa = MOBILE_PHONE_UA_PATTERN.test(signals.userAgent);

  if (signals.pointerCoarse && smallPhysicalScreen) {
    return true;
  }
  if (mobileUa && smallPhysicalScreen) {
    return true;
  }
  return false;
}

/**
 * Resolve o shell ativo (MobileShell vs DesktopShell) com isolamento total de contexto:
 * - Nunca lê nem grava escolha de layout em localStorage.
 * - PWA instalado (standalone) em smartphone físico -> SEMPRE força MobileShell + meta viewport móvel.
 * - Navegador comum (não standalone) -> respeita window.innerWidth >= 1024 ? 'desktop' : 'mobile',
 *   permitindo usar "Para computador" no Chrome Android sem afetar o aplicativo instalado.
 * - Computadores reais (pointer: fine + tela física >= 1024px) -> sempre DesktopShell
 *   (tanto no navegador quanto no PWA instalado do Windows/macOS/Linux).
 */
export function resolveAdaptiveDeviceShell(
  signals: AdaptiveShellSignals,
): AdaptiveShellDecision {
  const isPhysicalPhone = detectPhysicalPhone(signals);
  const isRealDesktopHardware =
    signals.pointerFine &&
    !isPhysicalPhone &&
    Math.max(signals.screenWidth, signals.screenHeight) >= 1024;

  // Regra 3: PWA instalado em smartphone físico sempre força MobileShell
  if (signals.isStandalone && isPhysicalPhone) {
    return {
      shell: 'mobile',
      isStandalone: true,
      isPhysicalPhone: true,
      forceMobileViewportMeta: true,
    };
  }

  // Regra 5: Computadores reais (Windows/macOS/Linux) em PWA ou navegador >= 1024px
  if (isRealDesktopHardware && (signals.isStandalone || signals.innerWidth >= 1024)) {
    return {
      shell: 'desktop',
      isStandalone: signals.isStandalone,
      isPhysicalPhone: false,
      forceMobileViewportMeta: false,
    };
  }

  // Regra 4: Navegador comum respeita a largura real da viewport (incluindo "Para computador" no Android)
  const shell: DeviceMode = signals.innerWidth >= 1024 ? 'desktop' : 'mobile';

  return {
    shell,
    isStandalone: signals.isStandalone,
    isPhysicalPhone,
    forceMobileViewportMeta: false,
  };
}
