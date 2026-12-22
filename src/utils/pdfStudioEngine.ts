import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  PdfChartSpec,
  PdfChartTone,
  PdfDonutChartSpec,
  PdfGroupedBarLineChartSpec,
  PdfHorizontalBarChartSpec,
  PdfProgressCompareChartSpec,
} from './pdfChartTypes';
import type {
  PdfKpiItem,
  PdfSectionSpec,
  PdfTone,
  StudioPdfDocumentSpec,
} from './pdfDocumentSpecs';
import {
  drawOfficialPdfBrandLogo,
  getCachedOfficialPdfLogoDataUrl,
  loadOfficialPdfLogoDataUrl,
  preloadOfficialPdfLogo,
} from './pdfBrandLogo';

if (typeof window !== 'undefined') {
  preloadOfficialPdfLogo();
}

// Paleta oficial Mariane Quintiliano — Nail Designer
const COLOR_OBSIDIAN: [number, number, number] = [28, 28, 28]; // #1C1C1C
const COLOR_CHARCOAL: [number, number, number] = [42, 42, 42]; // #2A2A2A
const COLOR_GOLD: [number, number, number] = [212, 175, 85]; // #D4AF55
const COLOR_GOLD_DARK: [number, number, number] = [173, 134, 44];
const COLOR_GOLD_SOFT: [number, number, number] = [251, 247, 236];
const COLOR_GOLD_LIGHT: [number, number, number] = [233, 214, 162];
const COLOR_IVORY: [number, number, number] = [247, 247, 245]; // #F7F7F5
const COLOR_WHITE: [number, number, number] = [255, 255, 255];
const COLOR_MUTED: [number, number, number] = [108, 104, 98];
const COLOR_BORDER: [number, number, number] = [224, 219, 209];
const COLOR_TRACK: [number, number, number] = [235, 231, 223];
const COLOR_SLATE: [number, number, number] = [120, 113, 108];
const COLOR_EMERALD: [number, number, number] = [16, 125, 82];
const COLOR_AMBER: [number, number, number] = [180, 110, 18];
const COLOR_RED: [number, number, number] = [185, 48, 48];

const DONUT_PALETTE: readonly [number, number, number][] = [
  COLOR_GOLD,
  COLOR_OBSIDIAN,
  COLOR_EMERALD,
  COLOR_AMBER,
  COLOR_SLATE,
  COLOR_RED,
  COLOR_GOLD_DARK,
];

function chartToneColor(
  tone?: PdfChartTone,
  fallbackIndex = 0,
): [number, number, number] {
  switch (tone) {
    case 'gold':
      return COLOR_GOLD;
    case 'emerald':
      return COLOR_EMERALD;
    case 'amber':
      return COLOR_AMBER;
    case 'red':
      return COLOR_RED;
    case 'charcoal':
      return COLOR_CHARCOAL;
    case 'slate':
      return COLOR_SLATE;
    case 'cream':
      return COLOR_GOLD_LIGHT;
    default:
      return DONUT_PALETTE[fallbackIndex % DONUT_PALETTE.length] ?? COLOR_GOLD;
  }
}

function formatAxisNumber(
  value: number,
  format: 'currency' | 'integer' | 'decimal' = 'currency',
): string {
  const safe = Number.isFinite(value) ? value : 0;
  if (format === 'integer') {
    return safe >= 1000 ? `${(safe / 1000).toFixed(1)}k` : String(Math.round(safe));
  }
  if (format === 'decimal') {
    return safe.toFixed(1).replace('.', ',');
  }
  if (safe >= 1_000_000) return `R$${(safe / 1_000_000).toFixed(1)}M`;
  if (safe >= 1000) return `R$${(safe / 1000).toFixed(1)}k`;
  return `R$${Math.round(safe)}`;
}

