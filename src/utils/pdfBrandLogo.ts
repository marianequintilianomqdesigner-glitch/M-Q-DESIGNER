import type { jsPDF } from 'jspdf';

/**
 * Fonte única da Logo Oficial Atual da plataforma
 * ("Mariane Quintiliano — Nail Designer") para 100% dos PDFs gerados no sistema.
 *
 * Mesmo ativo oficial exibido em `src/components/brand/BrandLogo.tsx`.
 * Nos e-mails oficiais (`api/_utils/emailBrandTemplate.ts`) é usada a
 * versão PNG otimizada desta mesma foto em `/brand/logo-email.png`.
 */
export const OFFICIAL_PDF_LOGO_SRC =
  '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg';

export const OFFICIAL_PDF_LOGO_FALLBACK_URL =
  'https://www.marianemqnaildesigner.com.br/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg';

const PDF_LOGO_CANVAS_PX = 256;

let cachedLogoDataUrl: string | null = null;
let inFlightLogoPromise: Promise<string | null> | null = null;

function canUseBrowserCanvas(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof Image !== 'undefined'
  );
}

function renderCircularLogoDataUrl(img: HTMLImageElement): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = PDF_LOGO_CANVAS_PX;
    canvas.height = PDF_LOGO_CANVAS_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const size = PDF_LOGO_CANVAS_PX;
    const center = size / 2;
    const outerRadius = center - 2;
    const clipRadius = outerRadius - 4;

    ctx.clearRect(0, 0, size, size);

    // Recorte circular limpo com preenchimento cover sem distorção
    ctx.save();
    ctx.beginPath();
    ctx.arc(center, center, clipRadius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();

    ctx.fillStyle = '#1C1C1C';
    ctx.fillRect(0, 0, size, size);

    const naturalW = img.naturalWidth || img.width || size;
    const naturalH = img.naturalHeight || img.height || size;
    const scale = Math.max(size / naturalW, size / naturalH);
    const drawW = naturalW * scale;
    const drawH = naturalH * scale;
    const dx = (size - drawW) / 2;
    const dy = (size - drawH) / 2;

    ctx.drawImage(img, dx, dy, drawW, drawH);
    ctx.restore();

    // Moldura dourada nítida compatível com a identidade visual do estúdio
    ctx.beginPath();
    ctx.arc(center, center, outerRadius - 2, 0, Math.PI * 2);
    ctx.strokeStyle = '#D4AF55';
    ctx.lineWidth = 4;
    ctx.stroke();

    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function loadImageElement(src: string, timeoutMs = 4000): Promise<HTMLImageElement | null> {
  if (!canUseBrowserCanvas()) return Promise.resolve(null);

  return new Promise((resolve) => {
    const img = new Image();
    if (/^https?:\/\//i.test(src)) {
      img.crossOrigin = 'anonymous';
    }
    let settled = false;

    const finish = (value: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

/**
 * Retorna a Logo Oficial em Data URL PNG já em cache em memória (ou null se ainda não carregou).
 */
export function getCachedOfficialPdfLogoDataUrl(): string | null {
  return cachedLogoDataUrl;
}

/**
 * Carrega e memoriza a Logo Oficial atual como PNG circular de alta nitidez
 * para uso em 100% dos PDFs do sistema.
 */
export async function loadOfficialPdfLogoDataUrl(): Promise<string | null> {
  if (cachedLogoDataUrl) return cachedLogoDataUrl;
  if (!canUseBrowserCanvas()) return null;
  if (inFlightLogoPromise) return inFlightLogoPromise;

  inFlightLogoPromise = (async () => {
    const candidates = [OFFICIAL_PDF_LOGO_SRC, OFFICIAL_PDF_LOGO_FALLBACK_URL];
    for (const src of candidates) {
      const img = await loadImageElement(src);
      if (!img) continue;
      const dataUrl = renderCircularLogoDataUrl(img);
      if (dataUrl && dataUrl.startsWith('data:image/png;base64,')) {
        cachedLogoDataUrl = dataUrl;
        return cachedLogoDataUrl;
      }
    }
    return null;
  })().finally(() => {
    inFlightLogoPromise = null;
  });

  return inFlightLogoPromise;
}

/**
 * Dispara o pré-carregamento silencioso da Logo Oficial no navegador para que
 * todos os PDFs já abram com a imagem pronta instantaneamente no primeiro clique.
 */
export function preloadOfficialPdfLogo(): void {
  if (!canUseBrowserCanvas() || cachedLogoDataUrl || inFlightLogoPromise) return;
  void loadOfficialPdfLogoDataUrl();
}

/**
 * Desenha a Logo Oficial atual no cabeçalho do PDF (com moldura circular dourada).
 * Recorre ao monograma limpo "MQ" apenas em ambiente headless sem DOM/Canvas (testes unitários).
 */
export function drawOfficialPdfBrandLogo(
  doc: jsPDF,
  options: {
    readonly cx: number;
    readonly cy: number;
    readonly radius: number;
    readonly logoDataUrl?: string | null;
  },
): boolean {
  const { cx, cy, radius } = options;
  const resolvedDataUrl = options.logoDataUrl ?? cachedLogoDataUrl;

  if (resolvedDataUrl) {
    try {
      const diameter = radius * 2;
      doc.addImage(
        resolvedDataUrl,
        'PNG',
        cx - radius,
        cy - radius,
        diameter,
        diameter,
        'mq-official-brand-logo',
        'FAST',
      );
      return true;
    } catch {
      // Fallback seguro abaixo caso o motor de PDF rejeite a imagem
    }
  }

  // Fallback limpo (apenas ambiente headless/Node sem Canvas) — sem símbolo "&"
  doc.setFillColor(34, 34, 34);
  doc.setDrawColor(212, 175, 85);
  doc.setLineWidth(0.55);
  doc.circle(cx, cy, radius, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(212, 175, 85);
  doc.text('MQ', cx, cy + 1.2, { align: 'center' });
  return false;
}
