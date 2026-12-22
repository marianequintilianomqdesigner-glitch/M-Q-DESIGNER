import nodemailer, { type Transporter } from 'nodemailer';
import { reportBotChannelOutcome } from './botHealth.ts';
import { ensureOfficialLogoInEmailHtml } from './emailBrandTemplate.ts';

export interface TransactionalEmailInput {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text?: string;
  readonly senderName?: string | null;
  /** Quando true, não registra resultado em `bot_health_state` (usado nos alertas internos de saúde). */
  readonly skipHealthReport?: boolean;
}

export interface TransactionalEmailResult {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly messageId?: string;
  readonly error?: string;
}

export interface MailerHealthDiagnostics {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly senderMasked: string | null;
  readonly host: string;
  readonly port: number;
  readonly error: string | null;
}

let cachedTransporter: Transporter | null = null;
let cachedCredentialKey: string | null = null;

export const DEFAULT_MAILER_SENDER_NAME =
  'Mariane Quintiliano - Nail Designer';

export function sanitizeGmailAppPassword(raw: string | undefined | null): string {
  return (raw ?? '').replace(/\s+/g, '');
}

export function getGmailCredentials(): { user: string; pass: string } | null {
  const user = (process.env.GMAIL_SMTP_USER ?? '').trim();
  const pass = sanitizeGmailAppPassword(process.env.GMAIL_SMTP_APP_PASSWORD);
  if (!user || !pass) return null;
  return { user, pass };
}

export function isMailerConfigured(): boolean {
  return getGmailCredentials() !== null;
}

export function maskMailerSender(email: string | null | undefined): string | null {
  if (!email) return null;
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 1) return '***';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  return `${local.slice(0, Math.min(3, local.length))}***@${domain}`;
}

export function formatSmtpErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const responseCode =
    typeof err === 'object' && err !== null && 'responseCode' in err
      ? Number((err as { responseCode?: unknown }).responseCode ?? 0)
      : 0;

  if (
    code === 'EAUTH' ||
    responseCode === 535 ||
    /535|invalid login|username and password not accepted|application-specific password/i.test(
      raw,
    )
  ) {
    return 'Falha de autenticação no Gmail SMTP (EAUTH/535). Verifique GMAIL_SMTP_USER e gere uma Senha de App válida de 16 caracteres na Conta Google.';
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNECTION') {
    return `Não foi possível conectar ao servidor smtp.gmail.com:465 (${code}). Tente novamente em instantes.`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'Servidor smtp.gmail.com não encontrado (erro de DNS/rede).';
  }
  if (raw.trim()) {
    return `Erro no Gmail SMTP: ${raw.trim().slice(0, 220)}`;
  }
  return 'Não foi possível enviar o e-mail pelo Gmail SMTP no momento.';
}

function getTransporter(): Transporter | null {
  const creds = getGmailCredentials();
  if (!creds) return null;

  const key = `${creds.user}:${creds.pass.length}:${creds.pass.slice(0, 2)}${creds.pass.slice(-2)}`;
  if (!cachedTransporter || cachedCredentialKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      auth: {
        user: creds.user,
        pass: creds.pass,
      },
    });
    cachedCredentialKey = key;
  }
  return cachedTransporter;
}

function sanitizeHeaderSenderName(name: string | null | undefined): string {
  const cleaned = (name ?? '')
    .replace(/[\r\n"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || DEFAULT_MAILER_SENDER_NAME;
}

export async function sendTransactionalEmail(
  input: TransactionalEmailInput,
): Promise<TransactionalEmailResult> {
  const creds = getGmailCredentials();
  const transporter = getTransporter();
  if (!creds || !transporter) {
    const error =
      'Serviço de envio de e-mail (GMAIL_SMTP_USER / GMAIL_SMTP_APP_PASSWORD) não configurado no servidor.';
    if (!input.skipHealthReport) {
      void reportBotChannelOutcome({
        channel: 'gmail_smtp',
        success: false,
        errorMessage: error,
      });
    }
    return {
      ok: false,
      configured: false,
      error,
    };
  }

  const fromName = sanitizeHeaderSenderName(input.senderName);

  const brandedHtml = ensureOfficialLogoInEmailHtml(input.html, {
    headline: input.subject,
  });

  const plainText =
    input.text ??
    brandedHtml
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${creds.user}>`,
      to: input.to,
      subject: input.subject,
      html: brandedHtml,
      text: plainText,
    });
    if (!input.skipHealthReport) {
      void reportBotChannelOutcome({
        channel: 'gmail_smtp',
        success: true,
      });
    }
    return {
      ok: true,
      configured: true,
      messageId: typeof info?.messageId === 'string' ? info.messageId : undefined,
    };
  } catch (err) {
    const diagnostic = formatSmtpErrorMessage(err);
    console.error('[mailer] SMTP send failure:', diagnostic, err);
    if (!input.skipHealthReport) {
      void reportBotChannelOutcome({
        channel: 'gmail_smtp',
        success: false,
        errorMessage: diagnostic,
      });
    }
    return {
      ok: false,
      configured: true,
      error: diagnostic,
    };
  }
}

export async function verifyMailerConnectionDetailed(): Promise<MailerHealthDiagnostics> {
  const creds = getGmailCredentials();
  if (!creds) {
    return {
      ok: false,
      configured: false,
      senderMasked: null,
      host: 'smtp.gmail.com',
      port: 465,
      error:
        'Variáveis GMAIL_SMTP_USER ou GMAIL_SMTP_APP_PASSWORD não configuradas na Vercel.',
    };
  }

  const transporter = getTransporter();
  if (!transporter) {
    return {
      ok: false,
      configured: false,
      senderMasked: maskMailerSender(creds.user),
      host: 'smtp.gmail.com',
      port: 465,
      error: 'Falha ao inicializar o transporte Nodemailer SMTP.',
    };
  }

  try {
    await transporter.verify();
    return {
      ok: true,
      configured: true,
      senderMasked: maskMailerSender(creds.user),
      host: 'smtp.gmail.com',
      port: 465,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      senderMasked: maskMailerSender(creds.user),
      host: 'smtp.gmail.com',
      port: 465,
      error: formatSmtpErrorMessage(err),
    };
  }
}

export async function verifyMailerConnection(): Promise<boolean> {
  const details = await verifyMailerConnectionDetailed();
  return details.ok;
}
