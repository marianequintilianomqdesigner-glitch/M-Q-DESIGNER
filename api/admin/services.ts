import crypto from 'node:crypto';
import {
  extractRequestIp,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  readQueryParam,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  detectMediaMimeFromBuffer,
  extensionForMediaMime,
  isAllowedMediaBucket,
  isAllowedMediaMime,
  mediaTypeFromMime,
  SERVER_MAX_IMAGE_BYTES,
  SERVER_MAX_MEDIA_BYTES,
  validateServiceWritePayload,
} from '../../server/lib/mediaValidation.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

const DEFAULT_CATEGORIES = [
  { name: 'Manicure', slug: 'manicure', sort_order: 1, is_active: true },
  { name: 'Pedicure', slug: 'pedicure', sort_order: 2, is_active: true },
  { name: 'Tranças', slug: 'trancas', sort_order: 3, is_active: true },
  { name: 'Cabelo', slug: 'cabelo', sort_order: 4, is_active: true },
] as const;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value.trim());
}

function isSameOriginMutation(req: ApiRequest): boolean {
  const originHeader = req.headers?.origin;
  const hostHeader = req.headers?.['x-forwarded-host'] ?? req.headers?.host;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;

  if (!origin || !host) {
    return true;
  }

  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host === host;
  } catch {
    return false;
  }
}

function extractStoragePathFromPublicUrl(
  mediaUrl: string,
  bucket: string,
): string | null {
  const marker = `/storage/v1/object/public/${bucket}/`;
  const idx = mediaUrl.indexOf(marker);
  if (idx === -1) return null;
  const relative = mediaUrl.slice(idx + marker.length).split('?')[0] ?? '';
  if (!relative || relative.includes('..')) return null;
  return decodeURIComponent(relative);
}

