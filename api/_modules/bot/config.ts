import type { getSupabaseAdmin } from '../../_utils/supabaseAdmin.ts';
import type { PushCategory, PushTargetScope } from '../../../serverless/push/dispatch.ts';
import type { GmailPushBotFlow } from '../../../serverless/bot/gmailPushEmailTemplate.ts';

export interface BotQueueRow {
  id: string;
  bot_flow: GmailPushBotFlow;
  target_scope: PushTargetScope;
  recipient_user_id: string | null;
  recipient_email: string | null;
  recipient_name: string | null;
  subject: string;
  email_body_text: string;
  email_body_html: string | null;
  push_title: string;
  push_body: string;
  push_category: string;
  action_url: string | null;
  payload: Record<string, unknown> | null;
  attempts: number;
  max_attempts: number;
}

export interface EnqueueBotBody {
  bot_flow?: string;
  target_scope?: PushTargetScope;
  recipient_user_id?: string | null;
  recipient_email?: string | null;
  recipient_name?: string | null;
  subject?: string;
  email_body_text?: string;
  email_body_html?: string | null;
  push_title?: string;
  push_body?: string;
  push_category?: PushCategory;
  action_url?: string | null;
  payload?: Record<string, unknown> | null;
  process_immediately?: boolean;
}

export interface ProcessBotBatchResult {
  readonly claimed: number;
  readonly sent: number;
  readonly failed: number;
  readonly gmailSent: number;
  readonly pushSent: number;
}

export interface BotAutomationRuntimeConfig {
  readonly bot_enabled: boolean;
  readonly sender_name: string | null;
  readonly email_signature: string | null;
  readonly send_access_codes: boolean;
  readonly send_booking_confirmations: boolean;
  readonly send_booking_reminders: boolean;
  readonly send_late_suspension_alerts: boolean;
  readonly send_deadline_cancellation_alerts: boolean;
  readonly send_direct_message_alerts: boolean;
  readonly send_payment_receipt_alerts: boolean;
}

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_BOT_RUNTIME_CONFIG: BotAutomationRuntimeConfig = {
  bot_enabled: true,
  sender_name: 'Mariane Quintiliano - Nail Designer',
  email_signature:
    'Mariane Quintiliano — Nail Designer · Atendimento com hora marcada.',
  send_access_codes: true,
  send_booking_confirmations: true,
  send_booking_reminders: true,
  send_late_suspension_alerts: true,
  send_deadline_cancellation_alerts: true,
  send_direct_message_alerts: true,
  send_payment_receipt_alerts: true,
};

export function resolveAppBaseUrl(): string {
  const envUrl = process.env.APP_BASE_URL?.trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  return 'https://m-q-designer.vercel.app';
}

export function resolvePushCategory(raw: string | undefined): PushCategory {
  const valid: readonly PushCategory[] = [
    'general',
    'new_booking',
    'cancellations',
    'reschedules',
    'late_suspensions',
    'renewal_requests',
    'payments',
    'reminders',
    'messages',
    'accounts',
    'verifications',
    'access_codes',
  ];
  const candidate = (raw ?? 'general').trim().toLowerCase() as PushCategory;
  return valid.includes(candidate) ? candidate : 'general';
}

export async function writeBotLog(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  entry: {
    queue_id?: string | null;
    bot_flow: string;
    channel: 'gmail' | 'push' | 'bot_engine';
    target_scope: string;
    recipient_label: string;
    status: 'sent' | 'skipped' | 'failed';
    detail: string;
  },
): Promise<void> {
  try {
    await supabaseAdmin.from('gmail_push_bot_logs').insert({
      queue_id: entry.queue_id ?? null,
      bot_flow: entry.bot_flow,
      channel: entry.channel,
      target_scope: entry.target_scope,
      recipient_label: entry.recipient_label.slice(0, 120),
      status: entry.status,
      detail: entry.detail.slice(0, 320),
    });
  } catch {
    // Nunca interrompe o fluxo principal por erro de log secundário
  }
}