function sanitizePdfText(text: string): string {
  return (text ?? '')
    .replace(/★/g, 'estrelas')
    .replace(/☆/g, '')
    .replace(/•/g, '-')
    .replace(/—/g, '-')
    .replace(/–/g, '-')
    .replace(/×/g, 'x')
    .replace(/…/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

function truncateTextToWidth(
  doc: jsPDF,
  text: string,
  maxWidth: number,
): string {
  const clean = sanitizePdfText(text).trim();
  if (!clean) return '-';
  if (doc.getTextWidth(clean) <= maxWidth) return clean;
  let cut = clean;
  while (cut.length > 1 && doc.getTextWidth(`${cut}...`) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
}

function toneAccent(tone?: PdfTone): [number, number, number] {
  switch (tone) {
    case 'gold':
      return COLOR_GOLD;
    case 'emerald':
      return COLOR_EMERALD;
    case 'amber':
      return COLOR_AMBER;
    case 'red':
      return COLOR_RED;
    default:
      return COLOR_CHARCOAL;
  }
}

function triggerPdfBlobDownload(blob: Blob, filename: string): void {
  const safeName = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function drawStudioHeader(
  doc: jsPDF,
  spec: StudioPdfDocumentSpec,
  pageWidth: number,
  marginX: number,
  logoDataUrl?: string | null,
): number {
  const headerHeight = 32;

  // Faixa superior Preto Obsidian (#1C1C1C)
  doc.setFillColor(...COLOR_OBSIDIAN);
  doc.rect(0, 0, pageWidth, headerHeight, 'F');

  // Filete dourado inferior
  doc.setFillColor(...COLOR_GOLD);
  doc.rect(0, headerHeight, pageWidth, 1.3, 'F');

  // Logo Oficial Atual da plataforma (circular com moldura dourada)
  const badgeCx = marginX + 7.5;
  const badgeCy = 15.8;
  drawOfficialPdfBrandLogo(doc, {
    cx: badgeCx,
    cy: badgeCy,
    radius: 7.4,
    logoDataUrl,
  });

  // Marca + categoria + título
  const textX = marginX + 18.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_GOLD);
  doc.text(
    `MARIANE QUINTILIANO — NAIL DESIGNER  ·  ${spec.categoryBadge}`,
    textX,
    9.5,
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...COLOR_IVORY);
  const maxTitleWidth = pageWidth - textX - marginX - 52;
  const titleLines = doc.splitTextToSize(spec.title, maxTitleWidth);
  doc.text(titleLines[0] ?? spec.title, textX, 17.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(200, 196, 188);
  const subLines = doc.splitTextToSize(spec.subtitle, maxTitleWidth);
  doc.text(subLines[0] ?? spec.subtitle, textX, 24.5);

  // Bloco direito: Protocolo + Data/Hora sincronizada (Manaus)
  const rightX = pageWidth - marginX;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_GOLD);
  doc.text(`PROTOCOLO ${spec.protocol}`, rightX, 11.5, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(215, 212, 204);
  doc.text(`Emitido em ${spec.issuedAtLabel}`, rightX, 17.2, { align: 'right' });
  doc.text('Fuso oficial: Manaus (AMT)', rightX, 22.4, { align: 'right' });

  return headerHeight + 8;
}

function ensureSpace(
  doc: jsPDF,
  currentY: number,
  neededHeight: number,
  pageHeight: number,
): number {
  if (currentY + neededHeight > pageHeight - 18) {
    doc.addPage();
    return 18;
  }
  return currentY;
}

function drawKpiStrip(
  doc: jsPDF,
  kpis: readonly PdfKpiItem[],
  startY: number,
  pageWidth: number,
  marginX: number,
): number {
  if (kpis.length === 0) return startY;

  const usableWidth = pageWidth - marginX * 2;
  const gap = 3.5;
  const count = Math.min(4, kpis.length);
  const cardWidth = (usableWidth - gap * (count - 1)) / count;
  const cardHeight = 19.5;

  kpis.slice(0, 4).forEach((kpi, idx) => {
    const x = marginX + idx * (cardWidth + gap);
    const accent = toneAccent(kpi.tone);

    doc.setFillColor(...COLOR_IVORY);
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, startY, cardWidth, cardHeight, 1.8, 1.8, 'FD');

    // Filete lateral colorido
    doc.setFillColor(...accent);
    doc.rect(x, startY + 1.5, 1.4, cardHeight - 3, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(kpi.label.toUpperCase(), x + 4, startY + 5.6);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(...(kpi.tone === 'gold' ? COLOR_OBSIDIAN : accent));
    const valLines = doc.splitTextToSize(kpi.value, cardWidth - 6);
    doc.text(valLines[0] ?? kpi.value, x + 4, startY + 12.2);

    if (kpi.helper) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.setTextColor(...COLOR_MUTED);
      const helperLines = doc.splitTextToSize(kpi.helper, cardWidth - 6);
      doc.text(helperLines[0] ?? kpi.helper, x + 4, startY + 16.8);
    }
  });

  return startY + cardHeight + 6;
}

function drawSectionHeading(
  doc: jsPDF,
  title: string,
  subtitle: string | undefined,
  y: number,
  marginX: number,
  pageWidth: number,
): number {
  doc.setFillColor(...COLOR_GOLD);
  doc.rect(marginX, y - 3.2, 2.2, 4.4, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...COLOR_OBSIDIAN);
  doc.text(title, marginX + 4.5, y);

  let nextY = y + 3.2;
  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.6);
    doc.setTextColor(...COLOR_MUTED);
    const lines = doc.splitTextToSize(subtitle, pageWidth - marginX * 2 - 4);
    doc.text(lines, marginX + 4.5, nextY + 1);
    nextY += lines.length * 3.4 + 1.5;
  }
  return nextY;
}

function drawChartCardShell(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  subtitle?: string,
): number {
  // Cartão editorial com fundo marfim suave e filete dourado superior
  doc.setFillColor(...COLOR_IVORY);
  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.32);
  doc.roundedRect(x, y, w, h, 2.0, 2.0, 'FD');

  doc.setFillColor(...COLOR_GOLD);
  doc.rect(x + 0.5, y, w - 1.0, 1.0, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...COLOR_OBSIDIAN);
  doc.text(truncateTextToWidth(doc, title.toUpperCase(), w - 8), x + 4, y + 6.2);

  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.1);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(truncateTextToWidth(doc, subtitle, w - 8), x + 4, y + 10.3);
    return y + 13.5;
  }

  return y + 10.2;
}

