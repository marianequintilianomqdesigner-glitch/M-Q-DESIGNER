import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import {
  applyApiSecurityHeaders,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';

function clean(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

function present(...values: (string | undefined)[]): boolean {
  return values.every((value) => clean(value) !== '');
}

function appBaseUrlConfigured(): boolean {
  const explicit = clean(process.env.APP_BASE_URL);
  if (explicit) {
    return /^https?:\/\//i.test(explicit);
  }
  return present(process.env.VERCEL_URL);
}

/**
 * Serverless Function: GET /api/whatsapp/health
 *
 * Diagnóstico protegido (Bearer token de owner/admin). Devolve apenas booleanos
 * e os NOMES das chaves ausentes. Nunca devolve valores de segredo.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  res.setHeader('Cache-Control', 'no-store');

  if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  const auth = await requireAdminRole(req, ['owner', 'admin']);
  if (!auth.ok) {
    res.status(auth.status).json({ ok: false, error: auth.error });
    return;
  }

  const checks = {
    supabase_service_role_key: present(process.env.SUPABASE_SERVICE_ROLE_KEY),
    supabase_url: present(
      process.env.SUPABASE_URL,
      process.env.VITE_SUPABASE_URL,
    ),
    whatsapp_otp_encryption_secret:
      clean(process.env.WHATSAPP_OTP_ENCRYPTION_SECRET).length >= 32,
    app_base_url: appBaseUrlConfigured(),
    meta_verify_token: present(process.env.META_WHATSAPP_VERIFY_TOKEN),
    meta_access_token: present(
      process.env.META_WHATSAPP_ACCESS_TOKEN,
      process.env.WHATSAPP_CLOUD_API_TOKEN,
    ),
    meta_phone_number_id: present(
      process.env.META_WHATSAPP_PHONE_NUMBER_ID,
      process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID,
    ),
    meta_app_secret: present(process.env.META_WHATSAPP_APP_SECRET),
    whatsapp_bridge_secret: present(process.env.WHATSAPP_BRIDGE_SECRET),
    smtp: present(
      process.env.GMAIL_SMTP_USER,
      process.env.GMAIL_SMTP_APP_PASSWORD,
    ),
  } as const;

  const missing: string[] = [];
  if (!checks.supabase_service_role_key) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (!checks.supabase_url) missing.push('VITE_SUPABASE_URL (ou SUPABASE_URL)');
  if (!checks.whatsapp_otp_encryption_secret) {
    missing.push('WHATSAPP_OTP_ENCRYPTION_SECRET');
  }
  if (!checks.app_base_url) missing.push('APP_BASE_URL (ou VERCEL_URL)');
  if (!checks.meta_verify_token) missing.push('META_WHATSAPP_VERIFY_TOKEN');
  if (!checks.meta_access_token) missing.push('META_WHATSAPP_ACCESS_TOKEN');
  if (!checks.meta_phone_number_id) missing.push('META_WHATSAPP_PHONE_NUMBER_ID');
  if (!checks.whatsapp_bridge_secret) missing.push('WHATSAPP_BRIDGE_SECRET');
  if (!checks.smtp) {
    missing.push('GMAIL_SMTP_USER / GMAIL_SMTP_APP_PASSWORD');
  }

  const metaReady =
    checks.meta_verify_token &&
    checks.meta_access_token &&
    checks.meta_phone_number_id;
  const bridgeReady = checks.whatsapp_bridge_secret;

  let botEnabled = false;
  let botMode = 'meta_cloud_free_window';
  let databaseReachable = false;

  const supabaseAdmin = getSupabaseAdmin();
  if (supabaseAdmin && checks.supabase_service_role_key) {
    const { data, error } = await supabaseAdmin
      .from('business_settings')
      .select('whatsapp_bot_enabled, whatsapp_bot_mode')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    databaseReachable = !error;
    if (!error && data) {
      botEnabled = data.whatsapp_bot_enabled !== false;
      botMode = String(data.whatsapp_bot_mode ?? botMode);
    }
  }

  const modeReady =
    botMode === 'universal_bridge' ? bridgeReady : metaReady;

  res.status(200).json({
    ok: true,
    service: 'whatsapp-bridge-health',
    timestamp: new Date().toISOString(),
    checks,
    missing,
    bot: {
      enabled: botEnabled,
      mode: botMode,
      ready: databaseReachable && botEnabled && modeReady,
    },
    webhooks: {
      meta: '/api/whatsapp/webhook',
      bridge: '/api/whatsapp/bridge-reply',
    },
  });
}
