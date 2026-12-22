import crypto from 'node:crypto';
import {
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';
import { enforceOriginAndCsrf } from '../../_utils/originGuard.ts';
import { enforcePersistentRateLimits } from '../../_utils/rateLimit.ts';
import {
  isMailerConfigured,
  sendTransactionalEmail,
} from '../../_utils/mailer.ts';
import { getSupabaseAdmin } from '../../_utils/supabaseAdmin.ts';
import { isVapidConfigured } from '../../_utils/webPush.ts';
import { reportBotChannelOutcome } from '../../_utils/botHealth.ts';
import {
  resolveGender,
  type GenderCode,
} from '../../_utils/genderLabels.ts';
import {
  dispatchPushInternal,
  verifyPushCaller,
  type PushTargetScope,
} from '../../../serverless/push/dispatch.ts';
import type { Json } from '../../../src/types/database.ts';
import {
  ALLOWED_GMAIL_PUSH_BOT_FLOWS,
  buildGmailPushBotEmailHtml,
  maskEmailAddress,
  type GmailPushBotFlow,
} from '../../../serverless/bot/gmailPushEmailTemplate.ts';
import {
  isFlowEnabledInBotConfig,
  loadBotClientExperienceTexts,
  loadBotRuntimeConfig,
  resolveAdminEmails,
  resolveAppBaseUrl,
  resolvePushCategory,
  UUID_PATTERN,
  writeBotLog,
  type BotQueueRow,
  type EnqueueBotBody,
  type ProcessBotBatchResult,
} from './config.ts';

const GENDERED_WORD_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['bem-vindo', 'bem-vinda'],
  ['obrigado', 'obrigada'],
  ['sozinho', 'sozinha'],
  ['pronto', 'pronta'],
  ['cadastrado', 'cadastrada'],
  ['convidado', 'convidada'],
  ['preparado', 'preparada'],
  ['avisado', 'avisada'],
  ['escolhido', 'escolhida'],
  ['liberado', 'liberada'],
];

function withInitialCase(source: string, replacement: string): string {
  if (!source) return replacement;
  const first = source.charAt(0);
  const isUpper = first === first.toUpperCase() && first !== first.toLowerCase();
  if (!isUpper) return replacement;
  return replacement.charAt(0).toUpperCase() + replacement.slice(1);
}

function applyGenderToCopy(
  text: string,
  gender: GenderCode | null | undefined,
): string {
  if (!gender) return text;
  let next = text.replace(/Prezada\(o\)/gi, gender === 'F' ? 'Prezada' : 'Prezado');
  for (const [masculine, feminine] of GENDERED_WORD_PAIRS) {
    if (gender === 'F') {
      next = next.replace(
        new RegExp(`\\b${masculine}\\b`, 'gi'),
        (match) => withInitialCase(match, feminine),
      );
    } else {
      next = next.replace(
        new RegExp(`\\b${feminine}\\b`, 'gi'),
        (match) => withInitialCase(match, masculine),
      );
    }
  }
  return next;
}

async function fetchRecipientGender(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  userId: string | null | undefined,
  fallbackName?: string | null,
): Promise<GenderCode | null> {
  if (!userId) return null;
  try {
    const { data } = await supabaseAdmin
      .from('profiles')
      .select('gender, full_name')
      .eq('id', userId)
      .maybeSingle();
    return resolveGender(
      (data as { gender?: unknown } | null)?.gender,
      ((data as { full_name?: string | null } | null)?.full_name ??
        fallbackName) as string | null | undefined,
    );
  } catch {
    return resolveGender(null, fallbackName);
  }
}

/**
 * Processa um lote de eventos pendentes da `gmail_push_bot_queue` via RPC
 * `claim_gmail_push_bot_batch`, respeita `bot_automation_settings`, despacha
 * Gmail SMTP e Web Push isolado por perfil, reporta saúde do canal `bot_queue`
 * e marca o desfecho via `mark_gmail_push_bot_result`.
 */
