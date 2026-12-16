import crypto from 'node:crypto';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  isMailerConfigured,
  sendTransactionalEmail,
  verifyMailerConnectionDetailed,
} from '../../server/lib/mailer.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import {
  dispatchPushInternal,
  isVapidConfigured,
  verifyPushCaller,
  type PushCategory,
  type PushTargetScope,
} from '../push/dispatch.ts';
import type { Json } from '../../src/types/database.ts';
import {
  ALLOWED_GMAIL_PUSH_BOT_FLOWS,
  buildGmailPushBotEmailHtml,
  maskEmailAddress,
  type GmailPushBotFlow,
} from './gmailPushEmailTemplate.ts';

interface BotQueueRow {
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

interface EnqueueBotBody {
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

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveAppBaseUrl(): string {
  const envUrl = process.env.APP_BASE_URL?.trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  return 'https://m-q-designer.vercel.app';
}

function resolvePushCategory(raw: string | undefined): PushCategory {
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

async function writeBotLog(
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

async function resolveAdminEmails(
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
    const email = typeof row.email === 'string' ? row.email.trim().toLowerCase() : '';
    if (email && email.includes('@') && !seen.has(email)) {
      seen.add(email);
      list.push({
        email,
        name: typeof row.full_name === 'string' && row.full_name.trim()
          ? row.full_name.trim()
          : 'Equipe Administrativa',
      });
    }
  }
  return list;
}

export interface ProcessBotBatchResult {
  readonly claimed: number;
  readonly sent: number;
  readonly failed: number;
  readonly gmailSent: number;
  readonly pushSent: number;
}

interface BotAutomationRuntimeConfig {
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

const DEFAULT_BOT_RUNTIME_CONFIG: BotAutomationRuntimeConfig = {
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

async function loadBotRuntimeConfig(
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

function isFlowEnabledInBotConfig(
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
      return cfg.send_payment_receipt_alerts;
    default:
      return true;
  }
}

/**
 * Processa um lote de eventos pendentes da `gmail_push_bot_queue` via RPC
 * `claim_gmail_push_bot_batch`, respeita `bot_automation_settings`, despacha
 * Gmail SMTP + Web Push isolado por perfil e marca o desfecho via
 * `mark_gmail_push_bot_result`.
 */
export async function processGmailPushBotBatch(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  limit = 10,
): Promise<ProcessBotBatchResult> {
  const safeLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  const botConfig = await loadBotRuntimeConfig(supabaseAdmin);

  const { data: claimedRows, error: claimError } = await supabaseAdmin.rpc(
    'claim_gmail_push_bot_batch',
    { p_limit: safeLimit },
  );

  if (claimError || !Array.isArray(claimedRows) || claimedRows.length === 0) {
    return { claimed: 0, sent: 0, failed: 0, gmailSent: 0, pushSent: 0 };
  }

  const baseUrl = resolveAppBaseUrl();
  const smtpReady = isMailerConfigured();
  const vapidReady = isVapidConfigured();

  let sentEvents = 0;
  let failedEvents = 0;
  let totalGmailSent = 0;
  let totalPushSent = 0;

  for (const rawRow of claimedRows as unknown as BotQueueRow[]) {
    let eventGmailSent = 0;
    let eventGmailFailed = 0;
    let eventPushSent = 0;
    const errorNotes: string[] = [];

    const payloadObj =
      rawRow.payload && typeof rawRow.payload === 'object' ? rawRow.payload : {};
    const isManualTest = payloadObj.test === true;
    const highlightCode =
      typeof payloadObj.highlight_code === 'string'
        ? payloadObj.highlight_code
        : null;

    if (!isFlowEnabledInBotConfig(rawRow.bot_flow, botConfig, isManualTest)) {
      await writeBotLog(supabaseAdmin, {
        queue_id: rawRow.id,
        bot_flow: rawRow.bot_flow,
        channel: 'bot_engine',
        target_scope: rawRow.target_scope,
        recipient_label: rawRow.recipient_name || rawRow.target_scope,
        status: 'skipped',
        detail: !botConfig.bot_enabled
          ? 'Robô pausado nas configurações de automação.'
          : `Fluxo "${rawRow.bot_flow}" desativado nas configurações do robô.`,
      });
      await supabaseAdmin.rpc('mark_gmail_push_bot_result', {
        p_queue_id: rawRow.id,
        p_status: 'sent',
        p_last_error: 'Fluxo desativado nas configurações do robô.',
      });
      continue;
    }

    // 1. CANAL GMAIL SMTP
    const emailTargets: Array<{ email: string; name: string; label: string }> = [];
    if (
      (rawRow.target_scope === 'client_user' || rawRow.target_scope === 'both') &&
      rawRow.recipient_email &&
      rawRow.recipient_email.includes('@')
    ) {
      emailTargets.push({
        email: rawRow.recipient_email.trim().toLowerCase(),
        name: rawRow.recipient_name?.trim() || 'Cliente',
        label: rawRow.recipient_name?.trim() || maskEmailAddress(rawRow.recipient_email),
      });
    }

    if (rawRow.target_scope === 'admin_only' || rawRow.target_scope === 'both') {
      const admins = await resolveAdminEmails(supabaseAdmin);
      for (const admin of admins) {
        if (!emailTargets.some((t) => t.email === admin.email)) {
          emailTargets.push({
            email: admin.email,
            name: admin.name,
            label: `Admin · ${admin.name}`,
          });
        }
      }
    }

    if (!smtpReady) {
      await writeBotLog(supabaseAdmin, {
        queue_id: rawRow.id,
        bot_flow: rawRow.bot_flow,
        channel: 'gmail',
        target_scope: rawRow.target_scope,
        recipient_label: rawRow.recipient_name || rawRow.target_scope,
        status: 'skipped',
        detail: 'Credenciais GMAIL_SMTP não configuradas no ambiente.',
      });
    } else if (emailTargets.length === 0) {
      await writeBotLog(supabaseAdmin, {
        queue_id: rawRow.id,
        bot_flow: rawRow.bot_flow,
        channel: 'gmail',
        target_scope: rawRow.target_scope,
        recipient_label: rawRow.recipient_name || rawRow.target_scope,
        status: 'skipped',
        detail: 'Nenhum destinatário com e-mail válido encontrado para o escopo.',
      });
    } else {
      // Para confirmação de presença 24h, gera token seguro único e salva o hash SHA-256
      let primaryActionUrl = rawRow.action_url;
      let primaryCtaLabel: string | null = null;
      let secondaryActionUrl: string | null = null;
      let secondaryCtaLabel: string | null = null;

      if (
        rawRow.bot_flow === 'attendance_confirmation_24h' &&
        typeof payloadObj.appointment_id === 'string' &&
        UUID_PATTERN.test(payloadObj.appointment_id.trim())
      ) {
        const aptId = payloadObj.appointment_id.trim();
        const rawToken = crypto.randomBytes(32).toString('base64url');
        const tokenHash = crypto
          .createHash('sha256')
          .update(rawToken, 'utf8')
          .digest('hex');

        const { error: tokenSaveErr } = await supabaseAdmin
          .from('appointments')
          .update({ attendance_token_hash: tokenHash })
          .eq('id', aptId);

        if (!tokenSaveErr) {
          primaryActionUrl = `/api/attendance/respond?id=${encodeURIComponent(aptId)}&action=confirm&token=${encodeURIComponent(rawToken)}`;
          primaryCtaLabel = 'Confirmar presença';
          secondaryActionUrl = `/api/attendance/respond?id=${encodeURIComponent(aptId)}&action=request_reschedule&token=${encodeURIComponent(rawToken)}`;
          secondaryCtaLabel = 'Preciso reagendar';
        }
      }

      for (const target of emailTargets) {
        const html =
          rawRow.email_body_html?.trim() ||
          buildGmailPushBotEmailHtml({
            botFlow: rawRow.bot_flow,
            recipientName: target.name,
            subject: rawRow.subject,
            bodyText: rawRow.email_body_text,
            actionUrl: primaryActionUrl,
            ctaLabel: primaryCtaLabel,
            secondaryActionUrl,
            secondaryCtaLabel,
            baseUrl,
            highlightCode,
            signature: botConfig.email_signature,
          });

        const textBody = botConfig.email_signature
          ? `${rawRow.email_body_text}\n\n— ${botConfig.email_signature}`
          : rawRow.email_body_text;

        const mailResult = await sendTransactionalEmail({
          to: target.email,
          subject: rawRow.subject,
          html,
          text: textBody,
          senderName: botConfig.sender_name,
        });

        if (mailResult.ok) {
          eventGmailSent += 1;
          totalGmailSent += 1;
          await writeBotLog(supabaseAdmin, {
            queue_id: rawRow.id,
            bot_flow: rawRow.bot_flow,
            channel: 'gmail',
            target_scope: rawRow.target_scope,
            recipient_label: `${target.label} (${maskEmailAddress(target.email)})`,
            status: 'sent',
            detail: 'E-mail transacional entregue via Gmail SMTP.',
          });
        } else {
          eventGmailFailed += 1;
          const msg = mailResult.error ?? 'Falha ao enviar Gmail SMTP.';
          errorNotes.push(msg);
          await writeBotLog(supabaseAdmin, {
            queue_id: rawRow.id,
            bot_flow: rawRow.bot_flow,
            channel: 'gmail',
            target_scope: rawRow.target_scope,
            recipient_label: `${target.label} (${maskEmailAddress(target.email)})`,
            status: 'failed',
            detail: msg,
          });
        }
      }
    }

    // 2. CANAL WEB PUSH PWA ISOLADO POR CONTA E PERFIL
    if (!vapidReady) {
      await writeBotLog(supabaseAdmin, {
        queue_id: rawRow.id,
        bot_flow: rawRow.bot_flow,
        channel: 'push',
        target_scope: rawRow.target_scope,
        recipient_label: rawRow.recipient_name || rawRow.target_scope,
        status: 'skipped',
        detail: 'Chaves VAPID não configuradas no servidor.',
      });
    } else {
      const pushRes = await dispatchPushInternal(supabaseAdmin, {
        event_type: rawRow.bot_flow,
        category: resolvePushCategory(rawRow.push_category),
        target_scope: rawRow.target_scope,
        recipient_user_id: rawRow.recipient_user_id,
        title: rawRow.push_title,
        body: rawRow.push_body,
        url: rawRow.action_url,
        payload_type:
          typeof payloadObj.payload_type === 'string'
            ? payloadObj.payload_type
            : null,
        otp_code:
          typeof payloadObj.otp_code === 'string'
            ? payloadObj.otp_code
            : highlightCode,
        target_user_id: rawRow.recipient_user_id,
      });

      eventPushSent = pushRes.sent;
      totalPushSent += pushRes.sent;

      if (!pushRes.ok) {
        const msg = pushRes.error ?? 'Falha ao disparar Web Push.';
        errorNotes.push(msg);
        await writeBotLog(supabaseAdmin, {
          queue_id: rawRow.id,
          bot_flow: rawRow.bot_flow,
          channel: 'push',
          target_scope: rawRow.target_scope,
          recipient_label: rawRow.recipient_name || rawRow.target_scope,
          status: 'failed',
          detail: msg,
        });
      } else if (pushRes.targeted === 0) {
        await writeBotLog(supabaseAdmin, {
          queue_id: rawRow.id,
          bot_flow: rawRow.bot_flow,
          channel: 'push',
          target_scope: rawRow.target_scope,
          recipient_label: rawRow.recipient_name || rawRow.target_scope,
          status: 'skipped',
          detail: 'Nenhum aparelho com Push ativo elegível para este escopo.',
        });
      } else {
        await writeBotLog(supabaseAdmin, {
          queue_id: rawRow.id,
          bot_flow: rawRow.bot_flow,
          channel: 'push',
          target_scope: rawRow.target_scope,
          recipient_label: rawRow.recipient_name || rawRow.target_scope,
          status: pushRes.sent > 0 ? 'sent' : 'failed',
          detail: `Push isolado: ${pushRes.sent}/${pushRes.targeted} aparelho(s) entregues (Admin: ${pushRes.sentAdmin ?? 0}, Cliente: ${pushRes.sentClient ?? 0}).`,
        });
      }
    }

    // 3. MARCA RESULTADO NA FILA
    const succeededAnyChannel = eventGmailSent > 0 || eventPushSent > 0;
    const onlySkipped =
      eventGmailFailed === 0 && errorNotes.length === 0 && !succeededAnyChannel;

    if (succeededAnyChannel || onlySkipped) {
      sentEvents += 1;
      await supabaseAdmin.rpc('mark_gmail_push_bot_result', {
        p_queue_id: rawRow.id,
        p_status: 'sent',
        p_last_error: null,
      });
    } else {
      failedEvents += 1;
      await supabaseAdmin.rpc('mark_gmail_push_bot_result', {
        p_queue_id: rawRow.id,
        p_status: 'failed',
        p_last_error: errorNotes.join(' | ').slice(0, 480) || 'Falha no envio.',
      });
    }
  }

  return {
    claimed: claimedRows.length,
    sent: sentEvents,
    failed: failedEvents,
    gmailSent: totalGmailSent,
    pushSent: totalPushSent,
  };
}

export async function handleBotEnqueue(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ ok: false, error: 'Origem da requisição não autorizada.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ ok: false, error: 'Banco de dados indisponível.' });
    return;
  }

  const caller = await verifyPushCaller(req, supabaseAdmin);
  if (!caller) {
    res.status(401).json({ ok: false, error: 'Autenticação obrigatória.' });
    return;
  }

  const body = readJsonBody<EnqueueBotBody>(req);
  if (!body) {
    res.status(400).json({ ok: false, error: 'Payload JSON inválido.' });
    return;
  }

  const flow = (body.bot_flow ?? '').trim().toLowerCase() as GmailPushBotFlow;
  if (!ALLOWED_GMAIL_PUSH_BOT_FLOWS.includes(flow)) {
    res.status(400).json({ ok: false, error: 'Fluxo do robô inválido.' });
    return;
  }

  const scope: PushTargetScope =
    body.target_scope === 'admin_only' ||
    body.target_scope === 'client_user' ||
    body.target_scope === 'both'
      ? body.target_scope
      : 'client_user';

  const rawUserId =
    typeof body.recipient_user_id === 'string' &&
    UUID_PATTERN.test(body.recipient_user_id.trim())
      ? body.recipient_user_id.trim()
      : null;

  // RBAC: cliente só pode enfileirar para si mesma e/ou para a equipe administrativa
  if (
    !caller.isStaff &&
    (scope === 'client_user' || scope === 'both') &&
    rawUserId !== null &&
    rawUserId !== caller.userId
  ) {
    res.status(403).json({
      ok: false,
      error: 'Sem permissão para disparar comunicação para outro cliente.',
    });
    return;
  }

  const effectiveUserId =
    scope === 'admin_only'
      ? null
      : rawUserId ?? (caller.isStaff ? null : caller.userId);

  const { data: enqueueResult, error: enqueueError } = await supabaseAdmin.rpc(
    'enqueue_gmail_push_bot_event',
    {
      p_bot_flow: flow,
      p_target_scope: scope,
      p_recipient_user_id: effectiveUserId,
      p_recipient_email: caller.isStaff ? body.recipient_email ?? null : null,
      p_recipient_name: body.recipient_name ?? null,
      p_subject: body.subject ?? 'Mariane Quintiliano — Nail Designer',
      p_email_body_text:
        body.email_body_text ?? 'Você recebeu uma atualização na sua agenda.',
      p_email_body_html: body.email_body_html ?? null,
      p_push_title: body.push_title ?? body.subject ?? 'Mariane Quintiliano',
      p_push_body:
        body.push_body ??
        body.email_body_text ??
        'Você recebeu uma atualização na sua conta.',
      p_push_category: resolvePushCategory(body.push_category),
      p_action_url: body.action_url ?? null,
      p_payload: (body.payload ?? {}) as Json,
    },
  );

  if (enqueueError || !enqueueResult || !(enqueueResult as { ok?: boolean }).ok) {
    res.status(500).json({
      ok: false,
      error: 'Não foi possível enfileirar o evento no robô Gmail + Push.',
    });
    return;
  }

  const processNow = body.process_immediately !== false;
  const workerSummary = processNow
    ? await processGmailPushBotBatch(supabaseAdmin, 5)
    : null;

  res.status(200).json({
    ok: true,
    queued: enqueueResult,
    worker: workerSummary,
  });
}

export async function handleBotWorker(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ ok: false, error: 'Banco de dados indisponível.' });
    return;
  }