function drawGroupedBarLineChart(
  doc: jsPDF,
  chart: PdfGroupedBarLineChartSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const contentTop = drawChartCardShell(doc, x, y, w, h, chart.title, chart.subtitle);

  if (chart.points.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(
      chart.emptyMessage ?? 'Sem dados suficientes para exibir o gráfico no período.',
      x + w / 2,
      y + h / 2 + 2,
      { align: 'center' },
    );
    return;
  }

  const colorA = chartToneColor(chart.seriesATone ?? 'gold', 0);
  const colorB = chart.seriesBLabel
    ? chartToneColor(chart.seriesBTone ?? 'slate', 4)
    : null;
  const colorLine = chart.lineLabel
    ? chartToneColor(chart.lineTone ?? 'emerald', 2)
    : null;

  // Legenda compacta no topo direito do cartão
  const legendItems: Array<{ label: string; color: [number, number, number]; isLine?: boolean }> = [
    { label: chart.seriesALabel, color: colorA },
  ];
  if (chart.seriesBLabel && colorB) {
    legendItems.push({ label: chart.seriesBLabel, color: colorB });
  }
  if (chart.lineLabel && colorLine) {
    legendItems.push({ label: chart.lineLabel, color: colorLine, isLine: true });
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.9);
  let cursorRight = x + w - 4;
  for (let i = legendItems.length - 1; i >= 0; i -= 1) {
    const item = legendItems[i]!;
    const textW = doc.getTextWidth(item.label);
    const labelX = cursorRight - textW;
    doc.setTextColor(...COLOR_CHARCOAL);
    doc.text(item.label, labelX, contentTop + 0.5);

    if (item.isLine) {
      doc.setDrawColor(...item.color);
      doc.setLineWidth(0.75);
      doc.line(labelX - 5.2, contentTop - 0.5, labelX - 1.5, contentTop - 0.5);
      doc.setFillColor(...item.color);
      doc.circle(labelX - 3.3, contentTop - 0.5, 0.8, 'F');
    } else {
      doc.setFillColor(...item.color);
      doc.roundedRect(labelX - 4.2, contentTop - 2.1, 2.8, 2.6, 0.5, 0.5, 'F');
    }
    cursorRight = labelX - 7.5;
  }

  const plotLeft = x + 17;
  const plotRight = x + w - 4.5;
  const plotTop = contentTop + 4.2;
  const plotBottom = y + h - 8.2;
  const plotW = Math.max(20, plotRight - plotLeft);
  const plotH = Math.max(18, plotBottom - plotTop);

  const rawMax = Math.max(
    1,
    ...chart.points.map((p) =>
      Math.max(
        Number(p.valueA) || 0,
        Number(p.valueB) || 0,
        Number(p.lineValue) || 0,
      ),
    ),
  );
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const niceMax = Math.ceil(rawMax / (magnitude / 2)) * (magnitude / 2);

  // Linhas de grade horizontais e rótulos do eixo Y
  const steps = 4;
  for (let s = 0; s <= steps; s += 1) {
    const ratio = s / steps;
    const tickY = plotBottom - ratio * plotH;
    const tickVal = niceMax * ratio;

    doc.setDrawColor(...(s === 0 ? COLOR_CHARCOAL : COLOR_BORDER));
    doc.setLineWidth(s === 0 ? 0.35 : 0.2);
    doc.line(plotLeft, tickY, plotRight, tickY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(
      formatAxisNumber(tickVal, chart.valueFormat ?? 'currency'),
      plotLeft - 1.8,
      tickY + 0.9,
      { align: 'right' },
    );
  }

  const count = chart.points.length;
  const groupW = plotW / count;
  const hasB = Boolean(chart.seriesBLabel && colorB);
  const barGap = hasB ? Math.min(1.4, groupW * 0.08) : 0;
  const barW = hasB
    ? Math.min(8.5, Math.max(2.0, (groupW * 0.68 - barGap) / 2))
    : Math.min(12.0, Math.max(2.8, groupW * 0.48));

  const yFor = (val: number) =>
    plotBottom - (Math.max(0, Math.min(niceMax, val)) / niceMax) * plotH;

  const lineNodes: Array<{ cx: number; cy: number }> = [];

  chart.points.forEach((pt, idx) => {
    const cx = plotLeft + idx * groupW + groupW / 2;
    const valA = Math.max(0, Number(pt.valueA) || 0);
    const yA = yFor(valA);
    const hA = Math.max(0.6, plotBottom - yA);

    const xA = hasB ? cx - barW - barGap / 2 : cx - barW / 2;
    doc.setFillColor(...colorA);
    doc.roundedRect(xA, yA, barW, hA, 0.7, 0.7, 'F');

    if (hasB && colorB) {
      const valB = Math.max(0, Number(pt.valueB) || 0);
      const yB = yFor(valB);
      const hB = Math.max(0.6, plotBottom - yB);
      const xB = cx + barGap / 2;
      doc.setFillColor(...colorB);
      doc.roundedRect(xB, yB, barW, hB, 0.7, 0.7, 'F');
    }

    if (colorLine && typeof pt.lineValue === 'number') {
      lineNodes.push({ cx, cy: yFor(Math.max(0, pt.lineValue)) });
    }

    // Rótulo do eixo X
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(count > 9 ? 6.0 : 6.7);
    doc.setTextColor(...COLOR_CHARCOAL);
    const xLabel = truncateTextToWidth(doc, pt.label, Math.max(8, groupW - 1));
    doc.text(xLabel, cx, plotBottom + 4.0, { align: 'center' });
  });

  // Linha de tendência vetorial com marcadores
  if (colorLine && lineNodes.length > 1) {
    doc.setDrawColor(...colorLine);
    doc.setLineWidth(0.65);
    for (let i = 0; i < lineNodes.length - 1; i += 1) {
      const curr = lineNodes[i]!;
      const next = lineNodes[i + 1]!;
      doc.line(curr.cx, curr.cy, next.cx, next.cy);
    }
    for (const node of lineNodes) {
      doc.setFillColor(...COLOR_WHITE);
      doc.setDrawColor(...colorLine);
      doc.setLineWidth(0.55);
      doc.circle(node.cx, node.cy, 1.05, 'FD');
    }
  }
}

function drawDonutChart(
  doc: jsPDF,
  chart: PdfDonutChartSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const contentTop = drawChartCardShell(doc, x, y, w, h, chart.title, chart.subtitle);
  const availH = y + h - contentTop - 3;

  const positiveSlices = chart.slices.filter((s) => (Number(s.value) || 0) > 0);
  const total = positiveSlices.reduce((acc, s) => acc + (Number(s.value) || 0), 0);

  if (chart.slices.length === 0 || total <= 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.8);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(
      chart.emptyMessage ?? 'Sem dados positivos para compor a distribuição.',
      x + w / 2,
      contentTop + availH / 2,
      { align: 'center' },
    );
    return;
  }

  const outerR = Math.min(18.5, availH * 0.44, w * 0.19);
  const innerR = outerR * 0.58;
  const cx = x + 6 + outerR;
  const cy = contentTop + availH / 2;

  // Base neutra da rosca
  doc.setFillColor(...COLOR_TRACK);
  doc.circle(cx, cy, outerR, 'F');

  // Desenha cada fatia usando leque vetorial de triângulos (suave e compatível 100% com jsPDF)
  let angleRad = -Math.PI / 2;
  const stepDeg = 4;
  positiveSlices.forEach((slice, idx) => {
    const ratio = (Number(slice.value) || 0) / total;
    const sweep = ratio * Math.PI * 2;
    const color = chartToneColor(slice.tone, idx);
    doc.setFillColor(...color);
    doc.setDrawColor(...color);
    doc.setLineWidth(0.1);

    const steps = Math.max(2, Math.ceil(((sweep * 180) / Math.PI) / stepDeg));
    const dAngle = sweep / steps;

    for (let s = 0; s < steps; s += 1) {
      const a1 = angleRad + s * dAngle;
      const a2 = a1 + dAngle + 0.008; // leve sobreposição para zero fresta subpixel
      const x1 = cx + outerR * Math.cos(a1);
      const y1 = cy + outerR * Math.sin(a1);
      const x2 = cx + outerR * Math.cos(a2);
      const y2 = cy + outerR * Math.sin(a2);
      doc.triangle(cx, cy, x1, y1, x2, y2, 'F');
    }

    angleRad += sweep;
  });

  // Recorte interno + rótulo central
  doc.setFillColor(...COLOR_IVORY);
  doc.circle(cx, cy, innerR, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.7);
  doc.setTextColor(...COLOR_MUTED);
  doc.text(
    truncateTextToWidth(doc, chart.centerLabel.toUpperCase(), innerR * 1.85),
    cx,
    cy - 1.4,
    { align: 'center' },
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.6);
  doc.setTextColor(...COLOR_OBSIDIAN);
  doc.text(
    truncateTextToWidth(doc, chart.centerValue, innerR * 1.9),
    cx,
    cy + 2.8,
    { align: 'center' },
  );

  // Legenda detalhada ao lado direito
  const legendX = cx + outerR + 6.5;
  const legendW = Math.max(28, x + w - legendX - 4);
  const visibleSlices = chart.slices.slice(0, 6);
  const rowStep = Math.min(8.2, Math.max(5.6, availH / Math.max(1, visibleSlices.length)));
  let rowY = cy - ((visibleSlices.length - 1) * rowStep) / 2;

  visibleSlices.forEach((slice, idx) => {
    const color = chartToneColor(slice.tone, idx);

    doc.setFillColor(...color);
    doc.roundedRect(legendX, rowY - 2.0, 2.6, 2.6, 0.5, 0.5, 'F');

    const valueLabel = `${slice.formattedValue} (${slice.sharePct}%)`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.9);
    const valW = doc.getTextWidth(valueLabel);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.1);
    doc.setTextColor(...COLOR_OBSIDIAN);
    const nameMaxW = Math.max(12, legendW - valW - 5.5);
    doc.text(
      truncateTextToWidth(doc, slice.label, nameMaxW),
      legendX + 4.0,
      rowY + 0.1,
    );

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.9);
    doc.setTextColor(...COLOR_GOLD_DARK);
    doc.text(valueLabel, legendX + legendW, rowY + 0.1, { align: 'right' });

    // Mini barra proporcional sob o item da legenda
    const barY = rowY + 1.4;
    doc.setFillColor(...COLOR_TRACK);
    doc.roundedRect(legendX + 4.0, barY, legendW - 4.0, 1.3, 0.5, 0.5, 'F');
    const fillW = Math.max(
      slice.sharePct > 0 ? 1.5 : 0,
      ((legendW - 4.0) * Math.min(100, Math.max(0, slice.sharePct))) / 100,
    );
    if (fillW > 0) {
      doc.setFillColor(...color);
      doc.roundedRect(legendX + 4.0, barY, fillW, 1.3, 0.5, 0.5, 'F');
    }

    rowY += rowStep;
  });
}