export async function resolveAdminEmails(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
): Promise<Array<{ email: string; name: string }>> {
  const { data } = await supabaseAdmin
    .from('profiles')
    .select('email, full_name')
    .in('role', ['owner', 'admin'])
    .eq('is_active', true);

  const list: Array<{ email: string; name: string }> = [];
  const seen = new Set<string>();
  for (const row of data ?? []) {
    const email =
      typeof row.email === 'string' ? row.email.trim().toLowerCase() : '';
    if (email && email.includes('@') && !seen.has(email)) {
      seen.add(email);
      list.push({
        email,
        name:
          typeof row.full_name === 'string' && row.full_name.trim()
            ? row.full_name.trim()
            : 'Equipe Administrativa',
      });
    }
  }
  return list;
}

export async function loadBotRuntimeConfig(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
): Promise<BotAutomationRuntimeConfig> {
  try {
    const { data } = await supabaseAdmin
      .from('bot_automation_settings')
      .select(
        'bot_enabled, sender_name, email_signature, send_access_codes, send_booking_confirmations, send_booking_reminders, send_late_suspension_alerts, send_deadline_cancellation_alerts, send_direct_message_alerts, send_payment_receipt_alerts',
      )
      .limit(1)
      .maybeSingle();

    if (!data) return DEFAULT_BOT_RUNTIME_CONFIG;
    return {
      bot_enabled: data.bot_enabled !== false,
      sender_name:
        typeof data.sender_name === 'string' && data.sender_name.trim()
          ? data.sender_name.trim()
          : DEFAULT_BOT_RUNTIME_CONFIG.sender_name,
      email_signature:
        typeof data.email_signature === 'string' && data.email_signature.trim()
          ? data.email_signature.trim()
          : DEFAULT_BOT_RUNTIME_CONFIG.email_signature,
      send_access_codes: data.send_access_codes !== false,
      send_booking_confirmations: data.send_booking_confirmations !== false,
      send_booking_reminders: data.send_booking_reminders !== false,
      send_late_suspension_alerts: data.send_late_suspension_alerts !== false,
      send_deadline_cancellation_alerts:
        data.send_deadline_cancellation_alerts !== false,
      send_direct_message_alerts: data.send_direct_message_alerts !== false,
      send_payment_receipt_alerts: data.send_payment_receipt_alerts !== false,
    };
  } catch {
    return DEFAULT_BOT_RUNTIME_CONFIG;
  }
}

export function isFlowEnabledInBotConfig(
  flow: GmailPushBotFlow,
  cfg: BotAutomationRuntimeConfig,
  isManualTest: boolean,
): boolean {
  if (isManualTest) return true;
  if (!cfg.bot_enabled) return false;
  switch (flow) {
    case 'first_login_code':
    case 'admin_login_code':
    case 'password_reset_code':
      return cfg.send_access_codes;
    case 'booking_confirmed':
      return cfg.send_booking_confirmations;
    case 'booking_reminder':
    case 'appointment_reminder':
    case 'maintenance_reminder':
    case 'attendance_confirmation_24h':
    case 'waitlist_slot_opened':
      return cfg.send_booking_reminders;
    case 'booking_suspended_late':
      return cfg.send_late_suspension_alerts;
    case 'booking_deadline_cancelled':
    case 'booking_missed_deadline':
      return cfg.send_deadline_cancellation_alerts;
    case 'direct_message':
      return cfg.send_direct_message_alerts;
    case 'payment_receipt':
    case 'booking_completed_deferred':
      return cfg.send_payment_receipt_alerts;
    case 'pendency_alert':
    case 'client_reschedule_requested':
    case 'payment_overdue_reminder':
    case 'booking_rescheduled':
    case 'renewal_requested':
    case 'renewal_decided':
      return true;
    default:
      return true;
  }
}
