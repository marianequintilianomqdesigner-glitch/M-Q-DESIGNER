export const SERVER_MAX_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB (bucket limit)
export const SERVER_MAX_IMAGE_BYTES = 500 * 1024; // 500 KB (Etapa 2 compressed image target)

export type AllowedMediaMime =
  | 'image/webp'
  | 'image/jpeg'
  | 'image/png'
  | 'video/mp4'
  | 'video/webm';

export const ALLOWED_BUCKETS = ['service-media', 'portfolio-media'] as const;
export type AllowedMediaBucket = (typeof ALLOWED_BUCKETS)[number];

const MIME_TO_EXT: Record<AllowedMediaMime, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

export function extensionForMediaMime(mime: AllowedMediaMime): string {
  return MIME_TO_EXT[mime];
}

export function mediaTypeFromMime(mime: AllowedMediaMime): 'image' | 'video' {
  return mime.startsWith('video/') ? 'video' : 'image';
}

export function isAllowedMediaMime(value: string): value is AllowedMediaMime {
  return value in MIME_TO_EXT;
}

export function isAllowedMediaBucket(value: string): value is AllowedMediaBucket {
  return (ALLOWED_BUCKETS as readonly string[]).includes(value);
}

/**
 * Inspeciona magic bytes reais do buffer binário para impedir spoofing de extensão/MIME.
 */
export function detectMediaMimeFromBuffer(
  buffer: Buffer,
): AllowedMediaMime | null {
  if (buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // WebM / EBML: 1A 45 DF A3
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return 'video/webm';
  }

  // MP4 / ISO BMFF: ....ftyp
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'video/mp4';
  }

  return null;
}

export interface ValidatedServiceFields {
  readonly name: string;
  readonly category_id: string | null;
  readonly description: string | null;
  readonly price: number;
  readonly duration_minutes: number;
  readonly buffer_minutes: number;
  readonly allowed_periods: ('morning' | 'afternoon' | 'night')[];
  readonly is_published: boolean;
  readonly is_featured: boolean;
  readonly maintenance_interval_days: number | null;
}

const VALID_PERIODS = new Set(['morning', 'afternoon', 'night']);

export function validateServiceWritePayload(
  raw: Record<string, unknown>,
  options: { readonly partial?: boolean } = {},
):
  | { readonly ok: true; readonly fields: Partial<ValidatedServiceFields> }
  | { readonly ok: false; readonly error: string } {
  const fields: {
    -readonly [K in keyof ValidatedServiceFields]?: ValidatedServiceFields[K];
  } = {};
  const partial = Boolean(options.partial);

  if (!partial || 'name' in raw) {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (name.length < 3 || name.length > 140) {
      return {
        ok: false,
        error: 'O nome do serviço deve ter entre 3 e 140 caracteres.',
      };
    }
    fields.name = name;
  }

  if (!partial || 'categoryId' in raw) {
    const categoryId =
      typeof raw.categoryId === 'string' && raw.categoryId.trim()
        ? raw.categoryId.trim()
        : null;
    if (!partial && !categoryId) {
      return { ok: false, error: 'Selecione uma categoria válida.' };
    }
    fields.category_id = categoryId;
  }

  if (!partial || 'description' in raw) {
    const desc =
      typeof raw.description === 'string'
        ? raw.description.trim().slice(0, 600)
        : '';
    fields.description = desc.length > 0 ? desc : null;
  }

  if (!partial || 'price' in raw) {
    const price = Number(raw.price);
    if (!Number.isFinite(price) || price < 0 || price > 99_999.99) {
      return { ok: false, error: 'Informe um preço válido em Reais.' };
    }
    fields.price = Math.round(price * 100) / 100;
  }

  if (!partial || 'durationMinutes' in raw) {
    const duration = Math.round(Number(raw.durationMinutes));
    if (!Number.isFinite(duration) || duration <= 0 || duration > 720) {
      return {
        ok: false,
        error: 'A duração do serviço deve estar entre 1 e 720 minutos.',
      };
    }
    fields.duration_minutes = duration;
  }

  if (!partial || 'bufferMinutes' in raw) {
    const buffer =
      raw.bufferMinutes === undefined || raw.bufferMinutes === null
        ? 15
        : Math.round(Number(raw.bufferMinutes));
    if (!Number.isFinite(buffer) || buffer < 0 || buffer > 180) {
      return {
        ok: false,
        error: 'O intervalo de tolerância (buffer) deve estar entre 0 e 180 minutos.',
      };
    }
    fields.buffer_minutes = buffer;
  }

  if (!partial || 'allowedPeriods' in raw) {
    const rawPeriods = Array.isArray(raw.allowedPeriods)
      ? raw.allowedPeriods.filter(
          (item): item is 'morning' | 'afternoon' | 'night' =>
            typeof item === 'string' && VALID_PERIODS.has(item),
        )
      : [];
    const uniquePeriods = Array.from(new Set(rawPeriods));
    if (uniquePeriods.length === 0) {
      return {
        ok: false,
        error: 'Informe ao menos um período autorizado (Manhã, Tarde ou Noite).',
      };
    }
    fields.allowed_periods = uniquePeriods;
  }

  if (!partial || 'isPublished' in raw) {
    fields.is_published =
      typeof raw.isPublished === 'boolean' ? raw.isPublished : true;
  }

  if (!partial || 'isFeatured' in raw) {
    fields.is_featured =
      typeof raw.isFeatured === 'boolean' ? raw.isFeatured : false;
  }

  if (!partial || 'maintenanceIntervalDays' in raw) {
    const rawVal = raw.maintenanceIntervalDays;
    if (rawVal === undefined || rawVal === null || rawVal === '') {
      fields.maintenance_interval_days = null;
    } else {
      const days = Math.round(Number(rawVal));
      if (!Number.isFinite(days) || days < 5 || days > 90) {
        return {
          ok: false,
          error:
            'O intervalo de manutenção deve estar entre 5 e 90 dias (ou ficar em branco).',
        };
      }
      fields.maintenance_interval_days = days;
    }
  }

  if (Object.keys(fields).length === 0) {
    return { ok: false, error: 'Nenhum campo válido informado para atualização.' };
  }

  return { ok: true, fields };
}