function drawHorizontalBarChart(
  doc: jsPDF,
  chart: PdfHorizontalBarChartSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const contentTop = drawChartCardShell(doc, x, y, w, h, chart.title, chart.subtitle);
  const items = chart.items.slice(0, chart.maxItems ?? 6);

  if (items.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.8);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(
      chart.emptyMessage ?? 'Sem registros suficientes para exibir o comparativo.',
      x + w / 2,
      contentTop + (y + h - contentTop) / 2,
      { align: 'center' },
    );
    return;
  }

  const maxVal = Math.max(1, ...items.map((item) => Math.max(0, Number(item.value) || 0)));
  const availH = y + h - contentTop - 3;
  const rowStep = Math.min(9.5, Math.max(6.2, availH / items.length));
  const innerX = x + 4;
  const innerW = w - 8;
  let rowY = contentTop + 2.4;

  items.forEach((item, idx) => {
    const color = chartToneColor(item.tone ?? 'gold', idx);
    const rightLabel = item.helper
      ? `${item.formattedValue} · ${item.helper}`
      : typeof item.sharePct === 'number'
        ? `${item.formattedValue} (${item.sharePct}%)`
        : item.formattedValue;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.9);
    const rightW = doc.getTextWidth(rightLabel);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(...COLOR_OBSIDIAN);
    doc.text(
      truncateTextToWidth(doc, item.label, Math.max(16, innerW - rightW - 4)),
      innerX,
      rowY,
    );

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.9);
    doc.setTextColor(...COLOR_CHARCOAL);
    doc.text(rightLabel, innerX + innerW, rowY, { align: 'right' });

    const trackY = rowY + 1.5;
    const barH = 2.4;
    doc.setFillColor(...COLOR_TRACK);
    doc.roundedRect(innerX, trackY, innerW, barH, 0.9, 0.9, 'F');

    const ratio = Math.max(0, Math.min(1, (Number(item.value) || 0) / maxVal));
    const fillW = ratio > 0 ? Math.max(2.0, innerW * ratio) : 0;
    if (fillW > 0) {
      doc.setFillColor(...color);
      doc.roundedRect(innerX, trackY, fillW, barH, 0.9, 0.9, 'F');
    }

    rowY += rowStep;
  });
}

