import {
  isSafeMediaUrl,
  normalizeAllowedPeriods,
  type CatalogServiceItem,
  type ServiceMediaItem,
} from './catalog';

export type ConveyorLayoutMode = 'hidden' | 'static' | 'conveyor';

/**
 * Define o modo de exibição da Esteira de Serviços conforme a quantidade de
 * serviços ativos cadastrados na Vitrine:
 * - 0 serviços: oculta discretamente;
 * - 1 a 2 serviços: exibição limpa/centralizada sem duplicação artificial;
 * - 3 ou mais serviços: esteira contínua com loop infinito.
 */
export function resolveConveyorLayoutMode(serviceCount: number): ConveyorLayoutMode {
  if (!Number.isFinite(serviceCount) || serviceCount <= 0) return 'hidden';
  if (serviceCount < 3) return 'static';
  return 'conveyor';
}

/**
 * Calcula o próximo índice em navegação manual circular (Voltar / Avançar).
 */
export function stepConveyorIndex(
  currentIndex: number,
  direction: -1 | 1,
  total: number,
): number {
  if (total <= 0) return 0;
  const safeCurrent = ((currentIndex % total) + total) % total;
  return (safeCurrent + direction + total) % total;
}

/**
 * Normaliza a resposta da RPC `client_list_showcase_services_fast()` (suporta
 * array direto, `{ services: [...] }` ou `{ items: [...] }`) para `CatalogServiceItem[]`.
 */
export function normalizeShowcaseServicesFastPayload(
  raw: unknown,
): CatalogServiceItem[] {
  let rows: unknown[] = [];
  if (Array.isArray(raw)) {
    rows = raw;
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.services)) {
      rows = obj.services;
    } else if (Array.isArray(obj.items)) {
      rows = obj.items;
    } else if (Array.isArray(obj.data)) {
      rows = obj.data;
    }
  }

  const normalized: CatalogServiceItem[] = [];
  for (const entry of rows) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!id || !name) continue;

    if (row.is_published === false || row.is_active === false) {
      continue;
    }

    const media: ServiceMediaItem[] = [];
    if (Array.isArray(row.media)) {
      for (let i = 0; i < row.media.length; i += 1) {
        const m = row.media[i] as Record<string, unknown> | null;
        if (!m || typeof m !== 'object') continue;
        const url =
          typeof m.media_url === 'string'
            ? m.media_url
            : typeof m.url === 'string'
              ? m.url
              : '';
        if (!url || !isSafeMediaUrl(url)) continue;
        media.push({
          id: typeof m.id === 'string' ? m.id : `${id}-media-${i}`,
          serviceId: id,
          mediaUrl: url,
          mediaType: m.media_type === 'video' || m.type === 'video' ? 'video' : 'image',
          sortOrder: typeof m.sort_order === 'number' ? m.sort_order : i,
        });
      }
    }

    const candidateImageUrl =
      (typeof row.cover_image_url === 'string' && row.cover_image_url) ||
      (typeof row.image_url === 'string' && row.image_url) ||
      (typeof row.cover_url === 'string' && row.cover_url) ||
      (typeof row.primary_image_url === 'string' && row.primary_image_url) ||
      (typeof row.thumbnail_url === 'string' && row.thumbnail_url) ||
      '';

    if (
      media.length === 0 &&
      candidateImageUrl &&
      isSafeMediaUrl(candidateImageUrl)
    ) {
      media.push({
        id: `${id}-cover`,
        serviceId: id,
        mediaUrl: candidateImageUrl,
        mediaType: 'image',
        sortOrder: 0,
      });
    }

    const priceNum = Number(row.price ?? 0);
    const durationNum = Number(row.duration_minutes ?? row.durationMinutes ?? 60);
    const bufferNum = Number(row.buffer_minutes ?? row.bufferMinutes ?? 15);
    const maintenanceRaw = row.maintenance_interval_days ?? row.maintenanceIntervalDays;

    normalized.push({
      id,
      categoryId:
        typeof row.category_id === 'string'
          ? row.category_id
          : typeof row.categoryId === 'string'
            ? row.categoryId
            : 'cat-nails',
      categoryName:
        typeof row.category_name === 'string'
          ? row.category_name
          : typeof row.categoryName === 'string'
            ? row.categoryName
            : 'Nail Design',
      categorySlug:
        typeof row.category_slug === 'string'
          ? row.category_slug
          : typeof row.categorySlug === 'string'
            ? row.categorySlug
            : 'nail-design',
      name,
      description:
        typeof row.description === 'string' ? row.description : '',
      price: Number.isFinite(priceNum) ? Math.max(0, priceNum) : 0,
      durationMinutes:
        Number.isFinite(durationNum) && durationNum > 0 ? durationNum : 60,
      bufferMinutes:
        Number.isFinite(bufferNum) && bufferNum >= 0 ? bufferNum : 15,
      allowedPeriods: normalizeAllowedPeriods(
        Array.isArray(row.allowed_periods)
          ? (row.allowed_periods as string[])
          : Array.isArray(row.allowedPeriods)
            ? (row.allowedPeriods as string[])
            : null,
      ),
      isPublished: true,
      isFeatured: row.is_featured === true || row.isFeatured === true,
      maintenanceIntervalDays:
        typeof maintenanceRaw === 'number' && Number.isFinite(maintenanceRaw)
          ? maintenanceRaw
          : null,
      media,
    });
  }

  return normalized;
}

/**
 * Formata a duração do serviço para exibição compacta no card da esteira.
 */
export function formatServiceDurationShort(durationMinutes: number): string {
  const mins = Math.max(15, Math.round(durationMinutes || 60));
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${hours}h` : `${hours}h${String(rem).padStart(2, '0')}`;
}
