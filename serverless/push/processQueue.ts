import { timingSafeEqual } from 'node:crypto';
import * as webpushModule from 'web-push';
import { sendTransactionalEmail } from '../../server/lib/mailer.ts';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  ensureOfficialLogoInEmailHtml,
  renderBrandEmailShell,
} from '../../api/_utils/emailBrandTemplate.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import type { Json } from '../../src/types/database.ts';
import { resolveVapidConfig } from './dispatch.ts';

const webpush =
  (webpushModule as unknown as { default?: typeof webpushModule }).default ??
  webpushModule;

interface ProcessQueueBody {
  limit?: number;
}

interface QueueRow {
  id: string;
  bot_flow: string;
  target_scope: string;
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
  payload: Json;
  attempts: number;
  max_attempts: number;
}

interface PushTargetRow {
  subscription_id: string;
  user_id: string;
  audience_role: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  sound_enabled: boolean;
}

type ChannelOutcome = 'sent' | 'skipped' | 'failed';

interface OpenEventResult {
  readonly queue_id: string;
  readonly bot_flow: string;
  readonly status: 'sent' | 'failed' | 'cancelled';
  readonly email: ChannelOutcome;
  readonly push: ChannelOutcome;
  readonly push_sent: number;
  readonly push_failed: number;
  readonly error?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildEmailHtml(row: QueueRow): string {
  const headline = (row.subject ?? '').trim().slice(0, 90) || 'Mariane Quintiliano';
  const explicit = (row.email_body_html ?? '').trim();
  if (explicit) {
    // A foto oficial da logo e garantida em 100% dos e-mails da fila.
    return ensureOfficialLogoInEmailHtml(explicit, {
      headline,
      categoryLabel: 'ROBÔ GMAIL E PUSH',
    });
  }
  const paragraphs = row.email_body_text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map(
      (block) =>
        `<p style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#D4D4D0">${escapeHtml(
          block,
        ).replace(/\n/g, '<br />')}</p>`,
    )
    .join('');
  return renderBrandEmailShell({
    preheader: headline,
    categoryLabel: 'ROBÔ GMAIL E PUSH',
    headline,
    bodyHtml:
      paragraphs ||
      '<p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0">Mensagem automática.</p>',
    securityNoteHtml:
      'Mensagem automática. Não responda este e-mail. Em caso de dúvida, fale com o studio pelos canais oficiais.',
  });
}

async function logChannel(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  row: QueueRow,
  channel: 'gmail' | 'push' | 'bot_engine',
  status: 'sent' | 'skipped' | 'failed',
  recipientLabel: string | null,
  detail: string | null,
): Promise<void> {
  const { error } = await supabaseAdmin.from('gmail_push_bot_logs').insert({
    queue_id: row.id,
    bot_flow: row.bot_flow,
    channel,
    target_scope: row.target_scope,
    recipient_label: recipientLabel ? recipientLabel.slice(0, 120) : null,
    status,
    detail: detail ? detail.slice(0, 500) : null,
  });
  // A trilha nunca pode derrubar o processamento.
  if (error) {
    console.error('[gmail-push-bot] log_failed', error.message);
  }
}

async function processEmail(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  row: QueueRow,
): Promise<{ outcome: ChannelOutcome; error?: string }> {
  const email = (row.recipient_email ?? '').trim().toLowerCase();
  if (!email) {
    await logChannel(
      supabaseAdmin,
      row,
      'gmail',
      'skipped',
      row.recipient_name,
      'Destinatário sem e-mail cadastrado.',
    );
    return { outcome: 'skipped' };
  }

  const result = await sendTransactionalEmail({
    to: email,
    subject: row.subject,
    html: buildEmailHtml(row),
    text: row.email_body_text,
  });

  if (!result.ok) {
    const reason = result.error ?? 'Falha no envio pelo Gmail SMTP.';
    await logChannel(supabaseAdmin, row, 'gmail', 'failed', email, reason);
    return { outcome: 'failed', error: reason };
  }

  await logChannel(
    supabaseAdmin,
    row,
    'gmail',
    'sent',
    email,
    result.messageId ? `Mensagem ${result.messageId}` : null,
  );
  return { outcome: 'sent' };
}

async function processPush(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  row: QueueRow,
): Promise<{
  outcome: ChannelOutcome;
  sent: number;
  failed: number;
  error?: string;
}> {
  const vapid = resolveVapidConfig();
  if (!vapid) {
    await logChannel(
      supabaseAdmin,
      row,
      'push',
      'skipped',
      row.recipient_name,
      'Chaves VAPID ausentes no servidor.',
    );
    return { outcome: 'skipped', sent: 0, failed: 0 };
  }

  try {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch {
    await logChannel(
      supabaseAdmin,
      row,
      'push',
      'failed',
      row.recipient_name,
      'Configuração VAPID inválida no servidor.',
    );
    return {
      outcome: 'failed',
      sent: 0,
      failed: 0,
      error: 'Configuração VAPID inválida no servidor.',
    };
  }

  // `both` entrega os dois canais para a mesma pessoa: e-mail + push.
  const wantsAdmins =
    row.target_scope === 'admin_only' ||
    (row.target_scope === 'both' && !row.recipient_user_id);
  const scope = wantsAdmins ? 'admin_only' : 'client_user';

  if (scope === 'client_user' && !row.recipient_user_id) {
    await logChannel(
      supabaseAdmin,
      row,
      'push',
      'skipped',
      row.recipient_name,
      'Evento sem destinatário para push.',
    );
    return { outcome: 'skipped', sent: 0, failed: 0 };
  }

  const { data, error } = await supabaseAdmin.rpc('get_eligible_push_targets', {
    p_target_scope: scope,
    p_target_user_id: scope === 'client_user' ? row.recipient_user_id : null,
    p_category: row.push_category || 'general',
  });

  if (error) {
    await logChannel(
      supabaseAdmin,
      row,
      'push',
      'failed',
      row.recipient_name,
      `Consulta de dispositivos falhou: ${error.message}`,
    );
    return {
      outcome: 'failed',
      sent: 0,
      failed: 0,
      error: 'Não foi possível consultar os dispositivos inscritos.',
    };
  }

  const targets = (data ?? []) as PushTargetRow[];
  if (targets.length === 0) {
    await logChannel(
      supabaseAdmin,
      row,
      'push',
      'skipped',
      row.recipient_name,
      'Nenhum dispositivo elegível.',
    );
    return { outcome: 'skipped', sent: 0, failed: 0 };
  }

  const actionUrl = row.action_url ?? '/notificacoes';
  let sent = 0;
  let failed = 0;
  const staleIds: string[] = [];

  for (const target of targets) {
    const payload = JSON.stringify({
      title: row.push_title,
      body: row.push_body,
      url: actionUrl,
      action_url: actionUrl,
      queue_id: row.id,
      bot_flow: row.bot_flow,
      category: row.push_category || 'general',
      sound_enabled: Boolean(target.sound_enabled),
      icon: '/mq-logo-192-v4.png',
      badge: '/mq-logo-192-v4.png',
      tag: `mq-${row.bot_flow}-${row.id}`,
    });

    try {
      await webpush.sendNotification(
        {
          endpoint: target.endpoint,
          keys: { p256dh: target.p256dh, auth: target.auth },
        },
        payload,
        { TTL: 86400, urgency: 'high' },
      );
      sent += 1;
    } catch (err) {
      failed += 1;
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err
          ? Number((err as { statusCode?: unknown }).statusCode)
          : 0;
      if (statusCode === 404 || statusCode === 410) {
        staleIds.push(target.subscription_id);
      }
    }
  }

  if (staleIds.length > 0) {
    await supabaseAdmin
      .from('push_subscriptions')
      .delete()
      .in('id', staleIds);
  }

  const outcome: ChannelOutcome = failed === 0 ? 'sent' : 'failed';
  await logChannel(
    supabaseAdmin,
    row,
    'push',
    outcome,
    row.recipient_name,
    `${sent} enviado(s), ${failed} falha(s), ${staleIds.length} inscrição(ões) expirada(s) removida(s).`,
  );

  return {
    outcome,
    sent,
    failed,
    error: failed > 0 ? 'Falha no envio de Web Push.' : undefined,
  };
}

async function processEvent(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  row: QueueRow,
): Promise<OpenEventResult> {
  const email = await processEmail(supabaseAdmin, row);
  const push = await processPush(supabaseAdmin, row);

  const errors = [email.error, push.error].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  const sentChannels = [email.outcome, push.outcome].filter(
    (outcome) => outcome === 'sent',
  ).length;

  let status: 'sent' | 'failed' | 'cancelled';
  if (errors.length > 0) {
    status = 'failed';
  } else if (sentChannels > 0) {
    status = 'sent';
  } else {
    // Nada foi entregue e nada falhou (sem SMTP/VAPID ou sem destinatário):
    // marca como cancelado para não repetir o evento para sempre.
    status = 'cancelled';
  }

  const errorMessage =
    errors.length > 0
      ? errors.join(' | ')
      : status === 'cancelled'
        ? 'Nenhum canal disponível: SMTP, VAPID ou destinatário ausente.'
        : null;

  const { error: markError } = await supabaseAdmin.rpc(
    'mark_gmail_push_bot_result',
    {
      p_queue_id: row.id,
      p_status: status,
      p_last_error: errorMessage,
    },
  );

  if (markError) {
    console.error('[gmail-push-bot] mark_failed', markError.message);
  }

  return {
    queue_id: row.id,
    bot_flow: row.bot_flow,
    status,
    email: email.outcome,
    push: push.outcome,
    push_sent: push.sent,
    push_failed: push.failed,
    error: errorMessage ?? undefined,
  };
}

export interface ProcessQueueResult {
  readonly ok: boolean;
  readonly claimed: number;
  readonly sent: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly events: OpenEventResult[];
  readonly error?: string;
}

/**
 * Processa um lote da fila `gmail_push_bot_queue` sem cron:
 * claim em lote, e-mail pelo Gmail SMTP, push pelos dispositivos elegíveis,
 * trilha em `gmail_push_bot_logs` e devolução do resultado.
 */
export async function processGmailPushBotQueue(
  limit: number,
): Promise<ProcessQueueResult> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return {
      ok: false,
      claimed: 0,
      sent: 0,
      failed: 0,
      cancelled: 0,
      events: [],
      error: 'Serviço de banco de dados indisponível no servidor.',
    };
  }

