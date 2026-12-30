export type HelpDeviceTab = 'iphone' | 'android' | 'desktop';

export interface DevicePwaDetectionSignals {
  readonly userAgent?: string;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
  readonly matchMediaStandalone?: boolean;
  readonly navigatorStandalone?: boolean;
  readonly search?: string;
  readonly hasBeforeInstallPrompt?: boolean;
}

export interface DevicePwaEnvironment {
  readonly isIOS: boolean;
  readonly isIPhone: boolean;
  readonly isIPad: boolean;
  readonly isIOSChromeOrInApp: boolean;
  readonly isInAppBrowser: boolean;
  readonly isAndroidInAppBrowser: boolean;
  readonly inAppBrowserName: string | null;
  readonly isIOSSafari: boolean;
  readonly isStandalone: boolean;
  readonly isIOSBrowser: boolean;
  readonly isIOSStandalone: boolean;
  readonly isAndroid: boolean;
  readonly isDesktop: boolean;
  readonly hasBeforeInstallPrompt: boolean;
  readonly recommendedHelpTab: HelpDeviceTab;
  readonly isPreviewOverride: boolean;
}

function detectSocialInAppBrowserName(uaLower: string): string | null {
  if (/instagram/.test(uaLower)) return 'Instagram';
  if (/fban|fbav|fb_iab|messenger/.test(uaLower)) return 'Facebook';
  if (/whatsapp/.test(uaLower)) return 'WhatsApp';
  if (/tiktok|musical_ly|bytedance/.test(uaLower)) return 'TikTok';
  if (/line\//.test(uaLower)) return 'Line';
  if (/gsa\//.test(uaLower)) return 'App do Google';
  return null;
}

function detectInAppOrAltIosBrowserName(uaLower: string): string | null {
  const social = detectSocialInAppBrowserName(uaLower);
  if (social) return social;
  if (/crios/.test(uaLower)) return 'Chrome no iPhone';
  if (/fxios/.test(uaLower)) return 'Firefox no iPhone';
  if (/edgios/.test(uaLower)) return 'Edge no iPhone';
  if (/opios|opt\//.test(uaLower)) return 'Opera no iPhone';
  return null;
}

function detectAndroidInAppBrowserName(uaLower: string): string | null {
  const social = detectSocialInAppBrowserName(uaLower);
  if (social) return social;
  if (/;\s*wv\)/.test(uaLower)) return 'Navegador Interno';
  return null;
}

/**
 * Detecção pura, determinística e testável de dispositivo e contexto PWA.
 * Reconhece automaticamente iPhone, iPad (inclusive iPadOS com MacIntel + touch),
 * navegadores internos no iOS e no Android (Instagram, WhatsApp, Facebook, TikTok, WebView),
 * modo standalone instalado, Android e Computador (Desktop).
 *
 * Suporta `?previewIos=1` (e opcional `&previewIosInApp=1` / `&previewStandalone=1`)
 * para pré-visualização controlada.
 */
export function detectDevicePwaEnvironment(
  signals: DevicePwaDetectionSignals = {},
): DevicePwaEnvironment {
  const search = (signals.search ?? '').toLowerCase();
  const previewIos =
    search.includes('previewios=1') || search.includes('previewios=true');
  const previewIosInApp =
    search.includes('previewiosinapp=1') ||
    search.includes('previewiosinapp=true');
  const previewStandalone =
    search.includes('previewstandalone=1') ||
    search.includes('previewstandalone=true');

  const ua = (signals.userAgent ?? '').toLowerCase();
  const platform = (signals.platform ?? '').toLowerCase();
  const maxTouchPoints = Number(signals.maxTouchPoints ?? 0);

  const isIPhoneRaw = /iphone|ipod/.test(ua);
  const isIPadRaw =
    /ipad/.test(ua) ||
    ((/macintosh/.test(ua) || platform === 'macintel') && maxTouchPoints > 1);

  const isIOS = previewIos || isIPhoneRaw || isIPadRaw;
  const isIPhone = previewIos ? true : isIPhoneRaw;
  const isIPad = !previewIos && isIPadRaw;

  const isAndroid = !isIOS && /android/.test(ua);
  const isDesktop = !isIOS && !isAndroid;

  const isStandalone = previewIos
    ? previewStandalone
    : Boolean(signals.matchMediaStandalone || signals.navigatorStandalone);

  const detectedIosAltOrInApp = isIOS
    ? previewIosInApp
      ? 'Instagram'
      : detectInAppOrAltIosBrowserName(ua)
    : null;
  const detectedAndroidInApp =
    isAndroid && !isStandalone ? detectAndroidInAppBrowserName(ua) : null;
  const detectedSocialInApp =
    !isStandalone && !isIOS && !isAndroid
      ? detectSocialInAppBrowserName(ua)
      : null;

  const detectedInAppName =
    detectedIosAltOrInApp ?? detectedAndroidInApp ?? detectedSocialInApp;

  const isIOSChromeOrInApp =
    isIOS && !isStandalone && detectedIosAltOrInApp !== null;
  const isAndroidInAppBrowser =
    isAndroid && !isStandalone && detectedAndroidInApp !== null;
  const isInAppBrowser =
    !isStandalone &&
    (isAndroidInAppBrowser ||
      Boolean(detectedSocialInApp) ||
      (isIOS &&
        (previewIosInApp || detectSocialInAppBrowserName(ua) !== null)));
  const isIOSSafari = isIOS && !isStandalone && !isIOSChromeOrInApp;
  const isIOSBrowser = isIOS && !isStandalone;
  const isIOSStandalone = isIOS && isStandalone;

  const recommendedHelpTab: HelpDeviceTab = isIOS
    ? 'iphone'
    : isAndroid
      ? 'android'
      : 'desktop';

  return {
    isIOS,
    isIPhone,
    isIPad,
    isIOSChromeOrInApp,
    isInAppBrowser,
    isAndroidInAppBrowser,
    inAppBrowserName: detectedInAppName,
    isIOSSafari,
    isStandalone,
    isIOSBrowser,
    isIOSStandalone,
    isAndroid,
    isDesktop,
    hasBeforeInstallPrompt: Boolean(signals.hasBeforeInstallPrompt),
    recommendedHelpTab,
    isPreviewOverride: previewIos,
  };
}

export function readBrowserDevicePwaEnvironment(
  hasBeforeInstallPrompt = false,
): DevicePwaEnvironment {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return detectDevicePwaEnvironment({ hasBeforeInstallPrompt });
  }

  const matchMediaStandalone =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches
      : false;

  const nav = navigator as Navigator & { standalone?: boolean };

  return detectDevicePwaEnvironment({
    userAgent: navigator.userAgent ?? '',
    platform: navigator.platform ?? '',
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    matchMediaStandalone,
    navigatorStandalone: Boolean(nav.standalone),
    search: window.location.search ?? '',
    hasBeforeInstallPrompt,
  });
}
