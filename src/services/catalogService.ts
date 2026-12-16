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

const PUBLIC_CATALOG_CACHE_KEY = 'catalog:public';
const ADMIN_CATALOG_CACHE_KEY = 'catalog:admin';

export interface PublicCatalogPayload {
  readonly categories: ServiceCategoryItem[];
  readonly services: CatalogServiceItem[];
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
  for (const item of rawMedia) {
    if (!item.service_id || !isSafeMediaUrl(item.media_url)) continue;
    const list = mediaByService.get(item.service_id) ?? [];
    list.push({
      id: item.id,
      serviceId: item.service_id,
      mediaUrl: item.media_url,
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

/**
 * Carrega a Vitrine Pública via Supabase (leitura anon por RLS: is_published = true).
 * Quando o ambiente de preview não possui credenciais Supabase conectadas,
 * entrega o catálogo demonstrativo oficial para validação completa da experiência.
 */
export async function fetchPublicCatalog(
  options: { readonly forceRefresh?: boolean } = {},
): Promise<PublicCatalogPayload> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    return {
      categories: [...PREVIEW_CATEGORIES],
      services: [...PREVIEW_SERVICES],
      source: 'preview',
    };
  }

  return fetchWithCache<PublicCatalogPayload>(
    PUBLIC_CATALOG_CACHE_KEY,
    async () => {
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
              'id, category_id, name, description, price, duration_minutes, buffer_minutes, allowed_periods, is_published, is_featured, maintenance_interval_days',
            )
            .eq('is_published', true)
            .order('is_featured', { ascending: false })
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
          source: 'supabase',
        };
      } catch {
        return {
          categories: [...OFFICIAL_CATEGORIES],
          services: [],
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

  invalidateQueryCache('catalog:');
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

  invalidateQueryCache('catalog:');
  return data.service;
}

export async function deleteAdminService(
  sessionToken: string | null,
  serviceId: string,
): Promise<void> {
  if (await isCatalogPreviewOnly(sessionToken)) {
    previewAdminServicesStore = previewAdminServicesStore.filter(
      (item) => item.id !== serviceId,
    );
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
  invalidateQueryCache('catalog:');
}

export async function uploadAdminServiceMedia(
  sessionToken: string | null,
  serviceId: string,
  prepared: PreparedMediaPayload,
): Promise<ServiceMediaItem> {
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

    invalidateQueryCache('catalog:');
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

  invalidateQueryCache('catalog:');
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
  invalidateQueryCache('catalog:');
}
