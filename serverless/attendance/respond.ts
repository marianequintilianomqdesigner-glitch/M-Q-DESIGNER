import crypto from 'node:crypto';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  readQueryParam,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  DEFAULT_PRODUCTION_APP_URL,
  escapeHtml,
  resolveOfficialLogoUrl,
  resolveSafeEmailBaseUrl,
} from '../../server/lib/emailTemplates.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AttendanceAction = 'confirm' | 'request_reschedule';

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  if (!aHex || !bHex || aHex.length !== bHex.length) {
    return false;
  }
  try {
    const aBuf = Buffer.from(aHex, 'hex');
    const bBuf = Buffer.from(bHex, 'hex');
    if (aBuf.length === 0 || aBuf.length !== bBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(aBuf, bBuf);
  } catch {
    return false;
  }
}

function resolveAppBaseUrl(): string {
  const envUrl = process.env.APP_BASE_URL?.trim();
  return resolveSafeEmailBaseUrl(envUrl || DEFAULT_PRODUCTION_APP_URL);
}

function formatDateBrSimple(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso ?? '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function buildBrandedHtmlPage(params: {
  readonly title: string;
  readonly badge: string;
  readonly message: string;
  readonly detail?: string | null;
  readonly ctaHref: string;
  readonly ctaLabel: string;
  readonly tone: 'success' | 'warning' | 'error';
}): string {
  const baseUrl = resolveAppBaseUrl();
  const logoUrl = escapeHtml(resolveOfficialLogoUrl(baseUrl));
  const accentColor =
    params.tone === 'success'
      ? '#34D399'
      : params.tone === 'warning'
        ? '#F59E0B'
        : '#F87171';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.title)} — Mariane Quintiliano</title>
</head>
<body style="margin:0;padding:24px 16px;min-height:100vh;box-sizing:border-box;background:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center;">
  <main style="width:100%;max-width:440px;background:#2A2A2A;border:1px solid #D4AF55;border-radius:16px;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,0.45);">
    <div style="height:4px;background:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);"></div>
    <div style="padding:28px 24px;text-align:center;">
      <img src="${logoUrl}" alt="Mariane Quintiliano — Nail Designer" width="72" height="72" style="width:72px;height:72px;border-radius:50%;border:2px solid #D4AF55;object-fit:cover;margin:0 auto 14px auto;display:block;background:#1C1C1C;" />
      <p style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${accentColor};">${escapeHtml(params.badge)}</p>
      <h1 style="margin:0 0 12px 0;font-family:Georgia,'Times New Roman',serif;font-size:22px;line-height:1.25;color:#F7F7F5;">${escapeHtml(params.title)}</h1>
      <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#E5E5E2;">${escapeHtml(params.message)}</p>
      ${
        params.detail
          ? `<div style="margin:0 0 18px 0;padding:12px 14px;background:#1C1C1C;border:1px solid #3A3A38;border-radius:10px;font-size:13px;color:#D4AF55;">${escapeHtml(params.detail)}</div>`
          : ''
      }
      <a href="${escapeHtml(params.ctaHref)}" style="display:inline-block;background:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;text-decoration:none;padding:12px 24px;border-radius:10px;">${escapeHtml(params.ctaLabel)}</a>
      <p style="margin:18px 0 0 0;font-size:11px;color:#A3A3A0;">Mariane Quintiliano — Nail Designer</p>
    </div>
  </main>
