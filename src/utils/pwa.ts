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
