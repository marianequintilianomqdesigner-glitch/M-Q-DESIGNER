import { getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import type { Json } from '../types/database';
import type { PushNotificationCategory, PushTargetScope } from './pushService';

export type GmailPushBotFlow =
  | 'first_login_code'
  | 'admin_login_code'
  | 'password_reset_code'
  | 'booking_confirmed'
  | 'booking_reminder'
  | 'booking_cancelled'
  | 'booking_rescheduled'
  | 'booking_suspended_late'
  | 'booking_deadline_cancelled'
  | 'booking_missed_deadline'
  | 'renewal_requested'
  | 'renewal_decided'
  | 'client_reschedule_requested'
  | 'pendency_alert'
  | 'payment_overdue_reminder'
  | 'direct_message'
  | 'payment_receipt'
  | 'booking_completed_deferred'
  | 'appointment_reminder'
  | 'account_moderation'
  | 'maintenance_reminder'
  | 'attendance_confirmation_24h'
  | 'waitlist_slot_opened'
  | 'missed_deadline_queue_booked'
  | 'admin_manual_booking'
  | 'client_reactivation'
  | 'loyalty_point_earned'
  | 'loyalty_reward_unlocked'
  | 'review_invitation'
  | 'review_received'
  | 'inventory_low_stock'
  | 'monthly_goal_reached'
  | 'admin_invite_accepted'
  | 'account_anonymized';

export interface GmailPushBotSettingsDraft {
  readonly bot_enabled: boolean;
  readonly sender_name: string;
  readonly email_signature: string;
  readonly send_access_codes: boolean;
  readonly send_booking_confirmations: boolean;
  readonly send_booking_reminders: boolean;
  readonly reminder_hours_before: number;
  readonly send_late_suspension_alerts: boolean;
  readonly send_deadline_cancellation_alerts: boolean;
  readonly send_direct_message_alerts: boolean;
  readonly send_payment_receipt_alerts: boolean;
  readonly template_reminder_title: string;
  readonly template_reminder_body: string;
  readonly template_suspended_title: string;
  readonly template_suspended_body: string;
  readonly template_deadline_cancelled_title: string;
  readonly template_deadline_cancelled_body: string;
}

export interface GmailPushBotSettings extends GmailPushBotSettingsDraft {
  readonly id: string;
  readonly updated_at: string;
  readonly updated_by: string | null;
}

export interface TriggerGmailPushBotParams {
  readonly botFlow: GmailPushBotFlow;
  readonly targetScope: PushTargetScope;
  readonly targetUserId?: string | null;
  readonly recipientUserId?: string | null;
  readonly recipientEmail?: string | null;
  readonly recipientName?: string | null;
  readonly title?: string;
  readonly body?: string;
  readonly subject?: string;
  readonly emailBodyText?: string;
  readonly emailBodyHtml?: string | null;
  readonly pushTitle?: string;
  readonly pushBody?: string;
  readonly pushCategory?: PushNotificationCategory;
  readonly actionUrl?: string | null;
  readonly payload?: Record<string, unknown>;
  readonly templatePayload?: Record<string, unknown>;
  readonly relatedEntityId?: string | null;
  readonly sessionToken?: string | null;
}

export interface TriggerGmailPushBotResult {
  readonly ok: boolean;
  readonly gmailSent?: number;
  readonly pushSent?: number;
  readonly error?: string;
}

export interface GmailPushBotLogEntry {
  readonly id: string;
  readonly queue_id: string | null;
  readonly bot_flow: string;
  readonly channel: 'gmail' | 'push' | 'bot_engine';
  readonly target_scope: string;
  readonly recipient_label: string | null;
  readonly status: 'sent' | 'skipped' | 'failed';
  readonly detail: string | null;
  readonly created_at: string;
}

export interface GmailPushBotAdminStatus {
  readonly ok: boolean;
  readonly gmailSmtpConfigured: boolean;
  readonly gmailSenderMasked: string;
  readonly vapidConfigured: boolean;
  readonly activeDevices: {
    readonly clients: number;
    readonly admins: number;
  };
  readonly sentToday: number;
  readonly counts: {
    readonly queued: number;
    readonly processing: number;
    readonly sent: number;
    readonly failed: number;
    readonly cancelled: number;
    readonly total: number;
  };
  readonly nextAttemptAt: string | null;
  readonly lastLogs: readonly GmailPushBotLogEntry[];
}

export interface GmailPushBotActionResult {
  readonly ok: boolean;
  readonly claimed?: number;
  readonly sent?: number;
  readonly failed?: number;
  readonly gmailSent?: number;
  readonly pushSent?: number;
  readonly detail?: string;
  readonly error?: string;
}

export interface GmailPushBotHealthStatus {
  readonly ok: boolean;
  readonly checkedAt: string;
  readonly smtp: {
    readonly ok: boolean;
    readonly configured: boolean;
    readonly senderMasked: string | null;
    readonly host: string;
    readonly port: number;
    readonly error: string | null;
  };
  readonly push: {
    readonly ok: boolean;
    readonly vapidPublicConfigured: boolean;
    readonly vapidPrivateConfigured: boolean;
    readonly vapidSubjectConfigured: boolean;
    readonly error: string | null;
  };
  readonly environment: {
    readonly supabaseServiceRoleConfigured: boolean;
    readonly otpEncryptionSecretConfigured: boolean;
    readonly appBaseUrlConfigured: boolean;
  };
}

/**
 * Enfileira e dispara imediatamente um evento no Robô Gmail e Push PWA.
 * Em modo prévia local sem Supabase, retorna sucesso simulado sem interromper a UX.
 */
export async function triggerGmailPushBotEvent(
  params: TriggerGmailPushBotParams,
  sessionToken?: string | null,
): Promise<TriggerGmailPushBotResult> {
  const effectiveSessionToken = sessionToken ?? params.sessionToken ?? null;
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !effectiveSessionToken) {
    return { ok: true, gmailSent: 1, pushSent: 1 };
  }

  const mergedPayload: Record<string, unknown> = {
    ...(params.templatePayload ?? {}),
    ...(params.payload ?? {}),
    ...(params.relatedEntityId ? { relatedEntityId: params.relatedEntityId } : {}),
  };

  const pushTitle =
    params.pushTitle ?? params.title ?? 'Mariane Quintiliano — Nail Designer';
  const pushBody = params.pushBody ?? params.body ?? '';
  const subject = params.subject ?? params.title ?? pushTitle;
  const emailBodyText = params.emailBodyText ?? params.body ?? pushBody;
  const recipientName =
    params.recipientName ??
    (typeof mergedPayload.clientName === 'string'
      ? mergedPayload.clientName
      : null);
  const recipientEmail =
    params.recipientEmail ??
    (typeof mergedPayload.clientEmail === 'string'
      ? mergedPayload.clientEmail
      : null);

  try {
    const headers = await buildAuthenticatedHeaders(effectiveSessionToken, true);
    const response = await fetch('/api/bot/enqueue', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers,
      body: JSON.stringify({
        bot_flow: params.botFlow,
        target_scope: params.targetScope,
        recipient_user_id: params.recipientUserId ?? params.targetUserId ?? null,
        recipient_email: recipientEmail,
        recipient_name: recipientName,
        subject,
        email_body_text: emailBodyText,
        email_body_html: params.emailBodyHtml ?? null,
        push_title: pushTitle,
        push_body: pushBody,
        push_category: params.pushCategory ?? 'general',
        action_url: params.actionUrl ?? null,
        payload: mergedPayload,
        process_immediately: false,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      worker?: { gmailSent?: number; pushSent?: number };
      error?: string;
    };

    const ok = response.ok && Boolean(data.ok);
    if (ok) {
      // Disparo assíncrono em segundo plano (keepalive) para nunca travar botões na UI
      triggerBotWorker(effectiveSessionToken);
    }

    return {
      ok,
      gmailSent: data.worker?.gmailSent ?? (ok ? 1 : 0),
      pushSent: data.worker?.pushSent ?? (ok ? 1 : 0),
      error: data.error,
    };
  } catch {
    return {
      ok: false,
      error: 'Não foi possível acionar o robô Gmail e Push.',
    };
  }
}

export const DEFAULT_BOT_SETTINGS_DRAFT: GmailPushBotSettingsDraft = {
  bot_enabled: true,
  sender_name: 'Mariane Quintiliano - Nail Designer',
  email_signature: 'Atenciosamente, Equipe Mariane Quintiliano - Nail Designer',
  send_access_codes: true,
  send_booking_confirmations: true,
  send_booking_reminders: true,
  reminder_hours_before: 24,
  send_late_suspension_alerts: true,
  send_deadline_cancellation_alerts: true,
  send_direct_message_alerts: true,
  send_payment_receipt_alerts: true,
  template_reminder_title: 'Lembrete do seu agendamento',
  template_reminder_body:
    'Ola, {nome_cliente}! Passando para lembrar do seu atendimento de {nome_servico} no dia {data} as {horario}.',
  template_suspended_title: 'Agendamento suspenso por atraso',
  template_suspended_body:
    'Ola, {nome_cliente}! Seu agendamento de {nome_servico} ({data} as {horario}) foi suspenso por ultrapassar a tolerancia de atraso. Acesse o portal para fazer um novo agendamento.',
  template_deadline_cancelled_title: 'Agendamento cancelado por prazo',
  template_deadline_cancelled_body:
    'Ola, {nome_cliente}! Seu agendamento de {nome_servico} passou do prazo permitido e foi cancelado conforme as regras do estudio. Acesse o portal para fazer um novo agendamento.',
};

const PREVIEW_BOT_SETTINGS: GmailPushBotSettings = {
  ...DEFAULT_BOT_SETTINGS_DRAFT,
  id: 'preview-bot-settings',
  updated_at: new Date().toISOString(),
  updated_by: null,
};

function readSettingsRecord(raw: unknown): Partial<GmailPushBotSettings> & {
  ok?: boolean;
  message?: string;
} {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  return raw as Partial<GmailPushBotSettings> & {
    ok?: boolean;
    message?: string;
  };
}

/**
 * Carrega as configuracoes do robo Gmail + Push via RPC `admin_get_bot_settings`.
 */
export async function fetchBotSettings(
  sessionToken?: string | null,
): Promise<GmailPushBotSettings> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    return { ...PREVIEW_BOT_SETTINGS, updated_at: new Date().toISOString() };
  }
  if (!client) {
    throw new Error('Banco de dados indisponível.');
  }

  const { data, error } = await client.rpc('admin_get_bot_settings');
  if (error) {
    throw new Error(
      error.message || 'Não foi possível carregar as configurações do robô.',
    );
  }
  const parsed = readSettingsRecord(data);
  if (parsed.ok === false) {
    throw new Error(
      parsed.message || 'Não foi possível carregar as configurações do robô.',
    );
  }
  return {
    ...DEFAULT_BOT_SETTINGS_DRAFT,
    ...parsed,
    id: parsed.id ?? 'bot-settings',
    updated_at: parsed.updated_at ?? new Date().toISOString(),
    updated_by: parsed.updated_by ?? null,
  };
}

