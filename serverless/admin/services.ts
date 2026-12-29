import crypto from 'node:crypto';
import {
  extractRequestIp,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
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
import {
  clearAvailabilitySyncCache,
  syncAvailabilityPeriodsFromSettings,
} from '../../server/lib/availabilitySync.ts';
import {
  getCachedNormalizedSettingsRow,
  invalidateBusinessSettingsCache,
  primeBusinessSettingsCache,
} from '../../server/lib/settingsCache.ts';
import {
  businessSettingsRowToData,
  normalizeAppointmentDbRow,
  normalizeBusinessSettingsDbRow,
  normalizePreRegisteredClientDbRow,
  normalizeRenewalDbRow,
} from '../../server/lib/dbMappers.ts';
import { fetchAllProfilesWithAuthBackfill } from '../../server/lib/clientProfiles.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import type { Database } from '../../src/types/database.ts';
import {
  addMinutesToTime,
  derivePeriodFromTime,
  fitsWithinShiftSpans,
  getManausIsoDate,
  getManausMinutesNow,
  isValidIsoDate,
  normalizeTimeHHMM,
  rangesOverlap,
  timeToMinutes,
  validateBlockedTimeDraft,
  validateBusinessSettingsInput,
  type AppointmentStatus,
} from '../../src/utils/scheduling.ts';

import { formatPhone, isValidPhone, stripDigits } from '../../src/utils/validators.ts';
import {
  CLOSED_DAY_ERROR_MESSAGE,
  OUTSIDE_WORKING_HOURS_ERROR_MESSAGE,
  findWorkingDayForDate,
  parseWorkingDaysConfig,
  type WorkingDayEntry,
} from '../../src/utils/workingDays.ts';
import {
  EXPIRED_BLOCK_ERROR_MESSAGE,
  filterActiveScheduleBlocks,
  getStudioTodayYmd,
  isScheduleBlockDraftInPast,
} from '../../src/utils/scheduleBlockRules.ts';

const ALLOWED_ADMIN_STATUSES: readonly AppointmentStatus[] = [
  'pending',
  'confirmed',
  'in_progress',
  'completed',
  'cancelled',
  'cancelled_in_time',
  'cancelled_by_admin',
  'rescheduled',
  'missed_deadline',
  'suspended',
  'cancelled_after_suspension',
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
    case 'blocked':
      return {
        status: 409,
        message: 'Este horário está bloqueado na agenda do estúdio.',
      };
    case 'outside_availability':
      return {
        status: 409,
        message:
          'Horário fora dos períodos configurados (Manhã, Tarde ou Noite). Ajuste o horário ou habilite o turno em Horários.',
      };
    case 'past_time':
      return {
        status: 400,
        message: 'Escolha um horário futuro para a data de hoje.',
      };
    case 'invalid_date':
      return {
        status: 400,
        message: 'Não é possível agendar em uma data passada.',
      };
    case 'client_not_found':
      return {
        status: 404,
        message: 'Cliente selecionada não encontrada.',
      };
    case 'pre_client_not_found':
      return {
        status: 404,
        message: 'Pré-cadastro não encontrado ou já convertido em conta ativa.',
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

function isForbiddenRpcError(
  error: { code?: string; message?: string } | null | undefined,
  payload?: Record<string, unknown> | null,
): boolean {
  const errMsg = String(error?.message ?? '').toLowerCase();
  if (errMsg.includes('forbidden') || errMsg.includes('permiss')) {
    return true;
  }
  const code = typeof payload?.code === 'string' ? payload.code.toLowerCase() : '';
  return code === 'forbidden' || code === 'unauthorized';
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
function isMissingRpcError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = String(error.code ?? '');
  const msg = String(error.message ?? '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the function') ||
    msg.includes('does not exist')
  );
}

/**
 * Dias de Atendimento: le a linha do dia em working_days_config (service_role)
 * e devolve a mensagem amigavel quando a data esta fechada ou o horario esta
 * fora da janela aberta. Retorna null quando o agendamento pode seguir (a
 * trava definitiva continua nas RPCs e no trigger do PostgreSQL).
 */
async function fetchWorkingDayBlockMessage(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  dateIso: string,
  startTime: string,
  endTime: string,
): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from('working_days_config')
      .select('day_of_week, day_label, is_open, open_time, close_time');
    if (error || !Array.isArray(data)) return null;
    const config = parseWorkingDaysConfig({ days: data });
    const day: WorkingDayEntry | null = findWorkingDayForDate(config, dateIso);
    if (!day) return null;
    if (day.isOpen !== true) return CLOSED_DAY_ERROR_MESSAGE;
    if (startTime < day.openTime || endTime > day.closeTime) {
      return OUTSIDE_WORKING_HOURS_ERROR_MESSAGE;
    }
    return null;
  } catch {
    return null;
  }
}

export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  try {
    await handleAdminServices(req, res);
  } catch (err) {
    console.error('[admin/services] Erro interno não tratado:', err);
    applyApiSecurityHeaders(res, { noIndex: true });
    res.status(500).json({
      error: 'Não foi possível concluir a operação administrativa no servidor.',
    });
  }
}