  // Permite disparo por staff autenticado OU por secret interno opcional
  const workerSecret = process.env.BOT_WORKER_SECRET?.trim();
  const headerSecret = req.headers?.['x-bot-worker-secret'];
  const providedSecret = Array.isArray(headerSecret)
    ? headerSecret[0]
    : headerSecret;

  const hasValidSecret =
    Boolean(workerSecret) &&
    typeof providedSecret === 'string' &&
    providedSecret.trim() === workerSecret;

  if (!hasValidSecret) {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ ok: false, error: 'Origem não autorizada.' });
      return;
    }
    const adminCheck = await requireAdminRole(req, ['owner', 'admin']);
    if (!adminCheck.ok) {
      const caller = await verifyPushCaller(req, supabaseAdmin);
      if (!caller || !caller.isStaff) {
        res.status(403).json({
          ok: false,
          error: 'Apenas administradoras podem acionar o processamento manual.',
        });
        return;
      }
    }
  }

  const body = readJsonBody<{ limit?: number }>(req);
  const limit =
    typeof body?.limit === 'number' && Number.isFinite(body.limit)
      ? body.limit
      : 15;

  const summary = await processGmailPushBotBatch(supabaseAdmin, limit);
  res.status(200).json({
    ok: true,
    ...summary,
  });
}

