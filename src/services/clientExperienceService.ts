import { getSupabaseClient } from '../lib/supabase';
import {
  safeSupabaseRpc,
  translateSupabaseError,
} from '../lib/safeSupabaseCall';
import { triggerBotWorker } from './gmailPushBotService';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../store/smartDataCache';
import {
  DEFAULT_CLIENT_EXPERIENCE_CONFIG,
  normalizeClientExperienceConfig,
  type ClientExperienceConfig,
  type ClientExperienceSectionKey,
  type LoyaltyExperienceConfig,
  type RetentionAndBookingConfig,
  type ShowcaseAndDashboardConfig,
} from '../utils/clientExperienceConfig';
import {
  DEFAULT_STUDIO_CONTACT_LINKS,
  normalizeStudioContactLinks,
  type StudioContactLinks,
} from '../utils/studioChannelsAndSchedule';

const PREVIEW_CONFIG_STORAGE_KEY = 'mq:preview:client-experience-config:v1';
export const MQ_CLIENT_EXPERIENCE_UPDATED_EVENT =
  'mq:client-experience-config-updated';

function readPreviewConfig(): ClientExperienceConfig {
  if (typeof window === 'undefined') return DEFAULT_CLIENT_EXPERIENCE_CONFIG;
  try {
    const raw = window.localStorage.getItem(PREVIEW_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_CLIENT_EXPERIENCE_CONFIG;
    return normalizeClientExperienceConfig(JSON.parse(raw));
  } catch {
    return DEFAULT_CLIENT_EXPERIENCE_CONFIG;
  }
}

function writePreviewConfig(config: ClientExperienceConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PREVIEW_CONFIG_STORAGE_KEY,
      JSON.stringify(config),
    );
  } catch {
    // ignora quota cheia
  }
}

export function broadcastClientExperienceUpdated(
  config?: ClientExperienceConfig,
): void {
  invalidateSmartCache(['public:client-experience-config', 'client:loyalty']);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(MQ_CLIENT_EXPERIENCE_UPDATED_EVENT, {
        detail: { config: config ?? null },
      }),
    );
  }
}

export async function fetchPublicClientExperienceConfig(): Promise<ClientExperienceConfig> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return readPreviewConfig();
  }

  try {
    const { data, error } = await supabase.rpc(
      'get_public_client_experience_config',
    );
    if (!error && data) {
      return normalizeClientExperienceConfig(data);
    }
  } catch {
    // fallback para leitura direta da tabela singleton se RPC falhar transitoriamente
  }

  try {
    const { data } = await supabase
      .from('client_experience_config')
      .select(
        'loyalty_config, retention_and_booking_config, showcase_and_dashboard_config',
      )
      .eq('singleton_key', 'default')
      .maybeSingle();
    if (data) {
      return normalizeClientExperienceConfig(data);
    }
  } catch {
    // retorna defaults seguros com fidelidade bloqueada
  }

  return DEFAULT_CLIENT_EXPERIENCE_CONFIG;
}

export async function updateAdminClientExperienceConfig(
  section: ClientExperienceSectionKey,
  payload:
    | Partial<LoyaltyExperienceConfig>
    | Partial<RetentionAndBookingConfig>
    | Partial<ShowcaseAndDashboardConfig>
    | Partial<ClientExperienceConfig>,
): Promise<ClientExperienceConfig> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    const current = readPreviewConfig();
    const merged = normalizeClientExperienceConfig(
      section === 'all'
        ? {
            loyalty_config: {
              ...current.loyalty_config,
              ...((payload as Partial<ClientExperienceConfig>).loyalty_config ??
                {}),
            },
            retention_and_booking_config: {
              ...current.retention_and_booking_config,
              ...((payload as Partial<ClientExperienceConfig>)
                .retention_and_booking_config ?? {}),
            },
            showcase_and_dashboard_config: {
              ...current.showcase_and_dashboard_config,
              ...((payload as Partial<ClientExperienceConfig>)
                .showcase_and_dashboard_config ?? {}),
            },
          }
        : {
            ...current,
            [section]: {
              ...current[section],
              ...(payload as Record<string, unknown>),
            },
          },
    );
    writePreviewConfig(merged);
    broadcastClientExperienceUpdated(merged);
    return merged;
  }

  const { data, error } = await supabase.rpc(
    'admin_update_client_experience_config',
    {
      p_section: section,
      p_payload: JSON.parse(JSON.stringify(payload)),
    },
  );

  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível salvar a configuração de experiência do cliente.',
      ),
    );
  }

  const res = (data ?? {}) as Record<string, unknown>;
  if (res.ok === false) {
    throw new Error(
      typeof res.message === 'string' && res.message.trim()
        ? res.message
        : 'Permissão insuficiente ou dados inválidos ao salvar configuração.',
    );
  }

  const normalized = normalizeClientExperienceConfig({
    loyalty_config: res.loyalty_config,
    retention_and_booking_config: res.retention_and_booking_config,
    showcase_and_dashboard_config: res.showcase_and_dashboard_config,
  });
  broadcastClientExperienceUpdated(normalized);
  return normalized;
}

