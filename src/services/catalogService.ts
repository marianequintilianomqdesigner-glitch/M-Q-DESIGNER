import { PREVIEW_CATEGORIES, PREVIEW_SERVICES } from '../data/previewCatalog';
import {
  bootstrapSupabaseClient,
  getSupabaseClient,
} from '../lib/supabase';
import {
  isSafeMediaUrl,
  normalizeAllowedPeriods,
  OFFICIAL_CATEGORIES,
  type CatalogServiceItem,
  type ServiceCategoryItem,
  type ServiceDraftInput,
  type ServiceMediaItem,
} from '../utils/catalog';
import {
  ensureAuthenticatedSupabaseSession,
  normalizePayload,
  translateSupabaseError,
} from '../lib/safeSupabaseCall';
import type { PreparedMediaPayload } from '../utils/imageCompression';
import {
  buildAuthenticatedHeaders,
  notifyIfAdminUnauthorized,
} from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  fetchWithCache,
  invalidateQueryCache,
  peekCachedValue,
} from '../utils/queryCache';
import {
  getOrCreateSmartInFlight,
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../store/smartDataCache';
import {
  mergeServiceMediaIntoShowcaseList,
  normalizeShowcaseServicesFastPayload,
} from '../utils/showcaseConveyor';

const PUBLIC_CATALOG_CACHE_KEY = 'catalog:public';
const ADMIN_CATALOG_CACHE_KEY = 'catalog:admin';
export const SHOWCASE_SERVICES_CACHE_KEY = 'showcase_services';

function invalidateCatalogCaches(): void {
  invalidateQueryCache('catalog:');
  invalidateSmartCache([
    'services',
    'showcase',
    'showcase_services',
    'dashboard',
    'public:catalog',
    'catalog:',
  ]);
}

export interface PublicCatalogPayload {
  readonly categories: ServiceCategoryItem[];
  readonly services: CatalogServiceItem[];
  readonly featuredServices: CatalogServiceItem[];
  readonly source: 'supabase' | 'preview';
}

export interface AdminCatalogPayload {
  readonly categories: ServiceCategoryItem[];
  readonly services: CatalogServiceItem[];
}

export function peekCachedPublicCatalog(): PublicCatalogPayload | undefined {
  return peekCachedValue<PublicCatalogPayload>(PUBLIC_CATALOG_CACHE_KEY);
}

export function peekCachedAdminCatalog(
  _sessionToken?: string | null,
): AdminCatalogPayload | undefined {
  return peekCachedValue<AdminCatalogPayload>(ADMIN_CATALOG_CACHE_KEY);
}

interface RawCategoryRow {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly sort_order: number | null;
  readonly is_active: boolean | null;
}

interface RawServiceRow {
  readonly id: string;
  readonly category_id: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly price: number | string;
  readonly duration_minutes: number;
  readonly buffer_minutes: number | null;
  readonly allowed_periods: string[] | null;
  readonly is_published: boolean | null;
  readonly is_featured: boolean | null;
  readonly sort_order?: number | null;
  readonly maintenance_interval_days?: number | null;
}

interface RawMediaRow {
  readonly id: string;
  readonly service_id: string | null;
  readonly media_url: string;
  readonly media_type: 'image' | 'video' | null;
  readonly sort_order: number | null;
}

function hydrateCatalog(
  rawCategories: readonly RawCategoryRow[],
  rawServices: readonly RawServiceRow[],
  rawMedia: readonly RawMediaRow[],
): {
  readonly categories: ServiceCategoryItem[];
  readonly services: CatalogServiceItem[];
} {
  const categories: ServiceCategoryItem[] =
    rawCategories.length > 0
      ? rawCategories
          .map((cat) => ({
            id: cat.id,
            name: cat.name,
            slug: cat.slug,
            sortOrder: cat.sort_order ?? 0,
            isActive: cat.is_active !== false,
          }))
          .sort((a, b) => a.sortOrder - b.sortOrder)
      : [...OFFICIAL_CATEGORIES];

  const categoryById = new Map<string, ServiceCategoryItem>();
  for (const cat of categories) {
    categoryById.set(cat.id, cat);
  }

  const mediaByService = new Map<string, ServiceMediaItem[]>();
  const seenMediaKeys = new Set<string>();
  for (const item of rawMedia) {
    if (!item.service_id || typeof item.media_url !== 'string') continue;
    const trimmedUrl = item.media_url.trim();
    if (!isSafeMediaUrl(trimmedUrl)) continue;
    const dedupeKey = `${item.service_id}::${trimmedUrl}`;
    if (seenMediaKeys.has(dedupeKey)) continue;
    seenMediaKeys.add(dedupeKey);
    const list = mediaByService.get(item.service_id) ?? [];
    list.push({
      id: item.id,
      serviceId: item.service_id,
      mediaUrl: trimmedUrl,
      mediaType: item.media_type === 'video' ? 'video' : 'image',
      sortOrder: item.sort_order ?? 0,
    });
    mediaByService.set(item.service_id, list);
  }

  for (const list of mediaByService.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder);
  }

  const services: CatalogServiceItem[] = rawServices.map((svc) => {
    const cat = svc.category_id ? categoryById.get(svc.category_id) : undefined;
    return {
      id: svc.id,
      categoryId: svc.category_id,
      categorySlug: cat?.slug ?? 'manicure',
      categoryName: cat?.name ?? 'Serviço',
      name: svc.name,
      description: svc.description ?? '',
      price: Number(svc.price) || 0,
      durationMinutes: Number(svc.duration_minutes) || 60,
      bufferMinutes: svc.buffer_minutes ?? 15,
      allowedPeriods: normalizeAllowedPeriods(svc.allowed_periods),
      isPublished: svc.is_published !== false,
      isFeatured: Boolean(svc.is_featured),
      sortOrder: svc.sort_order ?? 0,
      maintenanceIntervalDays:
        typeof svc.maintenance_interval_days === 'number' &&
        Number.isFinite(svc.maintenance_interval_days)
          ? Math.round(svc.maintenance_interval_days)
          : null,
      media: mediaByService.get(svc.id) ?? [],
    };
  });

  return { categories, services };
}

