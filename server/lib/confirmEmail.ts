import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Envio do e-mail de confirmação de cadastro.
 *
 * Quem entrega a mensagem aqui é o serviço de Auth do Supabase (SMTP
 * configurado no painel do projeto), e não o nodemailer do servidor: assim a
 * conta só passa a entrar depois que o titular clica/valida o código recebido,
 * sem depender das variáveis GMAIL_* da Vercel.
 */
let cachedAnonClient: SupabaseClient | null = null;

function readPublicAuthConfig(): { url: string; anonKey: string } | null {
  const url = (
    process.env.SUPABASE_URL ??
    process.env.VITE_SUPABASE_URL ??
    ''
  ).trim();
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ??
    process.env.VITE_SUPABASE_ANON_KEY ??
    process.env.SUPABASE_PUBLISHABLE_KEY ??
    ''
  ).trim();

  if (!url || !anonKey) {
    return null;
  }
  return { url, anonKey };
}

function getAnonAuthClient(): SupabaseClient | null {
  const config = readPublicAuthConfig();
  if (!config) return null;

  if (!cachedAnonClient) {
    cachedAnonClient = createClient(config.url, config.anonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
  }
  return cachedAnonClient;
}

export interface ConfirmationEmailResult {
  readonly ok: boolean;
  readonly error?: string;
}

/**
 * Dispara de novo o e-mail de confirmação (template oficial "Confirme seu
 * cadastro") para uma conta criada sem `email_confirm`.
 */
export async function sendSignupConfirmationEmail(
  email: string,
  redirectTo?: string,
): Promise<ConfirmationEmailResult> {
  const client = getAnonAuthClient();
  if (!client) {
    return {
      ok: false,
      error: 'Serviço de e-mail indisponível: Supabase Auth não configurado.',
    };
  }

  const { error } = await client.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
    ...(redirectTo ? { options: { emailRedirectTo: redirectTo } } : {}),
  });

  if (error) {
    return {
      ok: false,
      error: 'Não foi possível enviar o e-mail de confirmação agora.',
    };
  }
  return { ok: true };
}