function drawProgressCompareChart(
  doc: jsPDF,
  chart: PdfProgressCompareChartSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const contentTop = drawChartCardShell(doc, x, y, w, h, chart.title, chart.subtitle);

  if (chart.items.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.8);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(
      chart.emptyMessage ?? 'Nenhuma meta configurada para o período.',
      x + w / 2,
      contentTop + (y + h - contentTop) / 2,
      { align: 'center' },
    );
    return;
  }

  // Legenda compacta
  const legendY = contentTop + 0.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  const rightEnd = x + w - 4;
  doc.setTextColor(...COLOR_CHARCOAL);
  doc.text('Meta (100%)', rightEnd, legendY, { align: 'right' });
  const wMeta = doc.getTextWidth('Meta (100%)');
  doc.setDrawColor(...COLOR_OBSIDIAN);
  doc.setLineWidth(0.6);
  doc.line(rightEnd - wMeta - 3.5, legendY - 2.3, rightEnd - wMeta - 3.5, legendY + 0.6);

  const projRight = rightEnd - wMeta - 8;
  doc.text('Previsto', projRight, legendY, { align: 'right' });
  const wProj = doc.getTextWidth('Previsto');
  doc.setFillColor(...COLOR_GOLD_LIGHT);
  doc.roundedRect(projRight - wProj - 4.2, legendY - 2.1, 2.8, 2.4, 0.4, 0.4, 'F');

  const realRight = projRight - wProj - 8.5;
  doc.text('Realizado', realRight, legendY, { align: 'right' });
  const wReal = doc.getTextWidth('Realizado');
  doc.setFillColor(...COLOR_GOLD);
  doc.roundedRect(realRight - wReal - 4.2, legendY - 2.1, 2.8, 2.4, 0.4, 0.4, 'F');

  const innerX = x + 4;
  const innerW = w - 8;
  const itemsStart = contentTop + 5.2;
  const availH = y + h - itemsStart - 2.5;
  const rowStep = Math.min(18, Math.max(12.5, availH / chart.items.length));

  chart.items.forEach((item, idx) => {
    const rowY = itemsStart + idx * rowStep;
    const hasTarget = item.target > 0;
    const pctColor = !hasTarget
      ? COLOR_MUTED
      : item.pct >= 100
        ? COLOR_EMERALD
        : item.pct >= 65
          ? COLOR_GOLD_DARK
          : COLOR_AMBER;
    const barColor =
      hasTarget && item.pct >= 100
        ? COLOR_EMERALD
        : chartToneColor(item.tone ?? 'gold', idx);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(...COLOR_OBSIDIAN);
    doc.text(sanitizePdfText(item.label), innerX, rowY);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(...pctColor);
    doc.text(
      hasTarget ? `${item.pct}% da meta` : 'Meta não definida',
      innerX + innerW,
      rowY,
      { align: 'right' },
    );

    const trackY = rowY + 2.0;
    const trackH = 4.0;
    doc.setFillColor(...COLOR_TRACK);
    doc.roundedRect(innerX, trackY, innerW, trackH, 1.1, 1.1, 'F');

    if (hasTarget) {
      const scaleMax = Math.max(
        1,
        item.target,
        item.realized,
        item.projected ?? 0,
      );
      const projVal = Math.max(0, item.projected ?? 0);
      if (projVal > 0) {
        const projW = Math.min(innerW, (projVal / scaleMax) * innerW);
        doc.setFillColor(...COLOR_GOLD_LIGHT);
        doc.roundedRect(innerX, trackY, Math.max(2, projW), trackH, 1.1, 1.1, 'F');
      }

      const realVal = Math.max(0, item.realized);
      if (realVal > 0) {
        const realW = Math.min(innerW, (realVal / scaleMax) * innerW);
        doc.setFillColor(...barColor);
        doc.roundedRect(innerX, trackY, Math.max(2, realW), trackH, 1.1, 1.1, 'F');
      }

      // Marcador da linha da meta
      const targetX = innerX + Math.min(innerW, (item.target / scaleMax) * innerW);
      doc.setDrawColor(...COLOR_OBSIDIAN);
      doc.setLineWidth(0.65);
      doc.line(targetX, trackY - 1.0, targetX, trackY + trackH + 1.0);
    }

    // Subtítulo com números exatos
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(...COLOR_MUTED);
    const detailText = item.projectedLabel
      ? `Realizado: ${item.realizedLabel}  ·  Previsto: ${item.projectedLabel}  ·  Meta: ${item.targetLabel}`
      : `Realizado: ${item.realizedLabel}  ·  Meta: ${item.targetLabel}`;
    doc.text(sanitizePdfText(detailText), innerX, trackY + trackH + 3.8);
  });
}

