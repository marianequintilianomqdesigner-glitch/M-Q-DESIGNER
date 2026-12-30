import {
  isSafeMediaUrl,
  normalizeAllowedPeriods,
  type CatalogServiceItem,
  type ServiceMediaItem,
} from './catalog';

export type ConveyorLayoutMode = 'hidden' | 'static' | 'conveyor';

export const CONVEYOR_DRAG_THRESHOLD_PX = 8;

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
 * Envolve suavemente qualquer deslocamento horizontal (positivo ou negativo)
 * para dentro da janela de loop infinito `[0, halfWidth)`.
 */
export function wrapConveyorScrollOffset(
  offset: number,
  halfWidth: number,
): number {
  if (!Number.isFinite(halfWidth) || halfWidth <= 0) return 0;
  if (!Number.isFinite(offset)) return 0;
  const mod = offset % halfWidth;
  return mod < 0 ? mod + halfWidth : mod;
}

/**
 * Determina se um movimento horizontal de ponteiro/dedo caracteriza arraste
 * (swipe/drag) em vez de um clique/toque simples para pausar o serviço.
 */
export function isConveyorDragGesture(
  deltaX: number,
  thresholdPx: number = CONVEYOR_DRAG_THRESHOLD_PX,
): boolean {
  return Math.abs(deltaX) >= Math.max(1, thresholdPx);
}

/**
 * Avança o índice do carrossel automático de fotos dentro de cada card de serviço.
 */
export function getNextMediaSlideIndex(
  currentIndex: number,
  total: number,
): number {
  if (!Number.isFinite(total) || total <= 1) return 0;
  const safeCurrent = Number.isFinite(currentIndex)
    ? ((Math.floor(currentIndex) % total) + total) % total
    : 0;
  return (safeCurrent + 1) % total;
}

export interface RawShowcaseMediaRow {
  readonly id?: string | null;
  readonly service_id?: string | null;
  readonly media_url?: string | null;
  readonly media_type?: string | null;
  readonly sort_order?: number | null;
}

/**
 * Hidrata todas as fotos válidas de `service_media` na lista de serviços da esteira,
 * removendo duplicatas e preservando a capa original caso não haja linhas extras.
 */
export function mergeServiceMediaIntoShowcaseList(
  services: readonly CatalogServiceItem[],
  rawMediaRows: readonly RawShowcaseMediaRow[],
): CatalogServiceItem[] {
  if (services.length === 0 || rawMediaRows.length === 0) {
    return [...services];
  }

  const byService = new Map<string, ServiceMediaItem[]>();
  const seen = new Set<string>();

  for (let i = 0; i < rawMediaRows.length; i += 1) {
    const row = rawMediaRows[i];
    const serviceId =
      typeof row?.service_id === 'string' ? row.service_id.trim() : '';
    const url =
      typeof row?.media_url === 'string' ? row.media_url.trim() : '';
    if (!serviceId || !url || !isSafeMediaUrl(url)) continue;

    const dedupeKey = `${serviceId}::${url}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const bucket = byService.get(serviceId) ?? [];
    bucket.push({
      id:
        typeof row.id === 'string' && row.id.trim().length > 0
          ? row.id.trim()
          : `${serviceId}-media-${bucket.length}`,
      serviceId,
      mediaUrl: url,
      mediaType: row.media_type === 'video' ? 'video' : 'image',
      sortOrder: typeof row.sort_order === 'number' ? row.sort_order : bucket.length,
    });
    byService.set(serviceId, bucket);
  }

  for (const list of byService.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder);
  }

  return services.map((service) => {
    const hydrated = byService.get(service.id);
    if (!hydrated || hydrated.length === 0) {
      return service;
    }

    // Garante que a capa inicial (se existir e não estiver nas linhas) também não se perca
    const existingUrls = new Set(hydrated.map((m) => m.mediaUrl));
    const extras = service.media.filter((m) => !existingUrls.has(m.mediaUrl));
    return {
      ...service,
      media: [...hydrated, ...extras],
    };
  });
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
    const seenUrls = new Set<string>();
    const appendImageUrl = (
      rawUrl: unknown,
      fallbackId: string,
      sortOrder: number,
      mediaType: 'image' | 'video' = 'image',
    ) => {
      if (typeof rawUrl !== 'string') return;
      const trimmed = rawUrl.trim();
      if (!trimmed || !isSafeMediaUrl(trimmed) || seenUrls.has(trimmed)) return;
      seenUrls.add(trimmed);
      media.push({
        id: fallbackId,
        serviceId: id,
        mediaUrl: trimmed,
        mediaType,
        sortOrder,
      });
    };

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
        appendImageUrl(
          url,
          typeof m.id === 'string' ? m.id : `${id}-media-${i}`,
          typeof m.sort_order === 'number' ? m.sort_order : i,
          m.media_type === 'video' || m.type === 'video' ? 'video' : 'image',
        );
      }
    }

    const extraUrlLists = [
      ...(Array.isArray(row.images) ? row.images : []),
      ...(Array.isArray(row.gallery_urls) ? row.gallery_urls : []),
    ];
    for (let i = 0; i < extraUrlLists.length; i += 1) {
      const item = extraUrlLists[i];
      const url =
        typeof item === 'string'
          ? item
          : item && typeof item === 'object'
            ? ((item as Record<string, unknown>).media_url ??
                (item as Record<string, unknown>).url)
            : null;
      appendImageUrl(url, `${id}-img-${i}`, media.length + i, 'image');
    }

    const candidateImageUrl =
      (typeof row.cover_image_url === 'string' && row.cover_image_url) ||
      (typeof row.image_url === 'string' && row.image_url) ||
      (typeof row.cover_url === 'string' && row.cover_url) ||
      (typeof row.primary_image_url === 'string' && row.primary_image_url) ||
      (typeof row.thumbnail_url === 'string' && row.thumbnail_url) ||
      '';

    if (candidateImageUrl) {
      appendImageUrl(candidateImageUrl, `${id}-cover`, 0, 'image');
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
