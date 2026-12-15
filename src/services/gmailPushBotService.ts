import { getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import type { PushNotificationCategory, PushTargetScope } from './pushService';

export type GmailPushBotFlow =
  | 'first_login_code'
  | 'password_reset_code'
  | 'booking_confirmed'
  | 'booking_cancelled'
  | 'booking_rescheduled'
  | 'booking_missed_deadline'
  | 'renewal_requested'
  | 'renewal_decided'
  | 'direct_message'
  | 'payment_receipt'
  | 'appointment_reminder'
  | 'account_moderation';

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

/**
 * Enfileira e dispara imediatamente um evento no Robô Inteligente Gmail + Push.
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
        process_immediately: true,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      worker?: { gmailSent?: number; pushSent?: number };
      error?: string;
    };

    return {
      ok: response.ok && Boolean(data.ok),
      gmailSent: data.worker?.gmailSent ?? 0,
      pushSent: data.worker?.pushSent ?? 0,
      error: data.error,
    };
  } catch {
    return {
      ok: false,
      error: 'Não foi possível acionar o robô Gmail + Push.',
    };
  }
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
      err.error ?? 'Não foi possível carregar o status do Robô Gmail & Push.',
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