function drawVectorChart(
  doc: jsPDF,
  chart: PdfChartSpec,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  switch (chart.chartType) {
    case 'groupedBarLine':
      drawGroupedBarLineChart(doc, chart, x, y, w, h);
      break;
    case 'donut':
      drawDonutChart(doc, chart, x, y, w, h);
      break;
    case 'horizontalBar':
      drawHorizontalBarChart(doc, chart, x, y, w, h);
      break;
    case 'progressCompare':
      drawProgressCompareChart(doc, chart, x, y, w, h);
      break;
  }
}

function drawSection(
  doc: jsPDF,
  section: PdfSectionSpec,
  startY: number,
  pageWidth: number,
  pageHeight: number,
  marginX: number,
): number {
  const usableWidth = pageWidth - marginX * 2;
  let y = ensureSpace(doc, startY, 24, pageHeight);

  if (section.kind === 'chart') {
    const defaultH =
      section.chart.chartType === 'groupedBarLine'
        ? 55
        : section.chart.chartType === 'progressCompare'
          ? 48
          : 52;
    const h = section.heightMm ?? defaultH;
    y = ensureSpace(doc, y, h + 4, pageHeight);
    drawVectorChart(doc, section.chart, marginX, y, usableWidth, h);
    return y + h + 4.5;
  }

  if (section.kind === 'chartRow') {
    const h = section.heightMm ?? 52;
    y = ensureSpace(doc, y, h + 4, pageHeight);
    const gap = 4.5;
    const halfW = (usableWidth - gap) / 2;
    drawVectorChart(doc, section.charts[0], marginX, y, halfW, h);
    drawVectorChart(doc, section.charts[1], marginX + halfW + gap, y, halfW, h);
    return y + h + 4.5;
  }

  if (section.kind === 'insights') {
    const wrappedLines = section.bullets.map((b) =>
      doc.splitTextToSize(`•  ${b}`, usableWidth - 10) as string[],
    );
    const totalLines = wrappedLines.reduce((acc, l) => acc + l.length, 0);
    const boxHeight = Math.max(16, 10 + totalLines * 4.1);
    y = ensureSpace(doc, y, boxHeight + 4, pageHeight);

    const fill =
      section.tone === 'amber'
        ? ([254, 247, 232] as [number, number, number])
        : COLOR_GOLD_SOFT;
    const border = section.tone === 'amber' ? COLOR_AMBER : COLOR_GOLD;

    doc.setFillColor(...fill);
    doc.setDrawColor(...border);
    doc.setLineWidth(0.35);
    doc.roundedRect(marginX, y, usableWidth, boxHeight, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.3);
    doc.setTextColor(...COLOR_OBSIDIAN);
    doc.text(section.title.toUpperCase(), marginX + 4.5, y + 5.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(48, 45, 41);

    let lineY = y + 10.6;
    for (const lines of wrappedLines) {
      doc.text(lines, marginX + 4.5, lineY);
      lineY += lines.length * 4.1;
    }

    return y + boxHeight + 5.5;
  }

  if (section.kind === 'keyValue') {
    y = drawSectionHeading(doc, section.title, section.subtitle, y, marginX, pageWidth);
    const cols = 2;
    const colGap = 4;
    const cellW = (usableWidth - colGap) / cols;
    const rowsCount = Math.ceil(section.items.length / cols);

    for (let r = 0; r < rowsCount; r += 1) {
      y = ensureSpace(doc, y, 13, pageHeight);
      for (let c = 0; c < cols; c += 1) {
        const item = section.items[r * cols + c];
        if (!item) continue;
        const x = marginX + c * (cellW + colGap);
        doc.setFillColor(...COLOR_IVORY);
        doc.setDrawColor(...COLOR_BORDER);
        doc.setLineWidth(0.25);
        doc.roundedRect(x, y, cellW, 11.2, 1.2, 1.2, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.8);
        doc.setTextColor(...COLOR_MUTED);
        doc.text(item.label.toUpperCase(), x + 3, y + 4.1);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.4);
        doc.setTextColor(...COLOR_OBSIDIAN);
        const valText = doc.splitTextToSize(item.value, cellW - 6);
        doc.text(valText[0] ?? item.value, x + 3, y + 8.8);
      }
      y += 12.8;
    }

    return y + 3;
  }

  // Table section
  y = drawSectionHeading(doc, section.title, section.subtitle, y, marginX, pageWidth);

  if (section.rows.length === 0) {
    doc.setFillColor(...COLOR_IVORY);
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.25);
    doc.roundedRect(marginX, y, usableWidth, 11, 1.4, 1.4, 'FD');
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.2);
    doc.setTextColor(...COLOR_MUTED);
    doc.text(
      section.emptyMessage ?? 'Nenhum registro encontrado nesta seção.',
      marginX + 4,
      y + 6.8,
    );
    return y + 15.5;
  }

  const columnStyles: Record<number, { halign: 'right' }> = {};
  for (const colIndex of section.rightAlignedColumns ?? []) {
    columnStyles[colIndex] = { halign: 'right' };
  }

  const body = section.rows.map((r) => [...r]);
  const foot = section.summaryRow ? [[...section.summaryRow]] : undefined;

  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX, top: 16, bottom: 18 },
    head: [[...section.columns]],
    body,
    foot,
    showFoot: foot ? 'lastPage' : 'never',
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: section.columns.length >= 8 ? 7.3 : 8.1,
      cellPadding: { top: 2.3, right: 2.6, bottom: 2.3, left: 2.6 },
      textColor: COLOR_OBSIDIAN,
      lineColor: COLOR_BORDER,
      lineWidth: 0.2,
      overflow: 'linebreak',
      valign: 'middle',
    },
    headStyles: {
      fillColor: COLOR_OBSIDIAN,
      textColor: COLOR_GOLD,
      fontStyle: 'bold',
      fontSize: section.columns.length >= 8 ? 7.1 : 7.8,
      halign: 'left',
    },
    alternateRowStyles: {
      fillColor: COLOR_IVORY,
    },
    bodyStyles: {
      fillColor: COLOR_WHITE,
    },
    footStyles: {
      fillColor: COLOR_CHARCOAL,
      textColor: COLOR_GOLD,
      fontStyle: 'bold',
    },
    columnStyles,
  });

  const finalY =
    (doc as jsPDF & { lastAutoTable?: { finalY?: number } }).lastAutoTable
      ?.finalY ?? y + 12;

  return finalY + 7;
}