/**
 * Endpoint consolidado de Gestão de Catálogo de Serviços e Mídia (Etapa 2).
 * Mantém a operação dentro do limite de 12 funções serverless do plano Hobby gratuito.
 * Restrito estritamente às roles 'owner' e 'admin' autenticadas via 2FA.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  const method = (req.method ?? 'GET').toUpperCase();
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) {
    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (method !== 'GET' && !isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada.' });
    return;
  }

  const auth = await requireAdminRole(req, ['owner', 'admin']);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Serviço administrativo indisponível.' });
    return;
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));

  // GET: lista categorias (garantindo as 4 oficiais) + serviços (inclusive rascunhos) + mídias
  if (method === 'GET') {
    let { data: categories, error: catError } = await supabaseAdmin
      .from('service_categories')
      .select('id, name, slug, sort_order, is_active')
      .order('sort_order', { ascending: true });

    if (catError) {
      res.status(500).json({ error: 'Falha ao carregar categorias de serviços.' });
      return;
    }

    if (!categories || categories.length === 0) {
      const { data: seeded } = await supabaseAdmin
        .from('service_categories')
        .upsert(DEFAULT_CATEGORIES.map((item) => ({ ...item })), {
          onConflict: 'slug',
        })
        .select('id, name, slug, sort_order, is_active')
        .order('sort_order', { ascending: true });
      categories = seeded ?? [];
    }

    const [{ data: services, error: svcError }, { data: media, error: mediaError }] =
      await Promise.all([
        supabaseAdmin
          .from('services')
          .select(
            'id, category_id, name, description, price, duration_minutes, buffer_minutes, allowed_periods, is_published, is_featured, created_at, updated_at',
          )
          .order('is_featured', { ascending: false })
          .order('created_at', { ascending: false }),
        supabaseAdmin
          .from('service_media')
          .select('id, service_id, media_url, media_type, sort_order, created_at')
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true }),
      ]);

    if (svcError || mediaError) {
      res.status(500).json({ error: 'Falha ao carregar o catálogo de serviços.' });
      return;
    }

    res.status(200).json({
      ok: true,
      categories: categories ?? [],
      services: services ?? [],
      media: media ?? [],
    });
    return;
  }

  // POST: criar serviço, subir mídia comprimida (<500KB) ou gerar URL assinada para vídeo (<=5MB)
  if (method === 'POST') {
    const body = readJsonBody<Record<string, unknown>>(req);
    const action = typeof body.action === 'string' ? body.action : 'create-service';

    if (action === 'upload-media') {
      const serviceId = body.serviceId;
      const requestedBucket =
        typeof body.bucket === 'string' ? body.bucket : 'service-media';
      const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64 : '';

      if (!isUuid(serviceId)) {
        res.status(400).json({ error: 'Serviço inválido para anexo de mídia.' });
        return;
      }
      if (!isAllowedMediaBucket(requestedBucket)) {
        res.status(400).json({ error: 'Bucket de mídia não permitido.' });
        return;
      }
      if (!dataBase64 || dataBase64.length > 7_500_000) {
        res.status(400).json({ error: 'Arquivo de mídia ausente ou acima do limite.' });
        return;
      }

      const buffer = Buffer.from(dataBase64, 'base64');
      if (buffer.length === 0 || buffer.length > SERVER_MAX_MEDIA_BYTES) {
        res.status(400).json({ error: 'O arquivo excede o limite máximo de 5 MB.' });
        return;
      }

      const detectedMime = detectMediaMimeFromBuffer(buffer);
      if (!detectedMime) {
        res.status(400).json({
          error: 'Tipo real de arquivo não suportado. Utilize JPG, PNG, WebP, MP4 ou WebM.',
        });
        return;
      }

      const mediaType = mediaTypeFromMime(detectedMime);
      if (mediaType === 'image' && buffer.length > SERVER_MAX_IMAGE_BYTES) {
        res.status(400).json({
          error: 'A imagem comprimida deve ter no máximo 500 KB antes do envio.',
        });
        return;
      }

      const ext = extensionForMediaMime(detectedMime);
      const storagePath = `services/${serviceId}/${crypto.randomUUID()}.${ext}`;

      const { error: uploadError } = await supabaseAdmin.storage
        .from(requestedBucket)
        .upload(storagePath, buffer, {
          contentType: detectedMime,
          cacheControl: '31536000',
          upsert: false,
        });

      if (uploadError) {
        res.status(500).json({ error: 'Não foi possível enviar a mídia ao Storage.' });
        return;
      }

      const { data: publicUrlData } = supabaseAdmin.storage
        .from(requestedBucket)
        .getPublicUrl(storagePath);

      const { data: existingMedia } = await supabaseAdmin
        .from('service_media')
        .select('sort_order')
        .eq('service_id', serviceId)
        .order('sort_order', { ascending: false })
        .limit(1);

      const nextSortOrder =
        existingMedia && existingMedia[0] && typeof existingMedia[0].sort_order === 'number'
          ? existingMedia[0].sort_order + 1
          : 0;

      const { data: insertedMedia, error: mediaInsertErr } = await supabaseAdmin
        .from('service_media')
        .insert({
          service_id: serviceId,
          media_url: publicUrlData.publicUrl,
          media_type: mediaType,
          sort_order: nextSortOrder,
        })
        .select('id, service_id, media_url, media_type, sort_order, created_at')
        .single();

      if (mediaInsertErr || !insertedMedia) {
        await supabaseAdmin.storage.from(requestedBucket).remove([storagePath]);
        res.status(500).json({ error: 'Falha ao registrar a mídia no catálogo.' });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'service_media_uploaded',
        resource: 'service_media',
        details: {
          service_id: serviceId,
          media_id: insertedMedia.id,
          mime: detectedMime,
          bytes: buffer.length,
        },
        ip_address: ipHash,
      });

      res.status(201).json({ ok: true, media: insertedMedia });
      return;
    }

    if (action === 'create-signed-upload') {
      const serviceId = body.serviceId;
      const requestedBucket =
        typeof body.bucket === 'string' ? body.bucket : 'service-media';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
      const fileSizeBytes = Number(body.fileSizeBytes);

      if (!isUuid(serviceId)) {
        res.status(400).json({ error: 'Serviço inválido.' });
        return;
      }
      if (!isAllowedMediaBucket(requestedBucket)) {
        res.status(400).json({ error: 'Bucket não permitido.' });
        return;
      }
      if (!isAllowedMediaMime(mimeType)) {
        res.status(400).json({ error: 'Formato de mídia não permitido.' });
        return;
      }
      if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > SERVER_MAX_MEDIA_BYTES) {
        res.status(400).json({ error: 'O arquivo deve ter até 5 MB.' });
        return;
      }

      const ext = extensionForMediaMime(mimeType);
      const storagePath = `services/${serviceId}/${crypto.randomUUID()}.${ext}`;
      const { data: signed, error: signedError } = await supabaseAdmin.storage
        .from(requestedBucket)
        .createSignedUploadUrl(storagePath);

      if (signedError || !signed) {
        res.status(500).json({ error: 'Falha ao preparar URL de envio seguro.' });
        return;
      }

      const { data: publicUrlData } = supabaseAdmin.storage
        .from(requestedBucket)
        .getPublicUrl(storagePath);

      res.status(200).json({
        ok: true,
        bucket: requestedBucket,
        path: storagePath,
        token: signed.token,
        signedUrl: signed.signedUrl,
        publicUrl: publicUrlData.publicUrl,
        mediaType: mediaTypeFromMime(mimeType),
      });
      return;
    }

    if (action === 'register-media') {
      const serviceId = body.serviceId;
      const requestedBucket =
        typeof body.bucket === 'string' ? body.bucket : 'service-media';
      const storagePath = typeof body.path === 'string' ? body.path.trim() : '';
      const mediaType = body.mediaType === 'video' ? 'video' : 'image';

      if (!isUuid(serviceId) || !isAllowedMediaBucket(requestedBucket)) {
        res.status(400).json({ error: 'Parâmetros de mídia inválidos.' });
        return;
      }
      if (
        !storagePath.startsWith(`services/${serviceId}/`) ||
        storagePath.includes('..')
      ) {
        res.status(400).json({ error: 'Caminho de mídia não autorizado.' });
        return;
      }

      const { data: publicUrlData } = supabaseAdmin.storage
        .from(requestedBucket)
        .getPublicUrl(storagePath);

      const { data: existingMedia } = await supabaseAdmin
        .from('service_media')
        .select('sort_order')
        .eq('service_id', serviceId)
        .order('sort_order', { ascending: false })
        .limit(1);

      const nextSortOrder =
        existingMedia && existingMedia[0] && typeof existingMedia[0].sort_order === 'number'
          ? existingMedia[0].sort_order + 1
          : 0;

      const { data: insertedMedia, error: insertErr } = await supabaseAdmin
        .from('service_media')
        .insert({
          service_id: serviceId,
          media_url: publicUrlData.publicUrl,
          media_type: mediaType,
          sort_order: nextSortOrder,
        })
        .select('id, service_id, media_url, media_type, sort_order, created_at')
        .single();

      if (insertErr || !insertedMedia) {
        res.status(500).json({ error: 'Falha ao salvar registro de mídia.' });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'service_media_registered',
        resource: 'service_media',
        details: { service_id: serviceId, media_id: insertedMedia.id, mediaType },
        ip_address: ipHash,
      });

      res.status(201).json({ ok: true, media: insertedMedia });
      return;
    }

    // Criação padrão de serviço
    const validated = validateServiceWritePayload(body, { partial: false });
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const { data: created, error: createError } = await supabaseAdmin
      .from('services')
      .insert({
        name: validated.fields.name!,
        category_id: validated.fields.category_id ?? null,
        description: validated.fields.description ?? null,
        price: validated.fields.price!,
        duration_minutes: validated.fields.duration_minutes!,
        buffer_minutes: validated.fields.buffer_minutes ?? 15,
        allowed_periods: validated.fields.allowed_periods ?? [
          'morning',
          'afternoon',
          'night',
        ],
        is_published: validated.fields.is_published ?? true,
        is_featured: validated.fields.is_featured ?? false,
      })
      .select(
        'id, category_id, name, description, price, duration_minutes, buffer_minutes, allowed_periods, is_published, is_featured, created_at, updated_at',
      )
      .single();

    if (createError || !created) {
      res.status(500).json({ error: 'Não foi possível cadastrar o serviço.' });
      return;
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'service_created',
      resource: 'services',
      details: { service_id: created.id, name: created.name },
      ip_address: ipHash,
    });

    res.status(201).json({ ok: true, service: created });
    return;
  }

  // PATCH: edição rápida ou toggle instantâneo (is_published / is_featured)
  if (method === 'PATCH') {
    const body = readJsonBody<Record<string, unknown>>(req);
    const serviceId = body.id;
    if (!isUuid(serviceId)) {
      res.status(400).json({ error: 'Identificador de serviço inválido.' });
      return;
    }

    const validated = validateServiceWritePayload(body, { partial: true });
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('services')
      .update(validated.fields)
      .eq('id', serviceId)
      .select(
        'id, category_id, name, description, price, duration_minutes, buffer_minutes, allowed_periods, is_published, is_featured, created_at, updated_at',
      )
      .maybeSingle();

    if (updateError || !updated) {
      res.status(404).json({ error: 'Serviço não encontrado para atualização.' });
      return;
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'service_updated',
      resource: 'services',
      details: {
        service_id: updated.id,
        updated_keys: Object.keys(validated.fields),
      },
      ip_address: ipHash,
    });

    res.status(200).json({ ok: true, service: updated });
    return;
  }

  // DELETE: remove mídia específica (?mediaId=...) ou serviço completo (?id=...)
  const body = readJsonBody<Record<string, unknown>>(req);
  const mediaId =
    readQueryParam(req, 'mediaId') ||
    (typeof body.mediaId === 'string' ? body.mediaId : '');
  const serviceId =
    readQueryParam(req, 'id') || (typeof body.id === 'string' ? body.id : '');

  if (mediaId) {
    if (!isUuid(mediaId)) {
      res.status(400).json({ error: 'Identificador de mídia inválido.' });
      return;
    }

    const { data: existing } = await supabaseAdmin
      .from('service_media')
      .select('id, service_id, media_url')
      .eq('id', mediaId)
      .maybeSingle();

    if (!existing) {
      res.status(404).json({ error: 'Mídia não encontrada.' });
      return;
    }

    const { error: deleteErr } = await supabaseAdmin
      .from('service_media')
      .delete()
      .eq('id', mediaId);

    if (deleteErr) {
      res.status(500).json({ error: 'Falha ao remover a mídia.' });
      return;
    }

    for (const bucket of ['service-media', 'portfolio-media']) {
      const path = extractStoragePathFromPublicUrl(existing.media_url, bucket);
      if (path) {
        await supabaseAdmin.storage.from(bucket).remove([path]);
      }
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'service_media_deleted',
      resource: 'service_media',
      details: { media_id: mediaId, service_id: existing.service_id },
      ip_address: ipHash,
    });

    res.status(200).json({ ok: true });
    return;
  }

  if (!isUuid(serviceId)) {
    res.status(400).json({ error: 'Informe o identificador do serviço.' });
    return;
  }

  const { data: linkedMedia } = await supabaseAdmin
    .from('service_media')
    .select('media_url')
    .eq('service_id', serviceId);

  const { error: deleteServiceErr } = await supabaseAdmin
    .from('services')
    .delete()
    .eq('id', serviceId);

  if (deleteServiceErr) {
    res.status(500).json({ error: 'Falha ao remover o serviço.' });
    return;
  }

  if (linkedMedia && linkedMedia.length > 0) {
    for (const bucket of ['service-media', 'portfolio-media']) {
      const paths = linkedMedia
        .map((m) => extractStoragePathFromPublicUrl(m.media_url, bucket))
        .filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        await supabaseAdmin.storage.from(bucket).remove(paths);
      }
    }
  }

  await supabaseAdmin.from('audit_logs').insert({
    user_id: auth.context.profile.id,
    action: 'service_deleted',
    resource: 'services',
    details: { service_id: serviceId },
    ip_address: ipHash,
  });

  res.status(200).json({ ok: true });
}
