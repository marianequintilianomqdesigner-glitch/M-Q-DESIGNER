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
import type { Database } from '../../src/types/database.ts';
import {
  addMinutesToTime,
  DEFAULT_BUSINESS_SETTINGS,
  isValidIsoDate,
  normalizeTimeHHMM,
  timeToMinutes,
  validateBlockedTimeDraft,
  validateBusinessSettingsInput,
  type AppointmentStatus,
} from '../../src/utils/scheduling.ts';

const ADMIN_APPOINTMENT_SELECT =
  'id, client_id, service_id, service_name, price, duration_minutes, scheduled_date, start_time, end_time, status, notes, cancellation_reason, booking_code, period, booking_origin, rescheduled_from_id, created_at';

const ALLOWED_ADMIN_STATUSES: readonly AppointmentStatus[] = [
  'pending',
  'confirmed',
  'completed',
  'cancelled',
  'cancelled_in_time',
  'rescheduled',
  'missed_deadline',
  'no_show',
];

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

type EnginePayload = Record<string, unknown>;

/** Normaliza o jsonb devolvido por admin_upsert_appointment. */
function toEnginePayload(value: unknown): EnginePayload {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as EnginePayload)
    : {};
}

/** Traduz o `code` da RPC de agenda do painel para HTTP + mensagem. */
function mapAppointmentEngineFailure(code: unknown): {
  status: number;
  message: string;
} {
  switch (code) {
    case 'slot_taken':
      return {
        status: 409,
        message:
          'Já existe um atendimento ativo neste horário. Escolha outro horário.',
      };
    case 'invalid_status':
      return { status: 400, message: 'Status de agendamento inválido.' };
    case 'invalid_time':
      return {
        status: 400,
        message: 'O horário de término deve ser maior que o início.',
      };
    case 'invalid_parameters':
      return { status: 400, message: 'Dados do agendamento inválidos.' };
    case 'not_found':
      return { status: 404, message: 'Agendamento não encontrado.' };
    case 'forbidden':
      return {
        status: 403,
        message: 'Sem permissão para gerenciar a agenda.',
      };
    default:
      return {
        status: 400,
        message: 'Não foi possível salvar o agendamento.',
      };
  }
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
  const resource = readQueryParam(req, 'resource').trim().toLowerCase();

  // GET: lista agendamentos/reservas, configurações de horários ou catálogo de serviços
  if (method === 'GET') {
    if (resource === 'settings') {
      const { data: settingsRow } = await supabaseAdmin
        .from('business_settings')
        .select(
          'id, studio_name, phone_whatsapp, cancellation_limit_hours, slot_interval_minutes, morning_start, morning_end, afternoon_start, afternoon_end, night_start, night_end, updated_at',
        )
        .limit(1)
        .maybeSingle();

      res.status(200).json({
        ok: true,
        settings: settingsRow ?? {
          studio_name: DEFAULT_BUSINESS_SETTINGS.studioName,
          phone_whatsapp: DEFAULT_BUSINESS_SETTINGS.phoneWhatsapp,
          cancellation_limit_hours: DEFAULT_BUSINESS_SETTINGS.cancellationLimitHours,
          slot_interval_minutes: DEFAULT_BUSINESS_SETTINGS.slotIntervalMinutes,
          morning_start: DEFAULT_BUSINESS_SETTINGS.morningStart,
          morning_end: DEFAULT_BUSINESS_SETTINGS.morningEnd,
          afternoon_start: DEFAULT_BUSINESS_SETTINGS.afternoonStart,
          afternoon_end: DEFAULT_BUSINESS_SETTINGS.afternoonEnd,
          night_start: DEFAULT_BUSINESS_SETTINGS.nightStart,
          night_end: DEFAULT_BUSINESS_SETTINGS.nightEnd,
        },
      });
      return;
    }

    if (resource === 'blocks') {
      const { data: blocks, error: blocksErr } = await supabaseAdmin
        .from('blocked_times')
        .select(
          'id, block_type, start_date, end_date, period_name, start_time, end_time, reason, created_by',
        )
        .order('start_date', { ascending: true })
        .order('start_time', { ascending: true });

      if (blocksErr) {
        res.status(500).json({ error: 'Falha ao carregar bloqueios de agenda.' });
        return;
      }

      res.status(200).json({ ok: true, blocks: blocks ?? [] });
      return;
    }

    if (resource === 'notifications') {
      const { data: notifications, error: notifErr } = await supabaseAdmin
        .from('notification_events')
        .select(
          'id, recipient_role, event_type, title, message, metadata, is_read, created_at',
        )
        .order('created_at', { ascending: false })
        .limit(40);

      if (notifErr) {
        res.status(500).json({ error: 'Falha ao carregar alertas de notificação.' });
        return;
      }

      res.status(200).json({ ok: true, notifications: notifications ?? [] });
      return;
    }

    if (resource === 'appointments') {
      const [
        { data: appointments, error: appErr },
        { data: profiles },
        { data: services },
        { data: settingsRow },
        { data: blocks },
      ] = await Promise.all([
        supabaseAdmin
          .from('appointments')
          .select(ADMIN_APPOINTMENT_SELECT)
          .order('scheduled_date', { ascending: false })
          .order('start_time', { ascending: false }),
        supabaseAdmin
          .from('profiles')
          .select('id, full_name, phone, email, role')
          .order('full_name', { ascending: true }),
        supabaseAdmin
          .from('services')
          .select(
            'id, name, price, duration_minutes, buffer_minutes, allowed_periods, is_published',
          )
          .order('name', { ascending: true }),
        supabaseAdmin
          .from('business_settings')
          .select(
            'id, studio_name, phone_whatsapp, cancellation_limit_hours, slot_interval_minutes, morning_start, morning_end, afternoon_start, afternoon_end, night_start, night_end, updated_at',
          )
          .limit(1)
          .maybeSingle(),
        supabaseAdmin
          .from('blocked_times')
          .select(
            'id, block_type, start_date, end_date, period_name, start_time, end_time, reason, created_by',
          )
          .order('start_date', { ascending: true }),
      ]);

      if (appErr) {
        res.status(500).json({ error: 'Falha ao carregar agendamentos e reservas.' });
        return;
      }

      const profileMap = new Map(
        (profiles ?? []).map((p) => [p.id, p]),
      );

      const enriched = (appointments ?? []).map((row) => {
        const client = profileMap.get(row.client_id);
        return {
          ...row,
          client_name: client?.full_name ?? 'Cliente',
          client_phone: client?.phone ?? '',
          client_email: client?.email ?? '',
        };
      });

      res.status(200).json({
        ok: true,
        appointments: enriched,
        clients: profiles ?? [],
        services: services ?? [],
        settings: settingsRow ?? null,
        blocks: blocks ?? [],
      });
      return;
    }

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

  // POST: criar serviço, criar bloqueio de agenda, criar agendamento manual ou subir mídia
  if (method === 'POST') {
    const body = readJsonBody<Record<string, unknown>>(req);
    const action = typeof body.action === 'string' ? body.action : 'create-service';

    if (action === 'create-block') {
      const validated = validateBlockedTimeDraft(body);
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      // Garantia transacional/operacional: cria apenas o registro em blocked_times,
      // sem jamais cancelar ou remover agendamentos pré-existentes.
      const { data: createdBlock, error: blockErr } = await supabaseAdmin
        .from('blocked_times')
        .insert({
          block_type: validated.data.blockType,
          start_date: validated.data.startDate,
          end_date: validated.data.endDate,
          period_name: validated.data.periodName,
          start_time: validated.data.startTime
            ? `${validated.data.startTime}:00`
            : null,
          end_time: validated.data.endTime
            ? `${validated.data.endTime}:00`
            : null,
          reason: validated.data.reason || null,
          created_by: auth.context.profile.id,
        })
        .select(
          'id, block_type, start_date, end_date, period_name, start_time, end_time, reason, created_by',
        )
        .single();

      if (blockErr || !createdBlock) {
        res.status(500).json({ error: 'Não foi possível criar o bloqueio na agenda.' });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_block_created',
        resource: 'blocked_times',
        details: {
          block_id: createdBlock.id,
          block_type: createdBlock.block_type,
          start_date: createdBlock.start_date,
          end_date: createdBlock.end_date,
          period_name: createdBlock.period_name,
        },
        ip_address: ipHash,
      });

      res.status(201).json({ ok: true, block: createdBlock });
      return;
    }

    if (action === 'create-appointment') {
      const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
      const serviceId =
        typeof body.serviceId === 'string' && isUuid(body.serviceId)
          ? body.serviceId.trim()
          : null;
      const serviceName =
        typeof body.serviceName === 'string' ? body.serviceName.trim().slice(0, 140) : '';
      const price = Number(body.price);
      const durationMinutes = Math.round(Number(body.durationMinutes));
      const scheduledDate =
        typeof body.scheduledDate === 'string' ? body.scheduledDate.trim() : '';
      const startTime = normalizeTimeHHMM(
        typeof body.startTime === 'string' ? body.startTime : '',
      );
      const requestedEndTime = normalizeTimeHHMM(
        typeof body.endTime === 'string' ? body.endTime : '',
      );
      const status = (
        typeof body.status === 'string' &&
        ['pending', 'confirmed', 'completed', 'cancelled', 'no_show'].includes(body.status)
          ? body.status
          : 'confirmed'
      ) as AppointmentStatus;
      const notes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

      if (!isUuid(clientId)) {
        res.status(400).json({ error: 'Selecione uma cliente válida para o agendamento.' });
        return;
      }
      if (serviceName.length < 2) {
        res.status(400).json({ error: 'Informe o nome do serviço do agendamento.' });
        return;
      }
      if (!Number.isFinite(price) || price < 0 || price > 99_999.99) {
        res.status(400).json({ error: 'Informe um valor válido em Reais.' });
        return;
      }
      if (!Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 720) {
        res.status(400).json({ error: 'A duração deve estar entre 1 e 720 minutos.' });
        return;
      }
      if (!isValidIsoDate(scheduledDate) || !startTime) {
        res.status(400).json({ error: 'Informe data e horário inicial válidos.' });
        return;
      }

      const endTime = requestedEndTime ?? addMinutesToTime(startTime, durationMinutes);
      if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
        res.status(400).json({ error: 'O horário de término deve ser maior que o início.' });
        return;
      }

      // Criação manual sob o MESMO lock por data usado pelo app da cliente.
      // Sem isso, uma reserva manual e uma reserva da cliente no mesmo horário
      // poderiam ser gravadas ao mesmo tempo (a checagem antiga era fora de
      // transação).
      const { data: rpcResult, error: rpcError } = await supabaseAdmin.rpc(
        'admin_upsert_appointment',
        {
          p_appointment_id: null,
          p_client_id: clientId,
          p_service_id: serviceId,
          p_service_name: serviceName,
          p_price: Math.round(price * 100) / 100,
          p_duration_minutes: durationMinutes,
          p_appointment_date: scheduledDate,
          p_start_time: startTime,
          p_end_time: requestedEndTime,
          p_status: status,
          p_notes: notes || null,
        },
      );

      if (rpcError) {
        res.status(500).json({ error: 'Não foi possível criar o agendamento.' });
        return;
      }

      const result = toEnginePayload(rpcResult);

      if (result.ok !== true) {
        const failure = mapAppointmentEngineFailure(result.code);
        res.status(failure.status).json({
          ok: false,
          code: result.code ?? 'unknown',
          error: failure.message,
        });
        return;
      }

      const appointmentId =
        typeof result.appointment_id === 'string' ? result.appointment_id : '';

      const { data: created, error: createErr } = await supabaseAdmin
        .from('appointments')
        .select(ADMIN_APPOINTMENT_SELECT)
        .eq('id', appointmentId)
        .maybeSingle();

      if (createErr || !created) {
        res.status(500).json({ error: 'Não foi possível criar o agendamento.' });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_appointment_created',
        resource: 'appointments',
        details: { appointment_id: created.id, scheduled_date: scheduledDate, start_time: startTime },
        ip_address: ipHash,
      });

      res.status(201).json({ ok: true, appointment: created });
      return;
    }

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

  // PATCH: edição de serviço, agendamento/reserva, notificações ou horários de funcionamento
  if (method === 'PATCH') {
    const body = readJsonBody<Record<string, unknown>>(req);
    const action = typeof body.action === 'string' ? body.action : 'update-service';

    if (action === 'mark-notification-read') {
      const notificationId = body.id;
      if (!isUuid(notificationId)) {
        res.status(400).json({ error: 'Identificador de notificação inválido.' });
        return;
      }

      const { error: readErr } = await supabaseAdmin
        .from('notification_events')
        .update({ is_read: true })
        .eq('id', notificationId);

      if (readErr) {
        res.status(500).json({ error: 'Falha ao marcar notificação como lida.' });
        return;
      }

      res.status(200).json({ ok: true });
      return;
    }

    if (action === 'mark-all-notifications-read') {
      const { error: readAllErr } = await supabaseAdmin
        .from('notification_events')
        .update({ is_read: true })
        .eq('is_read', false);

      if (readAllErr) {
        res.status(500).json({ error: 'Falha ao atualizar notificações.' });
        return;
      }

      res.status(200).json({ ok: true });
      return;
    }

    if (action === 'update-settings') {
      const validated = validateBusinessSettingsInput(body);
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      const payload = {
        studio_name: validated.data.studioName,
        phone_whatsapp: validated.data.phoneWhatsapp || null,
        cancellation_limit_hours: validated.data.cancellationLimitHours,
        slot_interval_minutes: validated.data.slotIntervalMinutes,
        morning_start: validated.data.morningStart
          ? `${validated.data.morningStart}:00`
          : null,
        morning_end: validated.data.morningEnd
          ? `${validated.data.morningEnd}:00`
          : null,
        afternoon_start: validated.data.afternoonStart
          ? `${validated.data.afternoonStart}:00`
          : null,
        afternoon_end: validated.data.afternoonEnd
          ? `${validated.data.afternoonEnd}:00`
          : null,
        night_start: validated.data.nightStart
          ? `${validated.data.nightStart}:00`
          : null,
        night_end: validated.data.nightEnd
          ? `${validated.data.nightEnd}:00`
          : null,
      };

      const { data: existingSettings } = await supabaseAdmin
        .from('business_settings')
        .select('id')
        .limit(1)
        .maybeSingle();

      const mutation = existingSettings
        ? await supabaseAdmin
            .from('business_settings')
            .update(payload)
            .eq('id', existingSettings.id)
            .select(
              'id, studio_name, phone_whatsapp, cancellation_limit_hours, slot_interval_minutes, morning_start, morning_end, afternoon_start, afternoon_end, night_start, night_end, updated_at',
            )
            .single()
        : await supabaseAdmin
            .from('business_settings')
            .insert(payload)
            .select(
              'id, studio_name, phone_whatsapp, cancellation_limit_hours, slot_interval_minutes, morning_start, morning_end, afternoon_start, afternoon_end, night_start, night_end, updated_at',
            )
            .single();

      if (mutation.error || !mutation.data) {
        res.status(500).json({ error: 'Falha ao salvar os horários de funcionamento.' });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'business_settings_updated',
        resource: 'business_settings',
        details: { settings_id: mutation.data.id },
        ip_address: ipHash,
      });

      res.status(200).json({ ok: true, settings: mutation.data });
      return;
    }

    if (action === 'update-appointment') {
      const appointmentId = body.id;
      if (!isUuid(appointmentId)) {
        res.status(400).json({ error: 'Identificador de agendamento inválido.' });
        return;
      }

      const { data: current } = await supabaseAdmin
        .from('appointments')
        .select(
          'id, client_id, service_id, service_name, price, duration_minutes, scheduled_date, start_time, end_time, status, notes, cancellation_reason',
        )
        .eq('id', appointmentId)
        .maybeSingle();

      if (!current) {
        res.status(404).json({ error: 'Agendamento não encontrado.' });
        return;
      }

      const patch: Database['public']['Tables']['appointments']['Update'] = {};

      if ('serviceId' in body) {
        patch.service_id =
          typeof body.serviceId === 'string' && isUuid(body.serviceId)
            ? body.serviceId.trim()
            : null;
      }
      if ('serviceName' in body) {
        const name = typeof body.serviceName === 'string' ? body.serviceName.trim() : '';
        if (name.length < 2 || name.length > 140) {
          res.status(400).json({ error: 'Informe um nome de serviço válido.' });
          return;
        }
        patch.service_name = name;
      }
      if ('price' in body) {
        const price = Number(body.price);
        if (!Number.isFinite(price) || price < 0 || price > 99_999.99) {
          res.status(400).json({ error: 'Informe um preço válido em Reais.' });
          return;
        }
        patch.price = Math.round(price * 100) / 100;
      }
      if ('durationMinutes' in body) {
        const dur = Math.round(Number(body.durationMinutes));
        if (!Number.isFinite(dur) || dur <= 0 || dur > 720) {
          res.status(400).json({ error: 'A duração deve estar entre 1 e 720 minutos.' });
          return;
        }
        patch.duration_minutes = dur;
      }
      if ('scheduledDate' in body) {
        const dt = typeof body.scheduledDate === 'string' ? body.scheduledDate.trim() : '';
        if (!isValidIsoDate(dt)) {
          res.status(400).json({ error: 'Informe uma data válida (AAAA-MM-DD).' });
          return;
        }
        patch.scheduled_date = dt;
      }
      if ('startTime' in body) {
        const st = normalizeTimeHHMM(
          typeof body.startTime === 'string' ? body.startTime : '',
        );
        if (!st) {
          res.status(400).json({ error: 'Informe um horário inicial válido.' });
          return;
        }
        patch.start_time = `${st}:00`;
      }
      if ('endTime' in body) {
        const et = normalizeTimeHHMM(
          typeof body.endTime === 'string' ? body.endTime : '',
        );
        if (!et) {
          res.status(400).json({ error: 'Informe um horário de término válido.' });
          return;
        }
        patch.end_time = `${et}:00`;
      }
      if ('status' in body) {
        const st = typeof body.status === 'string' ? body.status : '';
        if (!ALLOWED_ADMIN_STATUSES.includes(st as AppointmentStatus)) {
          res.status(400).json({ error: 'Status de agendamento inválido.' });
          return;
        }
        patch.status = st as AppointmentStatus;
      }
      if ('notes' in body) {
        const n = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';
        patch.notes = n || null;
      }
      if ('cancellationReason' in body) {
        const cr =
          typeof body.cancellationReason === 'string'
            ? body.cancellationReason.trim().slice(0, 300)
            : '';
        patch.cancellation_reason = cr || null;
      }

      if (Object.keys(patch).length === 0) {
        res.status(400).json({ error: 'Nenhuma alteração informada.' });
        return;
      }

      const effectiveDate = String(patch.scheduled_date ?? current.scheduled_date);
      const effectiveStart = normalizeTimeHHMM(
        String(patch.start_time ?? current.start_time),
      )!;
      const effectiveDuration = Number(
        patch.duration_minutes ?? current.duration_minutes,
      );
      let effectiveEnd = normalizeTimeHHMM(
        String(patch.end_time ?? current.end_time),
      )!;

      if (('start_time' in patch || 'duration_minutes' in patch) && !('end_time' in patch)) {
        effectiveEnd = addMinutesToTime(effectiveStart, effectiveDuration);
      }

      if (timeToMinutes(effectiveEnd) <= timeToMinutes(effectiveStart)) {
        res.status(400).json({ error: 'O horário de término deve ser maior que o início.' });
        return;
      }

      const effectiveStatus = String(patch.status ?? current.status);
      const effectiveServiceId =
        'service_id' in patch ? (patch.service_id ?? null) : current.service_id;
      const effectivePrice = Number(patch.price ?? current.price);

      // Edição sob o mesmo lock por data do motor: conflito, status e histórico
      // são resolvidos na mesma transação do banco.
      const { data: rpcResult, error: rpcError } = await supabaseAdmin.rpc(
        'admin_upsert_appointment',
        {
          p_appointment_id: appointmentId,
          p_client_id: current.client_id,
          p_service_id: effectiveServiceId,
          p_service_name: String(patch.service_name ?? current.service_name),
          p_price: effectivePrice,
          p_duration_minutes: effectiveDuration,
          p_appointment_date: effectiveDate,
          p_start_time: effectiveStart,
          p_end_time: effectiveEnd,
          p_status: effectiveStatus,
          p_notes: 'notes' in patch ? (patch.notes ?? null) : current.notes,
          p_cancellation_reason:
            'cancellation_reason' in patch
              ? (patch.cancellation_reason ?? null)
              : current.cancellation_reason,
        },
      );

      if (rpcError) {
        res.status(500).json({ error: 'Não foi possível atualizar o agendamento.' });
        return;
      }

      const result = toEnginePayload(rpcResult);

      if (result.ok !== true) {
        const failure = mapAppointmentEngineFailure(result.code);
        res.status(failure.status).json({
          ok: false,
          code: result.code ?? 'unknown',
          error: failure.message,
        });
        return;
      }

      const { data: updated, error: updateErr } = await supabaseAdmin
        .from('appointments')
        .select(ADMIN_APPOINTMENT_SELECT)
        .eq('id', appointmentId)
        .maybeSingle();

      if (updateErr || !updated) {
        res.status(500).json({
          error: 'Agendamento salvo, mas não foi possível carregá-lo agora.',
        });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_appointment_updated',
        resource: 'appointments',
        details: { appointment_id: appointmentId, updated_keys: Object.keys(patch) },
        ip_address: ipHash,
      });

      res.status(200).json({ ok: true, appointment: updated });
      return;
    }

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

  // DELETE: remove bloqueio (?blockId=...), agendamento (?appointmentId=...), mídia (?mediaId=...) ou serviço (?id=...)
  const body = readJsonBody<Record<string, unknown>>(req);
  const blockId =
    readQueryParam(req, 'blockId') ||
    (typeof body.blockId === 'string' ? body.blockId : '');
  const appointmentId =
    readQueryParam(req, 'appointmentId') ||
    (typeof body.appointmentId === 'string' ? body.appointmentId : '');
  const mediaId =
    readQueryParam(req, 'mediaId') ||
    (typeof body.mediaId === 'string' ? body.mediaId : '');
  const serviceId =
    readQueryParam(req, 'id') || (typeof body.id === 'string' ? body.id : '');

  if (blockId) {
    if (!isUuid(blockId)) {
      res.status(400).json({ error: 'Identificador de bloqueio inválido.' });
      return;
    }

    const { error: delBlockErr } = await supabaseAdmin
      .from('blocked_times')
      .delete()
      .eq('id', blockId);

    if (delBlockErr) {
      res.status(500).json({ error: 'Falha ao remover o bloqueio de agenda.' });
      return;
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'admin_block_deleted',
      resource: 'blocked_times',
      details: { block_id: blockId },
      ip_address: ipHash,
    });

    res.status(200).json({ ok: true });
    return;
  }

  if (appointmentId) {
    if (!isUuid(appointmentId)) {
      res.status(400).json({ error: 'Identificador de agendamento inválido.' });
      return;
    }

    const { error: delAppErr } = await supabaseAdmin
      .from('appointments')
      .delete()
      .eq('id', appointmentId);

    if (delAppErr) {
      res.status(500).json({ error: 'Falha ao excluir o agendamento.' });
      return;
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'admin_appointment_deleted',
      resource: 'appointments',
      details: { appointment_id: appointmentId },
      ip_address: ipHash,
    });

    res.status(200).json({ ok: true });
    return;
  }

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