function drawFootersOnAllPages(
  doc: jsPDF,
  spec: StudioPdfDocumentSpec,
  marginX: number,
  logoDataUrl?: string | null,
): void {
  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page);
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const footerY = pageHeight - 10;

    // Cabeçalho compacto com a Logo Oficial em páginas de continuação
    if (page > 1) {
      doc.setFillColor(...COLOR_OBSIDIAN);
      doc.rect(0, 0, pageWidth, 10.5, 'F');
      doc.setFillColor(...COLOR_GOLD);
      doc.rect(0, 10.5, pageWidth, 0.8, 'F');
      drawOfficialPdfBrandLogo(doc, {
        cx: marginX + 3.2,
        cy: 5.25,
        radius: 3.1,
        logoDataUrl,
      });
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.3);
      doc.setTextColor(...COLOR_GOLD);
      doc.text(
        `MARIANE QUINTILIANO — NAIL DESIGNER  ·  ${spec.title}`,
        marginX + 8.4,
        6.8,
      );
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(215, 212, 204);
      doc.text(spec.protocol, pageWidth - marginX, 6.8, { align: 'right' });
    }

    // Linha dourada e rodapé oficial
    doc.setDrawColor(...COLOR_GOLD);
    doc.setLineWidth(0.35);
    doc.line(marginX, footerY - 3.2, pageWidth - marginX, footerY - 3.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(...COLOR_MUTED);
    const leftText =
      spec.footerNote ??
      `Mariane Quintiliano — Nail Designer · Documento emitido em ${spec.issuedAtLabel}`;
    doc.text(leftText, marginX, footerY + 0.6);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...COLOR_OBSIDIAN);
    doc.text(
      `Página ${page} de ${totalPages}`,
      pageWidth - marginX,
      footerY + 0.6,
      { align: 'right' },
    );
  }
}