function parseShowcaseRpcPayload(
  raw: unknown,
): {
  readonly categories: ServiceCategoryItem[];
  readonly services: CatalogServiceItem[];
  readonly featuredServices: CatalogServiceItem[];
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as Record<string, unknown>;
  const rawCategories = Array.isArray(payload.categories)
    ? (payload.categories as RawCategoryRow[])
    : [];
  const rawServices = Array.isArray(payload.services)
    ? (payload.services as Array<
        RawServiceRow & {
          media?: RawMediaRow[];
          image_url?: string | null;
          images?: unknown[];
          gallery_urls?: unknown[];
        }
      >)
    : [];
  const rawMedia = Array.isArray(payload.media)
    ? (payload.media as RawMediaRow[])
    : [];

  // Coleta mídia inline caso a RPC retorne `media`, `images`, `gallery_urls` ou `image_url` dentro de cada serviço
  const mergedMedia: RawMediaRow[] = [...rawMedia];
  for (const svc of rawServices) {
    if (Array.isArray(svc.media)) {
      for (const m of svc.media) {
        if (m && typeof m === 'object' && m.media_url) {
          mergedMedia.push({
            id: String(m.id ?? `${svc.id}-m-${mergedMedia.length}`),
            service_id: svc.id,
            media_url: String(m.media_url),
            media_type: m.media_type === 'video' ? 'video' : 'image',
            sort_order: typeof m.sort_order === 'number' ? m.sort_order : 0,
          });
        }
      }
    }
    const extraImageArrays = [
      ...(Array.isArray(svc.images) ? svc.images : []),
      ...(Array.isArray(svc.gallery_urls) ? svc.gallery_urls : []),
      ...(typeof svc.image_url === 'string' && svc.image_url.trim()
        ? [svc.image_url]
        : []),
    ];
    for (let idx = 0; idx < extraImageArrays.length; idx += 1) {
      const entry = extraImageArrays[idx];
      const url =
        typeof entry === 'string'
          ? entry.trim()
          : entry &&
              typeof entry === 'object' &&
              typeof (entry as Record<string, unknown>).media_url === 'string'
            ? String((entry as Record<string, unknown>).media_url).trim()
            : entry &&
                typeof entry === 'object' &&
                typeof (entry as Record<string, unknown>).url === 'string'
              ? String((entry as Record<string, unknown>).url).trim()
              : '';
      if (!url) continue;
      mergedMedia.push({
        id: `${svc.id}-img-${idx}-${mergedMedia.length}`,
        service_id: svc.id,
        media_url: url,
        media_type: 'image',
        sort_order: idx,
      });
    }
  }

  const hydrated = hydrateCatalog(rawCategories, rawServices, mergedMedia);
  const serviceById = new Map(hydrated.services.map((s) => [s.id, s]));

  // Destaques oficiais: estritamente onde isPublished === true && isFeatured === true
  let featuredServices: CatalogServiceItem[];
  if (Array.isArray(payload.featured_services)) {
    const rawFeatured = payload.featured_services as Array<
      RawServiceRow & { media?: RawMediaRow[] }
    >;
    const hydratedFeatured = hydrateCatalog(
      rawCategories,
      rawFeatured,
      mergedMedia,
    ).services;
    featuredServices = hydratedFeatured
      .map((item) => serviceById.get(item.id) ?? item)
      .filter((s) => s.isPublished && s.isFeatured);
  } else {
    featuredServices = hydrated.services.filter(
      (s) => s.isPublished && s.isFeatured,
    );
  }

  return {
    categories: hydrated.categories,
    services: hydrated.services.filter((s) => s.isPublished),
    featuredServices,
  };
}

