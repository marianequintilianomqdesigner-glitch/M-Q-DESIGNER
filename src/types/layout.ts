/**
 * Tipos centrais de layout responsivo e slots estruturais do M&Q DESIGNER.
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

export type StructureSlotId = 'canvas' | 'tokens' | 'supabase';

export interface StructureSlot {
  readonly id: StructureSlotId;
  readonly label: string;
  readonly path: string;
  readonly summary: string;
}
