/**
 * Design System Oficial — Mariane Quintiliano | Nail Designer (Etapa 0).
 * Alinhado aos frames Figma Mobile (390x844) e Desktop (1440x900) em 100dvh sem scroll global.
 */

export const BREAKPOINTS = {
  mobile: 0,
  tablet: 768,
  desktop: 1024,
  wide: 1440,
} as const;

export interface OfficialColorToken {
  readonly name: string;
  readonly hex: string;
  readonly swatchClass: string;
  readonly role: string;
}

export const OFFICIAL_PALETTE: readonly OfficialColorToken[] = [
  {
    name: 'Preto Sofisticado',
    hex: '#1C1C1C',
    swatchClass: 'bg-mq-black',
    role: 'Background principal, modais e bases de contraste profundo',
  },
  {
    name: 'Chumbo Estrutural',
    hex: '#2A2A2A',
    swatchClass: 'bg-mq-charcoal',
    role: 'Superfícies secundárias, cartões, formulários e barras',
  },
  {
    name: 'Dourado Nobre',
    hex: '#D4AF55',
    swatchClass: 'bg-mq-gold',
    role: 'Ações primárias, contornos ativos, seleções e realces',
  },
  {
    name: 'Branco Suave',
    hex: '#F7F7F5',
    swatchClass: 'bg-mq-white',
    role: 'Tipografia de alta legibilidade e ícones primários',
  },
  {
    name: 'Dourado Metálico',
    hex: '135deg · #F2D27A → #9E7B2C',
    swatchClass: 'bg-mq-gold-metallic',
    role: 'Monograma MQ, destaques nobres e assinaturas da marca',
  },
] as const;

export const SHELL_DIMENSIONS = {
  mobile: {
    viewport: '390×844',
    topbarPx: 56,
    bottomBarPx: 64,
    contentCalc: 'calc(100dvh - 120px)',
    touchTargetMinPx: 44,
  },
  desktop: {
    viewport: '1440×900',
    sidebarPx: 240,
    topbarPx: 60,
    contentCalc: 'calc(100dvh - 60px)',
  },
} as const;