/**
 * Carrega serviços ativos da Vitrine via RPC rápida `client_list_showcase_services_fast()`
 * com cache inteligente `showcase_services` (SWR) e fallback transparente para `fetchPublicCatalog`.
 */
export async function fetchShowcaseServicesFast(
  options: { readonly forceRefresh?: boolean } = {},
): Promise<CatalogServiceItem[]> {
  const cached = getSmartCacheEntry<CatalogServiceItem[]>(
    SHOWCASE_SERVICES_CACHE_KEY,
  );
  if (cached && !cached.stale && !options.forceRefresh) {
    return cached.data;
  }

  return getOrCreateSmartInFlight<CatalogServiceItem[]>(
    SHOWCASE_SERVICES_CACHE_KEY,
    async () => {
      const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
      if (client) {
        try {
          const { data: rpcData, error: rpcError } = await client.rpc(
            'client_list_showcase_services_fast',
          );
          if (!rpcError && rpcData !== null && rpcData !== undefined) {
            let parsed = normalizeShowcaseServicesFastPayload(rpcData);
            // Hidrata todas as fotos cadastradas em service_media em 1 consulta leve (sem N+1)
            // para que cada serviço com múltiplas fotos faça transição contínua como na Vitrine.
            if (parsed.length > 0) {
              try {
                const serviceIds = parsed.map((item) => item.id);
                const { data: mediaRows, error: mediaError } = await client
                  .from('service_media')
                  .select('id, service_id, media_url, media_type, sort_order')
                  .in('service_id', serviceIds)
                  .order('sort_order', { ascending: true });
                if (!mediaError && Array.isArray(mediaRows) && mediaRows.length > 0) {
                  parsed = mergeServiceMediaIntoShowcaseList(parsed, mediaRows);
                }
              } catch {
                // mantém imagem de capa retornada pela RPC rápida
              }
            }
            setSmartCache<CatalogServiceItem[]>(
              SHOWCASE_SERVICES_CACHE_KEY,
              parsed,
              {
                scope: 'public',
                realtimeTables: ['services', 'service_media'],
              },
            );
            return parsed;
          }
        } catch {
          // fallback transparente para fetchPublicCatalog
        }
      }

      const fallbackCatalog = await fetchPublicCatalog({
        forceRefresh: options.forceRefresh,
      });
      const published = fallbackCatalog.services.filter((s) => s.isPublished);
      setSmartCache<CatalogServiceItem[]>(
        SHOWCASE_SERVICES_CACHE_KEY,
        published,
        {
          scope: 'public',
          realtimeTables: ['services', 'service_media'],
        },
      );
      return published;
    },
  );
}

