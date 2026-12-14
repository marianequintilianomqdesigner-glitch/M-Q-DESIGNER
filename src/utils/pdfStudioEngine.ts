import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  PdfKpiItem,
  PdfSectionSpec,
  PdfTone,
  StudioPdfDocumentSpec,
} from './pdfDocumentSpecs';

// Paleta oficial Mariane Quintiliano — Nail Designer
const COLOR_OBSIDIAN: [number, number, number] = [28, 28, 28]; // #1C1C1C
const COLOR_CHARCOAL: [number, number, number] = [42, 42, 42]; // #2A2A2A
const COLOR_GOLD: [number, number, number] = [212, 175, 85]; // #D4AF55
const COLOR_GOLD_SOFT: [number, number, number] = [251, 247, 236];
const COLOR_IVORY: [number, number, number] = [247, 247, 245]; // #F7F7F5
const COLOR_WHITE: [number, number, number] = [255, 255, 255];
const COLOR_MUTED: [number, number, number] = [108, 104, 98];
const COLOR_BORDER: [number, number, number] = [224, 219, 209];
const COLOR_EMERALD: [number, number, number] = [16, 125, 82];
const COLOR_AMBER: [number, number, number] = [180, 110, 18];
const COLOR_RED: [number, number, number] = [185, 48, 48];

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
): number {
  const headerHeight = 32;

  // Faixa superior Preto Obsidian (#1C1C1C)
  doc.setFillColor(...COLOR_OBSIDIAN);
  doc.rect(0, 0, pageWidth, headerHeight, 'F');

  // Filete dourado inferior
  doc.setFillColor(...COLOR_GOLD);
  doc.rect(0, headerHeight, pageWidth, 1.3, 'F');

  // Monograma M&Q vetorial dourado
  const badgeCx = marginX + 7.5;
  const badgeCy = 15.8;
  doc.setDrawColor(...COLOR_GOLD);
  doc.setLineWidth(0.7);
  doc.setFillColor(...COLOR_CHARCOAL);
  doc.circle(badgeCx, badgeCy, 7.2, 'FD');

  doc.setTextColor(...COLOR_GOLD);
  doc.setFont('times', 'bold');
  doc.setFontSize(9.5);
  doc.text('M&Q', badgeCx, badgeCy + 1.2, { align: 'center' });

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
): void {
  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page);
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const footerY = pageHeight - 10;

    // Cabeçalho compacto em páginas de continuação
    if (page > 1) {
      doc.setFillColor(...COLOR_OBSIDIAN);
      doc.rect(0, 0, pageWidth, 10.5, 'F');
      doc.setFillColor(...COLOR_GOLD);
      doc.rect(0, 10.5, pageWidth, 0.8, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.3);
      doc.setTextColor(...COLOR_GOLD);
      doc.text(
        `MARIANE QUINTILIANO — NAIL DESIGNER  ·  ${spec.title}`,
        marginX,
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
 * Gera um documento PDF vetorial profissional com identidade visual
 * Mariane Quintiliano — Nail Designer e retorna o Blob pronto para download.
 */
export function renderStudioPdfBlob(spec: StudioPdfDocumentSpec): Blob {
  const doc = new jsPDF({
    orientation: spec.orientation ?? 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const marginX = 12;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  let cursorY = drawStudioHeader(doc, spec, pageWidth, marginX);

  if (spec.kpis && spec.kpis.length > 0) {
    cursorY = drawKpiStrip(doc, spec.kpis, cursorY, pageWidth, marginX);
  }

  for (const section of spec.sections) {
    cursorY = drawSection(doc, section, cursorY, pageWidth, pageHeight, marginX);
  }

  drawFootersOnAllPages(doc, spec, marginX);
  return doc.output('blob');
}

/**
 * Renderiza e inicia o download imediato do PDF profissional no navegador.
 */
export function downloadStudioPdf(spec: StudioPdfDocumentSpec): {
  readonly filename: string;
  readonly protocol: string;
} {
  const blob = renderStudioPdfBlob(spec);
  const safeName = spec.filename.endsWith('.pdf')
    ? spec.filename
    : `${spec.filename}.pdf`;
  triggerPdfBlobDownload(blob, safeName);
  return { filename: safeName, protocol: spec.protocol };
}