export interface LoyaltyHistoryPointItem {
  readonly id: string;
  readonly transactionType: string;
  readonly points: number;
  readonly notes: string;
  readonly createdAt: string;
}

export interface ClientLoyaltyRpcSummary {
  readonly authorized: boolean;
  readonly visible: boolean;
  readonly totalPoints: number;
  readonly currentCyclePoints: number;
  readonly targetAppointments: number;
  readonly availableRewards: number;
  readonly history: readonly LoyaltyHistoryPointItem[];
}

export async function fetchMyLoyaltySummaryRpc(): Promise<ClientLoyaltyRpcSummary | null> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    const cfg = readPreviewConfig();
    if (!cfg.loyalty_config.is_authorized_for_clients) {
      return {
        authorized: false,
        visible: false,
        totalPoints: 0,
        currentCyclePoints: 0,
        targetAppointments: cfg.loyalty_config.target_appointments,
        availableRewards: 0,
        history: [],
      };
    }
    const target = cfg.loyalty_config.target_appointments;
    return {
      authorized: true,
      visible: true,
      totalPoints: 3,
      currentCyclePoints: Math.min(3, target),
      targetAppointments: target,
      availableRewards: 0,
      history: [
        {
          id: 'preview-loy-1',
          transactionType: 'earn',
          points: 1,
          notes: 'Alongamento em Fibra de Vidro concluído',
          createdAt: new Date(Date.now() - 86_400_000 * 14).toISOString(),
        },
        {
          id: 'preview-loy-2',
          transactionType: 'earn',
          points: 1,
          notes: 'Manutenção em Gel concluída',
          createdAt: new Date(Date.now() - 86_400_000 * 7).toISOString(),
        },
      ],
    };
  }

  try {
    const { data, error } = await supabase.rpc('get_my_loyalty_summary');
    if (error || !data || typeof data !== 'object') {
      return null;
    }
    const row = data as Record<string, unknown>;
    const rawHistory = Array.isArray(row.history) ? row.history : [];
    const history: LoyaltyHistoryPointItem[] = rawHistory
      .filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object'),
      )
      .map((item, idx) => ({
        id: String(item.id ?? `loy-${idx}`),
        transactionType: String(item.transaction_type ?? 'earn'),
        points: Number(item.points ?? 0),
        notes: String(item.notes ?? ''),
        createdAt: String(item.created_at ?? ''),
      }));

    return {
      authorized: row.authorized === true,
      visible: row.visible === true,
      totalPoints: Number(row.total_points ?? 0),
      currentCyclePoints: Number(row.current_cycle_points ?? 0),
      targetAppointments: Math.max(2, Number(row.target_appointments ?? 5)),
      availableRewards: Math.max(0, Number(row.available_rewards ?? 0)),
      history,
    };
  } catch {
    return null;
  }
}

export async function redeemAdminClientLoyaltyReward(
  clientId: string,
  notes?: string,
): Promise<{
  readonly ok: boolean;
  readonly pointsRedeemed: number;
  readonly availableRewardsAfter: number;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: true, pointsRedeemed: 5, availableRewardsAfter: 0 };
  }

  const { data, error } = await supabase.rpc(
    'admin_redeem_client_loyalty_reward',
    {
      p_client_id: clientId,
      p_notes: notes?.trim() || null,
    },
  );
  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível registrar o resgate do prêmio fidelidade.',
      ),
    );
  }
  const res = (data ?? {}) as Record<string, unknown>;
  if (res.ok === false) {
    throw new Error(
      typeof res.message === 'string' && res.message.trim()
        ? res.message
        : 'Cliente ainda não possui pontos suficientes para resgate.',
    );
  }

  void triggerBotWorker(null, 15);
  invalidateSmartCache(['admin:crm', 'finance:crm', 'client:loyalty']);

  return {
    ok: true,
    pointsRedeemed: Number(res.points_redeemed ?? 0),
    availableRewardsAfter: Number(res.available_rewards_after ?? 0),
  };
}