/**
 * Carrega a Vitrine Pública via RPC oficial `get_public_showcase_catalog`
 * (com fallback seguro às tabelas públicas quando indisponível).
 * Destaques (`featuredServices`) vêm estritamente de `is_featured === true && is_published === true`.
 */
export async function fetchPublicCatalog(
  options: { readonly forceRefresh?: boolean } = {},
): Promise<PublicCatalogPayload> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    const published = previewAdminServicesStore.filter((s) => s.isPublished);
    return {
      categories: [...PREVIEW_CATEGORIES],
      services: published,
      featuredServices: published.filter((s) => s.isFeatured),
      source: 'preview',
    };
  }

  return fetchWithCache<PublicCatalogPayload>(
    PUBLIC_CATALOG_CACHE_KEY,
    async () => {
      try {
        const { data: rpcData, error: rpcError } = await client.rpc(
          'get_public_showcase_catalog',
        );
        if (!rpcError && rpcData) {
          const parsed = parseShowcaseRpcPayload(rpcData);
          if (parsed) {
            return {
              ...parsed,
              source: 'supabase',
            };
          }
        }
      } catch {
        // segue para consulta direta de contingência
      }

      try {
        const [categoriesRes, servicesRes, mediaRes] = await Promise.all([
          client
            .from('service_categories')
            .select('id, name, slug, sort_order, is_active')
            .eq('is_active', true)
            .order('sort_order', { ascending: true })
            .limit(50),
          client
            .from('services')
            .select(
              'id, category_id, name, description, price, duration_minutes, buffer_minutes, allowed_periods, is_published, is_featured, sort_order, maintenance_interval_days',
            )
            .eq('is_published', true)
            .order('is_featured', { ascending: false })
            .order('sort_order', { ascending: true })
            .order('name', { ascending: true })
            .limit(150),
          client
            .from('service_media')
            .select('id, service_id, media_url, media_type, sort_order')
            .order('sort_order', { ascending: true })
            .limit(400),
        ]);

        if (categoriesRes.error || servicesRes.error || mediaRes.error) {
          return {
            categories: [...OFFICIAL_CATEGORIES],
            services: [],
            featuredServices: [],
            source: 'supabase',
          };
        }

        const hydrated = hydrateCatalog(
          (categoriesRes.data ?? []) as RawCategoryRow[],
          (servicesRes.data ?? []) as RawServiceRow[],
          (mediaRes.data ?? []) as RawMediaRow[],
        );

        return {
          ...hydrated,
          featuredServices: hydrated.services.filter(
            (s) => s.isPublished && s.isFeatured,
          ),
          source: 'supabase',
        };
      } catch {
        return {
          categories: [...OFFICIAL_CATEGORIES],
          services: [],
          featuredServices: [],
          source: 'supabase',
        };
      }
    },
    { ttlMs: 45_000, forceRefresh: options.forceRefresh },
  );
}

async function resolveAdminHeaders(
  sessionToken: string | null,
  json = false,
): Promise<Record<string, string>> {
  return buildAuthenticatedHeaders(sessionToken, json);
}

let previewAdminServicesStore: CatalogServiceItem[] = [...PREVIEW_SERVICES];

async function isCatalogPreviewOnly(
  sessionToken: string | null,
): Promise<boolean> {
  if (!import.meta.env.DEV || sessionToken) {
    return false;
  }
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  return !client;
}

