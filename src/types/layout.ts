/**
 * Tipos de layout responsivo e navegação estrutural da Etapa 0 — Mariane Quintiliano.
 */

export type Breakpoint = 'mobile' | 'tablet' | 'desktop' | 'wide';

export type DeviceMode = 'mobile' | 'desktop';

export interface ViewportMetrics {
  width: number;
  breakpoint: Breakpoint;
  deviceMode: DeviceMode;
  columns: number;
  gutterPx: number;
  marginPx: number;
  maxContainerWidthPx: number | null;
}

export type AppNavId = 'inicio' | 'servicos' | 'agendar' | 'perfil';

export interface NavSlot {
  readonly id: AppNavId;
  readonly label: string;
  readonly path: string;
  readonly stageLabel: string;
  readonly summary: string;
}
