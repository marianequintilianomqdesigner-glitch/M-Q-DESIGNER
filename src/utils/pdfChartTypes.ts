export type PdfChartTone =
  | 'gold'
  | 'emerald'
  | 'amber'
  | 'red'
  | 'charcoal'
  | 'slate'
  | 'cream';

export interface PdfGroupedBarLinePoint {
  readonly label: string;
  readonly valueA: number;
  readonly valueB?: number;
  readonly lineValue?: number;
}

export interface PdfGroupedBarLineChartSpec {
  readonly chartType: 'groupedBarLine';
  readonly title: string;
  readonly subtitle?: string;
  readonly seriesALabel: string;
  readonly seriesATone?: PdfChartTone;
  readonly seriesBLabel?: string;
  readonly seriesBTone?: PdfChartTone;
  readonly lineLabel?: string;
  readonly lineTone?: PdfChartTone;
  readonly valueFormat?: 'currency' | 'integer' | 'decimal';
  readonly emptyMessage?: string;
  readonly points: readonly PdfGroupedBarLinePoint[];
}

export interface PdfDonutSlice {
  readonly label: string;
  readonly value: number;
  readonly formattedValue: string;
  readonly sharePct: number;
  readonly tone?: PdfChartTone;
}

export interface PdfDonutChartSpec {
  readonly chartType: 'donut';
  readonly title: string;
  readonly subtitle?: string;
  readonly centerLabel: string;
  readonly centerValue: string;
  readonly emptyMessage?: string;
  readonly slices: readonly PdfDonutSlice[];
}

export interface PdfHorizontalBarItem {
  readonly label: string;
  readonly value: number;
  readonly formattedValue: string;
  readonly helper?: string;
  readonly sharePct?: number;
  readonly tone?: PdfChartTone;
}

export interface PdfHorizontalBarChartSpec {
  readonly chartType: 'horizontalBar';
  readonly title: string;
  readonly subtitle?: string;
  readonly emptyMessage?: string;
  readonly maxItems?: number;
  readonly items: readonly PdfHorizontalBarItem[];
}

export interface PdfProgressCompareItem {
  readonly label: string;
  readonly realized: number;
  readonly projected?: number;
  readonly target: number;
  readonly realizedLabel: string;
  readonly projectedLabel?: string;
  readonly targetLabel: string;
  readonly pct: number;
  readonly tone?: PdfChartTone;
}

export interface PdfProgressCompareChartSpec {
  readonly chartType: 'progressCompare';
  readonly title: string;
  readonly subtitle?: string;
  readonly emptyMessage?: string;
  readonly items: readonly PdfProgressCompareItem[];
}

export type PdfChartSpec =
  | PdfGroupedBarLineChartSpec
  | PdfDonutChartSpec
  | PdfHorizontalBarChartSpec
  | PdfProgressCompareChartSpec;

export interface PdfChartSection {
  readonly kind: 'chart';
  readonly chart: PdfChartSpec;
  readonly heightMm?: number;
}

export interface PdfChartRowSection {
  readonly kind: 'chartRow';
  readonly charts: readonly [PdfChartSpec, PdfChartSpec];
  readonly heightMm?: number;
}
