export interface BootResourceErrorSignal {
  readonly tagName: string;
  readonly src: string | null | undefined;
  readonly pageHref: string;
}

export type BootRecoveryAction = 'ignore' | 'auto_reload' | 'show_manual';

/**
 * Determina se um erro de recurso durante o boot inicial corresponde a um
 * script crítico da própria aplicação (`/assets/*` ou `/src/*` na mesma origem).
 * Links externos (Google Fonts), preloads de imagem, manifest e ícones nunca
 * devem abortar o carregamento ou travar o usuário na tela de recuperação.
 */
export function isCriticalAppScriptError(
  signal: BootResourceErrorSignal,
): boolean {
  if (signal.tagName.toUpperCase() !== 'SCRIPT') {
    return false;
  }
  if (!signal.src || !signal.src.trim()) {
    return false;
  }
  try {
    const pageUrl = new URL(signal.pageHref);
    const assetUrl = new URL(signal.src, pageUrl);
    if (assetUrl.origin !== pageUrl.origin) {
      return false;
    }
    return (
      assetUrl.pathname.startsWith('/assets/') ||
      assetUrl.pathname.startsWith('/src/')
    );
  } catch {
    return false;
  }
}

/**
 * Decide a ação de recuperação durante o boot antes de `window.__MQ_APP_MOUNTED__`:
 * - Timeout de boot lento nunca recarrega à força (apenas oferece botão manual).
 * - Erro de script crítico recarrega automaticamente no máximo 1 vez (se sessionStorage disponível).
 */
export function decideBootRecoveryAction(params: {
  readonly appMounted: boolean;
  readonly trigger: 'script_error' | 'timeout';
  readonly alreadyTriedAutoReload: boolean;
  readonly sessionStorageAvailable: boolean;
}): BootRecoveryAction {
  if (params.appMounted) {
    return 'ignore';
  }
  if (params.trigger === 'timeout') {
    return 'show_manual';
  }
  if (!params.sessionStorageAvailable || params.alreadyTriedAutoReload) {
    return 'show_manual';
  }
  return 'auto_reload';
}
