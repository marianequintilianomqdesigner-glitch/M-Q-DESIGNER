export type ServicePeriod = 'morning' | 'afternoon' | 'night';

export interface ServiceCategoryItem {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface ServiceMediaItem {
  readonly id: string;
  readonly serviceId: string;
  readonly mediaUrl: string;
  readonly mediaType: 'image' | 'video';
  readonly sortOrder: number;
}

export interface CatalogServiceItem {
  readonly id: string;
  readonly categoryId: string | null;
  readonly categorySlug: string;
  readonly categoryName: string;
  readonly name: string;
  readonly description: string;
  readonly price: number;
  readonly durationMinutes: number;
  readonly bufferMinutes: number;
  readonly allowedPeriods: readonly ServicePeriod[];
  readonly isPublished: boolean;
  readonly isFeatured: boolean;
  /** Ordem de exibição na vitrine (services.sort_order). */
  readonly sortOrder?: number;
  readonly maintenanceIntervalDays?: number | null;
  readonly media: readonly ServiceMediaItem[];
}

export interface PendingBookingIntent {
  readonly serviceId: string;
  readonly serviceName: string;
  readonly categoryName: string;
  readonly price: number;
  readonly durationMinutes: number;
  readonly allowedPeriods: readonly ServicePeriod[];
  readonly coverUrl: string | null;
}

export interface ServiceDraftInput {
  readonly name: string;
  readonly categoryId: string;
  readonly description: string;
  readonly price: number;
  readonly durationMinutes: number;
  readonly bufferMinutes: number;
  readonly allowedPeriods: readonly ServicePeriod[];
  readonly isPublished: boolean;
  readonly isFeatured: boolean;
  readonly maintenanceIntervalDays?: number | null;
}

export const ALL_SERVICE_PERIODS: readonly ServicePeriod[] = [
  'morning',
  'afternoon',
  'night',
];

export const PERIOD_LABELS: Record<ServicePeriod, string> = {
  morning: 'Manhã',
  afternoon: 'Tarde',
  night: 'Noite',
};

export const SERVICE_PERIOD_LABELS: Record<ServicePeriod, string> = PERIOD_LABELS;

export const OFFICIAL_CATEGORIES: readonly ServiceCategoryItem[] = [
  { id: 'cat-manicure', name: 'Manicure', slug: 'manicure', sortOrder: 1, isActive: true },
  { id: 'cat-pedicure', name: 'Pedicure', slug: 'pedicure', sortOrder: 2, isActive: true },
  { id: 'cat-trancas', name: 'Tranças', slug: 'trancas', sortOrder: 3, isActive: true },
  { id: 'cat-cabelo', name: 'Cabelo', slug: 'cabelo', sortOrder: 4, isActive: true },
];

export const BOOKING_INTENT_STORAGE_KEY = 'mq_pending_booking_intent_v1';

const brlFormatter = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatPriceBRL(value: number | string | null | undefined): string {
  const numeric = typeof value === 'number' ? value : Number(value);
  const safe = Number.isFinite(numeric) && numeric >= 0 ? numeric : 0;
  return brlFormatter.format(safe);
}

export function formatDuration(minutes: number): string {
  const safe = Math.max(1, Math.round(Number.isFinite(minutes) ? minutes : 0));
  if (safe < 60) {
    return `${safe} min`;
  }
  const hours = Math.floor(safe / 60);
  const remainder = safe % 60;
  if (remainder === 0) {
    return `${hours}h`;
  }
  return `${hours}h ${remainder}min`;
}

export function normalizeAllowedPeriods(
  periods: readonly string[] | null | undefined,
): ServicePeriod[] {
  if (!Array.isArray(periods) || periods.length === 0) {
    return ['morning', 'afternoon', 'night'];
  }
  const allowed = new Set<ServicePeriod>();
  for (const item of periods) {
    if (item === 'morning' || item === 'afternoon' || item === 'night') {
      allowed.add(item);
    }
  }
  return allowed.size > 0
    ? ALL_SERVICE_PERIODS.filter((period) => allowed.has(period))
    : ['morning', 'afternoon', 'night'];
}

export function filterServicesByCategory(
  services: readonly CatalogServiceItem[],
  categorySlug: string,
  searchQuery = '',
): CatalogServiceItem[] {
  const normalizedSlug = categorySlug.trim().toLowerCase();
  const normalizedQuery = searchQuery.trim().toLowerCase();

  return services
    .filter((service) => {
      if (
        normalizedSlug &&
        normalizedSlug !== 'all' &&
        normalizedSlug !== 'todos' &&
        service.categorySlug.toLowerCase() !== normalizedSlug
      ) {
        return false;
      }

      if (normalizedQuery) {
        const haystack =
          `${service.name} ${service.description} ${service.categoryName}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) {
          return false;
        }
      }

      return true;
    })
    .sort((a, b) => {
      if (a.isFeatured !== b.isFeatured) {
        return a.isFeatured ? -1 : 1;
      }
      return a.name.localeCompare(b.name, 'pt-BR');
    });
}

/**
 * Filtro administrativo com ordenação estável por nome e identificador.
 * Nunca reordena por `isFeatured` ou `isPublished`, evitando que alternar
 * "Destacar" faça uma linha saltar e pareça ativar outro serviço.
 */
export function filterAdminServices(
  services: readonly CatalogServiceItem[],
  categorySlug: string,
  searchQuery = '',
): CatalogServiceItem[] {
  const normalizedSlug = categorySlug.trim().toLowerCase();
  const normalizedQuery = searchQuery.trim().toLowerCase();

  return services
    .filter((service) => {
      if (
        normalizedSlug &&
        normalizedSlug !== 'all' &&
        normalizedSlug !== 'todos' &&
        service.categorySlug.toLowerCase() !== normalizedSlug
      ) {
        return false;
      }

      if (normalizedQuery) {
        const haystack =
          `${service.name} ${service.description} ${service.categoryName}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) {
          return false;
        }
      }

      return true;
    })
    .sort((a, b) => {
      const nameDiff = a.name.localeCompare(b.name, 'pt-BR');
      if (nameDiff !== 0) return nameDiff;
      return a.id.localeCompare(b.id);
    });
}