export async function fetchAdminCatalog(
  sessionToken: string | null,
  options: { readonly forceRefresh?: boolean } = {},
): Promise<AdminCatalogPayload> {
  if (await isCatalogPreviewOnly(sessionToken)) {
    return {
      categories: [...PREVIEW_CATEGORIES],
      services: [...previewAdminServicesStore],
    };
  }

  return fetchWithCache<AdminCatalogPayload>(
    ADMIN_CATALOG_CACHE_KEY,
    async () => {
      const response = await fetch('/api/admin/services', {
        method: 'GET',
        credentials: 'same-origin',
        headers: await resolveAdminHeaders(sessionToken),
      });
      notifyIfAdminUnauthorized(response);

      const data = await readApiJsonSafe<{
        ok?: boolean;
        categories?: RawCategoryRow[];
        services?: RawServiceRow[];
        media?: RawMediaRow[];
        error?: unknown;
      }>(response);

      if (!response.ok || !data?.ok) {
        throw new Error(
          translateSupabaseError(
            extractApiErrorMessage(data, 'Não foi possível carregar o catálogo.'),
          ),
        );
      }

      return hydrateCatalog(
        data.categories ?? [],
        data.services ?? [],
        data.media ?? [],
      );
    },
    { ttlMs: 20_000, forceRefresh: options.forceRefresh },
  );
}

export async function createAdminService(
  sessionToken: string | null,
  draft: ServiceDraftInput,
): Promise<RawServiceRow> {
  if (await isCatalogPreviewOnly(sessionToken)) {
    const cat = PREVIEW_CATEGORIES.find((c) => c.id === draft.categoryId);
    const id = `preview-svc-${Date.now()}`;
    previewAdminServicesStore = [
      {
        id,
        categoryId: draft.categoryId,
        categorySlug: cat?.slug ?? 'manicure',
        categoryName: cat?.name ?? 'Manicure',
        name: draft.name,
        description: draft.description,
        price: draft.price,
        durationMinutes: draft.durationMinutes,
        bufferMinutes: draft.bufferMinutes,
        allowedPeriods: [...draft.allowedPeriods],
        isPublished: draft.isPublished,
        isFeatured: draft.isFeatured,
        maintenanceIntervalDays: draft.maintenanceIntervalDays ?? null,
        media: [],
      },
      ...previewAdminServicesStore,
    ];
    invalidateCatalogCaches();
    return {
      id,
      category_id: draft.categoryId,
      name: draft.name,
      description: draft.description,
      price: draft.price,
      duration_minutes: draft.durationMinutes,
      buffer_minutes: draft.bufferMinutes,
      allowed_periods: [...draft.allowedPeriods],
      is_published: draft.isPublished,
      is_featured: draft.isFeatured,
      maintenance_interval_days: draft.maintenanceIntervalDays ?? null,
    };
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const response = await fetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers: await resolveAdminHeaders(sessionToken, true),
    body: JSON.stringify(
      normalizePayload({
        action: 'create-service',
        ...draft,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);

  const data = await readApiJsonSafe<{
    ok?: boolean;
    service?: RawServiceRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.service) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível criar o serviço.'),
      ),
    );
  }

  invalidateCatalogCaches();
  return data.service;
}

