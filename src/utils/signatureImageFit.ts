export interface InkBoundingBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
}

export interface NormalizedSignatureImage {
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
  readonly trimmed: boolean;
}

export interface NormalizeSignatureOptions {
  /**
   * Largura mínima do PNG exportado (útil no SignaturePadModal para garantir
   * nitidez e tamanho base64 compatível com a validação do servidor >= 500 bytes).
   */
  readonly minExportWidth?: number;
  /**
   * Altura mínima do PNG exportado.
   */
  readonly minExportHeight?: number;
  /**
   * Largura máxima do PNG exportado para manter o payload leve (< 250 KB).
   */
  readonly maxExportWidth?: number;
  /**
   * Altura máxima do PNG exportado para manter o payload leve (< 250 KB).
   */
  readonly maxExportHeight?: number;
  /**
   * Ignora o cache em memória (útil para novas capturas de canvas).
   */
  readonly skipCache?: boolean;
}

export interface ContainBoxResult {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const DEFAULT_FALLBACK_WIDTH = 420;
const DEFAULT_FALLBACK_HEIGHT = 140;

const normalizedSignatureCache = new Map<
  string,
  Promise<NormalizedSignatureImage>
>();

/**
 * Limpa o cache em memória de assinaturas normalizadas (usado em testes).
 */
export function clearNormalizedSignatureCache(): void {
  normalizedSignatureCache.clear();
}

function isNearWhiteOrCreamBackground(r: number, g: number, b: number): boolean {
  return r > 235 && g > 232 && b > 220;
}

function isFaintWarmGuideLine(r: number, g: number, b: number): boolean {
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return (
    luminance > 192 &&
    r > 195 &&
    g > 175 &&
    b > 140 &&
    r >= g &&
    g >= b &&
    r - b <= 75
  );
}

/**
 * Detecta se a imagem original possui fundo opaco branco/creme (como assinaturas
 * gravadas anteriormente sobre canvas preenchido com `#FCF9F1`).
 */
export function hasOpaqueLightBackground(
  rgbaData: Uint8ClampedArray | readonly number[],
  width: number,
  height: number,
): boolean {
  if (width <= 0 || height <= 0 || rgbaData.length < width * height * 4) {
    return false;
  }

  const sampleCoords: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
    [Math.floor(width / 2), 0],
    [Math.floor(width / 2), height - 1],
  ];

  let opaqueLightCount = 0;
  for (const [sx, sy] of sampleCoords) {
    const idx = (sy * width + sx) * 4;
    const r = rgbaData[idx] ?? 0;
    const g = rgbaData[idx + 1] ?? 0;
    const b = rgbaData[idx + 2] ?? 0;
    const a = rgbaData[idx + 3] ?? 0;
    if (a > 235 && isNearWhiteOrCreamBackground(r, g, b)) {
      opaqueLightCount += 1;
    }
  }

  return opaqueLightCount >= 4;
}

/**
 * Determina se um pixel RGBA representa traço real de tinta da assinatura.
 * Ignora pixels transparentes (alpha <= 12), fundo branco/creme sólido e,
 * quando o canvas original possuía fundo opaco claro, ignora também a linha-guia
 * dourada clara gravada em versões anteriores do pad.
 */
export function isSignatureInkPixel(
  r: number,
  g: number,
  b: number,
  a: number,
  opaqueLightBg: boolean,
): boolean {
  if (a <= 12) return false;
  if (isNearWhiteOrCreamBackground(r, g, b)) return false;
  if (opaqueLightBg && isFaintWarmGuideLine(r, g, b)) return false;
  return true;
}

/**
 * Varre todos os pixels RGBA e retorna o bounding box real do traço de tinta.
 */
