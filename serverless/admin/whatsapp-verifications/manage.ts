import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  readQueryParam,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';
import { invalidateBusinessSettingsCache } from '../../../server/lib/settingsCache.ts';
import { getSupabaseAdmin } from '../../../server/lib/supabaseAdmin.ts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type DispatchMode = 'free_assisted' | 'selfhosted_webhook' | 'meta_cloud_api';

interface ManageBody {
  readonly action?: unknown;
  readonly verificationId?: unknown;
  readonly note?: unknown;
  readonly requireWhatsappFirstLogin?: unknown;
  readonly dispatchMode?: unknown;
  readonly expiryMinutes?: unknown;
}

/**
 * Serverless Function: GET/POST /api/admin/whatsapp-verifications/manage
 *
 * Ponte administrativa autenticada via `requireAdminRole` (compatível tanto com
 * sessão HttpOnly 2FA do portal administrativo quanto com Bearer JWT Supabase):
 * - GET ?resource=pending&search=... -> lista verificações pendentes de clientes
 * - GET ?resource=settings -> lê configurações de verificação de primeiro login
 * - POST { action: 'approve', verificationId, note } -> aprovação manual imediata
 * - POST { action: 'update-settings', requireWhatsappFirstLogin, dispatchMode, expiryMinutes } -> salva configurações
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (method === 'POST' && !isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada.' });
    return;
  }

  const authCheck = await requireAdminRole(req, ['owner', 'admin']);
  if (!authCheck.ok) {
    res.status(authCheck.status).json({ ok: false, error: authCheck.error });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de banco de dados indisponível no servidor.',
    });
    return;
  }

  if (method === 'GET') {
    const resource = readQueryParam(req, 'resource').trim().toLowerCase();

    if (resource === 'settings') {
      const { data: row, error } = await supabaseAdmin
        .from('business_settings')
        .select(
          'require_whatsapp_first_login, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes, phone_whatsapp, updated_at',
        )
        .limit(1)
        .maybeSingle();

      if (error) {
        res.status(500).json({
          ok: false,
          error: 'Não foi possível carregar as configurações de verificação.',
        });
        return;
      }

      const raw = (row ?? {}) as Record<string, unknown>;
      res.status(200).json({
        ok: true,
        settings: {
          require_whatsapp_first_login: raw.require_whatsapp_first_login !== false,
          whatsapp_otp_dispatch_mode:
            raw.whatsapp_otp_dispatch_mode === 'selfhosted_webhook' ||
            raw.whatsapp_otp_dispatch_mode === 'meta_cloud_api'
              ? raw.whatsapp_otp_dispatch_mode
              : 'free_assisted',
          whatsapp_otp_expiry_minutes: Number(raw.whatsapp_otp_expiry_minutes) || 15,
          studio_whatsapp: String(raw.phone_whatsapp ?? ''),
          updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
        },
      });
      return;
    }

    const search = readQueryParam(req, 'search').trim().toLowerCase();
    const nowIso = new Date().toISOString();

    // Expira automaticamente códigos vencidos antes de listar
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        status: 'expired',
        encrypted_code: null,
        updated_at: nowIso,
      })
      .in('status', ['pending', 'sent_to_whatsapp'])
      .lt('expires_at', nowIso);

    const { data: verRows, error: verErr } = await supabaseAdmin
      .from('client_whatsapp_verifications')
      .select(
        'id, user_id, status, attempts, max_attempts, expires_at, created_at, sent_at, phone',
      )
      .in('status', ['pending', 'sent_to_whatsapp'])
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false })
      .limit(150);

    if (verErr) {
      res.status(500).json({
        ok: false,
        error: 'Não foi possível carregar as verificações pendentes.',
      });
      return;
    }

    const rows = verRows ?? [];
    const userIds = Array.from(
      new Set(rows.map((r) => String(r.user_id)).filter(Boolean)),
    );

    const profilesMap = new Map<
      string,
      {
        full_name: string;
        email: string;
        phone: string;
        created_at: string;
        whatsapp_verified: boolean;
      }
    >();

    if (userIds.length > 0) {
      const { data: profRows } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, email, phone, created_at, whatsapp_verified')
        .in('id', userIds);

      for (const p of profRows ?? []) {
        const rec = p as Record<string, unknown>;
        profilesMap.set(String(rec.id), {
          full_name: String(rec.full_name ?? 'Cliente'),
          email: String(rec.email ?? ''),
          phone: String(rec.phone ?? ''),
          created_at: String(rec.created_at ?? nowIso),
          whatsapp_verified: rec.whatsapp_verified === true,
        });
      }
    }

    const items = rows
      .filter((r) => {
        const prof = profilesMap.get(String(r.user_id));
        if (prof?.whatsapp_verified) return false;
        if (!search) return true;
        const haystack = [
          prof?.full_name ?? '',
          prof?.email ?? '',
          prof?.phone ?? '',
          String(r.phone ?? ''),
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(search);
      })
      .map((r) => {
        const prof = profilesMap.get(String(r.user_id));
        return {
          id: String(r.id),
          user_id: String(r.user_id),
          status: String(r.status),
          attempts: Number(r.attempts ?? 0),
          max_attempts: Number(r.max_attempts ?? 5),
          expires_at: String(r.expires_at),
          created_at: String(r.created_at),
          sent_at: typeof r.sent_at === 'string' ? r.sent_at : null,
          phone: String(r.phone ?? prof?.phone ?? ''),
          client_full_name: prof?.full_name ?? 'Cliente',
          client_email: prof?.email ?? '',
          client_phone: prof?.phone ?? String(r.phone ?? ''),
          client_created_at: prof?.created_at ?? String(r.created_at),
        };
      });

    res.status(200).json({
      ok: true,
      items,
      pending_count: items.length,
    });
    return;
  }

  // POST actions
  const body = readJsonBody<ManageBody>(req);
  const action = typeof body?.action === 'string' ? body.action.trim() : '';

  if (action === 'approve') {
    const verificationId =
      typeof body?.verificationId === 'string' ? body.verificationId.trim() : '';
    if (!UUID_PATTERN.test(verificationId)) {
      res.status(400).json({ ok: false, error: 'Identificador inválido.' });
      return;
    }

    const note =
      typeof body?.note === 'string' && body.note.trim()
        ? body.note.trim().slice(0, 240)
        : 'Aprovação manual realizada pela equipe administrativa.';

    const { data: row, error: fetchErr } = await supabaseAdmin
      .from('client_whatsapp_verifications')
      .select('id, user_id, phone, status')
      .eq('id', verificationId)
      .maybeSingle();

    if (fetchErr || !row) {
      res.status(404).json({
        ok: false,
        error: 'Solicitação de verificação não encontrada.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const { data: clientProfile } = await supabaseAdmin
      .from('profiles')
      .select('first_login_completed_at')
      .eq('id', row.user_id)
      .maybeSingle();

    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        status: 'verified',
        verified_at: nowIso,
        verified_by_admin_id: authCheck.context.profile.id,
        encrypted_code: null,
        updated_at: nowIso,
      })
      .eq('id', verificationId);

    const existingFirstLogin = (
      clientProfile as Record<string, unknown> | null
    )?.first_login_completed_at;
    const firstLoginAt =
      typeof existingFirstLogin === 'string' && existingFirstLogin.length > 0
        ? existingFirstLogin
        : nowIso;

    await supabaseAdmin
      .from('profiles')
      .update({
        whatsapp_verified: true,
        whatsapp_verified_at: nowIso,
        first_login_completed_at: firstLoginAt,
        whatsapp_verified_phone: String(row.phone ?? ''),
        updated_at: nowIso,
      })
      .eq('id', row.user_id);

    const { data: notifRow } = await supabaseAdmin
      .from('notification_events')
      .insert({
        recipient_role: 'client',
        recipient_user_id: String(row.user_id),
        event_type: 'whatsapp_verification_completed',
        category: 'verifications',
        title: 'WhatsApp Business confirmado!',
        message:
          'Seu WhatsApp foi confirmado manualmente pelo estúdio. Seu acesso ao portal já está liberado!',
        related_entity_type: 'whatsapp_verification',
        related_entity_id: verificationId,
        action_url: '/agendar',
        metadata: {
          verification_id: verificationId,
          phone: String(row.phone ?? ''),
          approved_manually: true,
          note,
          verified_at: nowIso,
        },
      })
      .select('id')
      .maybeSingle();

    await supabaseAdmin.from('audit_logs').insert({
      user_id: authCheck.context.profile.id,
      action: 'whatsapp_verification_approved_manual',
      resource: 'client_whatsapp_verifications',
      details: {
        actor_role: authCheck.context.profile.role,
        verification_id: verificationId,
        client_id: String(row.user_id),
        phone: String(row.phone ?? ''),
        note,
      },
    });

    res.status(200).json({
      ok: true,
      approved: true,
      user_id: String(row.user_id),
      verification_id: verificationId,
      notification_id: notifRow?.id ? String(notifRow.id) : null,
      verified_at: nowIso,
    });
    return;
  }

  if (action === 'update-settings') {
    const requireWhatsappFirstLogin =
      typeof body?.requireWhatsappFirstLogin === 'boolean'
        ? body.requireWhatsappFirstLogin
        : true;
    const rawMode =
      typeof body?.dispatchMode === 'string' ? body.dispatchMode.trim() : '';
    const dispatchMode: DispatchMode =
      rawMode === 'selfhosted_webhook' || rawMode === 'meta_cloud_api'
        ? rawMode
        : 'free_assisted';
    const rawExpiry = Number(body?.expiryMinutes);
    const expiryMinutes =
      Number.isFinite(rawExpiry) && rawExpiry >= 5 && rawExpiry <= 60
        ? Math.round(rawExpiry)
        : 15;

    const { data: existing } = await supabaseAdmin
      .from('business_settings')
      .select('id, phone_whatsapp')
      .limit(1)
      .maybeSingle();

    const nowIso = new Date().toISOString();
    let updated: Record<string, unknown> | null = null;

    if (existing?.id) {
      const { data: saved, error: updErr } = await supabaseAdmin
        .from('business_settings')
        .update({
          require_whatsapp_first_login: requireWhatsappFirstLogin,
          whatsapp_otp_dispatch_mode: dispatchMode,
          whatsapp_otp_expiry_minutes: expiryMinutes,
          updated_at: nowIso,
        })
        .eq('id', existing.id)
        .select(
          'require_whatsapp_first_login, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes, phone_whatsapp, updated_at',
        )
        .single();

      if (updErr) {
        res.status(500).json({
          ok: false,
          error: 'Não foi possível salvar as configurações de verificação.',
        });
        return;
      }
      updated = saved as Record<string, unknown>;
    } else {
      const { data: inserted, error: insErr } = await supabaseAdmin
        .from('business_settings')
        .insert({
          require_whatsapp_first_login: requireWhatsappFirstLogin,
          whatsapp_otp_dispatch_mode: dispatchMode,
          whatsapp_otp_expiry_minutes: expiryMinutes,
        })
        .select(
          'require_whatsapp_first_login, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes, phone_whatsapp, updated_at',
        )
        .single();

      if (insErr) {
        res.status(500).json({
          ok: false,
          error: 'Não foi possível criar as configurações de verificação.',
        });
        return;
      }
      updated = inserted as Record<string, unknown>;
    }

    invalidateBusinessSettingsCache();

    await supabaseAdmin.from('audit_logs').insert({
      user_id: authCheck.context.profile.id,
      action: 'whatsapp_verification_settings_updated',
      resource: 'business_settings',
      details: {
        actor_role: authCheck.context.profile.role,
        require_whatsapp_first_login: requireWhatsappFirstLogin,
        whatsapp_otp_dispatch_mode: dispatchMode,
        whatsapp_otp_expiry_minutes: expiryMinutes,
      },
    });

    res.status(200).json({
      ok: true,
      settings: {
        require_whatsapp_first_login:
          updated?.require_whatsapp_first_login !== false,
        whatsapp_otp_dispatch_mode: dispatchMode,
        whatsapp_otp_expiry_minutes: expiryMinutes,
        studio_whatsapp: String(updated?.phone_whatsapp ?? ''),
        updated_at:
          typeof updated?.updated_at === 'string' ? updated.updated_at : nowIso,
      },
    });
    return;
  }

  res.status(400).json({
    ok: false,
    error: 'Ação administrativa inválida.',
  });
}
