export const MAX_COMPRESSED_IMAGE_BYTES = 500 * 1024; // < 500KB obrigatório pela Etapa 2
export const MAX_STORAGE_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB limite do bucket Supabase Storage

export const ALLOWED_IMAGE_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const ALLOWED_VIDEO_MIMES = ['video/mp4', 'video/webm'] as const;

export interface PreparedMediaPayload {
  readonly mediaType: 'image' | 'video';
  readonly mimeType: string;
  readonly file: File;
  readonly previewUrl: string;
  readonly base64: string | null;
  readonly originalBytes: number;
  readonly finalBytes: number;
  readonly savingsPercent: number;
  readonly width?: number;
  readonly height?: number;
}

/**
 * Calcula dimensões alvo mantendo proporção exata sem ultrapassar o lado máximo.
 */
export function computeTargetDimensions(
  width: number,
  height: number,
  maxDimension: number,
): { readonly width: number; readonly height: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const safeMax = Math.max(64, Math.round(maxDimension));

  if (safeW <= safeMax && safeH <= safeMax) {
    return { width: safeW, height: safeH };
  }

  if (safeW >= safeH) {
    const scale = safeMax / safeW;
    return {
      width: safeMax,
      height: Math.max(1, Math.round(safeH * scale)),
    };
  }

  const scale = safeMax / safeH;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: safeMax,
  };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Falha ao converter arquivo para envio.'));
      }
    };
    reader.onerror = () => reject(new Error('Falha na leitura do arquivo.'));
    reader.readAsDataURL(blob);
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function decodeImageSource(
  file: File,
): Promise<{
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  readonly cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => bitmap.close(),
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () =>
        reject(new Error('Não foi possível decodificar a imagem selecionada.'));
      element.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Comprime automaticamente imagens no navegador usando HTML5 Canvas para < 500KB
 * antes de enviar ao Supabase Storage, reduzindo tráfego e preservando cota gratuita.
 */
export async function compressImageInBrowser(
  file: File,
  maxBytes = MAX_COMPRESSED_IMAGE_BYTES,
): Promise<PreparedMediaPayload> {
  if (
    !ALLOWED_IMAGE_MIMES.includes(
      file.type as (typeof ALLOWED_IMAGE_MIMES)[number],
    )
  ) {
    throw new Error('Formato de imagem inválido. Utilize JPG, PNG ou WebP.');
  }

  const decoded = await decodeImageSource(file);
  try {
    const dimensionSteps = [1440, 1200, 960, 760, 600];
    const qualitySteps = [0.84, 0.74, 0.64, 0.54, 0.44, 0.36];
    const preferredMimes: readonly ('image/webp' | 'image/jpeg')[] = [
      'image/webp',
      'image/jpeg',
    ];

    let bestBlob: Blob | null = null;
    let bestWidth = decoded.width;
    let bestHeight = decoded.height;
    let bestMime = 'image/webp';

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D indisponível neste navegador.');
    }

    outerLoop: for (const maxDim of dimensionSteps) {
      const target = computeTargetDimensions(
        decoded.width,
        decoded.height,
        maxDim,
      );
      canvas.width = target.width;
      canvas.height = target.height;
      ctx.clearRect(0, 0, target.width, target.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);

      for (const mime of preferredMimes) {
        for (const quality of qualitySteps) {
          const blob = await canvasToBlob(canvas, mime, quality);
          if (!blob) continue;

          // Se o navegador não suporta WebP, toBlob retorna image/png silenciosamente
          if (mime === 'image/webp' && blob.type !== 'image/webp') {
            break;
          }

          if (!bestBlob || blob.size < bestBlob.size) {
            bestBlob = blob;
            bestWidth = target.width;
            bestHeight = target.height;
            bestMime = blob.type || mime;
          }

          if (blob.size <= maxBytes) {
            bestBlob = blob;
            bestWidth = target.width;
            bestHeight = target.height;
            bestMime = blob.type || mime;
            break outerLoop;
          }
        }
      }
    }

    if (!bestBlob) {
      throw new Error('Não foi possível comprimir a imagem selecionada.');
    }
    if (bestBlob.size > maxBytes) {
      throw new Error(
        'A imagem permaneceu acima de 500 KB após compressão. Escolha uma foto menor.',
      );
    }

    const ext = bestMime === 'image/webp' ? 'webp' : 'jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'servico';
    const compressedFile = new File([bestBlob], `${baseName}.${ext}`, {
      type: bestMime,
      lastModified: Date.now(),
    });

    const dataUrl = await blobToDataUrl(bestBlob);
    const commaIdx = dataUrl.indexOf(',');
    const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;

    const savingsPercent =
      file.size > 0
        ? Math.max(0, Math.round((1 - bestBlob.size / file.size) * 100))
        : 0;

    return {
      mediaType: 'image',
      mimeType: bestMime,
      file: compressedFile,
      previewUrl: dataUrl,
      base64,
      originalBytes: file.size,
      finalBytes: bestBlob.size,
      savingsPercent,
      width: bestWidth,
      height: bestHeight,
    };
  } finally {
    decoded.cleanup();
  }
}

export async function prepareMediaFileForUpload(
  file: File,
): Promise<PreparedMediaPayload> {
  if (
    ALLOWED_IMAGE_MIMES.includes(
      file.type as (typeof ALLOWED_IMAGE_MIMES)[number],
    )
  ) {
    return compressImageInBrowser(file, MAX_COMPRESSED_IMAGE_BYTES);
  }

  if (
    ALLOWED_VIDEO_MIMES.includes(
      file.type as (typeof ALLOWED_VIDEO_MIMES)[number],
    )
  ) {
    if (file.size > MAX_STORAGE_UPLOAD_BYTES) {
      throw new Error(
        'O vídeo excede o limite máximo de 5 MB do plano gratuito.',
      );
    }

    const previewUrl = URL.createObjectURL(file);
    return {
      mediaType: 'video',
      mimeType: file.type,
      file,
      previewUrl,
      base64: null,
      originalBytes: file.size,
      finalBytes: file.size,
      savingsPercent: 0,
    };
  }

  throw new Error(
    'Formato não suportado. Envie imagens (JPG, PNG, WebP) ou vídeos curtos (MP4, WebM até 5 MB).',
  );
}