/**
 * Gera um documento PDF profissional com a Logo Oficial atual e identidade visual
 * Mariane Quintiliano — Nail Designer e retorna o Blob pronto para download.
 */
export function renderStudioPdfBlob(
  spec: StudioPdfDocumentSpec,
  logoDataUrl?: string | null,
): Blob {
  const resolvedLogoDataUrl = logoDataUrl ?? getCachedOfficialPdfLogoDataUrl();
  const doc = new jsPDF({
    orientation: spec.orientation ?? 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const marginX = 12;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  let cursorY = drawStudioHeader(
    doc,
    spec,
    pageWidth,
    marginX,
    resolvedLogoDataUrl,
  );

  if (spec.kpis && spec.kpis.length > 0) {
    cursorY = drawKpiStrip(doc, spec.kpis, cursorY, pageWidth, marginX);
  }

  for (const section of spec.sections) {
    cursorY = drawSection(doc, section, cursorY, pageWidth, pageHeight, marginX);
  }

  drawFootersOnAllPages(doc, spec, marginX, resolvedLogoDataUrl);
  return doc.output('blob');
}

/**
 * Carrega a Logo Oficial atual (com cache em memória) e renderiza o Blob do PDF.
 */
export async function renderStudioPdfBlobWithOfficialLogo(
  spec: StudioPdfDocumentSpec,
): Promise<Blob> {
  const logoDataUrl = await loadOfficialPdfLogoDataUrl();
  return renderStudioPdfBlob(spec, logoDataUrl);
}

/**
 * Renderiza com a Logo Oficial atual e inicia o download do PDF profissional no navegador.
 */
export function downloadStudioPdf(spec: StudioPdfDocumentSpec): {
  readonly filename: string;
  readonly protocol: string;
} {
  const safeName = spec.filename.endsWith('.pdf')
    ? spec.filename
    : `${spec.filename}.pdf`;

  const cachedLogo = getCachedOfficialPdfLogoDataUrl();
  if (cachedLogo || typeof window === 'undefined') {
    const blob = renderStudioPdfBlob(spec, cachedLogo);
    triggerPdfBlobDownload(blob, safeName);
    return { filename: safeName, protocol: spec.protocol };
  }

  void loadOfficialPdfLogoDataUrl()
    .then((logoDataUrl) => {
      const blob = renderStudioPdfBlob(spec, logoDataUrl);
      triggerPdfBlobDownload(blob, safeName);
    })
    .catch(() => {
      const blob = renderStudioPdfBlob(spec, null);
      triggerPdfBlobDownload(blob, safeName);
    });

  return { filename: safeName, protocol: spec.protocol };
}
