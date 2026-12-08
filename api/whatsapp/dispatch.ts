import { extractBearerToken } from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import { DEFAULT_BUSINESS_SETTINGS } from '../../src/utils/scheduling.ts';
import {
  buildWhatsappUrl,
  normalizeWhatsappPhone,
} from '../../src/utils/whatsapp.ts';

interface DispatchBody {
  flow?: string;
  targetPhone?: string;
  useStudioPhone?: boolean;
  message?: string;
}

const ALLOWED_FLOWS = new Set([
  'new_booking',
  'cancel_in_time',
  'reschedule',
  'missed_deadline_queue',
  'suspended_renewal_request',
  'admin_renewal_rescheduled',
  'admin_renewal_require_new',
  'admin_booking_pre_registered',
  'admin_booking_registered',
]);

/**
 * Serverless Function: GET / POST /api/whatsapp/dispatch
 *
 * - GET: retorna configuração pública dinâmica de WhatsApp do estúdio
 *   (phoneWhatsapp, whatsappMode, lateToleranceMinutes) diretamente de business_settings.
 * - POST: valida autenticação (cliente ou admin), monta e sanitiza o link oficial
 *   `https://wa.me/{numero}?text={encodeURIComponent(mensagem)}` no modo gratuito
 *   (`wa_me_business`), com adaptador desacoplado pronto para futura Cloud API.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res);

  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();

  const loadSettings = async () => {
    if (!supabaseAdmin) {
      return {
        phoneWhatsapp: '',
        whatsappMode: DEFAULT_BUSINESS_SETTINGS.whatsappMode,
        lateToleranceMinutes: DEFAULT_BUSINESS_SETTINGS.lateToleranceMinutes,
      };
    }

    const { data } = await supabaseAdmin
      .from('business_settings')
      .select('phone_whatsapp, whatsapp_mode, late_tolerance_minutes')
      .limit(1)
      .maybeSingle();

    return {
      phoneWhatsapp: normalizeWhatsappPhone(data?.phone_whatsapp ?? ''),
      whatsappMode:
        data?.whatsapp_mode === 'cloud_api' ? 'cloud_api' : 'wa_me_business',
      lateToleranceMinutes:
        typeof data?.late_tolerance_minutes === 'number' &&
        Number.isFinite(data.late_tolerance_minutes)
          ? Math.max(0, Math.round(data.late_tolerance_minutes))
          : DEFAULT_BUSINESS_SETTINGS.lateToleranceMinutes,
    } as const;
  };

  if (method === 'GET') {
    const config = await loadSettings();
    res.status(200).json({
      ok: true,
      phoneWhatsapp: config.phoneWhatsapp,
      whatsappMode: config.whatsappMode,
      lateToleranceMinutes: config.lateToleranceMinutes,
      connected: Boolean(config.phoneWhatsapp),
    });
    return;
  }

  // POST exige sessão válida (admin ou cliente autenticado) para evitar abuso de relay
  const adminCheck = await requireAdminRole(req, ['owner', 'admin']);
  let authenticated = adminCheck.ok;

  if (!authenticated && supabaseAdmin) {
    const bearer = extractBearerToken(req.headers?.authorization);
    if (bearer) {
      const { data: userData } = await supabaseAdmin.auth.getUser(bearer);
      if (userData?.user?.id) {
        authenticated = true;
      }
    }
  }

  if (!authenticated) {
    res.status(401).json({
      error: 'Autenticação necessária para preparar ou enviar mensagens WhatsApp.',
    });
    return;
  }

  const body = readJsonBody<DispatchBody>(req);
  if (!body) {
    res.status(400).json({ error: 'Payload JSON inválido.' });
    return;
  }

  const flow = typeof body.flow === 'string' ? body.flow.trim() : '';
  if (!ALLOWED_FLOWS.has(flow)) {
    res.status(400).json({ error: 'Fluxo de mensagem WhatsApp inválido.' });
    return;
  }

  const message =
    typeof body.message === 'string' ? body.message.trim().slice(0, 3500) : '';
  if (!message) {
    res.status(400).json({ error: 'A mensagem do WhatsApp não pode estar vazia.' });
    return;
  }

  const config = await loadSettings();
  const isAdminFlow = flow.startsWith('admin_');
  const rawDestination =
    isAdminFlow && !body.useStudioPhone
      ? body.targetPhone ?? ''
      : body.useStudioPhone !== false
        ? config.phoneWhatsapp
        : body.targetPhone ?? config.phoneWhatsapp;

  const destinationDigits = normalizeWhatsappPhone(rawDestination);
  if (!destinationDigits) {
    res.status(400).json({
      error:
        'Número de WhatsApp de destino não configurado ou inválido. Atualize nas Configurações > WhatsApp Business.',
    });
    return;
  }

  const waUrl = buildWhatsappUrl(destinationDigits, message);

  // Adaptador pronto para futura WhatsApp Cloud API (permanece gratuito via wa.me por padrão)
  if (
    config.whatsappMode === 'cloud_api' &&
    process.env.WHATSAPP_CLOUD_API_TOKEN &&
    process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID
  ) {
    res.status(200).json({
      ok: true,
      mode: 'cloud_api',
      dispatchedViaApi: false,
      phoneDigits: destinationDigits,
      url: waUrl,
      lateToleranceMinutes: config.lateToleranceMinutes,
    });
    return;
  }

  res.status(200).json({
    ok: true,
    mode: 'wa_me_business',
    dispatchedViaApi: false,
    phoneDigits: destinationDigits,
    url: waUrl,
    lateToleranceMinutes: config.lateToleranceMinutes,
  });
}