export function validateServiceDraft(input: ServiceDraftInput): {
  readonly valid: boolean;
  readonly error?: string;
} {
  if (input.name.trim().length < 3) {
    return {
      valid: false,
      error: 'Informe um nome de serviço com pelo menos 3 caracteres.',
    };
  }
  if (!input.categoryId.trim()) {
    return {
      valid: false,
      error: 'Selecione a categoria do serviço.',
    };
  }
  if (!Number.isFinite(input.price) || input.price < 0) {
    return {
      valid: false,
      error: 'Informe um preço válido (igual ou maior que R$ 0,00).',
    };
  }
  if (!Number.isFinite(input.durationMinutes) || input.durationMinutes <= 0) {
    return {
      valid: false,
      error: 'A duração média deve ser maior que zero minutos.',
    };
  }
  if (!Number.isFinite(input.bufferMinutes) || input.bufferMinutes < 0) {
    return {
      valid: false,
      error: 'O intervalo de tolerância (buffer) não pode ser negativo.',
    };
  }
  if (!Array.isArray(input.allowedPeriods) || input.allowedPeriods.length === 0) {
    return {
      valid: false,
      error: 'Selecione ao menos um período autorizado (Manhã, Tarde ou Noite).',
    };
  }
  if (
    input.maintenanceIntervalDays !== undefined &&
    input.maintenanceIntervalDays !== null
  ) {
    const days = Number(input.maintenanceIntervalDays);
    if (!Number.isInteger(days) || days < 5 || days > 90) {
      return {
        valid: false,
        error:
          'O intervalo de manutenção deve ficar entre 5 e 90 dias (ou ficar vazio para desativar).',
      };
    }
  }
  return { valid: true };
}

export function isSafeMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;

  // Permite assets locais gerados pelo bundler (/assets/..., /src/assets/...)
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return true;
  }

  // Permite data URLs estritamente para pré-visualização local de imagem
  if (/^data:image\/(webp|jpeg|jpg|png);base64,/i.test(trimmed)) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface ResolveCarouselMediaOptions {
  readonly allowVideo?: boolean;
  readonly maxItems?: number;
  readonly failedIds?: Readonly<Record<string, boolean>>;
}

/**
 * Filtra, deduplica e ordena mídias reais válidas de um serviço.
 * Remove URLs vazias/inválidas e itens que falharam ao carregar (`failedIds`),
 * garantindo que nenhum placeholder apareça quando houver fotos reais válidas.
 */
export function resolveValidCarouselMedia(
  media: readonly ServiceMediaItem[],
  options: ResolveCarouselMediaOptions = {},
): ServiceMediaItem[] {
  const { allowVideo = true, maxItems, failedIds } = options;
  const failedUrls = new Set<string>();
  if (failedIds) {
    for (const item of media) {
      if (item && failedIds[item.id] && typeof item.mediaUrl === 'string') {
        const trimmed = item.mediaUrl.trim();
        if (trimmed) failedUrls.add(trimmed);
      }
    }
  }

  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const valid: ServiceMediaItem[] = [];

  for (const item of media) {
    if (!item || typeof item.mediaUrl !== 'string') continue;
    const normalizedUrl = item.mediaUrl.trim();
    if (!normalizedUrl || !isSafeMediaUrl(normalizedUrl)) continue;
    if (!allowVideo && item.mediaType === 'video') continue;
    if ((failedIds && failedIds[item.id]) || failedUrls.has(normalizedUrl)) {
      continue;
    }
    if (seenIds.has(item.id) || seenUrls.has(normalizedUrl)) continue;

    seenIds.add(item.id);
    seenUrls.add(normalizedUrl);
    valid.push(
      normalizedUrl === item.mediaUrl
        ? item
        : { ...item, mediaUrl: normalizedUrl },
    );
  }

  if (typeof maxItems === 'number' && maxItems > 0) {
    return valid.slice(0, maxItems);
  }
  return valid;
}