  const safeLimit = Math.max(1, Math.min(Math.trunc(limit) || 5, 20));

  const { data, error } = await supabaseAdmin.rpc('claim_gmail_push_bot_batch', {
    p_limit: safeLimit,
  });

  if (error) {
    return {
      ok: false,
      claimed: 0,
      sent: 0,
      failed: 0,
      cancelled: 0,
      events: [],
      error: 'Não foi possível reservar o lote da fila.',
    };
  }

  const batch = (data ?? []) as unknown as QueueRow[];
  const events: OpenEventResult[] = [];

  for (const row of batch) {
    try {
      events.push(await processEvent(supabaseAdmin, row));
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Falha inesperada no processamento.';
      await supabaseAdmin.rpc('mark_gmail_push_bot_result', {
        p_queue_id: row.id,
        p_status: 'failed',
        p_last_error: message,
      });
      events.push({
        queue_id: row.id,
        bot_flow: row.bot_flow,
        status: 'failed',
        email: 'failed',
        push: 'failed',
        push_sent: 0,
        push_failed: 0,
        error: message,
      });
    }
  }

  return {
    ok: true,
    claimed: batch.length,
    sent: events.filter((event) => event.status === 'sent').length,
    failed: events.filter((event) => event.status === 'failed').length,
    cancelled: events.filter((event) => event.status === 'cancelled').length,
    events,
  };
}