export function findInkBoundingBox(
  rgbaData: Uint8ClampedArray | readonly number[],
  width: number,
  height: number,
): InkBoundingBox | null {
  if (width <= 0 || height <= 0 || rgbaData.length < width * height * 4) {
    return null;
  }

  const opaqueLightBg = hasOpaqueLightBackground(rgbaData, width, height);

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const idx = rowOffset + x * 4;
      const r = rgbaData[idx] ?? 0;
      const g = rgbaData[idx + 1] ?? 0;
      const b = rgbaData[idx + 2] ?? 0;
      const a = rgbaData[idx + 3] ?? 0;

      if (isSignatureInkPixel(r, g, b, a, opaqueLightBg)) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

/**
 * Calcula exatamente `{ x, y, width, height }` preservando 100% a proporção original
 * da assinatura dentro da área interna útil da caixa (`boxW - 2*padX` por `boxH - 2*padY`),
 * perfeitamente centralizada na horizontal e na vertical — ZERO corte e ZERO distorção.
 */
export function computeContainBox(
  imgW: number,
  imgH: number,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  padX = 0,
  padY = 0,
): ContainBoxResult {
  const safeBoxW = Math.max(0, boxW);
  const safeBoxH = Math.max(0, boxH);
  const safePadX = Math.max(0, Math.min(padX, safeBoxW / 2));
  const safePadY = Math.max(0, Math.min(padY, safeBoxH / 2));

  const innerX = boxX + safePadX;
  const innerY = boxY + safePadY;
  const innerW = Math.max(0.01, safeBoxW - safePadX * 2);
  const innerH = Math.max(0.01, safeBoxH - safePadY * 2);

  const safeImgW =
    Number.isFinite(imgW) && imgW > 0 ? imgW : DEFAULT_FALLBACK_WIDTH;
  const safeImgH =
    Number.isFinite(imgH) && imgH > 0 ? imgH : DEFAULT_FALLBACK_HEIGHT;

  const scale = Math.min(innerW / safeImgW, innerH / safeImgH);
  const finalW = safeImgW * scale;
  const finalH = safeImgH * scale;

  return {
    x: innerX + (innerW - finalW) / 2,
    y: innerY + (innerH - finalH) / 2,
    width: finalW,
    height: finalH,
  };
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (/^https?:\/\//i.test(src)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Falha ao carregar imagem da assinatura.'));
    img.src = src;
  });
}

function stripOpaqueLightBackgroundInPlace(
  rgba: Uint8ClampedArray,
): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];

    if (a <= 12) {
      rgba[i + 3] = 0;
      continue;
    }

    if (isNearWhiteOrCreamBackground(r, g, b) || isFaintWarmGuideLine(r, g, b)) {
      rgba[i + 3] = 0;
      continue;
    }

    // Suaviza bordas anti-aliased sobre fundo creme para evitar halo ao renderizar no PDF branco
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (luminance > 145 && chroma < 42) {
      const normalizedAlpha = Math.max(
        0,
        Math.min(1, (235 - luminance) / (235 - 145)),
      );
      rgba[i] = Math.round(r * 0.35);
      rgba[i + 1] = Math.round(g * 0.35);
      rgba[i + 2] = Math.round(b * 0.35);
      rgba[i + 3] = Math.round(a * normalizedAlpha);
    }
  }
}

