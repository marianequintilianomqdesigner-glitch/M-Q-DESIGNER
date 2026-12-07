/**
 * Regras puras de exibição, tempos e geometria responsiva da tela de abertura
 * animada (Entry Screen) da plataforma Mariane Quintiliano — M&Q DESIGNER.
 */

export const ENTRY_SPLASH_STORAGE_KEY = 'mq_entry_splash_seen_v1';

export type EntrySpecialtyId = 'manicure' | 'pedicure' | 'cabelo';

export interface EntrySpecialtyItem {
  readonly id: EntrySpecialtyId;
  readonly label: string;
  readonly highlightDelaySec: number;
}

export const ENTRY_SPECIALTIES: readonly EntrySpecialtyItem[] = [
  { id: 'manicure', label: 'Manicure', highlightDelaySec: 0.62 },
  { id: 'pedicure', label: 'Pedicure', highlightDelaySec: 0.82 },
  { id: 'cabelo', label: 'Cabelo & Tranças', highlightDelaySec: 1.02 },
] as const;

export interface EntrySplashDecisionInput {
  readonly pathname: string;
  readonly search: string;
  readonly hasSeenInSession: boolean;
}

/**
 * Decide se a animação de abertura deve ser exibida.
 * - Ignorada em rotas administrativas ocultas (pathname != '/' e != '/index.html')
 * - Ignorada quando '?autostart=1', '?skipIntro=1' ou '?previewRole=' estiver ativo
 * - Forçada quando '?replayIntro=1' estiver presente
 * - Exibida uma única vez por sessão no acesso inicial à raiz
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
    params.has('previewRole')
  ) {
    return false;
  }

  return !input.hasSeenInSession;
}

/**
 * Duração total da entrada (em ms): rápida e fluida para não atrasar o uso,
 * e encurtada automaticamente quando o dispositivo prefere movimento reduzido.
 */
export function resolveEntrySplashDurationMs(reducedMotion: boolean): number {
  return reducedMotion ? 750 : 2650;
}

export interface EntryResponsiveGeometry {
  readonly mode: 'mobile' | 'tablet' | 'desktop';
  readonly emblemPx: number;
  readonly ringRadiusPx: number;
  readonly showSideSilkRibbons: boolean;
}

/**
 * Calcula proporções harmônicas do medalhão da logo e dos traços dourados
 * para mobile (390x844), tablet e desktop (1440x900).
 */
export function computeEntryLayoutGeometry(
  viewportWidth: number,
): EntryResponsiveGeometry {
  if (viewportWidth < 768) {
    return {
      mode: 'mobile',
      emblemPx: 148,
      ringRadiusPx: 92,
      showSideSilkRibbons: false,
    };
  }
  if (viewportWidth < 1024) {
    return {
      mode: 'tablet',
      emblemPx: 176,
      ringRadiusPx: 112,
      showSideSilkRibbons: true,
    };
  }
  return {
    mode: 'desktop',
    emblemPx: 196,
    ringRadiusPx: 126,
    showSideSilkRibbons: true,
  };
}