export async function sendAdminClientReactivation(input: {
  readonly clientId: string;
  readonly customSubject?: string;
  readonly customMessage?: string;
}): Promise<{
  readonly ok: boolean;
  readonly deduplicated: boolean;
  readonly inactiveDays: number | null;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: true, deduplicated: false, inactiveDays: 35 };
  }

  const { data, error } = await supabase.rpc('admin_send_client_reactivation', {
    p_client_id: input.clientId,
    p_custom_subject: input.customSubject?.trim() || null,
    p_custom_message: input.customMessage?.trim() || null,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível enviar a mensagem de reativação.',
      ),
    );
  }

  const res = (data ?? {}) as Record<string, unknown>;
  if (res.ok === false) {
    throw new Error(
      typeof res.message === 'string' && res.message.trim()
        ? res.message
        : 'Não foi possível enfileirar a reativação desta cliente.',
    );
  }

  void triggerBotWorker(null, 15);

  return {
    ok: true,
    deduplicated: res.deduplicated === true,
    inactiveDays:
      typeof res.inactive_days === 'number' ? res.inactive_days : null,
  };
}

export interface PublicShowcaseReviewItem {
  readonly id: string;
  readonly rating: number;
  readonly comment: string;
  readonly createdAt: string;
  readonly clientName: string;
  readonly serviceName: string;
}

const PREVIEW_PUBLIC_REVIEWS: readonly PublicShowcaseReviewItem[] = [
  {
    id: 'preview-rev-1',
    rating: 5,
    comment:
      'Atendimento impecável, acabamento natural e durabilidade incrível no alongamento.',
    createdAt: new Date(Date.now() - 86_400_000 * 5).toISOString(),
    clientName: 'Camila O.',
    serviceName: 'Alongamento em Fibra de Vidro',
  },
  {
    id: 'preview-rev-2',
    rating: 5,
    comment:
      'Ambiente acolhedor, pontualidade e cuidado em cada detalhe da cuticulagem.',
    createdAt: new Date(Date.now() - 86_400_000 * 11).toISOString(),
    clientName: 'Juliana M.',
    serviceName: 'Banho de Gel',
  },
];

export async function fetchPublicShowcaseReviews(
  limit = 8,
): Promise<{ readonly enabled: boolean; readonly reviews: PublicShowcaseReviewItem[] }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { enabled: true, reviews: [...PREVIEW_PUBLIC_REVIEWS] };
  }

  try {
    const { data, error } = await supabase.rpc('get_public_reviews', {
      p_limit: limit,
    });
    if (error || !data || typeof data !== 'object') {
      return { enabled: true, reviews: [] };
    }
    const res = data as Record<string, unknown>;
    const list = Array.isArray(res.reviews) ? res.reviews : [];
    const reviews: PublicShowcaseReviewItem[] = list
      .filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object'),
      )
      .map((item, idx) => ({
        id: String(item.id ?? `pub-rev-${idx}`),
        rating: Math.max(1, Math.min(5, Number(item.rating ?? 5))),
        comment: String(item.comment ?? ''),
        createdAt: String(item.created_at ?? ''),
        clientName: String(item.client_name ?? 'Cliente'),
        serviceName: String(item.service_name ?? 'Atendimento'),
      }));

    return {
      enabled: res.enabled !== false,
      reviews,
    };
  } catch {
    return { enabled: true, reviews: [] };
  }
}

export interface PendingReviewAppointmentItem {
  readonly appointmentId: string;
  readonly bookingCode: string;
  readonly serviceName: string;
  readonly appointmentDate: string;
  readonly completedAt: string | null;
}

export async function fetchPendingReviewAppointmentsRpc(): Promise<{
  readonly enabled: boolean;
  readonly items: PendingReviewAppointmentItem[];
}> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { enabled: true, items: [] };
  }

  try {
    const { data, error } = await supabase.rpc('get_pending_review_appointments');
    if (error || !data || typeof data !== 'object') {
      return { enabled: true, items: [] };
    }
    const res = data as Record<string, unknown>;
    const rawItems = Array.isArray(res.items) ? res.items : [];
    return {
      enabled: res.enabled !== false,
      items: rawItems
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object'),
        )
        .map((item) => ({
          appointmentId: String(item.appointment_id ?? ''),
          bookingCode: String(item.booking_code ?? ''),
          serviceName: String(item.service_name ?? 'Atendimento'),
          appointmentDate: String(item.appointment_date ?? ''),
          completedAt: item.completed_at ? String(item.completed_at) : null,
        }))
        .filter((i) => Boolean(i.appointmentId)),
    };
  } catch {
    return { enabled: true, items: [] };
  }
}