async function processSignatureImageUncached(
  imageSrc: string,
  options?: NormalizeSignatureOptions,
): Promise<NormalizedSignatureImage> {
  const cleanSrc = String(imageSrc ?? '').trim();
  if (!cleanSrc) {
    return {
      dataUrl: '',
      width: DEFAULT_FALLBACK_WIDTH,
      height: DEFAULT_FALLBACK_HEIGHT,
      trimmed: false,
    };
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      dataUrl: cleanSrc,
      width: DEFAULT_FALLBACK_WIDTH,
      height: DEFAULT_FALLBACK_HEIGHT,
      trimmed: false,
    };
  }

  try {
    const img = await loadHtmlImage(cleanSrc);
    const srcW = Math.max(1, img.naturalWidth || img.width || DEFAULT_FALLBACK_WIDTH);
    const srcH = Math.max(1, img.naturalHeight || img.height || DEFAULT_FALLBACK_HEIGHT);

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    if (!srcCtx) {
      return { dataUrl: cleanSrc, width: srcW, height: srcH, trimmed: false };
    }

    srcCtx.clearRect(0, 0, srcW, srcH);
    srcCtx.drawImage(img, 0, 0, srcW, srcH);

    const srcImageData = srcCtx.getImageData(0, 0, srcW, srcH);
    const opaqueBg = hasOpaqueLightBackground(srcImageData.data, srcW, srcH);
    const bbox = findInkBoundingBox(srcImageData.data, srcW, srcH);

    if (!bbox) {
      return { dataUrl: cleanSrc, width: srcW, height: srcH, trimmed: false };
    }

    // Se a imagem original tinha fundo opaco creme/branco, converte o fundo para transparente
    if (opaqueBg) {
      stripOpaqueLightBackgroundInPlace(srcImageData.data);
      srcCtx.putImageData(srcImageData, 0, 0);
    }

    // Margem de respiro simétrica nos 4 lados (~12% da maior dimensão, mínimo 14px)
    const pad = Math.max(14, Math.round(Math.max(bbox.width, bbox.height) * 0.12));
    let outW = bbox.width + pad * 2;
    let outH = bbox.height + pad * 2;

    const minExportW = options?.minExportWidth ?? 0;
    const minExportH = options?.minExportHeight ?? 0;
    const maxExportW = options?.maxExportWidth ?? 1200;
    const maxExportH = options?.maxExportHeight ?? 520;

    let scale = 1;
    if (outW > maxExportW || outH > maxExportH) {
      scale = Math.min(maxExportW / outW, maxExportH / outH);
    }

    const scaledInkW = Math.max(1, Math.round(bbox.width * scale));
    const scaledInkH = Math.max(1, Math.round(bbox.height * scale));
    const scaledPad = Math.max(10, Math.round(pad * scale));

    outW = Math.max(minExportW, scaledInkW + scaledPad * 2);
    outH = Math.max(minExportH, scaledInkH + scaledPad * 2);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) {
      return { dataUrl: cleanSrc, width: srcW, height: srcH, trimmed: false };
    }

    outCtx.clearRect(0, 0, outW, outH);
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = 'high';

    const drawX = Math.round((outW - scaledInkW) / 2);
    const drawY = Math.round((outH - scaledInkH) / 2);

    outCtx.drawImage(
      srcCanvas,
      bbox.minX,
      bbox.minY,
      bbox.width,
      bbox.height,
      drawX,
      drawY,
      scaledInkW,
      scaledInkH,
    );

    const dataUrl = outCanvas.toDataURL('image/png');
    if (!dataUrl.startsWith('data:image/png;base64,')) {
      return { dataUrl: cleanSrc, width: srcW, height: srcH, trimmed: false };
    }

    return {
      dataUrl,
      width: outW,
      height: outH,
      trimmed: true,
    };
  } catch {
    return {
      dataUrl: cleanSrc,
      width: DEFAULT_FALLBACK_WIDTH,
      height: DEFAULT_FALLBACK_HEIGHT,
      trimmed: false,
    };
  }
}

/**
 * Carrega uma assinatura (data URL ou URL), detecta automaticamente o bounding box
 * real do traço de tinta, remove excesso vazio e fundo opaco claro antigo,
 * adiciona margem de respiro simétrica nos 4 lados e retorna um PNG transparente
 * de alta nitidez perfeitamente centralizado com `{ dataUrl, width, height }`.
 * Resultados são cacheados em memória para evitar reprocessamento.
 */
export function normalizeSignatureImage(
  imageSrc: string,
  options?: NormalizeSignatureOptions,
): Promise<NormalizedSignatureImage> {
  const cleanSrc = String(imageSrc ?? '').trim();
  if (!cleanSrc) {
    return Promise.resolve({
      dataUrl: '',
      width: DEFAULT_FALLBACK_WIDTH,
      height: DEFAULT_FALLBACK_HEIGHT,
      trimmed: false,
    });
  }

  const useCache =
    !options?.skipCache &&
    !options?.minExportWidth &&
    !options?.minExportHeight &&
    !options?.maxExportWidth &&
    !options?.maxExportHeight;

  if (useCache) {
    const cached = normalizedSignatureCache.get(cleanSrc);
    if (cached) {
      return cached;
    }
  }

  const task = processSignatureImageUncached(cleanSrc, options);
  if (useCache) {
    normalizedSignatureCache.set(cleanSrc, task);
  }
  return task;
}
