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
import {
  DEFAULT_OFFICIAL_WHATSAPP_LINK,
  DEFAULT_STUDIO_PHONE_WA,
} from '../../utils/whatsappBotEngine.ts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type DispatchMode = 'free_assisted' | 'selfhosted_webhook' | 'meta_cloud_api';
type BotMode = 'meta_cloud_free_window' | 'universal_bridge' | 'manual_assisted';
type LinkStrategy = 'official_link_copy' | 'phone_prefill';

interface ManageBody {
  readonly action?: unknown;
  readonly verificationId?: unknown;
  readonly note?: unknown;
  readonly requireWhatsappFirstLogin?: unknown;
  readonly allowWhatsappPasswordReset?: unknown;
  readonly dispatchMode?: unknown;
  readonly expiryMinutes?: unknown;
  readonly whatsappBotEnabled?: unknown;
  readonly whatsappBotMode?: unknown;
  readonly whatsappOfficialLink?: unknown;
  readonly whatsappLinkStrategy?: unknown;
  readonly whatsappBotMonthlyCap?: unknown;
  readonly phoneWhatsapp?: unknown;
}

function normalizeBotMode(raw: unknown): BotMode {
  if (
    raw === 'meta_cloud_free_window' ||
    raw === 'universal_bridge' ||
    raw === 'manual_assisted'
  ) {
    return raw;
  }
  return 'meta_cloud_free_window';
}

function normalizeLinkStrategy(raw: unknown): LinkStrategy {
  return raw === 'phone_prefill' ? 'phone_prefill' : 'official_link_copy';
}

function sanitizeOfficialLink(raw: unknown): string {
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  if (!candidate) return DEFAULT_OFFICIAL_WHATSAPP_LINK;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return DEFAULT_OFFICIAL_WHATSAPP_LINK;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'wa.me' ||
      host.endsWith('.wa.me') ||
      host === 'api.whatsapp.com' ||
      host === 'chat.whatsapp.com' ||
      host === 'whatsapp.com' ||
      host.endsWith('.whatsapp.com')
    ) {
      return parsed.toString();
    }
    return DEFAULT_OFFICIAL_WHATSAPP_LINK;
  } catch {
    return DEFAULT_OFFICIAL_WHATSAPP_LINK;
  }
}

function sanitizePhoneWhatsapp(raw: unknown, fallback: string): string {
  const digits = typeof raw === 'string' ? raw.replace(/\D/g, '') : '';
  if (digits.length >= 10 && digits.length <= 15) {
    return digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
  }
  return fallback || DEFAULT_STUDIO_PHONE_WA;
}

