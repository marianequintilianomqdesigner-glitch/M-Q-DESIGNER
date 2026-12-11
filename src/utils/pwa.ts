export type DevicePlatform = 'android' | 'ios' | 'windows' | 'other';

export type InstallTargetPlatform = 'android' | 'ios' | 'windows';

export const PLATFORM_LABELS: Record<DevicePlatform, string> = {
  android: 'Android',
  ios: 'iOS (iPhone/iPad)',
  windows: 'Windows',
  other: 'Desktop/Outro',
};

export const INSTALL_TARGET_LABELS: Record<InstallTargetPlatform, string> = {
  android: 'Android',
  ios: 'iOS',
  windows: 'Windows',
};

export const PWA_INSTALLED_AT_KEY = 'mq_pwa_installed_at';
export const PWA_INSTALLED_VERSION_KEY = 'mq_pwa_installed_version';
export const PWA_INSTALL_SOURCE_KEY = 'mq_pwa_install_source';

export type PwaInstallSource = 'native' | 'standalone' | 'manual' | 'related_apps';

export interface PwaInstallStateSignals {
  readonly isStandalone: boolean;
  readonly hasDeferredPrompt: boolean;
  readonly hasStoredInstall: boolean;
  readonly storedSource: PwaInstallSource | null;
  /**
   * null = navigator.getInstalledRelatedApps indisponível ou ainda não consultado;
   * 0 = navegador confirmou que não há app relacionado instalado;
   * >=1 = navegador confirmou que o PWA está instalado neste dispositivo.
   */
  readonly relatedAppsCount: number | null;
}

export interface EffectivePwaInstallState {
  readonly isInstalled: boolean;
  readonly shouldClearStored: boolean;
}

/**
 * Resolve de forma pura se o PWA está realmente instalado neste dispositivo ou se
 * um registro obsoleto no localStorage precisa ser limpo após o usuário desinstalar o app.
 */
export function resolveEffectivePwaInstallState(
  signals: PwaInstallStateSignals,
): EffectivePwaInstallState {
  // 1. Executando diretamente em modo instalado (standalone / WebAPK / Tela de Início)
  if (signals.isStandalone) {
    return { isInstalled: true, shouldClearStored: false };
  }

  // 2. Se o navegador disparou `beforeinstallprompt`, ele garante que o app NÃO está instalado
  //    (nunca instalado ou desinstalado). Limpa imediatamente qualquer flag obsoleta.
  if (signals.hasDeferredPrompt) {
    return {
      isInstalled: false,
      shouldClearStored: signals.hasStoredInstall,
    };
  }

  // 3. Se `getInstalledRelatedApps()` confirmou presença ativa do WebAPK/PWA
  if (signals.relatedAppsCount !== null && signals.relatedAppsCount > 0) {
    return { isInstalled: true, shouldClearStored: false };
  }

  // 4. Se `getInstalledRelatedApps()` retornou 0 fora do modo standalone e o registro
  //    não é uma confirmação manual (ex.: instalação anterior ou legado), o app foi desinstalado.
  if (
    signals.relatedAppsCount === 0 &&
    signals.hasStoredInstall &&
    signals.storedSource !== 'manual'
  ) {
    return { isInstalled: false, shouldClearStored: true };
  }

  // 5. Fallback para iOS Safari (sem getInstalledRelatedApps) ou confirmação manual explícita
  return {
    isInstalled: signals.hasStoredInstall,
    shouldClearStored: false,
  };
}

/**
 * Detecta o sistema operacional real do dispositivo a partir do userAgent e
 * características de toque (cobrindo iPadOS moderno que se reporta como Macintosh).
 */
export function detectDevicePlatform(
  userAgent: string,
  maxTouchPoints = 0,
): DevicePlatform {
  const ua = userAgent.toLowerCase();

  if (/android/.test(ua)) {
    return 'android';
  }
  if (/iphone|ipad|ipod/.test(ua) || (/macintosh/.test(ua) && maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/windows|win32|win64|wow64/.test(ua)) {
    return 'windows';
  }
  return 'other';
}

/**
 * Verifica se o botão de instalação clicado corresponde ao SO real do dispositivo.
 * Em caso de incompatibilidade, retorna a mensagem inteligente orientando o usuário.
 */
export function evaluateInstallTargetClick(
  currentPlatform: DevicePlatform,
  clickedTarget: InstallTargetPlatform,
):
  | { readonly compatible: true; readonly action: 'native_prompt' | 'ios_guide' }
  | { readonly compatible: false; readonly message: string } {
  if (currentPlatform !== clickedTarget) {
    const currentLabel = PLATFORM_LABELS[currentPlatform];
    const targetLabel = INSTALL_TARGET_LABELS[clickedTarget];
    return {
      compatible: false,
      message: `Você está acessando em um dispositivo ${currentLabel}. Para instalar a versão ${targetLabel}, abra este site em um dispositivo ${targetLabel}.`,
    };
  }

  return {
    compatible: true,
    action: clickedTarget === 'ios' ? 'ios_guide' : 'native_prompt',
  };
}

/**
 * Formata timestamp ISO de instalação do PWA no padrão dd/MM/yyyy às HH:mm.
 */
export function formatInstallDateTimeBR(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return 'Instalado neste dispositivo';
  const dt = new Date(isoTimestamp);
  if (Number.isNaN(dt.getTime())) {
    return 'Instalado neste dispositivo';
  }
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} às ${hh}:${min}`;
}

/**
 * Compara a versão publicada em /version.json com APP_VERSION para decidir
 * se uma atualização silenciosa automática deve ser acionada.
 */
export function shouldTriggerSilentUpdate(
  currentVersion: string,
  remoteVersion: string | null | undefined,
): boolean {
  const localClean = currentVersion.trim();
  const remoteClean = (remoteVersion ?? '').trim();
  if (!localClean || !remoteClean) return false;
  return localClean !== remoteClean;
}