export async function handleBotStatus(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ ok: false, error: 'Banco de dados indisponível.' });
    return;
  }

  const adminCheck = await requireAdminRole(req, ['owner', 'admin']);
  if (!adminCheck.ok) {
    const caller = await verifyPushCaller(req, supabaseAdmin);
    if (!caller || !caller.isStaff) {
      res.status(403).json({
        ok: false,
        error: 'Acesso restrito a proprietária e administradoras.',
      });
      return;
    }
  }

  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);

  const [queueRes, logsRes, devicesRes] = await Promise.all([
    supabaseAdmin
      .from('gmail_push_bot_queue')
      .select('status, processed_at, next_attempt_at'),
    supabaseAdmin
      .from('gmail_push_bot_logs')
      .select(
        'id, queue_id, bot_flow, channel, target_scope, recipient_label, status, detail, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(20),
    supabaseAdmin
      .from('push_subscriptions')
      .select('audience_role, is_enabled')
      .eq('is_enabled', true),
  ]);

  const counts = {
    queued: 0,
    processing: 0,
    sent: 0,
    failed: 0,
    cancelled: 0,
    total: 0,
  };
  let sentToday = 0;
  let nextAttemptAt: string | null = null;

  for (const row of queueRes.data ?? []) {
    counts.total += 1;
    const st = String(row.status ?? '');
    if (st === 'queued') {
      counts.queued += 1;
      const na = typeof row.next_attempt_at === 'string' ? row.next_attempt_at : null;
      if (na && (!nextAttemptAt || na < nextAttemptAt)) {
        nextAttemptAt = na;
      }
    } else if (st === 'processing') {
      counts.processing += 1;
    } else if (st === 'sent') {
      counts.sent += 1;
      if (
        typeof row.processed_at === 'string' &&
        row.processed_at >= startOfToday.toISOString()
      ) {
        sentToday += 1;
      }
    } else if (st === 'failed') {
      counts.failed += 1;
    } else if (st === 'cancelled') {
      counts.cancelled += 1;
    }
  }

  let activeClients = 0;
  let activeAdmins = 0;
  for (const dev of devicesRes.data ?? []) {
    if ((dev as { audience_role?: string }).audience_role === 'admin') {
      activeAdmins += 1;
    } else {
      activeClients += 1;
    }
  }

  res.status(200).json({
    ok: true,
    gmailSmtpConfigured: isMailerConfigured(),
    gmailSenderMasked: maskEmailAddress(process.env.GMAIL_SMTP_USER),
    vapidConfigured: isVapidConfigured(),
    activeDevices: {
      clients: activeClients,
      admins: activeAdmins,
    },
    sentToday,
    counts,
    nextAttemptAt,
    lastLogs: logsRes.data ?? [],
  });
}