export async function submitClientReviewRpc(input: {
  readonly appointmentId: string;
  readonly rating: number;
  readonly comment: string;
}): Promise<{
  readonly ok: boolean;
  readonly id?: string;
  readonly createdAt?: string;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: true, id: `rev-${Date.now()}`, createdAt: new Date().toISOString() };
  }

  const { data, error } = await supabase.rpc('client_submit_review', {
    p_appointment_id: input.appointmentId,
    p_rating: input.rating,
    p_comment: input.comment.trim() || null,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(error, 'Não foi possível enviar sua avaliação.'),
    );
  }
  const res = (data ?? {}) as Record<string, unknown>;
  if (res.ok === false) {
    throw new Error(
      typeof res.message === 'string' && res.message.trim()
        ? res.message
        : 'Não foi possível registrar a avaliação deste atendimento.',
    );
  }

  void triggerBotWorker(null, 15);
  invalidateSmartCache(['public:reviews', 'admin:reviews', 'client:dashboard']);

  const review = (res.review ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    id: review.id ? String(review.id) : undefined,
    createdAt: review.created_at ? String(review.created_at) : undefined,
  };
}

export async function deleteOwnHistoryItemRpc(
  appointmentId: string,
): Promise<{ readonly ok: boolean }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: true };
  }

  const res = await safeSupabaseRpc<Record<string, unknown>>(
    'client_delete_own_history_item',
    { p_appointment_id: appointmentId },
    { fallbackErrorMessage: 'Não foi possível excluir este item do seu histórico.' },
  );
  if (res.deleted !== true) {
    throw new Error(
      typeof res.message === 'string' && res.message.trim()
        ? res.message
        : 'Não foi possível excluir este item do seu histórico.',
    );
  }

  invalidateSmartCache(
    [
      'client:history',
      'history',
      'appointments',
      'client:appointments',
      'client:dashboard',
      'notifications',
      'client_notifications',
    ],
    { backgroundRefresh: true },
  );

  return { ok: true };
}

export async function triggerAdminInventoryAlertsRpc(): Promise<{
  readonly ok: boolean;
  readonly lowStockCount: number;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: true, lowStockCount: 0 };
  }
  try {
    const { data, error } = await supabase.rpc('check_inventory_alerts');
    if (error || !data || typeof data !== 'object') {
      return { ok: false, lowStockCount: 0 };
    }
    const res = data as Record<string, unknown>;
    const lowStockCount = Number(res.low_stock_count ?? 0);
    if (lowStockCount > 0) {
      void triggerBotWorker(null, 15);
    }
    return { ok: res.ok !== false, lowStockCount };
  } catch {
    return { ok: false, lowStockCount: 0 };
  }
}

export interface MonthlyGoalRpcProgress {
  readonly monthKey: string;
  readonly revenueGoal: number;
  readonly appointmentsGoal: number;
  readonly revenueAchieved: number;
  readonly appointmentsAchieved: number;
  readonly revenuePercent: number;
  readonly appointmentsPercent: number;
  readonly revenueGoalReached: boolean;
  readonly appointmentsGoalReached: boolean;
}

export async function fetchAdminGoalProgressRpc(
  year: number,
  month: number,
): Promise<MonthlyGoalRpcProgress | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  try {
    const { data, error } = await supabase.rpc(
      'admin_get_business_goal_progress',
      { p_year: year, p_month: month },
    );
    if (error || !data || typeof data !== 'object') return null;
    const r = data as Record<string, unknown>;
    if (r.ok === false) return null;
    return {
      monthKey: String(
        r.month_key ?? `${year}-${String(month).padStart(2, '0')}`,
      ),
      revenueGoal: Number(r.revenue_goal ?? 0),
      appointmentsGoal: Number(r.appointments_goal ?? 0),
      revenueAchieved: Number(r.revenue_achieved ?? 0),
      appointmentsAchieved: Number(r.appointments_achieved ?? 0),
      revenuePercent: Number(r.revenue_percent ?? 0),
      appointmentsPercent: Number(r.appointments_percent ?? 0),
      revenueGoalReached: r.revenue_goal_reached === true,
      appointmentsGoalReached: r.appointments_goal_reached === true,
    };
  } catch {
    return null;
  }
}