export interface PortfolioGalleryAlbum {
  readonly serviceId: string;
  readonly serviceName: string;
  readonly categoryName: string;
  readonly coverUrl: string;
  readonly coverMediaId: string;
  readonly photos: readonly ServiceMediaItem[];
  readonly photoCount: number;
  readonly service: CatalogServiceItem;
}

/**
 * Agrupa automaticamente as fotos reais de cada serviço em pastas individuais.
 * - Cada serviço com ao menos 1 foto válida gera uma pasta com o nome do serviço.
 * - A primeira foto (menor `sortOrder`) é sempre a capa da pasta.
 * - Serviços sem fotos válidas não geram pastas nem placeholders.
 */
export function buildPortfolioGalleryAlbums(
  services: readonly CatalogServiceItem[],
  options: { readonly failedIds?: Readonly<Record<string, boolean>> } = {},
): PortfolioGalleryAlbum[] {
  const albums: PortfolioGalleryAlbum[] = [];

  for (const service of services) {
    if (!service || !Array.isArray(service.media) || service.media.length === 0) {
      continue;
    }

    const orderedMedia = [...service.media].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
    );
    const photos = resolveValidCarouselMedia(orderedMedia, {
      allowVideo: false,
      failedIds: options.failedIds,
    });
    if (photos.length === 0) continue;

    const cover = photos[0]!;
    albums.push({
      serviceId: service.id,
      serviceName: service.name,
      categoryName: service.categoryName,
      coverUrl: cover.mediaUrl,
      coverMediaId: cover.id,
      photos,
      photoCount: photos.length,
      service,
    });
  }

  return albums;
}

export function buildBookingIntentFromService(
  service: CatalogServiceItem,
): PendingBookingIntent {
  const firstImage = resolveValidCarouselMedia(service.media, {
    allowVideo: false,
  })[0];
  return {
    serviceId: service.id,
    serviceName: service.name,
    categoryName: service.categoryName,
    price: service.price,
    durationMinutes: service.durationMinutes,
    allowedPeriods: [...service.allowedPeriods],
    coverUrl: firstImage?.mediaUrl ?? null,
  };
}

export function serializeBookingIntent(intent: PendingBookingIntent): string {
  return JSON.stringify(intent);
}

export function parseBookingIntent(
  raw: string | null | undefined,
): PendingBookingIntent | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingBookingIntent>;
    if (
      typeof parsed.serviceId !== 'string' ||
      !parsed.serviceId.trim() ||
      typeof parsed.serviceName !== 'string' ||
      !parsed.serviceName.trim() ||
      typeof parsed.price !== 'number' ||
      !Number.isFinite(parsed.price) ||
      typeof parsed.durationMinutes !== 'number' ||
      !Number.isFinite(parsed.durationMinutes)
    ) {
      return null;
    }

    const coverUrl =
      typeof parsed.coverUrl === 'string' && isSafeMediaUrl(parsed.coverUrl)
        ? parsed.coverUrl
        : null;

    return {
      serviceId: parsed.serviceId,
      serviceName: parsed.serviceName,
      categoryName:
        typeof parsed.categoryName === 'string' ? parsed.categoryName : '',
      price: parsed.price,
      durationMinutes: parsed.durationMinutes,
      allowedPeriods: normalizeAllowedPeriods(parsed.allowedPeriods),
      coverUrl,
    };
  } catch {
    return null;
  }
}

export function saveBookingIntentToSession(
  intent: PendingBookingIntent | null,
): void {
  if (typeof window === 'undefined') return;
  try {
    if (!intent) {
      window.sessionStorage.removeItem(BOOKING_INTENT_STORAGE_KEY);
      return;
    }
    window.sessionStorage.setItem(
      BOOKING_INTENT_STORAGE_KEY,
      serializeBookingIntent(intent),
    );
  } catch {
    // Fallback silencioso caso sessionStorage esteja indisponível
  }
}

export function loadBookingIntentFromSession(): PendingBookingIntent | null {
  if (typeof window === 'undefined') return null;
  try {
    return parseBookingIntent(
      window.sessionStorage.getItem(BOOKING_INTENT_STORAGE_KEY),
    );
  } catch {
    return null;
  }
}