export async function updateAdminService(
  sessionToken: string | null,
  serviceId: string,
  patch: Partial<ServiceDraftInput>,
): Promise<RawServiceRow> {
  if (await isCatalogPreviewOnly(sessionToken)) {
    let found: CatalogServiceItem | null = null;
    previewAdminServicesStore = previewAdminServicesStore.map((item) => {
      if (item.id !== serviceId) return item;
      const cat = patch.categoryId
        ? PREVIEW_CATEGORIES.find((c) => c.id === patch.categoryId)
        : undefined;
      found = {
        ...item,
        ...patch,
        categorySlug: cat?.slug ?? item.categorySlug,
        categoryName: cat?.name ?? item.categoryName,
      };
      return found;
    });
    if (!found) throw new Error('Serviço não encontrado.');
    invalidateCatalogCaches();
    const svc = found as CatalogServiceItem;
    return {
      id: svc.id,
      category_id: svc.categoryId,
      name: svc.name,
      description: svc.description,
      price: svc.price,
      duration_minutes: svc.durationMinutes,
      buffer_minutes: svc.bufferMinutes,
      allowed_periods: [...svc.allowedPeriods],
      is_published: svc.isPublished,
      is_featured: svc.isFeatured,
      maintenance_interval_days: svc.maintenanceIntervalDays ?? null,
    };
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const response = await fetch('/api/admin/services', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: await resolveAdminHeaders(sessionToken, true),
    body: JSON.stringify(
      normalizePayload({
        id: serviceId,
        ...patch,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);

  const data = await readApiJsonSafe<{
    ok?: boolean;
    service?: RawServiceRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.service) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível atualizar o serviço.'),
      ),
    );
  }

  invalidateCatalogCaches();
  return data.service;
}

/**
 * Alterna publicação ou destaque de um serviço via RPC oficial `admin_update_service_visibility`,
 * com fallback automático para `updateAdminService` e invalidação imediata do cache da Vitrine.
 */
export async function updateAdminServiceVisibility(
  sessionToken: string | null,
  serviceId: string,
  patch: {
    readonly isPublished?: boolean;
    readonly isFeatured?: boolean;
  },
): Promise<{ readonly isPublished: boolean; readonly isFeatured: boolean }> {
  if (await isCatalogPreviewOnly(sessionToken)) {
    const updated = await updateAdminService(sessionToken, serviceId, patch);
    invalidateCatalogCaches();
    return {
      isPublished: updated.is_published !== false,
      isFeatured: Boolean(updated.is_featured),
    };
  }

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client.rpc(
        'admin_update_service_visibility',
        {
          p_service_id: serviceId,
          p_is_published:
            typeof patch.isPublished === 'boolean' ? patch.isPublished : null,
          p_is_featured:
            typeof patch.isFeatured === 'boolean' ? patch.isFeatured : null,
        },
      );
      if (!error && data && typeof data === 'object') {
        const res = data as Record<string, unknown>;
        if (res.ok !== false) {
          invalidateCatalogCaches();
          const row = (res.service ?? res) as Record<string, unknown>;
          return {
            isPublished:
              typeof row.is_published === 'boolean'
                ? row.is_published
                : patch.isPublished ?? true,
            isFeatured:
              typeof row.is_featured === 'boolean'
                ? row.is_featured
                : patch.isFeatured ?? false,
          };
        }
      }
    } catch {
      // fallback para rota PATCH /api/admin/services
    }
  }

  const updated = await updateAdminService(sessionToken, serviceId, patch);
  invalidateCatalogCaches();
  return {
    isPublished: updated.is_published !== false,
    isFeatured: Boolean(updated.is_featured),
  };
}

