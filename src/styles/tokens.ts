/**
 * Tokens base de design preparados para sincronização 1:1 com Figma Variables.
 * Atualize estes valores (e as variáveis CSS correspondentes em src/index.css)
 * conforme o design system do M&Q DESIGNER evoluir no Figma.
 */

export const BREAKPOINTS = {
  mobile: 0,
  tablet: 768,
  desktop: 1024,
  wide: 1440,
} as const;

export interface ColorToken {
  readonly name: string;
  readonly cssVar: string;
  readonly value: string;
  readonly role: string;
  readonly swatchClass: string;
}

export interface GridPreset {
  readonly label: string;
  readonly range: string;
  readonly columns: number;
  readonly marginPx: number;
  readonly gutterPx: number;
}

export const COLOR_TOKENS: readonly ColorToken[] = [
  {
    name: 'Canvas Base',
    cssVar: '--mq-canvas',
    value: '#FAFAFA',
    role: 'Fundo principal das telas (60%)',
    swatchClass: 'bg-mq-canvas',
  },
  {
    name: 'Superfície',
    cssVar: '--mq-surface',
    value: '#FFFFFF',
    role: 'Containers, barra lateral e cabeçalho (30%)',
    swatchClass: 'bg-mq-surface',
  },
  {
    name: 'Superfície Sutil',
    cssVar: '--mq-surface-subtle',
    value: '#F4F4F5',
    role: 'Estados ativos e áreas de apoio',
    swatchClass: 'bg-mq-surface-subtle',
  },
  {
    name: 'Borda Hairline',
    cssVar: '--mq-border',
    value: '#E4E4E7',
    role: 'Divisórias e contornos estruturais de 1px',
    swatchClass: 'bg-mq-border',
  },
  {
    name: 'Texto Principal',
    cssVar: '--mq-ink',
    value: '#111827',
    role: 'Títulos e leitura primária',
    swatchClass: 'bg-mq-ink',
  },
  {
    name: 'Texto Secundário',
    cssVar: '--mq-ink-muted',
    value: '#52525B',
    role: 'Descrições e metadados de apoio',
    swatchClass: 'bg-mq-ink-muted',
  },
  {
    name: 'Destaque Primário',
    cssVar: '--mq-accent',
    value: '#18181B',
    role: 'Ação principal e seleção ativa (10%)',
    swatchClass: 'bg-mq-accent',
  },
  {
    name: 'Foco Acessível',
    cssVar: '--mq-focus',
    value: '#2563EB',
    role: 'Anel de foco via teclado (focus-visible)',
    swatchClass: 'bg-mq-focus',
  },
] as const;

export const TYPOGRAPHY_TOKENS = [
  {
    token: 'Display',
    font: 'Plus Jakarta Sans',
    scale: '28px – 36px / 600',
    usage: 'Títulos principais das futuras telas',
  },
  {
    token: 'Título de Seção',
    font: 'Plus Jakarta Sans',
    scale: '18px – 20px / 600',
    usage: 'Cabeçalhos de módulos e painéis',
  },
  {
    token: 'Corpo',
    font: 'DM Sans',
    scale: '15px – 16px / 400',
    usage: 'Textos, formulários e conteúdo geral',
  },
  {
    token: 'Técnico / Código',
    font: 'JetBrains Mono',
    scale: '12px – 13px / 400',
    usage: 'Caminhos de arquivo, variáveis e números tabulares',
  },
] as const;

export const GRID_PRESETS: readonly GridPreset[] = [
  {
    label: 'Mobile',
    range: '< 768px',
    columns: 4,
    marginPx: 16,
    gutterPx: 12,
  },
  {
    label: 'Tablet',
    range: '768px – 1023px',
    columns: 8,
    marginPx: 24,
    gutterPx: 16,
  },
  {
    label: 'Desktop',
    range: '>= 1024px',
    columns: 12,
    marginPx: 32,
    gutterPx: 24,
  },
] as const;

export const SPACING_TOKENS = [
  { name: 'space-1', rem: '0.25rem', px: 4, barWidthClass: 'w-2' },
  { name: 'space-2', rem: '0.5rem', px: 8, barWidthClass: 'w-4' },
  { name: 'space-4', rem: '1rem', px: 16, barWidthClass: 'w-8' },
  { name: 'space-6', rem: '1.5rem', px: 24, barWidthClass: 'w-12' },
  { name: 'space-8', rem: '2rem', px: 32, barWidthClass: 'w-16' },
  { name: 'space-12', rem: '3rem', px: 48, barWidthClass: 'w-24' },
] as const;