/**
 * Salva as configuracoes do robo Gmail + Push via RPC `admin_update_bot_settings`.
 */
export async function updateBotSettings(
  settings: GmailPushBotSettingsDraft,
  sessionToken?: string | null,
): Promise<GmailPushBotSettings> {
  const payload: GmailPushBotSettingsDraft = {
    ...settings,
    reminder_hours_before: Math.min(
      72,
      Math.max(1, Math.round(Number(settings.reminder_hours_before) || 24)),
    ),
  };

  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    return {
      ...PREVIEW_BOT_SETTINGS,
      ...payload,
      updated_at: new Date().toISOString(),
    };
  }
  if (!client) {
    throw new Error('Banco de dados indisponível.');
  }

  const { data, error } = await client.rpc('admin_update_bot_settings', {
    p_settings: payload as unknown as Json,
  });
  if (error) {
    throw new Error(
      error.message || 'Não foi possível salvar as configurações do robô.',
    );
  }
  const parsed = readSettingsRecord(data);
  if (parsed.ok === false) {
    throw new Error(
      parsed.message || 'Não foi possível salvar as configurações do robô.',
    );
  }
  return {
    ...payload,
    ...parsed,
    id: parsed.id ?? 'bot-settings',
    updated_at: parsed.updated_at ?? new Date().toISOString(),
    updated_by: parsed.updated_by ?? null,
  };
}

