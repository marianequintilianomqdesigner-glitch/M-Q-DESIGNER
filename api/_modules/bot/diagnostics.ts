import {
  isSameOriginMutation,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';
import {
  isMailerConfigured,
  verifyMailerConnectionDetailed,
} from '../../_utils/mailer.ts';
import { getSupabaseAdmin } from '../../_utils/supabaseAdmin.ts';
import { isVapidConfigured } from '../../_utils/webPush.ts';
import { verifyPushCaller } from '../../../serverless/push/dispatch.ts';
import { maskEmailAddress } from '../../../serverless/bot/gmailPushEmailTemplate.ts';
import { processGmailPushBotBatch } from './worker.ts';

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
      .select('status, processed_at, next_attempt_at')
      .order('created_at', { ascending: false })
      .limit(500),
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
      const na =
        typeof row.next_attempt_at === 'string' ? row.next_attempt_at : null;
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
    (
      process.env.VAPID_PUBLIC_KEY ??
      process.env.VITE_VAPID_PUBLIC_KEY ??
      ''
    ).trim(),
  );
  const vapidPrivateOk = Boolean((process.env.VAPID_PRIVATE_KEY ?? '').trim());
  const vapidSubjectOk = Boolean((process.env.VAPID_SUBJECT ?? '').trim());
  const vapidOk = isVapidConfigured();
  const serviceRoleOk = Boolean(
    (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim(),
  );
  const tokenSecretOk = Boolean(
    (
      process.env.TOKEN_ENCRYPTION_SECRET ??
      process.env.WHATSAPP_OTP_ENCRYPTION_SECRET ??
      process.env.ADMIN_LOGIN_CODE_SECRET ??
      ''
    ).trim(),
  );
  const appBaseUrlOk = Boolean(
    (
      process.env.PUBLIC_APP_URL ??
      process.env.APP_BASE_URL ??
      process.env.VERCEL_PROJECT_PRODUCTION_URL ??
      ''
    ).trim(),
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
      otpEncryptionSecretConfigured: tokenSecretOk,
      appBaseUrlConfigured: appBaseUrlOk,
    },
  });
}
