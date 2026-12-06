import nodemailer, { type Transporter } from 'nodemailer';

export interface TransactionalEmailInput {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text?: string;
}

export interface MailSendResult {
  readonly ok: boolean;
  readonly messageId?: string;
  readonly error?: string;
}

let cachedTransporter: Transporter | null = null;

function readSmtpCredentials(): { user: string; pass: string } | null {
  const user = process.env.GMAIL_SMTP_USER?.trim() ?? '';
  const pass = process.env.GMAIL_SMTP_APP_PASSWORD?.trim() ?? '';
  if (!user || !pass) {
    return null;
  }
  return { user, pass };
}

export function isMailerConfigured(): boolean {
  return readSmtpCredentials() !== null;
}

export function getMailTransporter(): Transporter | null {
  const creds = readSmtpCredentials();
  if (!creds) {
    return null;
  }

  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: creds.user,
        pass: creds.pass,
      },
    });
  }

  return cachedTransporter;
}

export async function verifyMailerConnection(): Promise<boolean> {
  const transporter = getMailTransporter();
  if (!transporter) {
    return false;
  }

  try {
    await transporter.verify();
    return true;
  } catch {
    return false;
  }
}

export async function sendTransactionalEmail(
  input: TransactionalEmailInput,
): Promise<MailSendResult> {
  const creds = readSmtpCredentials();
  const transporter = getMailTransporter();

  if (!creds || !transporter) {
    return {
      ok: false,
      error: 'Serviço de e-mail SMTP não configurado no servidor.',
    };
  }

  try {
    const info = await transporter.sendMail({
      from: `"Mariane Quintiliano | Nail Designer" <${creds.user}>`,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });
    return { ok: true, messageId: info.messageId };
  } catch {
    return {
      ok: false,
      error: 'Falha ao despachar o e-mail transacional via Gmail SMTP.',
    };
  }
}