const PREVIEW_BOT_STATUS: GmailPushBotAdminStatus = {
  ok: true,
  gmailSmtpConfigured: true,
  gmailSenderMasked: 'mar***@gmail.com',
  vapidConfigured: true,
  activeDevices: {
    clients: 18,
    admins: 2,
  },
  sentToday: 14,
  counts: {
    queued: 0,
    processing: 0,
    sent: 126,
    failed: 0,
    cancelled: 0,
    total: 126,
  },
  nextAttemptAt: null,
  lastLogs: [
    {
      id: 'preview-log-1',
      queue_id: 'preview-q-1',
      bot_flow: 'booking_confirmed',
      channel: 'gmail',
      target_scope: 'both',
      recipient_label: 'Camila Rocha (cam***@gmail.com)',
      status: 'sent',
      detail: 'E-mail transacional entregue via Gmail SMTP.',
      created_at: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    },
    {
      id: 'preview-log-2',
      queue_id: 'preview-q-1',
      bot_flow: 'booking_confirmed',
      channel: 'push',
      target_scope: 'both',
      recipient_label: 'Camila Rocha',
      status: 'sent',
      detail: 'Push isolado: 2/2 aparelho(s) entregues (Admin: 1, Cliente: 1).',
      created_at: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    },
    {
      id: 'preview-log-3',
      queue_id: 'preview-q-2',
      bot_flow: 'payment_receipt',
      channel: 'gmail',
      target_scope: 'client_user',
      recipient_label: 'Fernanda Alves (fer***@gmail.com)',
      status: 'sent',
      detail: 'Recibo oficial enviado com cópia segura no portal.',
      created_at: new Date(Date.now() - 1000 * 60 * 48).toISOString(),
    },
  ],
};