async function handleAdminServices(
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
      const normalizedSettings = await getCachedNormalizedSettingsRow(supabaseAdmin);
      void syncAvailabilityPeriodsFromSettings(
        supabaseAdmin,
        businessSettingsRowToData(normalizedSettings),
      ).catch(() => undefined);

      res.status(200).json({
        ok: true,
        settings: normalizedSettings,
      });
      return;
    }

    if (resource === 'clients') {
      const [profilesBundle, preRegisteredResult] = await Promise.all([
        fetchAllProfilesWithAuthBackfill(supabaseAdmin),
        supabaseAdmin.rpc('admin_list_pre_registered_clients_fast', {}),
      ]);
      const preRegisteredPayload = preRegisteredResult.data as
        | { items?: Record<string, unknown>[] }
        | null;
      let preRegistered =
        !preRegisteredResult.error && Array.isArray(preRegisteredPayload?.items)
          ? preRegisteredPayload.items
          : null;

      if (!preRegistered) {
        const { data: fallbackRows } = await supabaseAdmin
          .from('pre_registered_clients')
          .select('*')
          .is('claimed_user_id', null)
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(500);
        preRegistered = (fallbackRows ?? []) as Record<string, unknown>[];
      }

      res.status(200).json({
        ok: true,
        clients: profilesBundle.selectableClients,
        preRegisteredClients: preRegistered.map((row) =>
          normalizePreRegisteredClientDbRow(row),
        ),
      });
      return;
    }

    if (resource === 'direct-conversations') {
      const search = readQueryParam(req, 'search').trim().toLowerCase();
      const [{ data: convs }, { data: preRows }] = await Promise.all([
        supabaseAdmin
          .from('direct_conversations')
          .select('*')
          .order('last_message_at', { ascending: false, nullsFirst: false })
          .limit(200),
        supabaseAdmin
          .from('pre_registered_clients')
          .select('*')
          .is('claimed_user_id', null)
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(200),
      ]);

      const convIds = (convs ?? []).map((c) => c.id);
      const { data: visibleMsgRows } =
        convIds.length > 0
          ? await supabaseAdmin
              .from('direct_messages')
              .select('conversation_id, content, created_at, sender_role, is_read_by_recipient')
              .in('conversation_id', convIds)
              .is('deleted_for_admin_at', null)
              .order('created_at', { ascending: false })
          : { data: [] };

      const unreadByConv = new Map<string, number>();
      const latestByConv = new Map<string, { content: string; createdAt: string }>();
      for (const row of visibleMsgRows ?? []) {
        if (!latestByConv.has(row.conversation_id)) {
          latestByConv.set(row.conversation_id, {
            content: String(row.content ?? '').slice(0, 140),
            createdAt: String(row.created_at ?? ''),
          });
        }
        if (row.sender_role === 'client' && !row.is_read_by_recipient) {
          unreadByConv.set(
            row.conversation_id,
            (unreadByConv.get(row.conversation_id) ?? 0) + 1,
          );
        }
      }

      const items = (convs ?? [])
        .filter((c) => latestByConv.has(c.id))
        .map((c) => {
          const latest = latestByConv.get(c.id);
          return {
            id: c.id,
            clientId: c.client_id ?? null,
            adminId: c.admin_id,
            counterpartName: c.client_account_deleted
              ? 'Conta excluída pelo cliente'
              : c.client_name_snapshot || 'Cliente',
            clientAccountDeleted: Boolean(c.client_account_deleted),
            clientDeletedAt: c.client_deleted_at ?? null,
            lastMessagePreview: latest?.content ?? c.last_message_preview ?? null,
            lastMessageAt: latest?.createdAt ?? c.last_message_at ?? null,
            unreadCount: unreadByConv.get(c.id) ?? 0,
          };
        })
        .filter(
          (item) =>
            !search ||
            `${item.counterpartName} ${item.lastMessagePreview ?? ''}`
              .toLowerCase()
              .includes(search),
        );

      const preRegisteredClients = (preRows ?? [])
        .map((row) => {
          const norm = normalizePreRegisteredClientDbRow(
            row as Record<string, unknown>,
          );
          return {
            id: norm.id,
            firstName: norm.first_name,
            phone: norm.phone,
            contactChannel: norm.contact_channel,
            status: 'pending',
            createdAt: norm.created_at,
            lastAppointment: null,
          };
        })
        .filter(
          (p) =>
            !search ||
            `${p.firstName} ${p.phone ?? ''} ${p.contactChannel}`
              .toLowerCase()
              .includes(search),
        );

      res.status(200).json({
        ok: true,
        items,
        unreadCount: items.reduce((acc, item) => acc + item.unreadCount, 0),
        preRegisteredClients,
      });
      return;
    }

    if (resource === 'direct-messages') {
      const conversationId = readQueryParam(req, 'conversationId').trim();
      if (!isUuid(conversationId)) {
        res.status(400).json({ error: 'Identificador de conversa inválido.' });
        return;
      }

      const { data: conv } = await supabaseAdmin
        .from('direct_conversations')
        .select('*')
        .eq('id', conversationId)
        .maybeSingle();

      if (!conv) {
        res.status(404).json({ error: 'Conversa não encontrada.' });
        return;
      }

      await supabaseAdmin
        .from('direct_messages')
        .update({ is_read_by_recipient: true, read_at: new Date().toISOString() })
        .eq('conversation_id', conversationId)
        .eq('sender_role', 'client')
        .eq('is_read_by_recipient', false)
        .is('deleted_for_admin_at', null);

      const { data: msgs } = await supabaseAdmin
        .from('direct_messages')
        .select('*')
        .eq('conversation_id', conversationId)
        .is('deleted_for_admin_at', null)
        .order('created_at', { ascending: true })
        .limit(500);

      res.status(200).json({
        ok: true,
        conversationId: conv.id,
        adminId: conv.admin_id,
        clientId: conv.client_id ?? null,
        counterpartName: conv.client_account_deleted
          ? 'Conta excluída pelo cliente'
          : conv.client_name_snapshot || 'Cliente',
        clientAccountDeleted: Boolean(conv.client_account_deleted),
        scope: 'staff',
        items: (msgs ?? []).map((m) => ({
          id: m.id,
          senderId: m.sender_id ?? null,
          senderRole: m.sender_role === 'admin' ? 'admin' : 'client',
          content: m.content,
          isReadByRecipient: Boolean(m.is_read_by_recipient),
          readAt: m.read_at ?? null,
          createdAt: m.created_at,
        })),
        total: (msgs ?? []).length,
      });
      return;
    }

    if (resource === 'blocks') {
      let studioToday = getStudioTodayYmd();
      let deletedExpiredCount = 0;

      // Garante limpeza determinística de bloqueios com data encerrada antes de listar
      try {
        const { data: cleanupData } = await supabaseAdmin.rpc(
          'cleanup_expired_schedule_blocks',
        );
        if (cleanupData && typeof cleanupData === 'object') {
          const rec = cleanupData as Record<string, unknown>;
          if (typeof rec.studio_today === 'string' && rec.studio_today.trim()) {
            studioToday = getStudioTodayYmd(rec.studio_today);
          }
          deletedExpiredCount = Math.max(
            0,
            Number(rec.deleted_schedule_blocks_count ?? 0) || 0,
          );
        }
      } catch {
        // Segue com filtro determinístico por fuso local caso a RPC esteja indisponível
      }

      const { data: blocks, error: blocksErr } = await supabaseAdmin
        .from('blocked_times')
        .select(
          'id, block_type, start_date, end_date, period_name, start_time, end_time, reason, created_by',
        )
        .gte('end_date', studioToday)
        .order('start_date', { ascending: true })
        .order('start_time', { ascending: true });

      if (blocksErr) {
        res.status(500).json({ error: 'Falha ao carregar bloqueios de agenda.' });
        return;
      }

      const activeBlocks = filterActiveScheduleBlocks(blocks ?? [], studioToday);
      res.status(200).json({
        ok: true,
        blocks: activeBlocks,
        studio_today: studioToday,
        deleted_expired_count: deletedExpiredCount,
        server_time: new Date().toISOString(),
      });
      return;
    }

    if (resource === 'notifications') {
      const scope = (readQueryParam(req, 'scope') || 'full').toLowerCase();
      const filter = (readQueryParam(req, 'filter') || 'all').toLowerCase();
      const category = (readQueryParam(req, 'category') || 'all').toLowerCase();
      const search = readQueryParam(req, 'search').trim();
      const limit = Number(readQueryParam(req, 'limit')) || 0;
      const offset = Number(readQueryParam(req, 'offset')) || 0;
      const safeLimit = limit > 0 ? limit : scope === 'popover' ? 15 : 40;

      // RPC rápida oficial validada no Supabase: admin_list_notifications_fast
      const { data: fastNotifData, error: fastNotifErr } =
        await supabaseAdmin.rpc('admin_list_notifications_fast', {
          p_limit: Math.max(40, safeLimit + offset),
        });

      if (!fastNotifErr && fastNotifData && typeof fastNotifData === 'object') {
        const fastPayload = toEnginePayload(fastNotifData);
        const rawItems = Array.isArray(fastPayload.items)
          ? (fastPayload.items as Array<Record<string, unknown>>)
          : [];
        const rpcUnreadCount =
          typeof fastPayload.unread_count === 'number' &&
          Number.isFinite(fastPayload.unread_count)
            ? fastPayload.unread_count
            : rawItems.filter((item) => !Boolean(item.is_read)).length;

        const unreadPopoverCount = rawItems.filter(
          (item) =>
            !Boolean(item.is_read) && !Boolean(item.cleared_from_popover),
        ).length;

        const filtered = rawItems.filter((item) => {
          if (scope === 'popover' && Boolean(item.cleared_from_popover)) {
            return false;
          }
          const isRead = Boolean(item.is_read);
          if (filter === 'unread' && isRead) return false;
          if (filter === 'read' && !isRead) return false;
          if (
            category !== 'all' &&
            String(item.category ?? '').toLowerCase() !== category
          ) {
            return false;
          }
          if (search) {
            const hay =
              `${String(item.title ?? '')} ${String(item.message ?? '')} ${String(item.summary_short ?? '')}`.toLowerCase();
            if (!hay.includes(search.toLowerCase())) return false;
          }
          return true;
        });

        const sliced = filtered.slice(offset, offset + safeLimit);
        res.status(200).json({
          ok: true,
          items: sliced,
          total: filtered.length,
          unreadCount: filtered.filter((item) => !Boolean(item.is_read)).length,
          unreadPopoverCount,
          totalUnreadCount: rpcUnreadCount,
          scope,
          filter,
          category,
        });
        return;
      }

      // Fallback legado: RPC staff_get_my_notifications
      const { data: notifData, error: notifErr } = await supabaseAdmin.rpc(
        'staff_get_my_notifications',
        {
          p_actor: auth.context.profile.id,
          p_scope: scope === 'popover' ? 'popover' : 'full',
          p_filter: filter,
          p_category: category,
          p_search: search || null,
          p_limit: safeLimit,
          p_offset: offset,
        },
      );

      if (notifErr) {
        if (isMissingRpcError(notifErr)) {
          const safeLimit = limit > 0 ? limit : scope === 'popover' ? 15 : 50;
          const { data: evRows, error: evErr } = await supabaseAdmin
            .from('notification_events')
            .select('*')
            .in('recipient_role', ['owner', 'admin'])
            .order('created_at', { ascending: false })
            .limit(Math.min(200, Math.max(safeLimit, 50)));

          if (!evErr) {
            const { data: stateRows } = await supabaseAdmin
              .from('notification_user_states' as never)
              .select('notification_id, is_read, read_at, cleared_from_popover')
              .eq('user_id', auth.context.profile.id)
              .limit(500);

            const stateMap = new Map(
              ((stateRows ?? []) as Array<Record<string, unknown>>).map((s) => [
                String(s.notification_id ?? ''),
                s,
              ]),
            );

            const merged: Array<
              Record<string, unknown> & {
                readonly is_read: boolean;
                readonly read_at: unknown;
                readonly cleared_from_popover: boolean;
              }
            > = ((evRows ?? []) as Array<Record<string, unknown>>).map((ev) => {
              const st = stateMap.get(String(ev.id ?? ''));
              return {
                ...ev,
                is_read: st ? Boolean(st.is_read) : Boolean(ev.is_read),
                read_at: st?.read_at ?? ev.read_at ?? null,
                cleared_from_popover: st
                  ? Boolean(st.cleared_from_popover)
                  : false,
              };
            });

            const totalUnreadCount = merged.filter((i) => !i.is_read).length;
            const unreadPopoverCount = merged.filter(
              (i) => !i.is_read && !i.cleared_from_popover,
            ).length;

            const filtered = merged.filter((item) => {
              if (scope === 'popover' && item.cleared_from_popover) return false;
              if (filter === 'unread' && item.is_read) return false;
              if (filter === 'read' && !item.is_read) return false;
              if (
                category !== 'all' &&
                String(item.category ?? '').toLowerCase() !== category
              ) {
                return false;
              }
              if (search) {
                const hay = `${String(item.title ?? '')} ${String(item.message ?? '')}`.toLowerCase();
                if (!hay.includes(search.toLowerCase())) return false;
              }
              return true;
            });

            const sliced = filtered.slice(offset, offset + safeLimit);
            res.status(200).json({
              ok: true,
              items: sliced,
              total: filtered.length,
              unreadCount: filtered.filter((i) => !i.is_read).length,
              unreadPopoverCount,
              totalUnreadCount,
              scope,
              filter,
              category,
            });
            return;
          }
        }

        console.error(
          '[admin/services] Erro em staff_get_my_notifications:',
          notifErr.message,
        );
        res.status(500).json({ error: 'Falha ao carregar alertas de notificação.' });
        return;
      }

      const payload = toEnginePayload(notifData);
      res.status(200).json({
        ok: payload.ok !== false,
        items: Array.isArray(payload.items) ? payload.items : [],
        total: Number(payload.total ?? 0),
        unreadCount: Number(payload.unread_count ?? 0),
        unreadPopoverCount: Number(payload.unread_popover_count ?? 0),
        totalUnreadCount: Number(payload.total_unread_count ?? 0),
        scope: payload.scope ?? scope,
        filter: payload.filter ?? filter,
        category: payload.category ?? category,
      });
      return;
    }

    if (resource === 'notification-detail') {
      const notificationId = readQueryParam(req, 'id').trim();
      if (!isUuid(notificationId)) {
        res.status(400).json({ error: 'Identificador de notificação inválido.' });
        return;
      }

      const { data: detailData, error: detailErr } = await supabaseAdmin.rpc(
        'staff_get_notification_detail',
        {
          p_actor: auth.context.profile.id,
          p_notification_id: notificationId,
        },
      );

      if (detailErr) {
        console.error(
          '[admin/services] Erro em staff_get_notification_detail:',
          detailErr.message,
        );
        res.status(500).json({ error: 'Não foi possível abrir a notificação.' });
        return;
      }

      const payload = toEnginePayload(detailData);
      if (payload.ok === false) {
        const code = typeof payload.code === 'string' ? payload.code : 'error';
        res.status(code === 'not_found' ? 404 : 403).json({
          ok: false,
          code,
          error:
            typeof payload.message === 'string'
              ? payload.message
              : 'Notificação não encontrada.',
        });
        return;
      }

      res.status(200).json({ ...payload, ok: true });
      return;
    }

    if (resource === 'archives') {
      // Ciclo de vida dos convites: expira pendentes vencidos e arquiva
      // finalizados apos 24h antes de montar a lista (falha nunca bloqueia).
      await supabaseAdmin.rpc('sync_and_archive_admin_invites').then(
        () => undefined,
        () => undefined,
      );
      // RPC list_system_archives com as claims da administradora.
      const category = (readQueryParam(req, 'category') || 'all').toLowerCase();
      const search = readQueryParam(req, 'search').trim();
      const dateFrom = readQueryParam(req, 'from').trim();
      const dateTo = readQueryParam(req, 'to').trim();
      const limit = Number(readQueryParam(req, 'limit')) || 50;
      const offset = Number(readQueryParam(req, 'offset')) || 0;

      const { data: archivesData, error: archivesErr } = await supabaseAdmin.rpc(
        'staff_list_system_archives',
        {
          p_actor: auth.context.profile.id,
          p_category: category,
          p_search: search || null,
          p_date_from: isValidIsoDate(dateFrom) ? dateFrom : null,
          p_date_to: isValidIsoDate(dateTo) ? dateTo : null,
          p_limit: limit,
          p_offset: offset,
        },
      );

      if (archivesErr) {
        if (isMissingRpcError(archivesErr)) {
          let arcQuery = supabaseAdmin
            .from('system_archives' as never)
            .select('*')
            .order('archived_at', { ascending: false })
            .limit(Math.min(250, Math.max(limit, 80)));

          if (isValidIsoDate(dateFrom)) {
            arcQuery = arcQuery.gte('archived_at', `${dateFrom}T00:00:00.000Z`);
          }
          if (isValidIsoDate(dateTo)) {
            arcQuery = arcQuery.lte('archived_at', `${dateTo}T23:59:59.999Z`);
          }

          const { data: rawArc, error: rawArcErr } = await arcQuery;
          if (!rawArcErr) {
            const ARCHIVABLE_STATUSES = new Set([
              'completed',
              'cancelled',
              'cancelled_by_client',
              'cancelled_by_admin',
              'cancelled_in_time',
              'cancelled_after_suspension',
              'canceled',
              'canceled_by_client',
              'canceled_by_admin',
            ]);
            const allRows = ((rawArc ?? []) as Array<Record<string, unknown>>).filter(
              (row) => {
                const sourceTable = String(row.source_table ?? '').trim().toLowerCase();
                const archiveCategory = String(row.archive_category ?? '').trim().toLowerCase();
                if (
                  sourceTable === 'appointments' &&
                  archiveCategory !== 'appointment_deleted'
                ) {
                  const originalStatus = String(row.original_status ?? '')
                    .trim()
                    .toLowerCase();
                  if (originalStatus && !ARCHIVABLE_STATUSES.has(originalStatus)) {
                    return false;
                  }
                }
                return true;
              },
            );
            const searchLower = search.toLowerCase();
            const searchMatched = searchLower
              ? allRows.filter((row) =>
                  `${String(row.title ?? '')} ${String(row.subtitle ?? '')} ${String(row.client_display_label ?? '')} ${String(row.archive_reason ?? '')}`
                    .toLowerCase()
                    .includes(searchLower),
                )
              : allRows;

            const counters = {
              completed: searchMatched.filter(
                (r) => r.archive_category === 'appointment_completed',
              ).length,
              cancelled: searchMatched.filter(
                (r) => r.archive_category === 'appointment_cancelled',
              ).length,
              deleted: searchMatched.filter(
                (r) => r.archive_category === 'appointment_deleted',
              ).length,
              client_deleted: searchMatched.filter(
                (r) => r.archive_category === 'client_account_deleted',
              ).length,
              total: searchMatched.length,
            };

            const catFiltered =
              category === 'all'
                ? searchMatched
                : searchMatched.filter((r) => r.archive_category === category);

            res.status(200).json({
              ok: true,
              items: catFiltered.slice(offset, offset + limit),
              total: catFiltered.length,
              counters,
              category,
            });
            return;
          }
        }

        console.error(
          '[admin/services] Erro em staff_list_system_archives:',
          archivesErr.message,
        );
        res.status(500).json({ error: 'Falha ao carregar o arquivo do sistema.' });
        return;
      }

      const payload = toEnginePayload(archivesData);
      res.status(200).json({
        ok: payload.ok !== false,
        items: Array.isArray(payload.items) ? payload.items : [],
        total: Number(payload.total ?? 0),
        counters: payload.counters ?? {},
        category: payload.category ?? category,
      });
      return;
    }

    if (resource === 'appointments') {
      const APPOINTMENT_LIST_COLUMNS =
        'id, client_id, pre_registered_client_id, service_id, service_name, price, duration_minutes, scheduled_date, appointment_date, period, start_time, end_time, status, payment_status, payment_due_date, attendance_status, attendance_confirmed_at, actual_completion_date, completed_early, early_completion_note, completion_payment_method, completed_at, notes, cancellation_reason, booking_origin, booking_code, rescheduled_from_id, previous_appointment_date, previous_start_time, rescheduled_at, rescheduled_by_role, suspended_at, replaced_by_appointment_id, created_at, history_deleted_at';

      const fetchAppointmentsResilient = async () => {
        const primary = await supabaseAdmin
          .from('appointments')
          .select(APPOINTMENT_LIST_COLUMNS)
          .is('history_deleted_at', null)
          .order('scheduled_date', { ascending: true })
          .order('start_time', { ascending: true })
          .limit(500);
        if (!primary.error) return primary;

        return supabaseAdmin
          .from('appointments')
          .select(
            'id, client_id, pre_registered_client_id, service_id, service_name, price, duration_minutes, scheduled_date, start_time, end_time, status, payment_status, payment_due_date, notes, cancellation_reason, suspended_at, created_at',
          )
          .order('scheduled_date', { ascending: true })
          .order('start_time', { ascending: true })
          .limit(500);
      };

      const [
        appointmentsRes,
        profilesBundle,
        preRegRes,
        renewalsRes,
        servicesRes,
        normalizedSettings,
        blocksRes,
        pendingPaymentsRes,
      ] = await Promise.all([
        fetchAppointmentsResilient(),
        fetchAllProfilesWithAuthBackfill(supabaseAdmin),
        supabaseAdmin
          .from('pre_registered_clients')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(500),
        supabaseAdmin
          .from('appointment_renewal_requests')
          .select(
            'id, appointment_id, client_id, justification, status, admin_note, decided_by, decided_at, created_at, updated_at',
          )
          .order('created_at', { ascending: false })
          .limit(100),
        supabaseAdmin
          .from('services')
          .select(
            'id, name, price, duration_minutes, buffer_minutes, allowed_periods, is_published',
          )
          .order('name', { ascending: true })
          .limit(150),
        getCachedNormalizedSettingsRow(supabaseAdmin),
        (async () => {
          const studioToday = getStudioTodayYmd();
          try {
            await supabaseAdmin.rpc('cleanup_expired_schedule_blocks');
          } catch {
            // Melhor esforço: filtro abaixo garante apenas bloqueios ativos
          }
          return supabaseAdmin
            .from('blocked_times')
            .select(
              'id, block_type, start_date, end_date, period_name, start_time, end_time, reason, created_by',
            )
            .gte('end_date', studioToday)
            .order('start_date', { ascending: true })
            .limit(150);
        })(),
        supabaseAdmin
          .from('payments')
          .select('appointment_id, amount_pending, due_date, status')
          .eq('status', 'pending')
          .gt('amount_pending', 0)
          .not('appointment_id', 'is', null)
          .limit(300),
      ]);

      if (appointmentsRes.error) {
        console.error(
          '[admin/services] Erro ao consultar appointments:',
          appointmentsRes.error.message,
        );
        res.status(500).json({ error: 'Falha ao carregar agendamentos e reservas.' });
        return;
      }

      // Registros com deleted_at ou history_deleted_at já estão no arquivo:
      // não voltam para a agenda nem para o CRM.
      const normalizedAppointments = (appointmentsRes.data ?? [])
        .filter((row) => {
          const rec = row as Record<string, unknown>;
          return !rec.deleted_at && !rec.history_deleted_at;
        })
        .map((row) => normalizeAppointmentDbRow(row as Record<string, unknown>));
      const profiles = profilesBundle.allProfiles;
      const normalizedPreClients = preRegRes.error
        ? []
        : (preRegRes.data ?? []).map((row) =>
            normalizePreRegisteredClientDbRow(row as Record<string, unknown>),
          );
      const normalizedRenewals = renewalsRes.error
        ? []
        : (renewalsRes.data ?? []).map((row) =>
            normalizeRenewalDbRow(row as Record<string, unknown>),
          );
      const services = servicesRes.error ? [] : (servicesRes.data ?? []);
      const blocks = blocksRes.error ? [] : (blocksRes.data ?? []);

      // Sincronização leve em background (usa cache de assinatura de 60s)
      void syncAvailabilityPeriodsFromSettings(
        supabaseAdmin,
        businessSettingsRowToData(normalizedSettings),
      ).catch(() => undefined);

      const profileMap = new Map(profiles.map((p) => [p.id, p]));
      const preClientMap = new Map(normalizedPreClients.map((p) => [p.id, p]));
      const renewalByAppointment = new Map(
        normalizedRenewals.map((r) => [r.appointment_id, r]),
      );
      const pendingPaymentByAppointment = new Map<
        string,
        { dueDate: string | null; amountPending: number }
      >();
      if (!pendingPaymentsRes.error) {
        for (const p of pendingPaymentsRes.data ?? []) {
          if (!p.appointment_id) continue;
          const prev = pendingPaymentByAppointment.get(p.appointment_id);
          const amt = Number(p.amount_pending) || 0;
          const due = typeof p.due_date === 'string' ? p.due_date.slice(0, 10) : null;
          pendingPaymentByAppointment.set(p.appointment_id, {
            dueDate: due ?? prev?.dueDate ?? null,
            amountPending: (prev?.amountPending ?? 0) + amt,
          });
        }
      }

      const enriched = normalizedAppointments.map((row) => {
        const client = row.client_id ? profileMap.get(row.client_id) : undefined;
        const preClient = row.pre_registered_client_id
          ? preClientMap.get(row.pre_registered_client_id)
          : undefined;
        const pendingPay = pendingPaymentByAppointment.get(row.id);
        return {
          ...row,
          payment_due_date: row.payment_due_date ?? pendingPay?.dueDate ?? null,
          payment_pending_amount:
            row.payment_pending_amount > 0
              ? row.payment_pending_amount
              : pendingPay?.amountPending ?? 0,
          client_name: client?.full_name ?? preClient?.first_name ?? 'Cliente',
          client_phone: client?.phone ?? preClient?.phone ?? '',
          client_email: client?.email ?? '',
          client_contact_channel: preClient?.contact_channel ?? null,
          is_pre_registered: Boolean(!row.client_id && row.pre_registered_client_id),
          renewal_request: renewalByAppointment.get(row.id) ?? null,
        };
      });

      const appointmentMap = new Map(enriched.map((a) => [a.id, a]));
      const enrichedRenewals = normalizedRenewals.map((reqRow) => {
        const app = appointmentMap.get(reqRow.appointment_id);
        const client = profileMap.get(reqRow.client_id);
        return {
          ...reqRow,
          client_name: client?.full_name ?? app?.client_name ?? 'Cliente',
          client_phone: client?.phone ?? app?.client_phone ?? '',
          service_id: app?.service_id ?? null,
          service_name: app?.service_name ?? 'Serviço',
          scheduled_date: app?.scheduled_date ?? '',
          start_time: app?.start_time ?? '',
          booking_code: app?.booking_code ?? null,
          duration_minutes: app?.duration_minutes ?? 60,
        };
      });

      const selectableClients = profilesBundle.selectableClients;

      res.status(200).json({
        ok: true,
        appointments: enriched,
        clients: selectableClients,
        preRegisteredClients: normalizedPreClients,
        renewalRequests: enrichedRenewals,
        services,
        settings: normalizedSettings,
        blocks,
      });
      return;
    }

    const [
      { data: initialCategories, error: catError },
      { data: services, error: svcError },
      { data: media, error: mediaError },
    ] = await Promise.all([
      supabaseAdmin
        .from('service_categories')
        .select('id, name, slug, sort_order, is_active')
        .order('sort_order', { ascending: true })
        .limit(50),
      supabaseAdmin
        .from('services')
        .select(
          'id, category_id, name, description, price, duration_minutes, buffer_minutes, allowed_periods, is_published, is_featured, maintenance_interval_days, created_at, updated_at',
        )
        .order('is_featured', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(200),
      supabaseAdmin
        .from('service_media')
        .select('id, service_id, media_url, media_type, sort_order, created_at')
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(500),
    ]);

    if (catError) {
      res.status(500).json({ error: 'Falha ao carregar categorias de serviços.' });
      return;
    }

    let categories = initialCategories ?? [];
    if (categories.length === 0) {
      const { data: seeded } = await supabaseAdmin
        .from('service_categories')
        .upsert(DEFAULT_CATEGORIES.map((item) => ({ ...item })), {
          onConflict: 'slug',
        })
        .select('id, name, slug, sort_order, is_active')
        .order('sort_order', { ascending: true });
      categories = seeded ?? [];
    }

    if (svcError || mediaError) {
      res.status(500).json({ error: 'Falha ao carregar o catálogo de serviços.' });
      return;
    }

    res.status(200).json({
      ok: true,
      categories,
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

      const studioToday = getStudioTodayYmd();
      if (
        isScheduleBlockDraftInPast(
          validated.data.startDate,
          validated.data.endDate,
          studioToday,
        )
      ) {
        res.status(400).json({ error: EXPIRED_BLOCK_ERROR_MESSAGE });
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
        const errCode = (blockErr as { code?: string } | null)?.code ?? '';
        const errMessage = String(blockErr?.message ?? '');
        if (
          errCode === '22023' ||
          errMessage.toLowerCase().includes('data que ja foi encerrada') ||
          errMessage.toLowerCase().includes('data que já foi encerrada')
        ) {
          res.status(400).json({ error: EXPIRED_BLOCK_ERROR_MESSAGE });
          return;
        }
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

    if (action === 'sync-overdue') {
      // Status de agendamentos são controlados manualmente pela administradora;
      // nunca realiza suspensões automáticas em segundo plano.
      if (body.manual !== true) {
        res.status(200).json({ ok: true, suspendedCount: 0, manualOnly: true });
        return;
      }
      const { data: syncData, error: syncErr } = await supabaseAdmin.rpc(
        'sync_overdue_appointments',
      );
      if (syncErr) {
        res.status(200).json({ ok: true, suspendedCount: 0 });
        return;
      }
      const payload = toEnginePayload(syncData);
      const suspendedCount = Number(
        payload.suspended_count ?? payload.updated_count ?? payload.count ?? 0,
      );
      if (suspendedCount > 0) {
        try {
          const { processGmailPushBotBatch } = await import(
            '../bot/gmail-push-worker.ts'
          );
          await processGmailPushBotBatch(supabaseAdmin, 10);
        } catch {
          // não interrompe a sincronização de atrasos caso o disparo imediato falhe
        }
      }
      res.status(200).json({ ok: true, suspendedCount, result: payload });
      return;
    }

    if (action === 'check-preregistration-phone-restriction') {
      const phoneDigits = stripDigits(
        typeof body.phone === 'string' ? body.phone : '',
      );
      if (phoneDigits.length < 10) {
        res.status(200).json({
          ok: true,
          restriction: {
            restricted: false,
            restriction_kind: 'none',
            can_override: true,
          },
        });
        return;
      }
      const { data: restrictionData, error: restrictionError } =
        await supabaseAdmin.rpc('admin_check_preregistration_phone_restriction', {
          p_phone: phoneDigits,
        });
      if (restrictionError || !restrictionData) {
        console.warn(
          '[admin/services] admin_check_preregistration_phone_restriction indisponível:',
          restrictionError?.message ?? 'empty',
        );
        res.status(200).json({
          ok: true,
          restriction: {
            restricted: false,
            restriction_kind: 'none',
            can_override: true,
          },
        });
        return;
      }
      res.status(200).json({
        ok: true,
        restriction: toEnginePayload(restrictionData),
      });
      return;
    }

    if (action === 'create-pre-registered-client') {
      const firstName =
        typeof body.firstName === 'string'
          ? body.firstName.trim().slice(0, 60)
          : '';
      const contactChannel =
        body.contactChannel === 'instagram' ? 'instagram' : 'whatsapp';
      const rawPhone = typeof body.phone === 'string' ? body.phone.trim() : '';
      const phoneDigits = stripDigits(rawPhone);
      const allowBannedPhoneOverride =
        body.allowBannedPhoneOverride === true ||
        body.allow_banned_phone_override === true ||
        body.p_allow_banned_phone_override === true;
      const instagramHandle =
        typeof body.instagramHandle === 'string'
          ? body.instagramHandle.trim().slice(0, 60)
          : typeof body.instagram_handle === 'string'
            ? body.instagram_handle.trim().slice(0, 60)
            : '';
      const preNotes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

      if (firstName.length < 2) {
        res.status(400).json({ error: 'Informe o primeiro nome da cliente.' });
        return;
      }
      if (contactChannel === 'whatsapp' && !isValidPhone(phoneDigits)) {
        res.status(400).json({ error: 'Informe um telefone/WhatsApp válido com DDD.' });
        return;
      }

      // Instagram: só o primeiro nome, sem telefone.
      // WhatsApp é gravado só com dígitos: o banco normaliza e compara assim.
      const normalizedPhone =
        contactChannel === 'whatsapp' ? phoneDigits : null;

      // Trava de moderação do WhatsApp: bloqueado nunca cria; banido exige
      // confirmação explícita do administrador (registrada em auditoria no banco).
      if (normalizedPhone !== null) {
        const { data: phoneRestrictionData, error: phoneRestrictionError } =
          await supabaseAdmin.rpc('admin_check_preregistration_phone_restriction', {
            p_phone: normalizedPhone,
          });
        if (!phoneRestrictionError && phoneRestrictionData) {
          const phoneRestriction = toEnginePayload(phoneRestrictionData);
          const restrictionKind = String(phoneRestriction.restriction_kind ?? 'none');
          if (restrictionKind === 'blocked') {
            const blockedMessage =
              typeof phoneRestriction.message === 'string' &&
              phoneRestriction.message.trim()
                ? phoneRestriction.message
                : 'O número de telefone informado está vinculado a uma conta bloqueada.';
            res.status(403).json({
              ok: false,
              code: 'PHONE_BLOCKED',
              restriction: phoneRestriction,
              message: blockedMessage,
              error: blockedMessage,
            });
            return;
          }
          if (restrictionKind === 'banned' && !allowBannedPhoneOverride) {
            const bannedMessage =
              typeof phoneRestriction.message === 'string' &&
              phoneRestriction.message.trim()
                ? phoneRestriction.message
                : 'O número de telefone informado está vinculado a uma conta banida.';
            res.status(403).json({
              ok: false,
              code: 'PHONE_BANNED_REQUIRES_CONFIRMATION',
              restriction: phoneRestriction,
              warning_prompt:
                typeof phoneRestriction.warning_prompt === 'string' &&
                phoneRestriction.warning_prompt.trim()
                  ? phoneRestriction.warning_prompt
                  : 'Deseja realmente criar o pré-cadastro?',
              message: bannedMessage,
              error: bannedMessage,
            });
            return;
          }
        } else if (phoneRestrictionError) {
          console.warn(
            '[admin/services] Checagem de telefone do pré-cadastro indisponível:',
            phoneRestrictionError.message,
          );
        }
      }

      // Evita duplicação de pré-cadastro pendente com o mesmo WhatsApp (comparando por dígitos,
      // espelhando o índice único regexp_replace(phone, '\D', '', 'g') no banco).
      // Instagram não tem telefone, então não há chave de duplicidade para comparar.
      let existingPending: Record<string, unknown> | null = null;
      if (normalizedPhone !== null) {
        const { data: pendingRows } = await supabaseAdmin
          .from('pre_registered_clients')
          .select('*')
          .is('claimed_user_id', null)
          .eq('status', 'pending')
          .not('phone', 'is', null)
          .limit(500);

        const match = ((pendingRows ?? []) as Record<string, unknown>[]).find(
          (row) => stripDigits(String(row.phone ?? '')) === phoneDigits,
        );
        existingPending = match ?? null;
      }

      if (existingPending) {
        const normalizedExisting = normalizePreRegisteredClientDbRow(existingPending);
        res.status(200).json({
          ok: true,
          reused: true,
          preRegisteredClient: normalizedExisting,
        });
        return;
      }

      // Criação segura no banco: código legível PRE-XXXX, trava de moderação no
      // servidor e registro em auditoria quando o telefone banido é confirmado.
      const rpcCreatePre = await supabaseAdmin.rpc(
        'admin_create_pre_registered_client_safe',
        {
          p_full_name: firstName,
          p_channel: contactChannel,
          p_phone: normalizedPhone,
          p_instagram_handle:
            contactChannel === 'instagram' && instagramHandle
              ? instagramHandle
              : null,
          p_notes: preNotes || null,
          p_allow_banned_phone_override: allowBannedPhoneOverride,
        },
      );

      let normalizedPre = null as ReturnType<
        typeof normalizePreRegisteredClientDbRow
      > | null;

      if (!rpcCreatePre.error && rpcCreatePre.data) {
        const rpcPayload = toEnginePayload(rpcCreatePre.data);
        const rpcRestriction =
          rpcPayload.restriction &&
          typeof rpcPayload.restriction === 'object'
            ? (rpcPayload.restriction as Record<string, unknown>)
            : null;
        if (rpcPayload.created === false || rpcPayload.ok === false) {
          const rpcCode = String(rpcPayload.code ?? '');
          const rpcMessage =
            typeof rpcPayload.message === 'string' &&
            rpcPayload.message.trim().length > 0
              ? rpcPayload.message
              : null;
          if (rpcCode === 'phone_blocked') {
            res.status(403).json({
              ok: false,
              code: 'PHONE_BLOCKED',
              restriction: rpcRestriction ?? rpcPayload,
              message:
                rpcMessage ??
                'O número de telefone informado está vinculado a uma conta bloqueada.',
              error:
                rpcMessage ??
                'O número de telefone informado está vinculado a uma conta bloqueada.',
            });
            return;
          }
          if (rpcCode === 'phone_banned_requires_confirmation') {
            res.status(403).json({
              ok: false,
              code: 'PHONE_BANNED_REQUIRES_CONFIRMATION',
              restriction: rpcRestriction ?? rpcPayload,
              warning_prompt:
                typeof rpcRestriction?.warning_prompt === 'string' &&
                rpcRestriction.warning_prompt.trim()
                  ? rpcRestriction.warning_prompt
                  : 'Deseja realmente criar o pré-cadastro?',
              message:
                rpcMessage ??
                'O número de telefone informado está vinculado a uma conta banida.',
              error:
                rpcMessage ??
                'O número de telefone informado está vinculado a uma conta banida.',
            });
            return;
          }
          const isDuplicate =
            rpcCode === 'duplicate_phone' || rpcCode === 'phone_exists';
          const isValidation =
            rpcCode === 'invalid_phone' || rpcCode === 'invalid_parameters';

          if (isDuplicate || isValidation) {
            res.status(isDuplicate ? 409 : 400).json({
              ok: false,
              code: rpcCode.toUpperCase(),
              error:
                rpcMessage ??
                (isDuplicate
                  ? 'Já existe um pré-cadastro pendente com este WhatsApp.'
                  : 'Dados inválidos para o pré-cadastro.'),
            });
            return;
          }
          // Se a RPC retornou `forbidden` ou outro erro de contexto (ex.: auth.uid() nulo em service_role),
          // segue para o insert direto autenticado abaixo.
        } else {
          const createdRow =
            rpcPayload.pre_client &&
            typeof rpcPayload.pre_client === 'object'
              ? (rpcPayload.pre_client as Record<string, unknown>)
              : {};
          const resolvedId =
            (typeof rpcPayload.id === 'string' && rpcPayload.id) ||
            (typeof createdRow.id === 'string' && createdRow.id) ||
            (typeof rpcPayload.pre_client_id === 'string' &&
              rpcPayload.pre_client_id) ||
            (typeof rpcPayload.pre_registered_client_id === 'string' &&
              rpcPayload.pre_registered_client_id) ||
            '';
          if (resolvedId) {
            normalizedPre = normalizePreRegisteredClientDbRow({
              ...createdRow,
              ...rpcPayload,
              id: resolvedId,
              pre_client_code:
                (typeof rpcPayload.pre_client_code === 'string' &&
                  rpcPayload.pre_client_code) ||
                (typeof createdRow.pre_client_code === 'string' &&
                  createdRow.pre_client_code) ||
                null,
              first_name:
                (typeof createdRow.first_name === 'string' &&
                  createdRow.first_name) ||
                rpcPayload.first_name ||
                firstName,
              phone:
                (typeof createdRow.phone === 'string' && createdRow.phone) ||
                rpcPayload.phone ||
                normalizedPhone,
              contact_channel:
                createdRow.contact_channel ??
                rpcPayload.contact_channel ??
                contactChannel,
            });
            // Garante que created_by registre o administrador autenticado
            await supabaseAdmin
              .from('pre_registered_clients')
              .update({ created_by: auth.context.profile.id })
              .eq('id', resolvedId)
              .is('created_by', null)
              .then(undefined, () => undefined);
          }
        }
      } else if (rpcCreatePre.error) {
        console.warn(
          '[admin/services] RPC admin_create_pre_registered_client_safe indisponível/falhou, usando insert direto:',
          rpcCreatePre.error.message,
        );
      }

      if (!normalizedPre) {
        let createdPre: Record<string, unknown> | null = null;
        let preErr: { code?: string; message?: string } | null = null;

        const primaryInsert = await supabaseAdmin
          .from('pre_registered_clients')
          .insert({
            first_name: firstName,
            phone: normalizedPhone,
            contact_channel: contactChannel,
            created_by: auth.context.profile.id,
            instagram_handle:
              contactChannel === 'instagram' && instagramHandle
                ? instagramHandle
                : null,
            notes: preNotes || null,
          })
          .select('*')
          .single();

        createdPre = (primaryInsert.data as Record<string, unknown> | null) ?? null;
        preErr = primaryInsert.error;

        // Resiliência para bancos que ainda não tenham a coluna contact_channel (42703)
        // ou mantenham phone NOT NULL para Instagram (23502)
        if (preErr && (preErr.code === '42703' || preErr.code === '23502')) {
          const fallbackPayload: Record<string, unknown> = {
            first_name: firstName,
            phone:
              normalizedPhone ??
              (preErr.code === '23502' ? 'Instagram' : null),
            created_by: auth.context.profile.id,
          };
          if (preErr.code !== '42703') {
            fallbackPayload.contact_channel = contactChannel;
          }
          const retryInsert = await supabaseAdmin
            .from('pre_registered_clients')
            .insert(fallbackPayload as never)
            .select('*')
            .single();
          createdPre = (retryInsert.data as Record<string, unknown> | null) ?? null;
          preErr = retryInsert.error;
        }

        if (preErr || !createdPre) {
          console.error(
            '[admin/services] Erro ao salvar pré-cadastro no banco:',
            preErr?.code,
            preErr?.message,
          );
          const isDuplicate =
            (preErr?.code ?? '') === '23505' ||
            (preErr?.message ?? '').toLowerCase().includes('duplicate');
          res.status(isDuplicate ? 409 : 500).json({
            error: isDuplicate
              ? 'Já existe um pré-cadastro pendente com este WhatsApp. Selecione-o na lista ou edite o cadastro existente.'
              : 'Não foi possível criar o pré-cadastro rápido no banco de dados.',
          });
          return;
        }

        normalizedPre = normalizePreRegisteredClientDbRow({
          ...createdPre,
          contact_channel: createdPre.contact_channel ?? contactChannel,
        });

        // Notificação interna não bloqueante para o painel administrativo,
        // com o código legível PRE-XXXX e a situação em linguagem simples.
        await supabaseAdmin
          .from('notification_events')
          .insert({
            recipient_role: 'admin',
            event_type: 'pre_registration_created',
            title: 'Novo pré-cadastro criado',
            message: `Pré-cadastro de ${normalizedPre.first_name} criado pelo canal ${normalizedPre.contact_channel}. Pré-cadastro será excluído automaticamente após conversão para conta oficial.`,
            summary_short: 'Aguardando migração para conta oficial',
            related_entity_type: 'pre_registered_client',
            related_entity_id: normalizedPre.id,
            notification_code: normalizedPre.pre_client_code,
            category: 'general',
            severity: 'info',
            metadata: {
              situacao: 'Aguardando migração para conta oficial',
              status_label: 'Aguardando migração para conta oficial',
              pre_client_code: normalizedPre.pre_client_code,
              notification_code: normalizedPre.pre_client_code,
              pre_client_id: normalizedPre.id,
              client_name: normalizedPre.first_name,
              channel: normalizedPre.contact_channel,
              contact_channel: normalizedPre.contact_channel,
              contact:
                normalizedPre.phone ?? normalizedPre.instagram_handle ?? '',
            },
          })
          .then(undefined, () => undefined);
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_pre_registered_client_created',
        resource: 'pre_registered_clients',
        details: {
          pre_registered_client_id: normalizedPre.id,
          pre_client_code: normalizedPre.pre_client_code,
          contact_channel: normalizedPre.contact_channel,
        },
        ip_address: ipHash,
      });

      res.status(201).json({ ok: true, preRegisteredClient: normalizedPre });
      return;
    }

    if (action === 'update-pre-registered-client') {
      const preId =
        typeof body.preRegisteredClientId === 'string' &&
        isUuid(body.preRegisteredClientId)
          ? body.preRegisteredClientId.trim()
          : '';
      const firstName =
        typeof body.firstName === 'string'
          ? body.firstName.trim().slice(0, 60)
          : '';
      const contactChannel =
        body.contactChannel === 'instagram' ? 'instagram' : 'whatsapp';
      const phoneDigits = stripDigits(
        typeof body.phone === 'string' ? body.phone : '',
      );

      if (!preId) {
        res.status(400).json({ error: 'Pré-cadastro inválido.' });
        return;
      }
      if (firstName.length < 2) {
        res.status(400).json({ error: 'Informe o primeiro nome da cliente.' });
        return;
      }
      if (contactChannel === 'whatsapp' && !isValidPhone(phoneDigits)) {
        res.status(400).json({ error: 'Informe um telefone/WhatsApp válido com DDD.' });
        return;
      }

      const { data: currentPre } = await supabaseAdmin
        .from('pre_registered_clients')
        .select('id, claimed_user_id, status')
        .eq('id', preId)
        .maybeSingle();

      if (!currentPre) {
        res.status(404).json({ error: 'Pré-cadastro não encontrado.' });
        return;
      }
      if (currentPre.claimed_user_id) {
        res.status(409).json({
          error: 'Este pré-cadastro já virou conta ativa e não pode mais ser editado.',
        });
        return;
      }
      if (currentPre.status === 'cancelled') {
        res.status(409).json({
          error: 'Este pré-cadastro foi cancelado e está preservado no histórico.',
        });
        return;
      }

      // Só dígitos: o banco normaliza e compara o telefone assim.
      const nextPhone =
        contactChannel === 'whatsapp' ? phoneDigits : null;

      if (nextPhone !== null) {
        const { data: pendingRows } = await supabaseAdmin
          .from('pre_registered_clients')
          .select('id, phone')
          .is('claimed_user_id', null)
          .eq('status', 'pending')
          .neq('id', preId)
          .not('phone', 'is', null)
          .limit(500);

        const duplicateRow = ((pendingRows ?? []) as Record<string, unknown>[]).find(
          (row) => stripDigits(String(row.phone ?? '')) === phoneDigits,
        );
        if (duplicateRow) {
          res.status(409).json({
            error: 'Já existe outro pré-cadastro pendente com este WhatsApp.',
          });
          return;
        }
      }

      let updatedPre: Record<string, unknown> | null = null;
      let updateErr: { code?: string; message?: string } | null = null;

      const primaryUpdate = await supabaseAdmin
        .from('pre_registered_clients')
        .update({
          first_name: firstName,
          phone: nextPhone,
          contact_channel: contactChannel,
        })
        .eq('id', preId)
        .select('*')
        .single();

      updatedPre = (primaryUpdate.data as Record<string, unknown> | null) ?? null;
      updateErr = primaryUpdate.error;

      if (updateErr && (updateErr.code === '42703' || updateErr.code === '23502')) {
        const retryUpdate = await supabaseAdmin
          .from('pre_registered_clients')
          .update({
            first_name: firstName,
            phone:
              nextPhone ?? (updateErr.code === '23502' ? 'Instagram' : null),
          } as never)
          .eq('id', preId)
          .select('*')
          .single();
        updatedPre = (retryUpdate.data as Record<string, unknown> | null) ?? null;
        updateErr = retryUpdate.error;
      }

      if (updateErr || !updatedPre) {
        console.error(
          '[admin/services] Erro ao editar pré-cadastro:',
          updateErr?.code,
          updateErr?.message,
        );
        res.status(409).json({
          error: 'Não foi possível editar o pré-cadastro. Verifique se o WhatsApp já existe.',
        });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_pre_registered_client_updated',
        resource: 'pre_registered_clients',
        details: { pre_registered_client_id: preId },
        ip_address: ipHash,
      });

      res.status(200).json({
        ok: true,
        preRegisteredClient: normalizePreRegisteredClientDbRow(
          updatedPre as Record<string, unknown>,
        ),
      });
      return;
    }

    if (action === 'delete-pre-registered-client') {
      const preId =
        typeof body.preRegisteredClientId === 'string' &&
        isUuid(body.preRegisteredClientId)
          ? body.preRegisteredClientId.trim()
          : '';

      if (!preId) {
        res.status(400).json({ error: 'Pré-cadastro inválido.' });
        return;
      }

      const reasonText =
        typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim().slice(0, 300)
          : 'Pré-cadastro excluído pela administração';

      const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc(
        'admin_delete_pre_registered_client',
        {
          p_pre_client_id: preId,
          p_reason: reasonText,
          p_cancel_future_appointments: true,
        },
      );
      const payload = toEnginePayload(rpcRes);

      if (rpcErr || (payload.deleted !== true && payload.ok !== true)) {
        res.status(409).json({
          error:
            (typeof payload.error === 'string' && payload.error) ||
            (typeof payload.message === 'string' && payload.message) ||
            rpcErr?.message ||
            'Não foi possível excluir o cliente pré-cadastrado.',
        });
        return;
      }

      res.status(200).json({
        ok: true,
        deleted: payload.deleted === true,
        cancelled: payload.deleted === true,
        physical_delete: payload.physical_delete !== false,
        preRegisteredClientId: preId,
        removedActiveAppointments: Number(payload.removed_active_appointments ?? 0),
        cancelledFutureAppointmentsCount: Number(
          payload.removed_active_appointments ??
            payload.cancelled_future_appointments_count ??
            0,
        ),
        updatedCashOverview: payload.updated_cash_overview ?? null,
      });
      return;
    }

    if (action === 'create-appointment') {
      const clientId =
        typeof body.clientId === 'string' && isUuid(body.clientId)
          ? body.clientId.trim()
          : null;
      const preRegisteredClientId =
        typeof body.preRegisteredClientId === 'string' &&
        isUuid(body.preRegisteredClientId)
          ? body.preRegisteredClientId.trim()
          : null;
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
        ALLOWED_ADMIN_STATUSES.includes(body.status as AppointmentStatus)
          ? body.status
          : 'confirmed'
      ) as AppointmentStatus;
      const notes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

      if (!clientId && !preRegisteredClientId) {
        res.status(400).json({
          error: 'Selecione uma cliente cadastrada ou pré-cadastrada para o agendamento.',
        });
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

      const workingDayBlock = await fetchWorkingDayBlockMessage(
        supabaseAdmin,
        scheduledDate,
        startTime,
        endTime,
      );
      if (workingDayBlock) {
        res.status(422).json({ error: workingDayBlock });
        return;
      }

      // Garante que os turnos ativos (Manhã, Tarde, Noite) estejam sincronizados em availability_periods
      // antes de a RPC `admin_create_appointment` executar `mq_slot_check`.
      const normalizedSettings = await getCachedNormalizedSettingsRow(supabaseAdmin);
      await syncAvailabilityPeriodsFromSettings(
        supabaseAdmin,
        businessSettingsRowToData(normalizedSettings),
      ).catch(() => undefined);

      // Usa a RPC `admin_create_appointment` (suporta tanto cliente cadastrada quanto pré-cadastrada)
      let rpcData: unknown = null;
      let rpcErr: { message?: string } | null = null;

      const primaryCall = await supabaseAdmin.rpc('admin_create_appointment', {
        p_client_id: clientId,
        p_pre_registered_client_id: preRegisteredClientId,
        p_service_id: serviceId,
        p_service_name: serviceName,
        p_price: Math.round(price * 100) / 100,
        p_duration_minutes: durationMinutes,
        p_appointment_date: scheduledDate,
        p_start_time: startTime,
        p_end_time: requestedEndTime,
        p_notes: notes || null,
      });
      rpcData = primaryCall.data;
      rpcErr = primaryCall.error;

      // Fallback para assinatura de 9 parâmetros atualizada com `p_new_pre_contact_channel`
      if (rpcErr && serviceId) {
        const newPreFirstName =
          typeof body.newPreFirstName === 'string' && body.newPreFirstName.trim()
            ? body.newPreFirstName.trim().slice(0, 60)
            : null;
        const newPreChannel =
          body.newPreContactChannel === 'instagram' ? 'instagram' : 'whatsapp';
        const newPrePhone =
          newPreChannel === 'whatsapp' &&
          typeof body.newPrePhone === 'string' &&
          body.newPrePhone.trim()
            ? formatPhone(stripDigits(body.newPrePhone))
            : null;

        const channelAwareCall = await (
          supabaseAdmin.rpc as unknown as (
            fn: string,
            args: Record<string, unknown>,
          ) => Promise<{ data: unknown; error: { message?: string } | null }>
        )('admin_create_appointment', {
          p_service_id: serviceId,
          p_appointment_date: scheduledDate,
          p_start_time: startTime,
          p_period: derivePeriodFromTime(startTime),
          p_client_id: clientId,
          p_pre_client_id: preRegisteredClientId,
          p_new_pre_first_name: newPreFirstName,
          p_new_pre_phone: newPrePhone,
          p_new_pre_contact_channel: newPreChannel,
        });
        if (!channelAwareCall.error) {
          rpcData = channelAwareCall.data;
          rpcErr = null;
        }
      }

      // Fallback para assinatura enxuta caso o banco tenha 6 parâmetros em admin_create_appointment
      if (rpcErr && serviceId) {
        const compactCall = await supabaseAdmin.rpc('admin_create_appointment', {
          p_client_id: clientId,
          p_pre_registered_client_id: preRegisteredClientId,
          p_service_id: serviceId,
          p_appointment_date: scheduledDate,
          p_start_time: startTime,
          p_notes: notes || null,
        });
        if (!compactCall.error) {
          rpcData = compactCall.data;
          rpcErr = null;
        }
      }

      // Fallback para serviço avulso ou legado quando cliente cadastrada sem pré-cadastro
      if (rpcErr && clientId && !preRegisteredClientId) {
        const legacyCall = await supabaseAdmin.rpc('admin_upsert_appointment', {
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
        });
        rpcData = legacyCall.data;
        rpcErr = legacyCall.error;
      }

      let result = rpcErr ? { ok: false, code: 'rpc_error' } : toEnginePayload(rpcData);

      // Resiliência autoritativa em America/Manaus + intervalo 0 min + múltiplos agendamentos no mesmo dia:
      // Caso a RPC legada no banco ainda use America/Sao_Paulo ou buffer fixo em slotIntervalMinutes = 0,
      // valida diretamente contra agendamentos ativos ('pending', 'confirmed', 'in_progress') e bloqueios.
      if (
        (rpcErr ||
          result.ok === false ||
          (result.ok !== true && typeof result.appointment_id !== 'string')) &&
        (result.code === 'slot_taken' ||
          result.code === 'past_time' ||
          result.code === 'outside_availability' ||
          result.code === 'rpc_error' ||
          result.code === 'forbidden')
      ) {
        const settingsData = businessSettingsRowToData(normalizedSettings);
        const startMin = timeToMinutes(startTime);
        const endMin = timeToMinutes(endTime);
        const isPastManaus =
          scheduledDate < getManausIsoDate() ||
          (scheduledDate === getManausIsoDate() && startMin < getManausMinutesNow());

        const [{ data: activeApts }, { data: blockRows }] = await Promise.all([
          supabaseAdmin
            .from('appointments')
            .select('start_time, end_time')
            .eq('scheduled_date', scheduledDate)
            .in('status', ['pending', 'confirmed', 'in_progress']),
          supabaseAdmin
            .from('blocked_times')
            .select('block_type, period_name, start_time, end_time')
            .lte('start_date', scheduledDate)
            .gte('end_date', scheduledDate),
        ]);

        const shiftMatch = fitsWithinShiftSpans(settingsData, startMin, endMin);
        const period = shiftMatch.startPeriod;
        const isBlocked = (blockRows ?? []).some((b) => {
          if (b.block_type === 'full_day') return true;
          if (
            b.block_type === 'period' &&
            b.period_name &&
            shiftMatch.spannedPeriods.includes(b.period_name)
          ) {
            return true;
          }
          if (b.block_type === 'custom_slot' && b.start_time && b.end_time) {
            const bStart = timeToMinutes(String(b.start_time).slice(0, 5));
            const bEnd = timeToMinutes(String(b.end_time).slice(0, 5));
            return bStart >= 0 && bEnd > bStart && rangesOverlap(startMin, endMin, bStart, bEnd);
          }
          return false;
        });

        const hasExactOverlap = (activeApts ?? []).some((row) => {
          const aStart = timeToMinutes(String(row.start_time).slice(0, 5));
          const aEnd = timeToMinutes(String(row.end_time).slice(0, 5));
          if (aStart < 0 || aEnd <= aStart) return false;
          return rangesOverlap(startMin, endMin, aStart, aEnd);
        });

        const fitsAnyShift = shiftMatch.fits;

        if (!isPastManaus && !isBlocked && !hasExactOverlap && fitsAnyShift) {
          const bookingCode = `MQ-${getManausIsoDate().replace(/-/g, '').slice(2)}-${crypto
            .randomBytes(4)
            .toString('hex')
            .toUpperCase()}`;
          const safePrice = Math.round(price * 100) / 100;
          const insertPayload = {
            client_id: clientId,
            pre_registered_client_id: preRegisteredClientId,
            service_id: serviceId,
            service_name: serviceName,
            price: safePrice,
            price_snapshot: safePrice,
            duration_minutes: durationMinutes,
            scheduled_date: scheduledDate,
            appointment_date: scheduledDate,
            start_time: startTime,
            end_time: endTime,
            period,
            status: (status === 'pending' ? 'pending' : 'confirmed') as
              | 'pending'
              | 'confirmed',
            booking_origin: (preRegisteredClientId
              ? 'admin_for_preregistered'
              : 'admin_for_registered') as
              | 'admin_for_preregistered'
              | 'admin_for_registered',
            booking_code: bookingCode,
            notes: notes || null,
          };

          const { data: insertedDirect, error: directErr } = await supabaseAdmin
            .from('appointments')
            .insert(insertPayload)
            .select('id')
            .maybeSingle();

          if (!directErr && insertedDirect?.id) {
            result = { ok: true, code: 'created', appointment_id: insertedDirect.id };
            rpcErr = null;
          }
        }
      }

      if (rpcErr) {
        console.error('[admin/services] Erro ao criar agendamento:', rpcErr.message);
        res.status(500).json({ error: 'Não foi possível criar o agendamento.' });
        return;
      }

      if (
        result.ok === false ||
        (result.ok !== true && typeof result.appointment_id !== 'string')
      ) {
        const failure = mapAppointmentEngineFailure(result.code);
        res.status(failure.status).json({
          ok: false,
          code: result.code ?? 'unknown',
          error:
            typeof result.message === 'string' && result.message.trim().length > 0
              ? result.message
              : failure.message,
        });
        return;
      }

      const appointmentId =
        typeof result.appointment_id === 'string' ? result.appointment_id : '';

      const { data: createdRaw, error: createErr } = await supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('id', appointmentId)
        .maybeSingle();

      if (createErr || !createdRaw) {
        res.status(500).json({ error: 'Não foi possível criar o agendamento.' });
        return;
      }

      const created = normalizeAppointmentDbRow(
        createdRaw as Record<string, unknown>,
      );

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_appointment_created',
        resource: 'appointments',
        details: {
          appointment_id: created.id,
          scheduled_date: scheduledDate,
          start_time: startTime,
          pre_registered_client_id: preRegisteredClientId,
        },
        ip_address: ipHash,
      });

      res.status(201).json({ ok: true, appointment: created });
      return;
    }

    if (action === 'reschedule-appointment') {
      const appointmentId =
        typeof body.appointmentId === 'string' && isUuid(body.appointmentId)
          ? body.appointmentId.trim()
          : '';
      const newDate =
        typeof body.newDate === 'string' ? body.newDate.trim() : '';
      const newStartTime = normalizeTimeHHMM(
        typeof body.newStartTime === 'string' ? body.newStartTime : '',
      );
      const newPeriod =
        body.newPeriod === 'morning' ||
        body.newPeriod === 'afternoon' ||
        body.newPeriod === 'night'
          ? body.newPeriod
          : newStartTime
            ? derivePeriodFromTime(newStartTime)
            : 'morning';
      const reason =
        typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : null;

      if (!appointmentId || !isValidIsoDate(newDate) || !newStartTime) {
        res.status(400).json({
          error: 'Informe o agendamento, a nova data e o novo horário válidos.',
        });
        return;
      }

      const { data: currentForWindow } = await supabaseAdmin
        .from('appointments')
        .select('duration_minutes')
        .eq('id', appointmentId)
        .maybeSingle();
      const durationForWindow = Number(currentForWindow?.duration_minutes ?? 60);
      const workingDayBlock = await fetchWorkingDayBlockMessage(
        supabaseAdmin,
        newDate,
        newStartTime,
        addMinutesToTime(newStartTime, durationForWindow),
      );
      if (workingDayBlock) {
        res.status(422).json({ error: workingDayBlock });
        return;
      }

      const normalizedSettings = await getCachedNormalizedSettingsRow(supabaseAdmin);
      await syncAvailabilityPeriodsFromSettings(
        supabaseAdmin,
        businessSettingsRowToData(normalizedSettings),
      ).catch(() => undefined);

      const rpcCall = await (
        supabaseAdmin.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message?: string } | null }>
      )('admin_reschedule_appointment', {
        p_appointment_id: appointmentId,
        p_new_date: newDate,
        p_new_start_time: newStartTime,
        p_new_period: newPeriod,
        p_reason: reason || null,
      });

      let payload = rpcCall.error
        ? { ok: false, code: 'rpc_error' }
        : toEnginePayload(rpcCall.data);

      // Fallback autoritativo via service_role quando a RPC exige auth.uid() não nulo
      if (
        rpcCall.error ||
        isForbiddenRpcError(rpcCall.error, payload) ||
        isMissingRpcError(rpcCall.error)
      ) {
        const { data: currentRaw } = await supabaseAdmin
          .from('appointments')
          .select('*')
          .eq('id', appointmentId)
          .maybeSingle();

        if (!currentRaw) {
          res.status(404).json({ error: 'Agendamento não encontrado.' });
          return;
        }

        const currentApt = normalizeAppointmentDbRow(
          currentRaw as Record<string, unknown>,
        );
        if (
          currentApt.status === 'completed' ||
          currentApt.status === 'cancelled' ||
          currentApt.status === 'cancelled_in_time' ||
          currentApt.status === 'cancelled_by_admin' ||
          currentApt.status === 'cancelled_after_suspension' ||
          currentApt.status === 'no_show' ||
          currentApt.status === 'rescheduled'
        ) {
          res.status(409).json({
            error: 'Este agendamento não pode mais ser reagendado.',
          });
          return;
        }

        const settingsData = businessSettingsRowToData(normalizedSettings);
        const duration = Math.max(15, Number(currentApt.duration_minutes) || 60);
        const startMin = timeToMinutes(newStartTime);
        const newEndTime = addMinutesToTime(newStartTime, duration);
        const endMin = timeToMinutes(newEndTime);
        const isPastManaus =
          newDate < getManausIsoDate() ||
          (newDate === getManausIsoDate() && startMin < getManausMinutesNow());

        if (isPastManaus) {
          res.status(400).json({
            error: 'Não é possível reagendar para uma data ou horário no passado.',
          });
          return;
        }

        const shiftMatch = fitsWithinShiftSpans(settingsData, startMin, endMin);
        if (!shiftMatch.fits) {
          res.status(400).json({
            error: 'O novo horário ultrapassa os turnos de atendimento configurados.',
          });
          return;
        }

        const [{ data: activeApts }, { data: blockRows }] = await Promise.all([
          supabaseAdmin
            .from('appointments')
            .select('id, start_time, end_time')
            .eq('scheduled_date', newDate)
            .in('status', ['pending', 'confirmed', 'in_progress'])
            .neq('id', appointmentId),
          supabaseAdmin
            .from('blocked_times')
            .select('block_type, period_name, start_time, end_time')
            .lte('start_date', newDate)
            .gte('end_date', newDate),
        ]);

        const isBlocked = (blockRows ?? []).some((b) => {
          if (b.block_type === 'full_day') return true;
          if (
            b.block_type === 'period' &&
            b.period_name &&
            shiftMatch.spannedPeriods.includes(b.period_name)
          ) {
            return true;
          }
          if (b.block_type === 'custom_slot' && b.start_time && b.end_time) {
            const bStart = timeToMinutes(String(b.start_time).slice(0, 5));
            const bEnd = timeToMinutes(String(b.end_time).slice(0, 5));
            return (
              bStart >= 0 &&
              bEnd > bStart &&
              rangesOverlap(startMin, endMin, bStart, bEnd)
            );
          }
          return false;
        });

        if (isBlocked) {
          res.status(409).json({
            error: 'Este período ou horário está bloqueado na agenda.',
          });
          return;
        }

        const hasOverlap = (activeApts ?? []).some((row) => {
          const aStart = timeToMinutes(String(row.start_time).slice(0, 5));
          const aEnd = timeToMinutes(String(row.end_time).slice(0, 5));
          return aStart >= 0 && aEnd > aStart && rangesOverlap(startMin, endMin, aStart, aEnd);
        });

        if (hasOverlap) {
          res.status(409).json({
            error: 'Já existe outro atendimento ocupando o novo horário escolhido.',
          });
          return;
        }

        const newBookingCode = `MQ-${getManausIsoDate().replace(/-/g, '').slice(2)}-${crypto
          .randomBytes(4)
          .toString('hex')
          .toUpperCase()}`;

        const { data: createdNew, error: insertNewErr } = await supabaseAdmin
          .from('appointments')
          .insert({
            client_id: currentApt.client_id,
            pre_registered_client_id: currentApt.pre_registered_client_id ?? null,
            service_id: currentApt.service_id,
            service_name: currentApt.service_name,
            price: currentApt.price,
            price_snapshot: currentApt.price,
            duration_minutes: duration,
            scheduled_date: newDate,
            appointment_date: newDate,
            start_time: newStartTime,
            end_time: newEndTime,
            period: shiftMatch.startPeriod ?? newPeriod,
            status: 'confirmed',
            booking_origin: 'rescheduled',
            rescheduled_from_id: appointmentId,
            booking_code: newBookingCode,
            notes: currentApt.notes,
          })
          .select('id, booking_code')
          .single();

        if (insertNewErr || !createdNew) {
          console.error(
            '[admin/services] Erro no fallback de reagendamento:',
            insertNewErr?.message,
          );
          res.status(500).json({
            error: 'Não foi possível reagendar o atendimento neste horário.',
          });
          return;
        }

        await supabaseAdmin
          .from('appointments')
          .update({
            status: 'rescheduled',
            cancellation_reason:
              reason || `Reagendado pela administração para ${newDate} ${newStartTime}`,
          })
          .eq('id', appointmentId);

        let requiresNewToken = false;
        if (currentApt.pre_registered_client_id && !currentApt.client_id) {
          requiresNewToken = true;
          await supabaseAdmin
            .from('pre_registration_tokens')
            .update({ status: 'revoked' })
            .eq('appointment_id', appointmentId)
            .eq('status', 'active')
            .then(undefined, () => undefined);
        }

        await supabaseAdmin
          .from('appointment_status_history')
          .insert({
            appointment_id: appointmentId,
            old_status: currentApt.status,
            new_status: 'rescheduled',
            changed_by: auth.context.profile.id,
            reason:
              reason || `Reagendado pela administração para ${newDate} ${newStartTime}`,
          })
          .then(undefined, () => undefined);

        await supabaseAdmin
          .from('notification_events')
          .insert({
            recipient_role: currentApt.client_id ? 'client' : 'admin',
            event_type: 'appointment_rescheduled',
            title: 'Atendimento reagendado',
            message: `${currentApt.service_name} reagendado para ${newDate} às ${newStartTime}.`,
            metadata: {
              old_appointment_id: appointmentId,
              new_appointment_id: createdNew.id,
              client_id: currentApt.client_id,
              new_booking_code: createdNew.booking_code,
            },
          })
          .then(undefined, () => undefined);

        payload = {
          ok: true,
          code: 'rescheduled',
          old_appointment_id: appointmentId,
          new_appointment_id: createdNew.id,
          new_booking_code: createdNew.booking_code,
          requires_new_preregistration_token: requiresNewToken,
        };
      }

      if (payload.ok === false) {
        const failure = mapAppointmentEngineFailure(payload.code);
        res.status(failure.status).json({
          ok: false,
          code: payload.code ?? 'reschedule_failed',
          error:
            typeof payload.message === 'string' && payload.message.trim().length > 0
              ? payload.message
              : failure.message,
        });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_appointment_rescheduled',
        resource: 'appointments',
        details: {
          old_appointment_id: appointmentId,
          new_appointment_id:
            typeof payload.new_appointment_id === 'string'
              ? payload.new_appointment_id
              : null,
          new_date: newDate,
          new_start_time: newStartTime,
          requires_new_preregistration_token: Boolean(
            payload.requires_new_preregistration_token,
          ),
        },
        ip_address: ipHash,
      });

      res.status(200).json({ ok: true, result: payload });
      return;
    }

    if (action === 'cancel-appointment') {
      const appointmentId =
        typeof body.appointmentId === 'string' && isUuid(body.appointmentId)
          ? body.appointmentId.trim()
          : '';
      const cancelType =
        body.cancelType === 'no_show' ? 'no_show' : 'cancelled_by_admin';
      const reason =
        typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : null;

      if (!appointmentId) {
        res.status(400).json({ error: 'Identificador de agendamento inválido.' });
        return;
      }

      const rpcCall = await (
        supabaseAdmin.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message?: string } | null }>
      )('admin_cancel_appointment', {
        p_appointment_id: appointmentId,
        p_cancel_type: cancelType,
        p_reason: reason || null,
      });

      let payload = rpcCall.error
        ? { ok: false, code: 'rpc_error' }
        : toEnginePayload(rpcCall.data);

      // Fallback autoritativo via service_role quando a RPC exige auth.uid() não nulo
      if (
        rpcCall.error ||
        isForbiddenRpcError(rpcCall.error, payload) ||
        isMissingRpcError(rpcCall.error)
      ) {
        const { data: currentRaw } = await supabaseAdmin
          .from('appointments')
          .select('*')
          .eq('id', appointmentId)
          .maybeSingle();

        if (!currentRaw) {
          res.status(404).json({ error: 'Agendamento não encontrado.' });
          return;
        }

        const currentApt = normalizeAppointmentDbRow(
          currentRaw as Record<string, unknown>,
        );
        if (currentApt.status === 'completed') {
          res.status(409).json({
            error: 'Atendimento já concluído não pode ser cancelado.',
          });
          return;
        }

        const effectiveReason =
          reason ||
          (cancelType === 'no_show'
            ? 'Falta registrada pela administração'
            : 'Cancelado pela administração');

        const { error: cancelUpdateErr } = await supabaseAdmin
          .from('appointments')
          .update({
            status: cancelType,
            cancellation_reason: effectiveReason,
          })
          .eq('id', appointmentId);

        if (cancelUpdateErr) {
          console.error(
            '[admin/services] Erro no fallback de cancelamento:',
            cancelUpdateErr.message,
          );
          res.status(500).json({
            error: 'Não foi possível cancelar o agendamento.',
          });
          return;
        }

        if (currentApt.pre_registered_client_id && !currentApt.client_id) {
          await supabaseAdmin
            .from('pre_registration_tokens')
            .update({ status: 'revoked' })
            .eq('appointment_id', appointmentId)
            .eq('status', 'active')
            .then(undefined, () => undefined);
        }

        await supabaseAdmin
          .from('appointment_status_history')
          .insert({
            appointment_id: appointmentId,
            old_status: currentApt.status,
            new_status: cancelType,
            changed_by: auth.context.profile.id,
            reason: effectiveReason,
          })
          .then(undefined, () => undefined);

        await supabaseAdmin
          .from('notification_events')
          .insert({
            recipient_role: currentApt.client_id ? 'client' : 'admin',
            event_type:
              cancelType === 'no_show'
                ? 'appointment_no_show'
                : 'appointment_cancelled',
            title:
              cancelType === 'no_show'
                ? 'Falta registrada'
                : 'Agendamento cancelado',
            message: `${currentApt.service_name} em ${currentApt.scheduled_date} às ${currentApt.start_time}: ${effectiveReason}.`,
            metadata: {
              appointment_id: appointmentId,
              client_id: currentApt.client_id,
              cancel_type: cancelType,
            },
          })
          .then(undefined, () => undefined);

        payload = {
          ok: true,
          code: cancelType,
          appointment_id: appointmentId,
          status: cancelType,
          slot_released: true,
        };
      }

      if (payload.ok === false) {
        const failure = mapAppointmentEngineFailure(payload.code);
        res.status(failure.status).json({
          ok: false,
          code: payload.code ?? 'cancel_failed',
          error:
            typeof payload.message === 'string' && payload.message.trim().length > 0
              ? payload.message
              : failure.message,
        });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_appointment_cancelled',
        resource: 'appointments',
        details: {
          appointment_id: appointmentId,
          cancel_type: cancelType,
          slot_released: Boolean(payload.slot_released),
        },
        ip_address: ipHash,
      });

      res.status(200).json({ ok: true, result: payload });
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

    if (action === 'send-client-portal-message') {
      const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
      if (!isUuid(clientId)) {
        res.status(400).json({
          error:
            'Cliente ainda não possui conta cadastrada. Para pré-cadastros, envie via WhatsApp ou Instagram.',
        });
        return;
      }

      const { data: targetProfile, error: profileErr } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, role, is_active')
        .eq('id', clientId)
        .maybeSingle();

      if (profileErr || !targetProfile || targetProfile.role !== 'client') {
        res.status(404).json({
          error:
            'Conta de cliente cadastrada não encontrada. Verifique se a cliente já concluiu o cadastro.',
        });
        return;
      }

      const title =
        typeof body.title === 'string' && body.title.trim().length > 0
          ? body.title.trim().slice(0, 160)
          : 'Mensagem do Estúdio — Mariane Quintiliano';
      const message =
        typeof body.message === 'string' && body.message.trim().length > 0
          ? body.message.trim().slice(0, 2000)
          : '';
      if (message.length < 4) {
        res.status(400).json({ error: 'Escreva uma mensagem válida para enviar à cliente.' });
        return;
      }

      const rawKind = typeof body.kind === 'string' ? body.kind.trim() : 'general_thank_you';
      const kind =
        rawKind === 'receipt_thank_you' ||
        rawKind === 'deferred_thank_you' ||
        rawKind === 'booking_confirmation' ||
        rawKind === 'general_thank_you'
          ? rawKind
          : 'general_thank_you';

      const serviceName =
        typeof body.serviceName === 'string' && body.serviceName.trim().length > 0
          ? body.serviceName.trim().slice(0, 160)
          : 'Atendimento do Estúdio';
      const serviceCategory =
        typeof body.serviceCategory === 'string' && body.serviceCategory.trim().length > 0
          ? body.serviceCategory.trim().slice(0, 80)
          : null;
      const scheduledDate =
        typeof body.scheduledDate === 'string' && isValidIsoDate(body.scheduledDate.trim())
          ? body.scheduledDate.trim()
          : null;
      const startTime =
        typeof body.startTime === 'string'
          ? normalizeTimeHHMM(body.startTime.trim())
          : null;
      const bookingCode =
        typeof body.bookingCode === 'string' && body.bookingCode.trim().length > 0
          ? body.bookingCode.trim().slice(0, 40)
          : null;
      const appointmentId = isUuid(body.appointmentId) ? body.appointmentId : null;
      const paymentId = isUuid(body.paymentId) ? body.paymentId : null;
      const receiptCode =
        typeof body.receiptCode === 'string' && body.receiptCode.trim().length > 0
          ? body.receiptCode.trim().slice(0, 60)
          : null;
      const amountPaid = Number.isFinite(Number(body.amountPaid))
        ? Math.max(0, Math.round(Number(body.amountPaid) * 100) / 100)
        : 0;
      const amountPending = Number.isFinite(Number(body.amountPending))
        ? Math.max(0, Math.round(Number(body.amountPending) * 100) / 100)
        : 0;
      const totalServiceValue = Number.isFinite(Number(body.totalServiceValue))
        ? Math.max(0, Math.round(Number(body.totalServiceValue) * 100) / 100)
        : Math.round((amountPaid + amountPending) * 100) / 100;
      const paymentMethod =
        body.paymentMethod === 'pix' ||
        body.paymentMethod === 'cash' ||
        body.paymentMethod === 'card'
          ? body.paymentMethod
          : null;
      const paymentType =
        body.paymentType === 'full' ||
        body.paymentType === 'deposit' ||
        body.paymentType === 'partial' ||
        body.paymentType === 'deferred'
          ? body.paymentType
          : null;
      const paymentStatus =
        body.paymentStatus === 'paid' ||
        body.paymentStatus === 'pending' ||
        body.paymentStatus === 'refunded'
          ? body.paymentStatus
          : null;
      const dueDate =
        typeof body.dueDate === 'string' && isValidIsoDate(body.dueDate.trim())
          ? body.dueDate.trim()
          : null;
      const notes =
        typeof body.notes === 'string' && body.notes.trim().length > 0
          ? body.notes.trim().slice(0, 400)
          : null;
      const paidAt =
        typeof body.paidAt === 'string' && body.paidAt.trim().length > 0
          ? body.paidAt.trim().slice(0, 40)
          : null;

      const summaryShort = [
        serviceName,
        scheduledDate ? `${scheduledDate}${startTime ? ` ${startTime}` : ''}` : null,
        receiptCode ? `Recibo ${receiptCode}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
        .slice(0, 180);

      const nowIso = new Date().toISOString();
      let conversationId: string | null = null;
      let directMessageId: string | null = null;

      // Sincroniza também na nova Central de Mensagens (direct_conversations + direct_messages)
      if (/[A-Za-zÀ-ÿ]/.test(message)) {
        try {
          const { data: existingConv } = await supabaseAdmin
            .from('direct_conversations')
            .select('id')
            .eq('client_id', clientId)
            .eq('admin_id', auth.context.profile.id)
            .maybeSingle();

          conversationId = existingConv?.id ?? null;

          if (!conversationId) {
            const { data: createdConv } = await supabaseAdmin
              .from('direct_conversations')
              .insert({
                client_id: clientId,
                admin_id: auth.context.profile.id,
                client_name_snapshot: targetProfile.full_name || 'Cliente',
                client_account_deleted: false,
                last_message_preview: message.slice(0, 140),
                last_message_at: nowIso,
              })
              .select('id')
              .single();
            conversationId = createdConv?.id ?? null;
          }

          if (conversationId) {
            const { data: createdMsg } = await supabaseAdmin
              .from('direct_messages')
              .insert({
                conversation_id: conversationId,
                sender_id: auth.context.profile.id,
                sender_role: 'admin',
                content: message,
                is_read_by_recipient: false,
              })
              .select('id')
              .single();
            directMessageId = createdMsg?.id ?? null;

            await supabaseAdmin
              .from('direct_conversations')
              .update({
                client_name_snapshot: targetProfile.full_name || 'Cliente',
                last_message_preview: message.slice(0, 140),
                last_message_at: nowIso,
                updated_at: nowIso,
              })
              .eq('id', conversationId);
          }
        } catch (directErr) {
          console.warn(
            '[admin/services] Aviso ao sincronizar direct_messages:',
            directErr,
          );
        }
      }

      const { data: insertedEvent, error: insertNotifErr } = await supabaseAdmin
        .from('notification_events')
        .insert({
          recipient_role: 'client',
          recipient_user_id: clientId,
          event_type: paymentId ? 'studio_direct_message' : 'direct_message_received',
          category: paymentId ? 'payments' : 'messages',
          severity: 'success',
          title,
          message,
          summary_short: summaryShort || message.slice(0, 120),
          related_entity_type: conversationId
            ? 'direct_conversation'
            : paymentId
              ? 'payment'
              : appointmentId
                ? 'appointment'
                : null,
          related_entity_id: conversationId ?? paymentId ?? appointmentId ?? null,
          action_url: conversationId
            ? `/mensagens?conversa=${conversationId}`
            : '/mensagens',
          metadata: {
            kind,
            conversation_id: conversationId,
            message_id: directMessageId,
            service_name: serviceName,
            service_category: serviceCategory,
            scheduled_date: scheduledDate,
            start_time: startTime,
            booking_code: bookingCode,
            appointment_id: appointmentId,
            payment_id: paymentId,
            receipt_code: receiptCode,
            amount_paid: amountPaid,
            amount_pending: amountPending,
            total_service_value: totalServiceValue,
            payment_method: paymentMethod,
            payment_type: paymentType,
            payment_status: paymentStatus,
            due_date: dueDate,
            notes,
            paid_at: paidAt,
            sender_name: auth.context.profile.full_name || 'Mariane Quintiliano',
            sent_at: nowIso,
          },
          is_read: false,
        })
        .select('id, created_at')
        .single();

      if ((insertNotifErr || !insertedEvent) && !directMessageId) {
        console.error(
          '[admin/services] Erro ao registrar mensagem no portal da cliente:',
          insertNotifErr?.message ?? 'unknown',
        );
        res.status(500).json({
          error:
            insertNotifErr?.message ||
            'Não foi possível registrar a mensagem no portal da cliente.',
        });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'client_portal_message_sent',
        resource: directMessageId ? 'direct_messages' : 'notification_events',
        details: {
          notification_id: insertedEvent?.id ?? null,
          conversation_id: conversationId,
          message_id: directMessageId,
          client_id: clientId,
          kind,
          payment_id: paymentId,
          appointment_id: appointmentId,
        },
        ip_address: ipHash,
      });

      res.status(201).json({
        ok: true,
        id: insertedEvent?.id ?? directMessageId ?? `msg-${Date.now()}`,
        conversationId,
        messageId: directMessageId,
        createdAt: insertedEvent?.created_at ?? nowIso,
      });
      return;
    }

    if (action === 'delete-direct-message-for-me') {
      const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : '';
      if (!isUuid(messageId)) {
        res.status(400).json({ error: 'Identificador da mensagem inválido.' });
        return;
      }
      const { error: delErr } = await supabaseAdmin
        .from('direct_messages')
        .update({ deleted_for_admin_at: new Date().toISOString() })
        .eq('id', messageId);

      if (delErr) {
        res.status(500).json({ error: 'Não foi possível excluir a mensagem.' });
        return;
      }
      res.status(200).json({ ok: true });
      return;
    }

    if (action === 'delete-direct-conversation-for-me') {
      const conversationId =
        typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
      if (!isUuid(conversationId)) {
        res.status(400).json({ error: 'Identificador da conversa inválido.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const { data: conv } = await supabaseAdmin
        .from('direct_conversations')
        .select('id, client_account_deleted')
        .eq('id', conversationId)
        .maybeSingle();

      if (!conv) {
        res.status(200).json({ ok: true, deletedConversation: true });
        return;
      }

      const { error: hideErr } = await supabaseAdmin
        .from('direct_messages')
        .update({
          deleted_for_admin_at: nowIso,
        })
        .eq('conversation_id', conversationId)
        .is('deleted_for_admin_at', null);

      if (hideErr) {
        res.status(500).json({ error: 'Não foi possível excluir esta conversa.' });
        return;
      }

      // Marca como lidas apenas mensagens enviadas pela cliente (nunca altera o status de leitura do lado da cliente)
      await supabaseAdmin
        .from('direct_messages')
        .update({
          is_read_by_recipient: true,
          read_at: nowIso,
          read_by_admin_at: nowIso,
        })
        .eq('conversation_id', conversationId)
        .eq('sender_role', 'client')
        .eq('is_read_by_recipient', false);

      // Se a conta da cliente já foi excluída ou não restam mensagens visíveis para a cliente,
      // remove também o cabeçalho vazio da conversa.
      const { count: remainingForClient } = await supabaseAdmin
        .from('direct_messages')
        .select('id', { count: 'exact', head: true })
        .eq('conversation_id', conversationId)
        .is('deleted_for_client_at', null);

      if (conv.client_account_deleted || (remainingForClient ?? 0) === 0) {
        await supabaseAdmin
          .from('direct_conversations')
          .delete()
          .eq('id', conversationId);
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_direct_conversation_deleted_for_me',
        resource: 'direct_conversations',
        details: { conversation_id: conversationId },
        ip_address: ipHash,
      });

      res.status(200).json({ ok: true, conversationId });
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
        maintenance_interval_days:
          validated.fields.maintenance_interval_days ?? null,
      })
      .select(
        'id, category_id, name, description, price, duration_minutes, buffer_minutes, allowed_periods, is_published, is_featured, maintenance_interval_days, created_at, updated_at',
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

      const { data: fastReadData, error: fastReadErr } =
        await supabaseAdmin.rpc('admin_mark_notifications_read', {
          p_notification_id: notificationId,
        });
      const fastReadPayload = toEnginePayload(fastReadData);

      // Sincroniza também o estado por usuária da administradora autenticada
      try {
        await supabaseAdmin.rpc('staff_mark_notification_read', {
          p_actor: auth.context.profile.id,
          p_notification_id: notificationId,
          p_mark_all: false,
        });
      } catch {
        // Ignora erro não bloqueante de sincronização secundária
      }

      if (
        !fastReadErr &&
        (fastReadPayload.success === true ||
          typeof fastReadPayload.updated === 'number' ||
          typeof fastReadPayload.marked_count === 'number' ||
          fastReadData === true)
      ) {
        const unreadCount =
          typeof fastReadPayload.unread_count === 'number'
            ? fastReadPayload.unread_count
            : typeof fastReadPayload.unread_total === 'number'
              ? fastReadPayload.unread_total
              : undefined;
        const markedCount =
          typeof fastReadPayload.marked_count === 'number'
            ? fastReadPayload.marked_count
            : typeof fastReadPayload.updated === 'number'
              ? fastReadPayload.updated
              : 1;
        res.status(200).json({
          ok: true,
          success: true,
          marked_count: markedCount,
          notification_id: notificationId,
          read_at:
            typeof fastReadPayload.read_at === 'string'
              ? fastReadPayload.read_at
              : new Date().toISOString(),
          ...(typeof unreadCount === 'number'
            ? { unread_count: unreadCount, unread_total: unreadCount }
            : {}),
        });
        return;
      }

      const { data: readData, error: readErr } = await supabaseAdmin.rpc(
        'staff_mark_notification_read',
        {
          p_actor: auth.context.profile.id,
          p_notification_id: notificationId,
          p_mark_all: false,
        },
      );

      if (readErr || readData !== true) {
        res.status(500).json({ error: 'Falha ao marcar notificação como lida.' });
        return;
      }

      res.status(200).json({
        ok: true,
        success: true,
        marked_count: 1,
        notification_id: notificationId,
        read_at: new Date().toISOString(),
      });
      return;
    }

    if (action === 'mark-all-notifications-read') {
      const { data: fastReadAllData, error: fastReadAllErr } =
        await supabaseAdmin.rpc('admin_mark_notifications_read', {
          p_notification_id: null,
        });
      const fastReadAllPayload = toEnginePayload(fastReadAllData);

      try {
        await supabaseAdmin.rpc('staff_mark_notification_read', {
          p_actor: auth.context.profile.id,
          p_notification_id: null,
          p_mark_all: true,
        });
      } catch {
        // Ignora erro não bloqueante de sincronização secundária
      }

      if (
        !fastReadAllErr &&
        (fastReadAllPayload.success === true ||
          typeof fastReadAllPayload.updated === 'number' ||
          typeof fastReadAllPayload.marked_count === 'number' ||
          fastReadAllData === true)
      ) {
        const markedCount =
          typeof fastReadAllPayload.marked_count === 'number'
            ? fastReadAllPayload.marked_count
            : typeof fastReadAllPayload.updated === 'number'
              ? fastReadAllPayload.updated
              : 0;
        const unreadCount =
          typeof fastReadAllPayload.unread_count === 'number'
            ? fastReadAllPayload.unread_count
            : typeof fastReadAllPayload.unread_total === 'number'
              ? fastReadAllPayload.unread_total
              : 0;
        res.status(200).json({
          ok: true,
          success: true,
          marked_count: markedCount,
          notification_id: null,
          read_at:
            typeof fastReadAllPayload.read_at === 'string'
              ? fastReadAllPayload.read_at
              : new Date().toISOString(),
          unread_count: unreadCount,
          unread_total: unreadCount,
        });
        return;
      }

      const { data: readAllData, error: readAllErr } = await supabaseAdmin.rpc(
        'staff_mark_notification_read',
        {
          p_actor: auth.context.profile.id,
          p_notification_id: null,
          p_mark_all: true,
        },
      );

      if (readAllErr || readAllData !== true) {
        res.status(500).json({ error: 'Falha ao atualizar notificações.' });
        return;
      }

      res.status(200).json({
        ok: true,
        success: true,
        marked_count: 0,
        notification_id: null,
        read_at: new Date().toISOString(),
        unread_count: 0,
        unread_total: 0,
      });
      return;
    }

    if (action === 'clear-notifications-panel') {
      // Só limpa o popup desta administradora. A tela completa mantém tudo.
      const { data: clearedData, error: clearErr } = await supabaseAdmin.rpc(
        'staff_clear_quick_notifications_panel',
        { p_actor: auth.context.profile.id },
      );

      if (clearErr) {
        res.status(500).json({ error: 'Falha ao limpar o painel de alertas.' });
        return;
      }

      res.status(200).json({
        ok: true,
        cleared: typeof clearedData === 'number' ? clearedData : 0,
      });
      return;
    }

    if (action === 'decide-renewal') {
      const renewalRequestId =
        typeof body.renewalRequestId === 'string' ? body.renewalRequestId.trim() : '';
      const decision =
        body.decision === 'reschedule_late' || body.decision === 'require_new_booking'
          ? body.decision
          : null;
      const newDate =
        typeof body.newDate === 'string' && isValidIsoDate(body.newDate.trim())
          ? body.newDate.trim()
          : null;
      const newStartTime = normalizeTimeHHMM(
        typeof body.newStartTime === 'string' ? body.newStartTime : '',
      );
      const adminNote =
        typeof body.adminNote === 'string' ? body.adminNote.trim().slice(0, 400) : null;

      if (!isUuid(renewalRequestId) || !decision) {
        res.status(400).json({ error: 'Parâmetros da decisão de renovação inválidos.' });
        return;
      }

      if (decision === 'reschedule_late' && (!newDate || !newStartTime)) {
        res.status(400).json({
          error: 'Selecione a nova data e horário disponível para reagendar com atraso.',
        });
        return;
      }

      const { data: decisionData, error: decisionErr } = await supabaseAdmin.rpc(
        'admin_decide_renewal',
        {
          p_renewal_request_id: renewalRequestId,
          p_decision: decision,
          p_new_date: decision === 'reschedule_late' ? newDate : null,
          p_new_start_time: decision === 'reschedule_late' ? newStartTime : null,
          p_admin_note: adminNote,
        },
      );

      let payload = decisionErr
        ? { ok: false, code: 'rpc_error' }
        : toEnginePayload(decisionData);

      // Fallback autoritativo via service_role quando admin_decide_renewal exige auth.uid() não nulo
      if (
        decisionErr ||
        isForbiddenRpcError(decisionErr, payload) ||
        isMissingRpcError(decisionErr)
      ) {
        const { data: reqRow } = await supabaseAdmin
          .from('appointment_renewal_requests')
          .select('*')
          .eq('id', renewalRequestId)
          .maybeSingle();

        if (!reqRow) {
          res.status(404).json({ error: 'Solicitação de renovação não encontrada.' });
          return;
        }

        if (reqRow.status !== 'pending') {
          res.status(409).json({
            error: 'Esta solicitação de renovação já foi decidida.',
          });
          return;
        }

        let newAppointmentId: string | null = null;
        if (decision === 'reschedule_late' && newDate && newStartTime) {
          const { data: oldRaw } = await supabaseAdmin
            .from('appointments')
            .select('*')
            .eq('id', reqRow.appointment_id)
            .maybeSingle();

          if (!oldRaw) {
            res.status(404).json({ error: 'Agendamento original não encontrado.' });
            return;
          }

          const oldApt = normalizeAppointmentDbRow(oldRaw as Record<string, unknown>);
          const duration = Math.max(15, Number(oldApt.duration_minutes) || 60);
          const newEndTime = addMinutesToTime(newStartTime, duration);
          const startMin = timeToMinutes(newStartTime);
          const endMin = timeToMinutes(newEndTime);

          const { data: activeApts } = await supabaseAdmin
            .from('appointments')
            .select('id, start_time, end_time')
            .eq('scheduled_date', newDate)
            .in('status', ['pending', 'confirmed', 'in_progress'])
            .neq('id', oldApt.id);

          const hasOverlap = (activeApts ?? []).some((row) => {
            const aStart = timeToMinutes(String(row.start_time).slice(0, 5));
            const aEnd = timeToMinutes(String(row.end_time).slice(0, 5));
            return aStart >= 0 && aEnd > aStart && rangesOverlap(startMin, endMin, aStart, aEnd);
          });

          if (hasOverlap) {
            res.status(409).json({
              error: 'Já existe outro atendimento no novo horário escolhido.',
            });
            return;
          }

          const newBookingCode = `MQ-${getManausIsoDate().replace(/-/g, '').slice(2)}-${crypto
            .randomBytes(4)
            .toString('hex')
            .toUpperCase()}`;

          const { data: createdLate, error: lateErr } = await supabaseAdmin
            .from('appointments')
            .insert({
              client_id: oldApt.client_id,
              pre_registered_client_id: oldApt.pre_registered_client_id ?? null,
              service_id: oldApt.service_id,
              service_name: oldApt.service_name,
              price: oldApt.price,
              price_snapshot: oldApt.price,
              duration_minutes: duration,
              scheduled_date: newDate,
              appointment_date: newDate,
              start_time: newStartTime,
              end_time: newEndTime,
              period: derivePeriodFromTime(newStartTime),
              status: 'confirmed',
              booking_origin: 'rescheduled',
              rescheduled_from_id: oldApt.id,
              booking_code: newBookingCode,
              notes: oldApt.notes,
            })
            .select('id')
            .single();

          if (lateErr || !createdLate) {
            console.error(
              '[admin/services] Erro no fallback de decide-renewal:',
              lateErr?.message,
            );
            res.status(500).json({
              error: 'Não foi possível criar o novo agendamento da renovação.',
            });
            return;
          }

          newAppointmentId = createdLate.id;
          await supabaseAdmin
            .from('appointments')
            .update({
              status: 'rescheduled',
              cancellation_reason:
                adminNote || `Renovado com atraso para ${newDate} ${newStartTime}`,
            })
            .eq('id', oldApt.id);
        }

        const { error: updReqErr } = await supabaseAdmin
          .from('appointment_renewal_requests')
          .update({
            status: decision,
            admin_note: adminNote,
            decided_by: auth.context.profile.id,
            decided_at: new Date().toISOString(),
          })
          .eq('id', renewalRequestId);

        if (updReqErr) {
          console.error(
            '[admin/services] Erro ao atualizar solicitação de renovação:',
            updReqErr.message,
          );
          res.status(500).json({
            error: 'Não foi possível registrar a decisão de renovação.',
          });
          return;
        }

        await supabaseAdmin
          .from('notification_events')
          .insert({
            recipient_role: 'client',
            event_type: 'renewal_decided',
            title:
              decision === 'reschedule_late'
                ? 'Renovação aprovada com novo horário'
                : 'Nova marcação necessária',
            message:
              decision === 'reschedule_late'
                ? `Seu atendimento foi reagendado para ${newDate} às ${newStartTime}.`
                : adminNote || 'Solicite um novo horário disponível pela agenda.',
            metadata: {
              renewal_request_id: renewalRequestId,
              appointment_id: reqRow.appointment_id,
              new_appointment_id: newAppointmentId,
              client_id: reqRow.client_id,
              decision,
            },
          })
          .then(undefined, () => undefined);

        payload = {
          ok: true,
          decision,
          renewal_request_id: renewalRequestId,
          new_appointment_id: newAppointmentId,
        };
      }

      if (payload.ok === false) {
        const failure = mapAppointmentEngineFailure(payload.code);
        res.status(failure.status).json({
          ok: false,
          code: payload.code ?? 'unknown',
          error:
            typeof payload.message === 'string' ? payload.message : failure.message,
        });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_renewal_decided',
        resource: 'appointment_renewal_requests',
        details: {
          renewal_request_id: renewalRequestId,
          decision,
          new_date: newDate,
          new_start_time: newStartTime,
        },
        ip_address: ipHash,
      });

      res.status(200).json({ ok: true, result: payload });
      return;
    }

    if (action === 'update-settings') {
      const validated = validateBusinessSettingsInput(body);
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      // Aciona prioritariamente a RPC oficial `admin_update_business_settings`
      const { error: rpcSettingsErr } = await supabaseAdmin.rpc(
        'admin_update_business_settings',
        {
          p_studio_name: validated.data.studioName,
          p_phone_whatsapp: validated.data.phoneWhatsapp || null,
          p_whatsapp_mode: validated.data.whatsappMode,
          p_cancellation_limit_hours: validated.data.cancellationLimitHours,
          p_late_tolerance_minutes: validated.data.lateToleranceMinutes,
          p_slot_interval_minutes: validated.data.slotIntervalMinutes,
          p_morning_start: validated.data.morningStart
            ? `${validated.data.morningStart}:00`
            : null,
          p_morning_end: validated.data.morningEnd
            ? `${validated.data.morningEnd}:00`
            : null,
          p_afternoon_start: validated.data.afternoonStart
            ? `${validated.data.afternoonStart}:00`
            : null,
          p_afternoon_end: validated.data.afternoonEnd
            ? `${validated.data.afternoonEnd}:00`
            : null,
          p_night_start: validated.data.nightStart
            ? `${validated.data.nightStart}:00`
            : null,
          p_night_end: validated.data.nightEnd
            ? `${validated.data.nightEnd}:00`
            : null,
        },
      );

      let savedRaw: Record<string, unknown> | null = null;

      if (!rpcSettingsErr) {
        const { data: fetched } = await supabaseAdmin
          .from('business_settings')
          .select('*')
          .limit(1)
          .maybeSingle();
        savedRaw = (fetched as Record<string, unknown> | null) ?? null;
      } else {
        const payload = {
          studio_name: validated.data.studioName,
          phone_whatsapp: validated.data.phoneWhatsapp || null,
          whatsapp_mode: validated.data.whatsappMode,
          cancellation_limit_hours: validated.data.cancellationLimitHours,
          late_tolerance_minutes: validated.data.lateToleranceMinutes,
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
              .select('*')
              .single()
          : await supabaseAdmin
              .from('business_settings')
              .insert(payload)
              .select('*')
              .single();

        if (mutation.error || !mutation.data) {
          res.status(500).json({ error: 'Falha ao salvar as configurações do estúdio.' });
          return;
        }
        savedRaw = mutation.data as unknown as Record<string, unknown>;
      }

      const savedSettings = normalizeBusinessSettingsDbRow(savedRaw);
      invalidateBusinessSettingsCache();
      primeBusinessSettingsCache(savedSettings);
      clearAvailabilitySyncCache();

      // Sincroniza imediatamente `availability_periods` (Manhã, Tarde e Noite)
      // para que `get_available_slots` e `create_appointment` reflitam os novos horários.
      await syncAvailabilityPeriodsFromSettings(
        supabaseAdmin,
        businessSettingsRowToData(savedSettings),
        { force: true },
      ).catch((syncErr) => {
        console.error('[admin/services] Falha ao sincronizar availability_periods:', syncErr);
      });

      await supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'business_settings_updated',
        resource: 'business_settings',
        details: {
          settings_id: savedSettings.id ?? null,
          late_tolerance_minutes: validated.data.lateToleranceMinutes,
          whatsapp_configured: Boolean(validated.data.phoneWhatsapp),
        },
        ip_address: ipHash,
      });

      res.status(200).json({ ok: true, settings: savedSettings });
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
        if (st === 'completed' && current.status !== 'completed') {
          res.status(400).json({
            error:
              'Para concluir um atendimento, utilize o botão Concluir e selecione a forma de pagamento.',
          });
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

      let usedDirectUpdate = !current.client_id;

      if (current.client_id) {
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

        const result = rpcError
          ? { ok: false, code: 'rpc_error' }
          : toEnginePayload(rpcResult);

        if (
          rpcError ||
          isForbiddenRpcError(rpcError, result) ||
          isMissingRpcError(rpcError)
        ) {
          // Fallback direto autenticado quando a RPC rejeita auth.uid() nulo em service_role
          usedDirectUpdate = true;
        } else if (result.ok !== true) {
          const failure = mapAppointmentEngineFailure(result.code);
          res.status(failure.status).json({
            ok: false,
            code: result.code ?? 'unknown',
            error: failure.message,
          });
          return;
        }
      }

      if (usedDirectUpdate) {
        if (
          effectiveStatus === 'pending' ||
          effectiveStatus === 'confirmed' ||
          effectiveStatus === 'in_progress'
        ) {
          const startMin = timeToMinutes(effectiveStart);
          const endMin = timeToMinutes(effectiveEnd);
          const { data: activeApts } = await supabaseAdmin
            .from('appointments')
            .select('id, start_time, end_time')
            .eq('scheduled_date', effectiveDate)
            .in('status', ['pending', 'confirmed', 'in_progress'])
            .neq('id', appointmentId);

          const hasOverlap = (activeApts ?? []).some((row) => {
            const aStart = timeToMinutes(String(row.start_time).slice(0, 5));
            const aEnd = timeToMinutes(String(row.end_time).slice(0, 5));
            return (
              aStart >= 0 &&
              aEnd > aStart &&
              rangesOverlap(startMin, endMin, aStart, aEnd)
            );
          });

          if (hasOverlap) {
            res.status(409).json({
              ok: false,
              code: 'slot_taken',
              error:
                'Este horário já está ocupado por outro atendimento ativo nesta data.',
            });
            return;
          }
        }

        const { error: directUpdateErr } = await supabaseAdmin
          .from('appointments')
          .update({
            ...patch,
            scheduled_date: effectiveDate,
            appointment_date: effectiveDate,
            start_time: `${effectiveStart}:00`,
            end_time: `${effectiveEnd}:00`,
            price: effectivePrice,
            price_snapshot: effectivePrice,
            duration_minutes: effectiveDuration,
            status: effectiveStatus as AppointmentStatus,
            period: derivePeriodFromTime(effectiveStart),
          })
          .eq('id', appointmentId);

        if (directUpdateErr) {
          console.error(
            '[admin/services] Erro ao atualizar agendamento:',
            directUpdateErr.message,
          );
          res.status(500).json({ error: 'Não foi possível atualizar o agendamento.' });
          return;
        }

        if (effectiveStatus !== current.status) {
          await supabaseAdmin
            .from('appointment_status_history')
            .insert({
              appointment_id: appointmentId,
              old_status: current.status,
              new_status: effectiveStatus,
              changed_by: auth.context.profile.id,
              reason:
                ('cancellation_reason' in patch
                  ? patch.cancellation_reason
                  : null) ?? 'Status atualizado pela administração',
            })
            .then(undefined, () => undefined);
        }
      }

      const { data: updatedRaw, error: updateErr } = await supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('id', appointmentId)
        .maybeSingle();

      if (updateErr || !updatedRaw) {
        res.status(500).json({
          error: 'Agendamento salvo, mas não foi possível carregá-lo agora.',
        });
        return;
      }

      const updated = normalizeAppointmentDbRow(
        updatedRaw as Record<string, unknown>,
      );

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
        'id, category_id, name, description, price, duration_minutes, buffer_minutes, allowed_periods, is_published, is_featured, maintenance_interval_days, created_at, updated_at',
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

    const reason =
      typeof body.reason === 'string' && body.reason.trim().length > 0
        ? body.reason.trim().slice(0, 300)
        : null;

    // RPC admin_soft_delete_appointment: arquiva em system_archives, marca
    // deleted_at e libera a vaga futura. O histórico nunca é apagado.
    const { data: deleteData, error: delAppErr } = await supabaseAdmin.rpc(
      'staff_admin_soft_delete_appointment',
      {
        p_actor: auth.context.profile.id,
        p_appointment_id: appointmentId,
        p_reason: reason,
      },
    );

    if (delAppErr) {
      console.error(
        '[admin/services] Erro em staff_admin_soft_delete_appointment:',
        delAppErr.message,
      );
      res.status(500).json({ error: 'Falha ao excluir o agendamento.' });
      return;
    }

    const payload = toEnginePayload(deleteData);
    if (payload.ok === false) {
      const code = typeof payload.code === 'string' ? payload.code : 'delete_failed';
      const status =
        code === 'not_found'
          ? 404
          : code === 'already_deleted'
            ? 409
            : code === 'forbidden'
              ? 403
              : 400;
      res.status(status).json({
        ok: false,
        code,
        error:
          typeof payload.message === 'string' && payload.message.trim().length > 0
            ? payload.message
            : 'Não foi possível excluir o agendamento.',
        deletedAt:
          typeof payload.deleted_at === 'string' ? payload.deleted_at : null,
      });
      return;
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'admin_appointment_soft_deleted',
      resource: 'appointments',
      details: {
        appointment_id: appointmentId,
        archive_id:
          typeof payload.archive_id === 'string' ? payload.archive_id : null,
        slot_released: Boolean(payload.slot_released),
        reason,
      },
      ip_address: ipHash,
    });

    res.status(200).json({
      ok: true,
      code: payload.code ?? 'deleted',
      archiveId:
        typeof payload.archive_id === 'string' ? payload.archive_id : null,
      slotReleased: Boolean(payload.slot_released),
      deletedAt:
        typeof payload.deleted_at === 'string' ? payload.deleted_at : null,
    });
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
        try {
          await supabaseAdmin.storage.from(bucket).remove([path]);
        } catch {
          // Segue mesmo se o arquivo já tiver sido removido do bucket
        }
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
    .select('id, media_url')
    .eq('service_id', serviceId);

  // Remove explicitamente todas as fotos vinculadas ao serviço (além do cascade)
  // para garantir exclusão automática da pasta e fotos na Galeria de Trabalhos.
  await supabaseAdmin
    .from('service_media')
    .delete()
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
        try {
          await supabaseAdmin.storage.from(bucket).remove(paths);
        } catch {
          // Segue mesmo se algum objeto já não existir no Storage
        }
      }
    }
  }

  await supabaseAdmin.from('audit_logs').insert({
    user_id: auth.context.profile.id,
    action: 'service_deleted',
    resource: 'services',
    details: {
      service_id: serviceId,
      removed_media_count: linkedMedia?.length ?? 0,
    },
    ip_address: ipHash,
  });

  res.status(200).json({
    ok: true,
    removedMediaCount: linkedMedia?.length ?? 0,
  });
}
