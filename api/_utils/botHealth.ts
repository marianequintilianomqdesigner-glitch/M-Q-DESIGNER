import type { BotHealthChannel } from '../../src/types/database.ts';
import { renderBrandEmailShell } from './emailBrandTemplate.ts';
import { getSupabaseAdmin } from './supabaseAdmin.ts';
import { sendDirectOwnerPushAlert } from './webPush.ts';

export interface BotHealthOutcomeResult {
  readonly shouldNotifyOwner: boolean;
  readonly consecutiveFailures: number;
  readonly alertActive: boolean;
}

const CHANNEL_LABELS: Record<BotHealthChannel, string> = {
  gmail_smtp: 'Gmail SMTP (envio de e-mails)',
  push_pwa: 'Push PWA (notificações no aparelho)',
  bot_queue: 'Fila do Robô Automático',
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function sendDirectOwnerEmailAlert(params: {
  readonly channel: BotHealthChannel;
  readonly consecutiveFailures: number;
  readonly errorMessage: string | null;
}): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) return;

  const { data: owners } = await admin
    .from('profiles')
    .select('email, full_name')
    .eq('role', 'owner')
    .eq('is_active', true)
    .limit(3);

  const ownerEmails = (owners ?? [])
    .map((row) => (typeof row.email === 'string' ? row.email.trim() : ''))
    .filter((email) => email.includes('@'));

  if (ownerEmails.length === 0) return;

  // Dynamic import evita dependência circular com mailer.ts e aplica skipHealthReport: true
  const { sendTransactionalEmail } = await import('./mailer.ts');
  const channelLabel = CHANNEL_LABELS[params.channel];
  const safeDetail = escapeHtml(
    params.errorMessage?.trim() || 'Falha consecutiva detectada pelo monitoramento automático.',
  );

  for (const email of ownerEmails) {
    await sendTransactionalEmail({
      to: email,
      subject: `Alerta do Robô: atenção necessária em ${channelLabel}`,
      html: renderBrandEmailShell({
        headline: 'Alerta de Saúde do Robô',
        preheader: `Atenção necessária no canal ${channelLabel} (${params.consecutiveFailures} falhas consecutivas).`,
        categoryLabel: 'MONITORAMENTO OPERACIONAL',
        bodyHtml: `
          <p style="margin:0 0 12px 0;">
            O canal <strong style="color:#D4AF55;">${escapeHtml(channelLabel)}</strong> acumulou
            <strong style="color:#F7F7F5;">${params.consecutiveFailures} falhas consecutivas</strong>.
          </p>
          <div style="margin:14px 0;padding:12px 14px;background:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;font-size:13px;color:#F7F7F5;">
            Último diagnóstico: ${safeDetail}
          </div>
          <p style="margin:0;font-size:13px;color:#CFCFC8;">
            Abra o painel administrativo em <strong style="color:#F7F7F5;">Configurações &gt; Robô Gmail e Push PWA</strong>
            para revisar o diagnóstico e testar o envio.
          </p>
        `,
        securityNoteHtml:
          'Este alerta é enviado automaticamente apenas à Administração para garantir a entrega contínua de notificações.',
        footerNote:
          'Alerta operacional automático exclusivo da Administração — Mariane Quintiliano — Nail Designer.',
      }),
      skipHealthReport: true,
    });
  }
}

/**
 * Registra o resultado real de um envio em `bot_health_state` via RPC `record_bot_channel_outcome`
 * e, se o canal cruzar o limiar de 3 falhas consecutivas (`should_notify_owner_push === true`),
 * dispara alerta imediato pelo canal alternativo exclusivamente para a Proprietária.
 */
export async function reportBotChannelOutcome(params: {
  readonly channel: BotHealthChannel;
  readonly success: boolean;
  readonly errorMessage?: string | null;
  readonly skipOwnerFallback?: boolean;
}): Promise<BotHealthOutcomeResult | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  try {
    const { data, error } = await (
      admin.rpc as unknown as (
        fn: string,
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message?: string } | null }>
    )('record_bot_channel_outcome', {
      p_channel: params.channel,
      p_success: params.success,
      p_error_message: params.success
        ? null
        : (params.errorMessage ?? 'Falha operacional no envio.').slice(0, 500),
    });

    if (error || !data || typeof data !== 'object') {
      return null;
    }

    const row = data as Record<string, unknown>;
    const shouldNotifyOwner = Boolean(row.should_notify_owner_push);
    const consecutiveFailures = Number(row.consecutive_failures ?? 0);
    const alertActive = Boolean(row.alert_active);

    if (shouldNotifyOwner && !params.skipOwnerFallback) {
      const detail = (params.errorMessage ?? '').trim();
      if (params.channel === 'gmail_smtp' || params.channel === 'bot_queue') {
        void sendDirectOwnerPushAlert({
          title: 'Alerta do Robô: atenção no Gmail SMTP',
          body: detail
            ? `${CHANNEL_LABELS[params.channel]} falhou ${consecutiveFailures}x seguidas: ${detail.slice(0, 140)}`
            : `${CHANNEL_LABELS[params.channel]} falhou ${consecutiveFailures}x seguidas. Abra Configurações > Robô Gmail e Push PWA.`,
          url: '/',
          tag: `mq-bot-health-${params.channel}`,
        }).catch(() => undefined);
      } else if (params.channel === 'push_pwa') {
        void sendDirectOwnerEmailAlert({
          channel: params.channel,
          consecutiveFailures,
          errorMessage: detail || null,
        }).catch(() => undefined);
      }
    }

    return {
      shouldNotifyOwner,
      consecutiveFailures,
      alertActive,
    };
  } catch {
    return null;
  }
}