</body>
</html>`;
}

function sendHtml(res: ApiResponse, statusCode: number, html: string): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const target = res.status(statusCode);
  if (typeof target.send === 'function') {
    target.send(html);
  } else if (typeof target.end === 'function') {
    target.end(html);
  }
}

async function resolveAuthenticatedUserId(
  req: ApiRequest,
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
): Promise<string | null> {
  const authHeader = req.headers?.authorization;
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw || !raw.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  const jwt = raw.slice(7).trim();
  if (!jwt) return null;
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(jwt);
    if (error || !data.user?.id) return null;
    return data.user.id;
  } catch {
    return null;
  }
}

export default async function attendanceRespondHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  const wantsHtml = method === 'GET';
  const baseUrl = resolveAppBaseUrl();
  const body =
    method === 'POST'
      ? readJsonBody<{
          id?: string;
          appointment_id?: string;
          action?: string;
          token?: string;
        }>(req)
      : {};

  const appointmentId = (
    (method === 'GET'
      ? readQueryParam(req, 'id')
      : body.id ?? body.appointment_id ?? '') || ''
  ).trim();

  const rawAction = (
    (method === 'GET' ? readQueryParam(req, 'action') : body.action ?? '') || ''
  )
    .trim()
    .toLowerCase();

  const rawToken = (
    (method === 'GET' ? readQueryParam(req, 'token') : body.token ?? '') || ''
  ).trim();

  const action: AttendanceAction | null =
    rawAction === 'confirm' || rawAction === 'request_reschedule'
      ? rawAction
      : null;

  if (!UUID_PATTERN.test(appointmentId) || !action) {
    if (wantsHtml) {
      sendHtml(
        res,
        400,
        buildBrandedHtmlPage({
          title: 'Link de confirmação inválido',
          badge: 'Atenção',
          message:
            'Não foi possível identificar o agendamento neste link. Acesse diretamente sua área de agendamentos no aplicativo.',
          ctaHref: `${baseUrl}/meus-agendamentos`,
          ctaLabel: 'Abrir Meus Agendamentos',
          tone: 'error',
        }),
      );
      return;
    }
    res.status(400).json({ ok: false, error: 'Parâmetros de confirmação inválidos.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    if (wantsHtml) {
      sendHtml(
        res,
        503,
        buildBrandedHtmlPage({
          title: 'Serviço temporariamente indisponível',
          badge: 'Conexão',
          message:
            'Tente novamente em instantes ou confirme diretamente pelo aplicativo.',
          ctaHref: `${baseUrl}/meus-agendamentos`,
          ctaLabel: 'Abrir aplicativo',
          tone: 'error',
        }),
      );
      return;
    }
    res.status(503).json({ ok: false, error: 'Banco de dados indisponível.' });
    return;
  }

  const { data: apt, error: aptError } = await supabaseAdmin
    .from('appointments')
    .select(
      'id, client_id, service_name, scheduled_date, appointment_date, start_time, status, attendance_status, attendance_token_hash',
    )
    .eq('id', appointmentId)
    .maybeSingle();

  if (aptError || !apt) {
    if (wantsHtml) {
      sendHtml(
        res,
        404,
        buildBrandedHtmlPage({
          title: 'Agendamento não encontrado',
          badge: 'Não localizado',
          message:
            'Este horário não foi encontrado ou já foi substituído. Confira sua agenda atualizada no aplicativo.',
          ctaHref: `${baseUrl}/meus-agendamentos`,
          ctaLabel: 'Ver minha agenda',
          tone: 'error',
        }),
      );
      return;
    }
    res.status(404).json({ ok: false, error: 'Agendamento não encontrado.' });
    return;
  }

  // Autorização: token assinado (hash SHA-256 em timingSafeEqual) OU JWT autenticado da dona do agendamento
  let authorized = false;

  if (rawToken && apt.attendance_token_hash) {
    const incomingHash = sha256Hex(rawToken);
    if (timingSafeHexEquals(incomingHash, String(apt.attendance_token_hash))) {
      authorized = true;
    }
  }

  if (!authorized && method === 'POST') {
    const authUserId = await resolveAuthenticatedUserId(req, supabaseAdmin);
    if (authUserId && apt.client_id && authUserId === apt.client_id) {
      authorized = true;
    }
  }

  if (!authorized) {
    if (wantsHtml) {
      sendHtml(
        res,
        403,
        buildBrandedHtmlPage({
          title: 'Link expirado ou não autorizado',
          badge: 'Segurança',
          message:
            'Por segurança, confirme sua presença ou solicite reagendamento diretamente na tela Meus Agendamentos.',
          ctaHref: `${baseUrl}/meus-agendamentos?confirmar=${encodeURIComponent(appointmentId)}`,
          ctaLabel: 'Confirmar no aplicativo',
          tone: 'error',
        }),
      );
      return;
    }
    res.status(403).json({
      ok: false,
      error: 'Token de confirmação inválido ou sem permissão.',
    });
    return;
  }

  if (apt.status !== 'pending' && apt.status !== 'confirmed') {
    const msg =
      'Este agendamento não está mais ativo para confirmação de presença.';
    if (wantsHtml) {
      sendHtml(
        res,
        409,
        buildBrandedHtmlPage({
          title: 'Agendamento já atualizado',
          badge: 'Aviso',
          message: msg,
          ctaHref: `${baseUrl}/meus-agendamentos`,
          ctaLabel: 'Abrir minha agenda',
          tone: 'warning',
        }),
      );
      return;
    }
    res.status(409).json({ ok: false, error: msg });
    return;
  }

  const nextAttendanceStatus =
    action === 'confirm' ? 'confirmed_by_client' : 'reschedule_requested';
  const confirmedAt = action === 'confirm' ? new Date().toISOString() : null;

  const { error: updateError } = await supabaseAdmin
    .from('appointments')
    .update({
      attendance_status: nextAttendanceStatus,
      attendance_confirmed_at: confirmedAt,
    })
    .eq('id', appointmentId);

  if (updateError) {
    if (wantsHtml) {
      sendHtml(
        res,
        500,
        buildBrandedHtmlPage({
          title: 'Não foi possível salvar agora',
          badge: 'Erro temporário',
          message:
            'Tente novamente em alguns segundos ou confirme pelo aplicativo.',
          ctaHref: `${baseUrl}/meus-agendamentos?confirmar=${encodeURIComponent(appointmentId)}`,
          ctaLabel: 'Abrir Meus Agendamentos',
          tone: 'error',
        }),
      );
      return;
    }
    res.status(500).json({
      ok: false,
      error: 'Falha ao atualizar status de presença.',
    });
    return;
  }

  const dateStr = formatDateBrSimple(apt.scheduled_date || apt.appointment_date);
  const timeStr = String(apt.start_time ?? '').slice(0, 5);
  const serviceName = String(apt.service_name ?? 'Atendimento');

  await supabaseAdmin
    .from('notification_events')
    .insert({
      recipient_role: 'admin',
      recipient_user_id: null,
      event_type:
        action === 'confirm'
          ? 'attendance_confirmed_by_client'
          : 'attendance_reschedule_requested',
      category: 'appointments',
      severity: action === 'confirm' ? 'info' : 'warning',
      title:
        action === 'confirm'
          ? 'Presença confirmada pela cliente'
          : 'Cliente solicitou reagendamento (24h)',
      message:
        action === 'confirm'
          ? `Presença confirmada para ${serviceName} em ${dateStr} às ${timeStr}.`
          : `A cliente indicou necessidade de reagendar ${serviceName} (${dateStr} às ${timeStr}).`,
      summary_short: `${serviceName} · ${dateStr} ${timeStr}`,
      related_entity_type: 'appointment',
      related_entity_id: appointmentId,
      action_url: '/admin-agenda',
    })
    .then(undefined, () => undefined);

  if (wantsHtml) {
    if (action === 'confirm') {
      sendHtml(
        res,
        200,
        buildBrandedHtmlPage({
          title: 'Presença confirmada!',
          badge: 'Confirmado',
          message:
            'Obrigada por confirmar! Seu horário está reservado e a equipe do estúdio já foi avisada.',
          detail: `${serviceName} · ${dateStr} às ${timeStr}`,
          ctaHref: `${baseUrl}/meus-agendamentos`,
          ctaLabel: 'Ver Meus Agendamentos',
          tone: 'success',
        }),
      );
      return;
    }

    sendHtml(
      res,
      200,
      buildBrandedHtmlPage({
        title: 'Solicitação de reagendamento registrada',
        badge: 'Reagendamento',
        message:
          'Avisamos o estúdio que você precisa ajustar este horário. Toque no botão abaixo para escolher uma nova data disponível.',
        detail: `${serviceName} · ${dateStr} às ${timeStr}`,
        ctaHref: `${baseUrl}/meus-agendamentos?confirmar=${encodeURIComponent(appointmentId)}`,
        ctaLabel: 'Escolher novo horário',
        tone: 'warning',
      }),
    );
    return;
  }

  res.status(200).json({
    ok: true,
    appointment_id: appointmentId,
    attendance_status: nextAttendanceStatus,
    attendance_confirmed_at: confirmedAt,
    redirect_to_reschedule: action === 'request_reschedule',
  });
}