export async function handleBotTest(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ ok: false, error: 'Origem não autorizada.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ ok: false, error: 'Banco de dados indisponível.' });
    return;
  }

  let adminId: string | null = null;
  let adminEmail: string | null = null;
  let adminName = 'Equipe Administrativa';

  const adminCheck = await requireAdminRole(req, ['owner', 'admin']);
  if (adminCheck.ok) {
    adminId = adminCheck.context.profile.id;
    adminEmail = adminCheck.context.profile.email;
    adminName = adminCheck.context.profile.full_name || adminName;
  } else {
    const caller = await verifyPushCaller(req, supabaseAdmin);
    if (!caller || !caller.isStaff) {
      res.status(403).json({
        ok: false,
        error: 'Apenas administradoras podem executar o teste do robô.',
      });
      return;
    }
    adminId = caller.userId;
    const { data: prof } = await supabaseAdmin
      .from('profiles')
      .select('email, full_name')
      .eq('id', adminId)
      .maybeSingle();
    adminEmail = prof?.email ?? null;
    adminName = prof?.full_name || adminName;
  }

  const nowLabel = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Manaus',
  }).format(new Date());

  const { data: enq, error: enqError } = await supabaseAdmin.rpc(
    'enqueue_gmail_push_bot_event',
    {
      p_bot_flow: 'direct_message',
      p_target_scope: 'admin_only',
      p_recipient_user_id: adminId,
      p_recipient_email: adminEmail,
      p_recipient_name: adminName,
      p_subject: 'Teste do Robô Gmail e Push PWA — Mariane Quintiliano',
      p_email_body_text: `Disparo de teste realizado com sucesso em ${nowLabel} (horário de Manaus).\nOs canais gratuitos Gmail SMTP e Web Push PWA isolado por perfil estão operacionais.`,
      p_email_body_html: null,
      p_push_title: 'Teste do Robô Gmail e Push PWA',
      p_push_body: `Canal administrativo validado em ${nowLabel} (Manaus).`,
      p_push_category: 'general',
      p_action_url: '/notificacoes',
      p_payload: { test: true, triggered_by: adminId },
    },
  );

  if (enqError || !enq) {
    res.status(500).json({
      ok: false,
      error: 'Falha ao enfileirar o teste do robô.',
    });
    return;
  }

  const summary = await processGmailPushBotBatch(supabaseAdmin, 5);
  res.status(200).json({
    ok: true,
    ...summary,
    detail: `Teste concluído: ${summary.gmailSent} Gmail e ${summary.pushSent} Push administrativo(s) disparados.`,
  });
}