export async function deleteAdminService(
  sessionToken: string | null,
  serviceId: string,
): Promise<void> {
  if (await isCatalogPreviewOnly(sessionToken)) {
    previewAdminServicesStore = previewAdminServicesStore.filter(
      (item) => item.id !== serviceId,
    );
    invalidateCatalogCaches();
    return;
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const response = await fetch(
    `/api/admin/services?id=${encodeURIComponent(serviceId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: await resolveAdminHeaders(sessionToken),
    },
  );
  notifyIfAdminUnauthorized(response);

  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(
    response,
  );
  if (!response.ok || !data?.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível remover o serviço.'),
      ),
    );
  }
  invalidateCatalogCaches();
}

export async function uploadAdminServiceMedia(
  sessionToken: string | null,
  serviceId: string,
  prepared: PreparedMediaPayload,
): Promise<ServiceMediaItem> {
  if (await isCatalogPreviewOnly(sessionToken)) {
    const mediaUrl =
      prepared.mediaType === 'image' && prepared.base64
        ? `data:${prepared.mimeType};base64,${prepared.base64}`
        : URL.createObjectURL(prepared.file);
    let created: ServiceMediaItem | null = null;
    previewAdminServicesStore = previewAdminServicesStore.map((item) => {
      if (item.id !== serviceId) return item;
      const nextSort =
        item.media.reduce((max, m) => Math.max(max, m.sortOrder), -1) + 1;
      created = {
        id: `preview-media-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        serviceId,
        mediaUrl,
        mediaType: prepared.mediaType,
        sortOrder: nextSort,
      };
      return {
        ...item,
        media: [...item.media, created],
      };
    });
    if (!created) {
      throw new Error('Serviço não encontrado.');
    }
    invalidateCatalogCaches();
    return created;
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  // Imagens comprimidas (< 500KB) passam pelo endpoint com validação de magic bytes no servidor
  if (prepared.mediaType === 'image' && prepared.base64) {
    const response = await fetch('/api/admin/services', {
      method: 'POST',
      credentials: 'same-origin',
      headers: await resolveAdminHeaders(sessionToken, true),
      body: JSON.stringify({
        action: 'upload-media',
        serviceId,
        bucket: 'service-media',
        mimeType: prepared.mimeType,
        dataBase64: prepared.base64,
      }),
    });
    notifyIfAdminUnauthorized(response);

    const data = await readApiJsonSafe<{
      ok?: boolean;
      media?: RawMediaRow;
      error?: unknown;
    }>(response);

    if (!response.ok || !data?.ok || !data.media) {
      throw new Error(
        translateSupabaseError(
          extractApiErrorMessage(data, 'Falha ao enviar a imagem ao Storage.'),
        ),
      );
    }

    invalidateCatalogCaches();
    return {
      id: data.media.id,
      serviceId: data.media.service_id ?? serviceId,
      mediaUrl: data.media.media_url,
      mediaType: data.media.media_type === 'video' ? 'video' : 'image',
      sortOrder: data.media.sort_order ?? 0,
    };
  }

  // Vídeos curtos (<= 5MB) usam URL de upload assinada pelo servidor para respeitar limite serverless
  const signedRes = await fetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers: await resolveAdminHeaders(sessionToken, true),
    body: JSON.stringify({
      action: 'create-signed-upload',
      serviceId,
      bucket: 'service-media',
      mimeType: prepared.mimeType,
      fileSizeBytes: prepared.finalBytes,
    }),
  });
  notifyIfAdminUnauthorized(signedRes);

  const signedData = await readApiJsonSafe<{
    ok?: boolean;
    bucket?: string;
    path?: string;
    signedUrl?: string;
    mediaType?: 'image' | 'video';
    error?: unknown;
  }>(signedRes);

  if (!signedRes.ok || !signedData?.ok || !signedData.signedUrl || !signedData.path) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          signedData,
          'Não foi possível preparar o envio do vídeo.',
        ),
      ),
    );
  }

  const uploadPut = await fetch(signedData.signedUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': prepared.mimeType,
      'x-upsert': 'false',
    },
    body: prepared.file,
  });

  if (!uploadPut.ok) {
    throw new Error('Falha ao transferir o vídeo para o Supabase Storage.');
  }

  const registerRes = await fetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers: await resolveAdminHeaders(sessionToken, true),
    body: JSON.stringify({
      action: 'register-media',
      serviceId,
      bucket: signedData.bucket ?? 'service-media',
      path: signedData.path,
      mediaType: signedData.mediaType ?? 'video',
    }),
  });
  notifyIfAdminUnauthorized(registerRes);

  const registerData = await readApiJsonSafe<{
    ok?: boolean;
    media?: RawMediaRow;
    error?: unknown;
  }>(registerRes);

  if (!registerRes.ok || !registerData?.ok || !registerData.media) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          registerData,
          'Falha ao vincular o vídeo ao serviço.',
        ),
      ),
    );
  }

  invalidateCatalogCaches();
  return {
    id: registerData.media.id,
    serviceId: registerData.media.service_id ?? serviceId,
    mediaUrl: registerData.media.media_url,
    mediaType: registerData.media.media_type === 'video' ? 'video' : 'image',
    sortOrder: registerData.media.sort_order ?? 0,
  };
}

export async function deleteAdminServiceMedia(
  sessionToken: string | null,
  mediaId: string,
): Promise<void> {
  if (await isCatalogPreviewOnly(sessionToken)) {
    previewAdminServicesStore = previewAdminServicesStore.map((item) => ({
      ...item,
      media: item.media.filter((media) => media.id !== mediaId),
    }));
    invalidateCatalogCaches();
    return;
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const response = await fetch(
    `/api/admin/services?mediaId=${encodeURIComponent(mediaId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: await resolveAdminHeaders(sessionToken),
    },
  );
  notifyIfAdminUnauthorized(response);

  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(
    response,
  );
  if (!response.ok || !data?.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível remover a mídia.'),
      ),
    );
  }
  invalidateCatalogCaches();
}