const CRON_SECRET_HEADER = 'x-gmail-push-bot-cron-secret';

function readHeaderValue(req: ApiRequest, name: string): string | null {
  const raw = req.headers?.[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Confere o segredo do gatilho gratuito (pg_cron + pg_net). Sem
 * `GMAIL_PUSH_BOT_CRON_SECRET` no ambiente, o caminho do gatilho fica desligado.
 */
function hasValidCronSecret(provided: string): boolean {
  const expected = (process.env.GMAIL_PUSH_BOT_CRON_SECRET ?? '').trim();
  if (!expected) {
    return false;
  }
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  if (providedBytes.length !== expectedBytes.length) {
    return false;
  }
  return timingSafeEqual(providedBytes, expectedBytes);
}

/**
 * Serverless Function: POST /api/push/process-queue
 *
 * Drena a fila do robô Gmail + Push. Plano gratuito: sem cron pago, sem Edge
 * Function e sem GitHub Actions. Chamam esta rota: owner/admin autenticados ou
 * o gatilho grátis do Supabase (pg_cron + pg_net) com o cabeçalho
 * `x-gmail-push-bot-cron-secret`. O segredo SMTP e as chaves VAPID ficam
 * somente no servidor.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({
      ok: false,
      error: 'Origem da requisição não autorizada.',
    });
    return;
  }

  const cronSecret = readHeaderValue(req, CRON_SECRET_HEADER);
  if (cronSecret !== null) {
    if (!hasValidCronSecret(cronSecret)) {
      res.status(401).json({
        ok: false,
        error: 'Segredo do gatilho da fila inválido.',
      });
      return;
    }
  } else {
    const auth = await requireAdminRole(req, ['owner', 'admin']);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
  }

  const body = readJsonBody<ProcessQueueBody>(req);
  const limit = typeof body.limit === 'number' ? body.limit : 5;

  const result = await processGmailPushBotQueue(limit);

  if (!result.ok) {
    res.status(503).json({ ok: false, error: result.error });
    return;
  }

  res.status(200).json(result);
}