function currentMonthKey(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * Serverless Function: GET/POST /api/admin/whatsapp-verifications/manage
 *
 * - GET ?resource=pending&search=... -> lista verificações pendentes de clientes
 * - GET ?resource=settings -> lê configurações de verificação e robô
 * - GET ?resource=bot-dashboard -> estatísticas de custo zero (X/950), modo e logs recentes do robô
 * - POST { action: 'approve', verificationId, note } -> aprovação manual imediata
 * - POST { action: 'update-settings', ... } -> salva configurações do robô e 1º login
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

    if (resource === 'bot-dashboard') {
      const monthKey = currentMonthKey();

      const [{ data: settingsRaw }, { data: monthLogs }, { data: recentLogs }] =
        await Promise.all([
          supabaseAdmin
            .from('business_settings')
            .select(
              'phone_whatsapp, whatsapp_official_link, whatsapp_link_strategy, whatsapp_bot_mode, whatsapp_bot_enabled, whatsapp_bot_monthly_cap, require_whatsapp_first_login, allow_whatsapp_password_reset, whatsapp_otp_expiry_minutes, whatsapp_otp_dispatch_mode, updated_at',
            )
            .limit(1)
            .maybeSingle(),
          supabaseAdmin
            .from('whatsapp_bot_logs')
            .select('direction, matched_type, status')
            .eq('month_key', monthKey),
          supabaseAdmin
            .from('whatsapp_bot_logs')
            .select(
              'id, direction, provider, sender_phone_canonical, matched_type, status, error_detail, created_at',
            )
            .order('created_at', { ascending: false })
            .limit(20),
        ]);

      const settingsRow = (settingsRaw ?? {}) as Record<string, unknown>;
      const logs = (monthLogs ?? []) as Array<Record<string, unknown>>;

      const monthlyOutboundUsed = logs.filter(
        (l) => l.direction === 'outbound' && l.status === 'sent',
      ).length;
      const monthlyInbound = logs.filter((l) => l.direction === 'inbound').length;
      const monthlyOtpAutoDelivered = logs.filter(
        (l) =>
          l.direction === 'outbound' &&
          l.status === 'sent' &&
          String(l.matched_type ?? '').startsWith('otp_'),
      ).length;
      const monthlyOutboxEvents = logs.filter(
        (l) =>
          l.direction === 'outbound' &&
          l.status === 'sent' &&
          String(l.matched_type ?? '').startsWith('outbox_'),
      ).length;
      const monthlySkippedCap = logs.filter(
        (l) => l.status === 'skipped_cap',
      ).length;

      const monthlyCap = Math.min(
        1000,
        Math.max(100, Number(settingsRow.whatsapp_bot_monthly_cap) || 950),
      );

      res.status(200).json({
        ok: true,
        dashboard: {
          month_key: monthKey,
          monthly_outbound_used: monthlyOutboundUsed,
          monthly_cap: monthlyCap,
          remaining_free: Math.max(0, monthlyCap - monthlyOutboundUsed),
          monthly_inbound: monthlyInbound,
          monthly_otp_auto_delivered: monthlyOtpAutoDelivered,
          monthly_outbox_events: monthlyOutboxEvents,
          monthly_skipped_cap: monthlySkippedCap,
          whatsapp_bot_mode: normalizeBotMode(settingsRow.whatsapp_bot_mode),
          whatsapp_bot_enabled: settingsRow.whatsapp_bot_enabled !== false,
          whatsapp_official_link: sanitizeOfficialLink(
            settingsRow.whatsapp_official_link,
          ),
          whatsapp_link_strategy: normalizeLinkStrategy(
            settingsRow.whatsapp_link_strategy,
          ),
          phone_whatsapp: String(
            settingsRow.phone_whatsapp ?? DEFAULT_STUDIO_PHONE_WA,
          ),
          whatsapp_otp_expiry_minutes:
            Number(settingsRow.whatsapp_otp_expiry_minutes) || 15,
          require_whatsapp_first_login:
            settingsRow.require_whatsapp_first_login !== false,
          allow_whatsapp_password_reset:
            settingsRow.allow_whatsapp_password_reset !== false,
          last_logs: (recentLogs ?? []).map((entry) => {
            const rec = entry as Record<string, unknown>;
            return {
              id: String(rec.id ?? ''),
              direction: String(rec.direction ?? 'outbound'),
              provider: String(rec.provider ?? 'meta_cloud_free_window'),
              sender_phone_canonical: String(rec.sender_phone_canonical ?? ''),
              matched_type: String(rec.matched_type ?? ''),
              status: String(rec.status ?? ''),
              error_detail:
                typeof rec.error_detail === 'string' ? rec.error_detail : null,
              created_at: String(rec.created_at ?? ''),
            };
          }),
        },
      });
      return;
    }

    if (resource === 'settings') {
      const { data: row, error } = await supabaseAdmin
        .from('business_settings')
        .select(
          'require_whatsapp_first_login, allow_whatsapp_password_reset, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes, whatsapp_bot_enabled, whatsapp_bot_mode, whatsapp_official_link, whatsapp_link_strategy, whatsapp_bot_monthly_cap, phone_whatsapp, updated_at',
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
          allow_whatsapp_password_reset:
            raw.allow_whatsapp_password_reset !== false,
          whatsapp_otp_dispatch_mode:
            raw.whatsapp_otp_dispatch_mode === 'selfhosted_webhook' ||
            raw.whatsapp_otp_dispatch_mode === 'meta_cloud_api'
              ? raw.whatsapp_otp_dispatch_mode
              : 'free_assisted',
          whatsapp_otp_expiry_minutes: Number(raw.whatsapp_otp_expiry_minutes) || 15,
          whatsapp_bot_enabled: raw.whatsapp_bot_enabled !== false,
          whatsapp_bot_mode: normalizeBotMode(raw.whatsapp_bot_mode),
          whatsapp_official_link: sanitizeOfficialLink(raw.whatsapp_official_link),
          whatsapp_link_strategy: normalizeLinkStrategy(
            raw.whatsapp_link_strategy,
          ),
          whatsapp_bot_monthly_cap: Math.min(
            1000,
            Math.max(100, Number(raw.whatsapp_bot_monthly_cap) || 950),
          ),
          studio_whatsapp: String(raw.phone_whatsapp ?? DEFAULT_STUDIO_PHONE_WA),
          updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
        },
      });
      return;
    }

    const search = readQueryParam(req, 'search').trim().toLowerCase();
    const nowIso = new Date().toISOString();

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
    const { data: existing } = await supabaseAdmin
      .from('business_settings')
      .select(
        'id, phone_whatsapp, require_whatsapp_first_login, allow_whatsapp_password_reset, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes, whatsapp_bot_enabled, whatsapp_bot_mode, whatsapp_official_link, whatsapp_link_strategy, whatsapp_bot_monthly_cap',
      )
      .limit(1)
      .maybeSingle();

    const cur = (existing ?? {}) as Record<string, unknown>;

    const requireWhatsappFirstLogin =
      typeof body?.requireWhatsappFirstLogin === 'boolean'
        ? body.requireWhatsappFirstLogin
        : cur.require_whatsapp_first_login !== false;

    const allowWhatsappPasswordReset =
      typeof body?.allowWhatsappPasswordReset === 'boolean'
        ? body.allowWhatsappPasswordReset
        : cur.allow_whatsapp_password_reset !== false;

    const rawDispatch =
      typeof body?.dispatchMode === 'string'
        ? body.dispatchMode.trim()
        : String(cur.whatsapp_otp_dispatch_mode ?? 'free_assisted');
    const dispatchMode: DispatchMode =
      rawDispatch === 'selfhosted_webhook' || rawDispatch === 'meta_cloud_api'
        ? rawDispatch
        : 'free_assisted';

    const rawExpiry =
      body?.expiryMinutes !== undefined
        ? Number(body.expiryMinutes)
        : Number(cur.whatsapp_otp_expiry_minutes ?? 15);
    const expiryMinutes =
      Number.isFinite(rawExpiry) && rawExpiry >= 5 && rawExpiry <= 60
        ? Math.round(rawExpiry)
        : 15;

    const whatsappBotEnabled =
      typeof body?.whatsappBotEnabled === 'boolean'
        ? body.whatsappBotEnabled
        : cur.whatsapp_bot_enabled !== false;

    const whatsappBotMode =
      body?.whatsappBotMode !== undefined
        ? normalizeBotMode(body.whatsappBotMode)
        : normalizeBotMode(cur.whatsapp_bot_mode);

    const whatsappOfficialLink =
      body?.whatsappOfficialLink !== undefined
        ? sanitizeOfficialLink(body.whatsappOfficialLink)
        : sanitizeOfficialLink(cur.whatsapp_official_link);

    const whatsappLinkStrategy =
      body?.whatsappLinkStrategy !== undefined
        ? normalizeLinkStrategy(body.whatsappLinkStrategy)
        : normalizeLinkStrategy(cur.whatsapp_link_strategy);

    const rawCap =
      body?.whatsappBotMonthlyCap !== undefined
        ? Number(body.whatsappBotMonthlyCap)
        : Number(cur.whatsapp_bot_monthly_cap ?? 950);
    const whatsappBotMonthlyCap =
      Number.isFinite(rawCap) && rawCap >= 100 && rawCap <= 1000
        ? Math.round(rawCap)
        : 950;

    const phoneWhatsapp =
      body?.phoneWhatsapp !== undefined
        ? sanitizePhoneWhatsapp(
            body.phoneWhatsapp,
            String(cur.phone_whatsapp ?? DEFAULT_STUDIO_PHONE_WA),
          )
        : String(cur.phone_whatsapp ?? DEFAULT_STUDIO_PHONE_WA);

    const nowIso = new Date().toISOString();
    const patchPayload = {
      require_whatsapp_first_login: requireWhatsappFirstLogin,
      allow_whatsapp_password_reset: allowWhatsappPasswordReset,
      whatsapp_otp_dispatch_mode: dispatchMode,
      whatsapp_otp_expiry_minutes: expiryMinutes,
      whatsapp_bot_enabled: whatsappBotEnabled,
      whatsapp_bot_mode: whatsappBotMode,
      whatsapp_official_link: whatsappOfficialLink,
      whatsapp_link_strategy: whatsappLinkStrategy,
      whatsapp_bot_monthly_cap: whatsappBotMonthlyCap,
      phone_whatsapp: phoneWhatsapp,
      updated_at: nowIso,
    };

    let updated: Record<string, unknown> | null = null;

    if (cur.id) {
      const { data: saved, error: updErr } = await supabaseAdmin
        .from('business_settings')
        .update(patchPayload)
        .eq('id', String(cur.id))
        .select(
          'require_whatsapp_first_login, allow_whatsapp_password_reset, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes, whatsapp_bot_enabled, whatsapp_bot_mode, whatsapp_official_link, whatsapp_link_strategy, whatsapp_bot_monthly_cap, phone_whatsapp, updated_at',
        )
        .single();

      if (updErr) {
        res.status(500).json({
          ok: false,
          error: 'Não foi possível salvar as configurações do WhatsApp Business.',
        });
        return;
      }
      updated = saved as Record<string, unknown>;
    } else {
      const { data: inserted, error: insErr } = await supabaseAdmin
        .from('business_settings')
        .insert(patchPayload)
        .select(
          'require_whatsapp_first_login, allow_whatsapp_password_reset, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes, whatsapp_bot_enabled, whatsapp_bot_mode, whatsapp_official_link, whatsapp_link_strategy, whatsapp_bot_monthly_cap, phone_whatsapp, updated_at',
        )
        .single();

      if (insErr) {
        res.status(500).json({
          ok: false,
          error: 'Não foi possível criar as configurações do WhatsApp Business.',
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
        ...patchPayload,
      },
    });

    res.status(200).json({
      ok: true,
      settings: {
        require_whatsapp_first_login:
          updated?.require_whatsapp_first_login !== false,
        allow_whatsapp_password_reset:
          updated?.allow_whatsapp_password_reset !== false,
        whatsapp_otp_dispatch_mode: dispatchMode,
        whatsapp_otp_expiry_minutes: expiryMinutes,
        whatsapp_bot_enabled: updated?.whatsapp_bot_enabled !== false,
        whatsapp_bot_mode: whatsappBotMode,
        whatsapp_official_link: whatsappOfficialLink,
        whatsapp_link_strategy: whatsappLinkStrategy,
        whatsapp_bot_monthly_cap: whatsappBotMonthlyCap,
        studio_whatsapp: String(updated?.phone_whatsapp ?? phoneWhatsapp),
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
