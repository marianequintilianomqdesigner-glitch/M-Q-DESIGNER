/**
 * Regras puras de exibição, progresso de carregamento e geometria responsiva
 * da tela de abertura animada (Entry Screen) — Mariane Quintiliano (M&Q).
 */

export interface EntrySplashDecisionInput {
  readonly pathname: string;
  readonly search: string;
  readonly hash?: string;
}

/**
 * Decide se a animação de abertura com a logo e carregamento deve ser exibida.
 * - Exibe em toda abertura/atualização da rota principal ('/' ou '/index.html')
 *   tanto no Mobile quanto no Desktop.
 * - Ignorada em rotas administrativas ocultas ou telas dedicadas de e-mail (`/auth/*`).
 * - Ignorada quando '?autostart=1', '?skipIntro=1', '?previewRole=', '?previewAction='
 *   ou parâmetros de callback do Supabase Auth estiverem presentes.
 */
export function shouldShowEntrySplash(input: EntrySplashDecisionInput): boolean {
  const cleanedPath = input.pathname.replace(/\/+$/, '') || '/';
  const isRootPath = cleanedPath === '/' || cleanedPath === '/index.html';
  if (!isRootPath) {
    return false;
  }

  const params = new URLSearchParams(input.search);
  if (params.get('replayIntro') === '1') {
    return true;
  }
  if (
    params.get('autostart') === '1' ||
    params.get('skipIntro') === '1' ||
    params.has('previewRole') ||
    params.has('previewAction') ||
    params.has('token_hash') ||
    params.has('code')
  ) {
    return false;
  }

  const hash = (input.hash ?? '').toLowerCase();
  if (
    hash.includes('access_token=') ||
    hash.includes('type=recovery') ||
    hash.includes('error_code=')
  ) {
    return false;
  }

  return true;
}

/**
 * Duração total da entrada (em ms): rápida, fluida e reduzida automaticamente
 * quando o sistema prefere movimento reduzido.
 */
export function resolveEntrySplashDurationMs(reducedMotion: boolean): number {
  return reducedMotion ? 380 : 920;
}

/**
 * Calcula o percentual real (0 a 100) do sistema de carregamento com curva
 * suave. Enquanto o app ainda estiver inicializando (appReady = false), segura
 * em 92% durante a janela inicial e progride suavemente até 99% se exceder,
 * concluindo para 100% assim que o sistema estiver pronto.
 */
export function computeSplashProgress(
  elapsedMs: number,
  durationMs: number,
  appReady: boolean,
): number {
  if (durationMs <= 0) {
    return appReady ? 100 : 92;
  }
  const linear = Math.max(0, Math.min(1, elapsedMs / durationMs));
  // Curva cubic ease-out para sensação de carregamento rápido e refinado
  const eased = 1 - Math.pow(1 - linear, 2.4);
  const rawPercent = Math.round(eased * 100);
  if (!appReady) {
    if (elapsedMs > durationMs) {
      const extraSteps = Math.floor((elapsedMs - durationMs) / 220);
      return Math.min(99, 92 + extraSteps);
    }
    return Math.min(92, rawPercent);
  }
  return Math.min(100, rawPercent);
}

export interface EntryResponsiveGeometry {
  readonly mode: 'mobile' | 'tablet' | 'desktop';
  readonly emblemPx: number;
  readonly ringRadiusPx: number;
  readonly loaderWidthPx: number;
  readonly showSideSilkRibbons: boolean;
}

/**
 * Proporções responsivas da logo animada e da barra de carregamento
 * para mobile (390x844), tablet e desktop (1440x900).
 */
export function computeEntryLayoutGeometry(
  viewportWidth: number,
): EntryResponsiveGeometry {
  if (viewportWidth < 768) {
    return {
      mode: 'mobile',
      emblemPx: 164,
      ringRadiusPx: 104,
      loaderWidthPx: 196,
      showSideSilkRibbons: false,
    };
  }
  if (viewportWidth < 1024) {
    return {
      mode: 'tablet',
      emblemPx: 204,
      ringRadiusPx: 130,
      loaderWidthPx: 240,
      showSideSilkRibbons: true,
    };
  }
  return {
    mode: 'desktop',
    emblemPx: 232,
    ringRadiusPx: 148,
    loaderWidthPx: 264,
    showSideSilkRibbons: true,
  };
}