export async function processGmailPushBotBatch(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  limit = 10,
): Promise<ProcessBotBatchResult> {
  const safeLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  const [botConfig, experienceTexts] = await Promise.all([
    loadBotRuntimeConfig(supabaseAdmin),
    loadBotClientExperienceTexts(supabaseAdmin),
  ]);

  const { data: claimedRows, error: claimError } = await supabaseAdmin.rpc(
    'claim_gmail_push_bot_batch',
    { p_limit: safeLimit },
  );

  if (claimError) {
    await reportBotChannelOutcome({
      channel: 'bot_queue',
      success: false,
      errorMessage: claimError.message || 'Falha ao coletar lote da fila do robô.',
    });
    return { claimed: 0, sent: 0, failed: 0, gmailSent: 0, pushSent: 0 };
  }

  if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
    return { claimed: 0, sent: 0, failed: 0, gmailSent: 0, pushSent: 0 };
  }

  const baseUrl = resolveAppBaseUrl();
  const smtpReady = isMailerConfigured();
  const vapidReady = isVapidConfigured();

  let sentEvents = 0;
  let failedEvents = 0;
  let totalGmailSent = 0;
  let totalPushSent = 0;
  let lastQueueError: string | null = null;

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

    const blockedByLoyaltyToggle =
      !isManualTest &&
      ((rawRow.bot_flow === 'loyalty_point_earned' &&
        !experienceTexts.loyaltyNotifyOnEarn) ||
        (rawRow.bot_flow === 'loyalty_reward_unlocked' &&
          !experienceTexts.loyaltyNotifyOnReward));

    if (
      !isFlowEnabledInBotConfig(rawRow.bot_flow, botConfig, isManualTest) ||
      blockedByLoyaltyToggle
    ) {
      await writeBotLog(supabaseAdmin, {
        queue_id: rawRow.id,
        bot_flow: rawRow.bot_flow,
        channel: 'bot_engine',
        target_scope: rawRow.target_scope,
        recipient_label: rawRow.recipient_name || rawRow.target_scope,
        status: 'skipped',
        detail: blockedByLoyaltyToggle
          ? `Notificação automática de fidelidade desativada nas configurações do Admin.`
          : !botConfig.bot_enabled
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

    const sanitizeCopy = (text: string) => text.replace(/\s*&\s*/g, ' e ');
    const effectiveSubject = sanitizeCopy(
      rawRow.subject?.trim() ||
        (rawRow.bot_flow === 'client_reactivation' &&
        experienceTexts.reactivationDefaultSubject
          ? experienceTexts.reactivationDefaultSubject
          : 'Mariane Quintiliano — Nail Designer'),
    );
    const effectiveEmailBodyText = sanitizeCopy(
      rawRow.email_body_text?.trim() ||
        (rawRow.bot_flow === 'missed_deadline_queue_booked' &&
        experienceTexts.missedDeadlineCustomMessage
          ? experienceTexts.missedDeadlineCustomMessage
          : rawRow.bot_flow === 'admin_manual_booking' &&
              experienceTexts.manualBookingCustomIntro
            ? experienceTexts.manualBookingCustomIntro
            : rawRow.bot_flow === 'client_reactivation' &&
                experienceTexts.reactivationDefaultMessage
              ? experienceTexts.reactivationDefaultMessage
              : 'Você recebeu uma atualização do estúdio Mariane Quintiliano.'),
    );
    const effectivePushTitle = sanitizeCopy(
      rawRow.push_title?.trim() || effectiveSubject,
    );
    const effectivePushBody = sanitizeCopy(
      rawRow.push_body?.trim() || effectiveEmailBodyText,
    );

    // 1. CANAL GMAIL SMTP
    const emailTargets: Array<{
      email: string;
      name: string;
      label: string;
      userId?: string | null;
    }> = [];
    if (
      (rawRow.target_scope === 'client_user' ||
        rawRow.target_scope === 'both') &&
      rawRow.recipient_email &&
      rawRow.recipient_email.includes('@')
    ) {
      emailTargets.push({
        email: rawRow.recipient_email.trim().toLowerCase(),
        name: rawRow.recipient_name?.trim() || 'Cliente',
        label:
          rawRow.recipient_name?.trim() ||
          maskEmailAddress(rawRow.recipient_email),
        userId: rawRow.recipient_user_id,
      });
    }

    if (
      rawRow.target_scope === 'admin_only' ||
      rawRow.target_scope === 'both'
    ) {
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
        detail:
          'Nenhum destinatário com e-mail válido encontrado para o escopo.',
      });
    } else {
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
        const targetGender = target.userId
          ? await fetchRecipientGender(
              supabaseAdmin,
              target.userId,
              target.name,
            )
          : resolveGender(null, target.name);
        const targetSubject = applyGenderToCopy(
          effectiveSubject,
          targetGender,
        );
        const targetBodyText = applyGenderToCopy(
          effectiveEmailBodyText,
          targetGender,
        );
        const html = rawRow.email_body_html?.trim()
          ? applyGenderToCopy(rawRow.email_body_html, targetGender)
          : buildGmailPushBotEmailHtml({
              botFlow: rawRow.bot_flow,
              recipientName: target.name,
              subject: targetSubject,
              bodyText: targetBodyText,
              actionUrl: primaryActionUrl,
              ctaLabel: primaryCtaLabel,
              secondaryActionUrl,
              secondaryCtaLabel,
              baseUrl,
              highlightCode,
              signature: botConfig.email_signature,
            });

        const textBody = botConfig.email_signature
          ? `${targetBodyText}\n\n— ${botConfig.email_signature}`
          : targetBodyText;

        const mailResult = await sendTransactionalEmail({
          to: target.email,
          subject: targetSubject,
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
      const pushGender = rawRow.recipient_user_id
        ? await fetchRecipientGender(
            supabaseAdmin,
            rawRow.recipient_user_id,
            rawRow.recipient_name,
          )
        : null;
      const pushRes = await dispatchPushInternal(supabaseAdmin, {
        event_type: rawRow.bot_flow,
        category: resolvePushCategory(rawRow.push_category),
        target_scope: rawRow.target_scope,
        recipient_user_id: rawRow.recipient_user_id,
        title: applyGenderToCopy(effectivePushTitle, pushGender),
        body: applyGenderToCopy(effectivePushBody, pushGender),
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
      const errSummary =
        errorNotes.join(' | ').slice(0, 480) || 'Falha no envio.';
      lastQueueError = errSummary;
      await supabaseAdmin.rpc('mark_gmail_push_bot_result', {
        p_queue_id: rawRow.id,
        p_status: 'failed',
        p_last_error: errSummary,
      });
    }
  }

  // Reporta saúde da fila do robô para monitoramento contínuo da proprietária
  if (sentEvents > 0) {
    await reportBotChannelOutcome({
      channel: 'bot_queue',
      success: true,
    });
  } else if (failedEvents > 0) {
    await reportBotChannelOutcome({
      channel: 'bot_queue',
      success: false,
      errorMessage:
        lastQueueError ??
        `${failedEvents} evento(s) falharam ao processar a fila do robô.`,
    });
  }

  return {
    claimed: claimedRows.length,
    sent: sentEvents,
    failed: failedEvents,
    gmailSent: totalGmailSent,
    pushSent: totalPushSent,
  };
}

function hasValidBotWorkerSecret(req: ApiRequest): boolean {
  const workerSecret = process.env.BOT_WORKER_SECRET?.trim();
  const headerSecret = req.headers?.['x-bot-worker-secret'];
  const providedSecret = Array.isArray(headerSecret)
    ? headerSecret[0]
    : headerSecret;

  if (!workerSecret || typeof providedSecret !== 'string') {
    return false;
  }
  const a = crypto.createHash('sha256').update(workerSecret, 'utf8').digest();
  const b = crypto
    .createHash('sha256')
    .update(providedSecret.trim(), 'utf8')
    .digest();
  return crypto.timingSafeEqual(a, b);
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

  const hasValidSecret = hasValidBotWorkerSecret(req);
  if (!enforceOriginAndCsrf(req, res, { hasValidServerSecret: hasValidSecret })) {
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ ok: false, error: 'Banco de dados indisponível.' });
    return;
  }

  // RBAC estrito: somente owner/admin autenticada ou segredo interno do servidor
  // pode enfileirar disparos arbitrários (nunca aceitar chamadas diretas de contas client).
  if (!hasValidSecret) {
    const caller = await verifyPushCaller(req, supabaseAdmin);
    if (!caller) {
      res.status(401).json({ ok: false, error: 'Autenticação obrigatória.' });
      return;
    }
    if (!caller.isStaff) {
      res.status(403).json({
        ok: false,
        error:
          'Acesso restrito. Clientes não podem enfileirar disparos diretos no robô.',
      });
      return;
    }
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

  const effectiveUserId = scope === 'admin_only' ? null : rawUserId;

  const { data: enqueueResult, error: enqueueError } = await supabaseAdmin.rpc(
    'enqueue_gmail_push_bot_event',
    {
      p_bot_flow: flow,
      p_target_scope: scope,
      p_recipient_user_id: effectiveUserId,
      p_recipient_email: body.recipient_email ?? null,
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

  if (
    enqueueError ||
    !enqueueResult ||
    !(enqueueResult as { ok?: boolean }).ok
  ) {
    res.status(500).json({
      ok: false,
      error: 'Não foi possível enfileirar o evento no robô Gmail e Push.',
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

  const hasValidSecret = hasValidBotWorkerSecret(req);
  let isStaffOrSecret = hasValidSecret;
  let rateLimitUserId: string | null = null;

  if (!hasValidSecret) {
    if (!enforceOriginAndCsrf(req, res)) {
      return;
    }
    const adminCheck = await requireAdminRole(req, ['owner', 'admin']);
    if (adminCheck.ok) {
      isStaffOrSecret = true;
      rateLimitUserId = adminCheck.context.profile.id;
    } else {
      const caller = await verifyPushCaller(req, supabaseAdmin);
      if (!caller) {
        res.status(401).json({
          ok: false,
          error: 'Autenticação obrigatória para acionar o robô de envio.',
        });
        return;
      }
      isStaffOrSecret = caller.isStaff;
      rateLimitUserId = caller.userId;
    }

    if (rateLimitUserId) {
      const allowed = await enforcePersistentRateLimits(res, [
        {
          actionName: 'bot_worker_trigger',
          identifier: rateLimitUserId,
          maxHits: isStaffOrSecret ? 40 : 15,
          windowSeconds: 60,
          lockSeconds: 60,
          progressive: false,
        },
      ]);
      if (!allowed) {
        return;
      }
    }
  }

  const body = readJsonBody<{ limit?: number }>(req);
  const requestedLimit =
    typeof body?.limit === 'number' && Number.isFinite(body.limit)
      ? body.limit
      : isStaffOrSecret
        ? 15
        : 5;
  const limit = isStaffOrSecret
    ? Math.max(1, Math.min(25, Math.floor(requestedLimit)))
    : Math.max(1, Math.min(5, Math.floor(requestedLimit)));

  const summary = await processGmailPushBotBatch(supabaseAdmin, limit);
  res.status(200).json({
    ok: true,
    ...summary,
  });
}