export async function fetchGmailPushBotAdminStatus(
  sessionToken?: string | null,
): Promise<GmailPushBotAdminStatus> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    return PREVIEW_BOT_STATUS;
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, false);
  const response = await fetch('/api/bot/status', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
  });

  if (!response.ok) {
    if (import.meta.env.DEV && !sessionToken) {
      return PREVIEW_BOT_STATUS;
    }
    const err = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      err.error ?? 'Não foi possível carregar o status do Robô Gmail e Push.',
    );
  }

  return (await response.json()) as GmailPushBotAdminStatus;
}

export async function processGmailPushBotQueueNow(
  sessionToken?: string | null,
): Promise<GmailPushBotActionResult> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    return {
      ok: true,
      claimed: 0,
      sent: 0,
      failed: 0,
      gmailSent: 0,
      pushSent: 0,
      detail: 'Fila limpa no modo prévia local. Nenhum item pendente.',
    };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await fetch('/api/bot/gmail-push-worker', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ limit: 20 }),
  });

  const data = (await response.json().catch(() => ({}))) as GmailPushBotActionResult;
  if (!response.ok || !data.ok) {
    return {
      ok: false,
      error: data.error ?? 'Falha ao processar a fila do robô.',
    };
  }
  return data;
}

let lastBotWorkerTriggerAt = 0;

/**
 * Helper reutilizável e não-bloqueante para acionar imediatamente o worker
 * do Robô Gmail e Push PWA (`POST /api/bot/gmail-push-worker`) logo após ações
 * que enfileiram eventos no banco (pendências, conclusões, reagendamentos,
 * renovações, lembretes de pagamento e confirmações de presença).
 */
export function triggerBotWorker(
  sessionToken?: string | null,
  limit = 15,
): void {
  if (typeof window === 'undefined') return;
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    return;
  }

  const now = Date.now();
  if (now - lastBotWorkerTriggerAt < 1500) {
    return;
  }
  lastBotWorkerTriggerAt = now;

  void (async () => {
    try {
      const headers = await buildAuthenticatedHeaders(sessionToken ?? null, true);
      await fetch('/api/bot/gmail-push-worker', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers,
        body: JSON.stringify({ limit }),
      });
    } catch {
      // Disparo assíncrono em segundo plano: nunca bloqueia a interface.
    }
  })();
}

export async function runGmailPushBotTest(
  sessionToken?: string | null,
): Promise<GmailPushBotActionResult> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    return {
      ok: true,
      claimed: 1,
      sent: 1,
      failed: 0,
      gmailSent: 1,
      pushSent: 1,
      detail:
        'Teste concluído (prévia): 1 Gmail e 1 Push administrativo simulados.',
    };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await fetch('/api/bot/test', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({}),
  });

  const data = (await response.json().catch(() => ({}))) as GmailPushBotActionResult;
  if (!response.ok || !data.ok) {
    return {
      ok: false,
      error: data.error ?? 'Não foi possível concluir o teste do robô.',
    };
  }
  return data;
}

/**
 * Executa o diagnóstico real em `GET /api/bot/health` (transporter.verify() do
 * Gmail SMTP, chaves VAPID Push PWA e variáveis de ambiente críticas).
 */
export async function fetchGmailPushBotHealth(
  sessionToken?: string | null,
): Promise<GmailPushBotHealthStatus> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    return {
      ok: true,
      checkedAt: new Date().toISOString(),
      smtp: {
        ok: true,
        configured: true,
        senderMasked: 'mar***@gmail.com',
        host: 'smtp.gmail.com',
        port: 465,
        error: null,
      },
      push: {
        ok: true,
        vapidPublicConfigured: true,
        vapidPrivateConfigured: true,
        vapidSubjectConfigured: true,
        error: null,
      },
      environment: {
        supabaseServiceRoleConfigured: true,
        otpEncryptionSecretConfigured: true,
        appBaseUrlConfigured: true,
      },
    };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, false);
  const response = await fetch('/api/bot/health', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  const data = (await response
    .json()
    .catch(() => ({}))) as Partial<GmailPushBotHealthStatus> & {
    error?: string;
  };
  if (!response.ok || !data.ok || !data.smtp || !data.push || !data.environment) {
    throw new Error(
      data.error ?? 'Não foi possível verificar a conexão do Robô Gmail e Push.',
    );
  }
  return data as GmailPushBotHealthStatus;
}