export async function upsertAdminGoalRpc(input: {
  readonly year: number;
  readonly month: number;
  readonly revenueGoal: number;
  readonly appointmentsGoal: number;
}): Promise<boolean> {
  const supabase = getSupabaseClient();
  if (!supabase) return true;

  const { data, error } = await supabase.rpc('admin_upsert_business_goal', {
    p_year: input.year,
    p_month: input.month,
    p_revenue_goal: input.revenueGoal,
    p_appointments_goal: input.appointmentsGoal,
  });
  if (error) {
    throw new Error(
      translateSupabaseError(error, 'Não foi possível salvar a meta do mês.'),
    );
  }
  const r = (data ?? {}) as Record<string, unknown>;
  if (r.ok === false) {
    throw new Error(
      typeof r.message === 'string' && r.message.trim()
        ? r.message
        : 'Não foi possível atualizar a meta mensal.',
    );
  }

  // Verifica se a meta ja foi atingida para disparar o alerta do Robo
  void fetchAdminGoalProgressRpc(input.year, input.month).then((prog) => {
    if (prog?.revenueGoalReached || prog?.appointmentsGoalReached) {
      void triggerBotWorker(null, 15);
    }
  });
  invalidateSmartCache(['admin:goals', 'admin:reports']);
  return true;
}

export async function exportClientUserDataRpc(): Promise<Record<string, unknown> | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const { data, error } = await supabase.rpc('export_user_data');
  if (error || !data || typeof data !== 'object') {
    return null;
  }
  const r = data as Record<string, unknown>;
  if (r.ok === false) return null;
  return r;
}

export async function anonymizeMyAccountRpc(): Promise<{
  readonly ok: boolean;
  readonly anonymized: boolean;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { ok: true, anonymized: true };
  }

  const { data, error } = await supabase.rpc('anonymize_my_account', {
    p_confirm_text: 'ANONIMIZAR',
  });
  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível concluir a anonimização da conta.',
      ),
    );
  }
  const r = (data ?? {}) as Record<string, unknown>;
  if (r.ok === false) {
    throw new Error(
      typeof r.message === 'string' && r.message.trim()
        ? r.message
        : 'Não foi possível confirmar a anonimização LGPD.',
    );
  }

  void triggerBotWorker(null, 15);
  return { ok: true, anonymized: r.anonymized !== false };
}

export async function exportOwnerOperationalBackupRpc(): Promise<Record<string, unknown> | null> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      ok: true,
      generated_at: new Date().toISOString(),
      source: 'preview_local',
      client_experience_config: readPreviewConfig(),
      counts: {
        services: 6,
        profiles: 3,
        appointments: 8,
        payments: 5,
      },
    };
  }

  const { data, error } = await supabase.rpc('owner_export_operational_backup');
  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível exportar o backup operacional em JSON.',
      ),
    );
  }
  if (!data || typeof data !== 'object') {
    throw new Error('Resposta vazia ao gerar backup operacional JSON.');
  }
  const r = data as Record<string, unknown>;
  if (r.ok === false) {
    throw new Error(
      typeof r.message === 'string' && r.message.trim()
        ? r.message
        : 'Apenas a proprietária pode exportar o backup operacional.',
    );
  }
  return r;
}

export const STUDIO_CONTACT_LINKS_CACHE_KEY = 'public:studio-contact-links';

export function peekCachedStudioContactLinks(): StudioContactLinks | null {
  return (
    getSmartCacheEntry<StudioContactLinks>(STUDIO_CONTACT_LINKS_CACHE_KEY)?.data ??
    null
  );
}

export async function fetchPublicStudioContactLinks(): Promise<StudioContactLinks> {
  const cached = getSmartCacheEntry<StudioContactLinks>(
    STUDIO_CONTACT_LINKS_CACHE_KEY,
  );
  if (cached && !cached.stale) {
    return cached.data;
  }

  const supabase = getSupabaseClient();
  if (!supabase) {
    setSmartCache(STUDIO_CONTACT_LINKS_CACHE_KEY, DEFAULT_STUDIO_CONTACT_LINKS);
    return DEFAULT_STUDIO_CONTACT_LINKS;
  }

  try {
    const { data, error } = await supabase.rpc(
      'get_public_studio_contact_links',
    );
    if (!error && data) {
      const normalized = normalizeStudioContactLinks(data);
      setSmartCache(STUDIO_CONTACT_LINKS_CACHE_KEY, normalized);
      return normalized;
    }
  } catch {
    // fallback seguro para links oficiais do estúdio
  }

  return cached?.data ?? DEFAULT_STUDIO_CONTACT_LINKS;
}