export async function handleBotHealth(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ ok: false, error: 'Banco de dados indisponível.' });
    return;
  }

  const adminCheck = await requireAdminRole(req, ['owner', 'admin']);
  if (!adminCheck.ok) {
    const caller = await verifyPushCaller(req, supabaseAdmin);
    if (!caller || !caller.isStaff) {
      res.status(403).json({
        ok: false,
        error: 'Apenas administradoras podem consultar o diagnóstico do robô.',
      });
      return;
    }
  }

  const smtp = await verifyMailerConnectionDetailed();
  const vapidPublicOk = Boolean(
    (process.env.VAPID_PUBLIC_KEY ?? process.env.VITE_VAPID_PUBLIC_KEY ?? '').trim(),
  );
  const vapidPrivateOk = Boolean((process.env.VAPID_PRIVATE_KEY ?? '').trim());
  const vapidSubjectOk = Boolean((process.env.VAPID_SUBJECT ?? '').trim());
  const vapidOk = isVapidConfigured();
  const serviceRoleOk = Boolean(
    (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim(),
  );
  const otpSecretOk = Boolean(
    (process.env.WHATSAPP_OTP_ENCRYPTION_SECRET ?? '').trim(),
  );
  const appBaseUrlOk = Boolean(
    (process.env.APP_BASE_URL ?? process.env.VERCEL_URL ?? '').trim(),
  );

  res.status(200).json({
    ok: true,
    checkedAt: new Date().toISOString(),
    smtp,
    push: {
      ok: vapidOk,
      vapidPublicConfigured: vapidPublicOk,
      vapidPrivateConfigured: vapidPrivateOk,
      vapidSubjectConfigured: vapidSubjectOk,
      error: vapidOk
        ? null
        : 'Chaves VAPID incompletas na Vercel (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e VAPID_SUBJECT).',
    },
    environment: {
      supabaseServiceRoleConfigured: serviceRoleOk,
      otpEncryptionSecretConfigured: otpSecretOk,
      appBaseUrlConfigured: appBaseUrlOk,
    },
  });
}

export default async function botRouter(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  const rawUrl = req.url ?? '';
  const pathname = rawUrl.split('?')[0].replace(/\/+$/, '');

  if (pathname.endsWith('/health')) {
    await handleBotHealth(req, res);
    return;
  }
  if (pathname.endsWith('/enqueue')) {
    await handleBotEnqueue(req, res);
    return;
  }
  if (pathname.endsWith('/gmail-push-worker') || pathname.endsWith('/worker')) {
    await handleBotWorker(req, res);
    return;
  }
  if (pathname.endsWith('/status')) {
    await handleBotStatus(req, res);
    return;
  }
  if (pathname.endsWith('/test')) {
    await handleBotTest(req, res);
    return;
  }

  res.status(404).json({ ok: false, error: 'Rota do robô Gmail e Push não encontrada.' });
}
