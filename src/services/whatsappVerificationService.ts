import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import {
  buildAuthenticatedHeaders,
  resolveActiveBearerToken,
} from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  type ActiveVerificationRequest,
  type ClientWhatsappVerificationStatus,
  type PendingWhatsappVerificationItem,
  type WhatsappOtpDispatchMode,
  type WhatsappVerificationSettings,
  type WhatsappVerificationStatus,
} from '../utils/whatsappVerification';

export interface RequestWhatsappCodeResult {
  readonly ok: boolean;
  readonly alreadyVerified?: boolean;
  readonly mode?: WhatsappOtpDispatchMode;
  readonly autoSent?: boolean;
  readonly verificationId?: string;
  readonly requestToken?: string;
  readonly officialLink?: string;
  readonly linkStrategy?: 'official_link_copy' | 'phone_prefill';
  readonly botEnabled?: boolean;
  readonly botMode?:
    | 'meta_cloud_free_window'
    | 'universal_bridge'
    | 'manual_assisted';
  readonly clientTriggerMessage?: string;
  readonly expiresAt?: string;
  readonly expiryMinutes?: number;
  readonly cooldownSeconds?: number;
  readonly cooldownSecondsRemaining?: number;
  readonly whatsappRequestUrl?: string;
  readonly error?: string;
}

export interface VerifyWhatsappCodeResult {
  readonly ok: boolean;
  readonly verified?: boolean;
  readonly alreadyVerified?: boolean;
  readonly remainingAttempts?: number;
  readonly code?: 'EXPIRED' | 'LOCKED' | 'INVALID_CODE';
  readonly verifiedAt?: string;
  readonly phone?: string;
  readonly error?: string;
}

export interface PrepareAdminWhatsappSendResult {
  readonly ok: boolean;
  readonly whatsappSendUrl?: string;
  readonly expiresAt?: string;
  readonly expiryMinutes?: number;
  readonly clientName?: string;
  readonly clientPhone?: string;
  readonly sentAt?: string;
  readonly error?: string;
}

export interface UpdateUnverifiedPhoneResult {
  readonly ok: boolean;
  readonly phone?: string;
  readonly error?: string;
}

export interface AdminApproveVerificationResult {
  readonly ok: boolean;
  readonly approved?: boolean;
  readonly verifiedAt?: string;
  readonly error?: string;
}

const PREVIEW_EVENT_NAME = 'mq:whatsapp-verifications-updated';

// ---------- Estado em memória exclusivo para Preview DEV (sem credenciais Supabase) ----------

interface PreviewVerificationStore {
  clientVerified: boolean;
  clientPhone: string;
  studioWhatsapp: string;
  settings: WhatsappVerificationSettings;
  clientCode: string;
  clientActiveRequest: ActiveVerificationRequest | null;
  pendingItems: PendingWhatsappVerificationItem[];
}

function buildInitialPreviewStore(): PreviewVerificationStore {
  const now = Date.now();
  return {
    clientVerified: false,
    clientPhone: '5569993626777',
    studioWhatsapp: '5569993626777',
    settings: {
      requireWhatsappFirstLogin: true,
      dispatchMode: 'free_assisted',
      expiryMinutes: 15,
      studioWhatsapp: '5569993626777',
      updatedAt: new Date(now - 3600_000).toISOString(),
    },
    clientCode: '482910',
    clientActiveRequest: null,
    pendingItems: [
      {
        id: 'wv-preview-1',
        userId: 'preview-client-3',
        status: 'pending',
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date(now + 13 * 60_000).toISOString(),
        createdAt: new Date(now - 2 * 60_000).toISOString(),
        sentAt: null,
        phone: '5569993334455',
        clientFullName: 'Larissa Mendonça',
        clientEmail: 'larissa.m@email.com',
        clientPhone: '(69) 99333-4455',
        clientCreatedAt: new Date(now - 10 * 60_000).toISOString(),
      },
      {
        id: 'wv-preview-2',
        userId: 'preview-client-4',
        status: 'sent_to_whatsapp',
        attempts: 1,
        maxAttempts: 5,
        expiresAt: new Date(now + 9 * 60_000).toISOString(),
        createdAt: new Date(now - 6 * 60_000).toISOString(),
        sentAt: new Date(now - 4 * 60_000).toISOString(),
        phone: '5569994445566',
        clientFullName: 'Fernanda Costa',
        clientEmail: 'fernanda.costa@email.com',
        clientPhone: '(69) 99444-5566',
        clientCreatedAt: new Date(now - 25 * 60_000).toISOString(),
      },
    ],
  };
}

const previewStore: PreviewVerificationStore = buildInitialPreviewStore();

function isDevPreviewMode(): boolean {
  return Boolean(import.meta.env.DEV) && !getSupabaseClient();
}

export function isDevWhatsappConfirmPreviewActive(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return (
    params.get('previewWhatsappConfirm') === '1' ||
    window.location.pathname.replace(/\/+$/, '') === '/confirmar-whatsapp'
  );
}

export function notifyWhatsappVerificationsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PREVIEW_EVENT_NAME));
  }
}

export function subscribeWhatsappVerificationsChanged(
  listener: () => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(PREVIEW_EVENT_NAME, listener);
  return () => window.removeEventListener(PREVIEW_EVENT_NAME, listener);
}

function normalizeDispatchMode(raw: unknown): WhatsappOtpDispatchMode {
  if (raw === 'selfhosted_webhook' || raw === 'meta_cloud_api') {
    return raw;
  }
  return 'free_assisted';
}

function normalizeStatus(raw: unknown): WhatsappVerificationStatus {
  if (
    raw === 'sent_to_whatsapp' ||
    raw === 'verified' ||
    raw === 'expired' ||
    raw === 'revoked' ||
    raw === 'locked'
  ) {
    return raw;
  }
  return 'pending';
}

function mapStatusRpcResponse(raw: unknown): ClientWhatsappVerificationStatus {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<
    string,
    unknown
  >;
  const activeRaw =
    rec.active_request && typeof rec.active_request === 'object'
      ? (rec.active_request as Record<string, unknown>)
      : null;

  const activeRequest: ActiveVerificationRequest | null = activeRaw
    ? {
        id: String(activeRaw.id ?? ''),
        status: normalizeStatus(activeRaw.status),
        attempts: Number(activeRaw.attempts ?? 0),
        maxAttempts: Number(activeRaw.max_attempts ?? 5),
        expiresAt: String(activeRaw.expires_at ?? ''),
        createdAt: String(activeRaw.created_at ?? ''),
        cooldownSecondsRemaining: Math.max(
          0,
          Number(activeRaw.cooldown_seconds_remaining ?? 0),
        ),
      }
    : null;

  return {
    role: String(rec.role ?? 'client'),
    requiresVerification: rec.requires_verification !== false,
    whatsappVerified: rec.whatsapp_verified === true,
    whatsappVerifiedAt:
      typeof rec.whatsapp_verified_at === 'string'
        ? rec.whatsapp_verified_at
        : null,
    phone: String(rec.phone ?? ''),
    studioWhatsapp: String(rec.studio_whatsapp ?? '5569993626777'),
    dispatchMode: normalizeDispatchMode(rec.dispatch_mode),
    expiryMinutes: Math.max(5, Number(rec.expiry_minutes ?? 15)),
    activeRequest,
  };
}

function mapPendingItem(raw: unknown): PendingWhatsappVerificationItem {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<
    string,
    unknown
  >;
  return {
    id: String(rec.id ?? ''),
    userId: String(rec.user_id ?? ''),
    status: normalizeStatus(rec.status),
    attempts: Number(rec.attempts ?? 0),
    maxAttempts: Number(rec.max_attempts ?? 5),
    expiresAt: String(rec.expires_at ?? ''),
    createdAt: String(rec.created_at ?? ''),
    sentAt: typeof rec.sent_at === 'string' ? rec.sent_at : null,
    phone: String(rec.phone ?? rec.client_phone ?? ''),
    clientFullName: String(rec.client_full_name ?? 'Cliente'),
    clientEmail: String(rec.client_email ?? ''),
    clientPhone: String(rec.client_phone ?? rec.phone ?? ''),
    clientCreatedAt: String(rec.client_created_at ?? rec.created_at ?? ''),
  };
}

// ---------- Cliente: Status, Correção de Telefone, Solicitação e Validação ----------

export async function fetchMyWhatsappVerificationStatus(): Promise<ClientWhatsappVerificationStatus | null> {
  if (isDevPreviewMode()) {
    const forcePending = isDevWhatsappConfirmPreviewActive();
    return {
      role: 'client',
      requiresVerification: previewStore.settings.requireWhatsappFirstLogin,
      whatsappVerified: forcePending ? previewStore.clientVerified : true,
      whatsappVerifiedAt: previewStore.clientVerified
        ? new Date().toISOString()
        : null,
      phone: previewStore.clientPhone,
      studioWhatsapp: previewStore.studioWhatsapp,
      dispatchMode: previewStore.settings.dispatchMode,
      expiryMinutes: previewStore.settings.expiryMinutes,
      activeRequest: previewStore.clientActiveRequest,
    };
  }

  const supabase = await bootstrapSupabaseClient();
  if (!supabase) return null;

  const { data, error } = await supabase.rpc(
    'get_my_whatsapp_verification_status',
  );
  if (error || !data) {
    return null;
  }
  return mapStatusRpcResponse(data);
}

export async function updateUnverifiedWhatsappPhone(
  newPhone: string,
): Promise<UpdateUnverifiedPhoneResult> {
  const cleanDigits = newPhone.replace(/\D/g, '');
  if (cleanDigits.length < 10) {
    return {
      ok: false,
      error: 'Informe um número de WhatsApp válido com DDD.',
    };
  }

  if (isDevPreviewMode()) {
    const normalized =
      cleanDigits.startsWith('55') && cleanDigits.length >= 12
        ? cleanDigits
        : `55${cleanDigits}`;
    previewStore.clientPhone = normalized;
    previewStore.clientActiveRequest = null;
    return { ok: true, phone: normalized };
  }

  const supabase = await bootstrapSupabaseClient();
  if (!supabase) {
    return {
      ok: false,
      error: 'Conexão indisponível no momento. Tente novamente.',
    };
  }

  const { data, error } = await supabase.rpc('client_update_unverified_phone', {
    p_new_phone: newPhone.trim(),
  });

  if (error) {
    return {
      ok: false,
      error:
        error.message ||
        'Não foi possível atualizar o número de WhatsApp.',
    };
  }

  const rec = (data && typeof data === 'object' ? data : {}) as Record<
    string,
    unknown
  >;
  return {
    ok: true,
    phone: String(rec.phone ?? newPhone),
  };
}

export async function requestWhatsappVerificationCode(): Promise<RequestWhatsappCodeResult> {
  if (isDevPreviewMode()) {
    const now = Date.now();
    const expiresAt = new Date(
      now + previewStore.settings.expiryMinutes * 60_000,
    ).toISOString();
    const verificationId = `wv-client-preview-${now}`;
    const mode = previewStore.settings.dispatchMode;
    previewStore.clientActiveRequest = {
      id: verificationId,
      status: mode === 'free_assisted' ? 'pending' : 'sent_to_whatsapp',
      attempts: 0,
      maxAttempts: 5,
      expiresAt,
      createdAt: new Date(now).toISOString(),
      cooldownSecondsRemaining: 60,
    };

    const requestToken = `COD-${String(now).slice(-4)}`;
    const clientTriggerMessage = `Olá, Mariane! Solicito meu código de confirmação do WhatsApp (#${requestToken}).`;

    return {
      ok: true,
      mode,
      autoSent: mode !== 'free_assisted',
      verificationId,
      requestToken,
      officialLink: 'https://wa.me/message/HAYNZGWGHWPUM1',
      linkStrategy: 'official_link_copy',
      botEnabled: true,
      botMode: 'meta_cloud_free_window',
      clientTriggerMessage,
      expiresAt,
      expiryMinutes: previewStore.settings.expiryMinutes,
      cooldownSeconds: 60,
      whatsappRequestUrl: `https://wa.me/${previewStore.studioWhatsapp}?text=${encodeURIComponent(clientTriggerMessage)}`,
    };
  }

  const bearer = await resolveActiveBearerToken(null);
  if (!bearer) {
    return {
      ok: false,
      error: 'Sessão expirada. Faça login novamente para solicitar o código.',
    };
  }

  try {
    const response = await fetch('/api/whatsapp-auth/request-code', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    const payload = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        cooldownSecondsRemaining:
          typeof payload?.cooldownSecondsRemaining === 'number'
            ? payload.cooldownSecondsRemaining
            : undefined,
        error: extractApiErrorMessage(
          payload,
          'Não foi possível solicitar o código no WhatsApp Business.',
        ),
      };
    }

    return {
      ok: true,
      alreadyVerified: payload?.alreadyVerified === true,
      mode: payload?.mode ? normalizeDispatchMode(payload.mode) : undefined,
      autoSent: payload?.autoSent === true,
      verificationId:
        typeof payload?.verificationId === 'string'
          ? payload.verificationId
          : undefined,
      requestToken:
        typeof payload?.requestToken === 'string'
          ? payload.requestToken
          : undefined,
      officialLink:
        typeof payload?.officialLink === 'string'
          ? payload.officialLink
          : 'https://wa.me/message/HAYNZGWGHWPUM1',
      linkStrategy:
        payload?.linkStrategy === 'phone_prefill'
          ? 'phone_prefill'
          : 'official_link_copy',
      botEnabled: payload?.botEnabled !== false,
      botMode:
        payload?.botMode === 'universal_bridge' ||
        payload?.botMode === 'manual_assisted'
          ? payload.botMode
          : 'meta_cloud_free_window',
      clientTriggerMessage:
        typeof payload?.clientTriggerMessage === 'string'
          ? payload.clientTriggerMessage
          : undefined,
      expiresAt:
        typeof payload?.expiresAt === 'string' ? payload.expiresAt : undefined,
      expiryMinutes:
        typeof payload?.expiryMinutes === 'number'
          ? payload.expiryMinutes
          : undefined,
      cooldownSeconds:
        typeof payload?.cooldownSeconds === 'number'
          ? payload.cooldownSeconds
          : 60,
      whatsappRequestUrl:
        typeof payload?.whatsappRequestUrl === 'string'
          ? payload.whatsappRequestUrl
          : undefined,
    };
  } catch {
    return {
      ok: false,
      error: 'Falha de conexão ao solicitar o código. Tente novamente.',
    };
  }
}

export async function verifyWhatsappVerificationCode(
  code: string,
): Promise<VerifyWhatsappCodeResult> {
  const clean = code.replace(/\D/g, '').trim();
  if (!/^\d{6}$/.test(clean)) {
    return {
      ok: false,
      error: 'Digite os 6 dígitos numéricos recebidos no WhatsApp Business.',
    };
  }

  if (isDevPreviewMode()) {
    if (clean === '000000') {
      return {
        ok: false,
        code: 'INVALID_CODE',
        remainingAttempts: 4,
        error: 'Código incorreto. Você ainda tem 4 tentativas restantes.',
      };
    }
    previewStore.clientVerified = true;
    previewStore.clientActiveRequest = null;
    notifyWhatsappVerificationsChanged();
    return {
      ok: true,
      verified: true,
      verifiedAt: new Date().toISOString(),
      phone: previewStore.clientPhone,
    };
  }

  const bearer = await resolveActiveBearerToken(null);
  if (!bearer) {
    return {
      ok: false,
      error: 'Sessão expirada. Faça login novamente para validar o código.',
    };
  }

  try {
    const response = await fetch('/api/whatsapp-auth/verify-code', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: clean }),
    });

    const payload = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        remainingAttempts:
          typeof payload?.remainingAttempts === 'number'
            ? payload.remainingAttempts
            : undefined,
        code:
          payload?.code === 'EXPIRED' ||
          payload?.code === 'LOCKED' ||
          payload?.code === 'INVALID_CODE'
            ? payload.code
            : undefined,
        error: extractApiErrorMessage(
          payload,
          'Não foi possível validar o código informado.',
        ),
      };
    }

    notifyWhatsappVerificationsChanged();
    return {
      ok: true,
      verified: payload?.verified === true,
      alreadyVerified: payload?.alreadyVerified === true,
      verifiedAt:
        typeof payload?.verifiedAt === 'string'
          ? payload.verifiedAt
          : undefined,
      phone: typeof payload?.phone === 'string' ? payload.phone : undefined,
    };
  } catch {
    return {
      ok: false,
      error: 'Falha de conexão ao confirmar o código. Tente novamente.',
    };
  }
}

// ---------- Admin: Fila de Verificações, Envio em 1 Toque, Aprovação Manual e Configurações ----------

export async function listPendingWhatsappVerifications(
  sessionToken?: string | null,
  search?: string,
): Promise<{
  readonly items: PendingWhatsappVerificationItem[];
  readonly pendingCount: number;
}> {
  if (isDevPreviewMode() && !sessionToken) {
    const term = (search ?? '').trim().toLowerCase();
    const filtered = previewStore.pendingItems.filter((item) => {
      if (!term) return true;
      return (
        item.clientFullName.toLowerCase().includes(term) ||
        item.clientEmail.toLowerCase().includes(term) ||
        item.phone.includes(term) ||
        item.clientPhone.toLowerCase().includes(term)
      );
    });
    return { items: filtered, pendingCount: filtered.length };
  }

  // 1. Tenta RPC direta se houver sessão Supabase Auth ativa no browser
  const supabase = await bootstrapSupabaseClient();
  if (supabase) {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.access_token) {
      const { data, error } = await supabase.rpc(
        'admin_list_pending_whatsapp_verifications',
        { p_search: search?.trim() || null },
      );
      if (!error && data && typeof data === 'object') {
        const rec = data as Record<string, unknown>;
        const rawItems = Array.isArray(rec.items) ? rec.items : [];
        const items = rawItems.map(mapPendingItem);
        return {
          items,
          pendingCount: Number(rec.pending_count ?? items.length),
        };
      }
    }
  }

  // 2. Ponte administrativa autenticada (sessão 2FA / cookie HttpOnly)
  try {
    const headers = await buildAuthenticatedHeaders(sessionToken, false);
    const qs = new URLSearchParams({ resource: 'pending' });
    if (search?.trim()) qs.set('search', search.trim());
    const response = await fetch(
      `/api/admin/whatsapp-verifications/manage?${qs.toString()}`,
      {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      },
    );
    const payload = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      return { items: [], pendingCount: 0 };
    }
    const rawItems = Array.isArray(payload?.items) ? payload.items : [];
    const items = rawItems.map(mapPendingItem);
    return {
      items,
      pendingCount: Number(payload?.pending_count ?? items.length),
    };
  } catch {
    return { items: [], pendingCount: 0 };
  }
}

export async function prepareAdminWhatsappVerificationSend(
  verificationId: string,
  sessionToken?: string | null,
): Promise<PrepareAdminWhatsappSendResult> {
  if (isDevPreviewMode() && !sessionToken) {
    const target = previewStore.pendingItems.find(
      (i) => i.id === verificationId,
    );
    const clientName = target?.clientFullName ?? 'Larissa Mendonça';
    const clientPhone = target?.phone ?? '5569993334455';
    const expiryMinutes = previewStore.settings.expiryMinutes;
    const sentAt = new Date().toISOString();

    if (target) {
      previewStore.pendingItems = previewStore.pendingItems.map((i) =>
        i.id === verificationId
          ? { ...i, status: 'sent_to_whatsapp', sentAt }
          : i,
      );
      notifyWhatsappVerificationsChanged();
    }

    const message = [
      `Olá, ${clientName}! ✨`,
      `Segue o seu código de confirmação do WhatsApp para liberar o seu primeiro acesso no portal Mariane Quintiliano — Nail Designer:`,
      `🔐 Código: ${previewStore.clientCode}`,
      `Digite este código na tela do aplicativo/site (válido por ${expiryMinutes} minutos). Seja muito bem-vinda! 💅`,
    ].join('\n');

    return {
      ok: true,
      whatsappSendUrl: `https://wa.me/${clientPhone.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`,
      expiresAt:
        target?.expiresAt ??
        new Date(Date.now() + expiryMinutes * 60_000).toISOString(),
      expiryMinutes,
      clientName,
      clientPhone,
      sentAt,
    };
  }

  try {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);
    const response = await fetch(
      '/api/admin/whatsapp-verifications/prepare-send',
      {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ verificationId }),
      },
    );

    const payload = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractApiErrorMessage(
          payload,
          'Não foi possível preparar o envio do código no WhatsApp.',
        ),
      };
    }

    notifyWhatsappVerificationsChanged();
    return {
      ok: true,
      whatsappSendUrl:
        typeof payload?.whatsappSendUrl === 'string'
          ? payload.whatsappSendUrl
          : undefined,
      expiresAt:
        typeof payload?.expiresAt === 'string' ? payload.expiresAt : undefined,
      expiryMinutes:
        typeof payload?.expiryMinutes === 'number'
          ? payload.expiryMinutes
          : undefined,
      clientName:
        typeof payload?.clientName === 'string'
          ? payload.clientName
          : undefined,
      clientPhone:
        typeof payload?.clientPhone === 'string'
          ? payload.clientPhone
          : undefined,
      sentAt: typeof payload?.sentAt === 'string' ? payload.sentAt : undefined,
    };
  } catch {
    return {
      ok: false,
      error: 'Falha de rede ao preparar a mensagem no WhatsApp Business.',
    };
  }
}

export async function approveWhatsappVerificationManually(
  verificationId: string,
  sessionToken?: string | null,
  note?: string,
): Promise<AdminApproveVerificationResult> {
  if (isDevPreviewMode() && !sessionToken) {
    previewStore.pendingItems = previewStore.pendingItems.filter(
      (i) => i.id !== verificationId,
    );
    notifyWhatsappVerificationsChanged();
    return {
      ok: true,
      approved: true,
      verifiedAt: new Date().toISOString(),
    };
  }

  const supabase = await bootstrapSupabaseClient();
  if (supabase) {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.access_token) {
      const { data, error } = await supabase.rpc(
        'admin_approve_whatsapp_verification',
        {
          p_verification_id: verificationId,
          p_note:
            note?.trim() ||
            'Aprovação manual realizada pela equipe administrativa.',
        },
      );
      if (!error && data && typeof data === 'object') {
        notifyWhatsappVerificationsChanged();
        const rec = data as Record<string, unknown>;
        return {
          ok: true,
          approved: rec.approved !== false,
          verifiedAt:
            typeof rec.verified_at === 'string'
              ? rec.verified_at
              : new Date().toISOString(),
        };
      }
    }
  }

  try {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);
    const response = await fetch('/api/admin/whatsapp-verifications/manage', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'approve',
        verificationId,
        note,
      }),
    });
    const payload = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractApiErrorMessage(
          payload,
          'Não foi possível aprovar esta verificação manualmente.',
        ),
      };
    }

    notifyWhatsappVerificationsChanged();
    return {
      ok: true,
      approved: true,
      verifiedAt:
        typeof payload?.verified_at === 'string'
          ? payload.verified_at
          : new Date().toISOString(),
    };
  } catch {
    return {
      ok: false,
      error: 'Falha de conexão ao aprovar a verificação.',
    };
  }
}

export async function fetchWhatsappVerificationSettings(
  sessionToken?: string | null,
): Promise<WhatsappVerificationSettings> {
  if (isDevPreviewMode() && !sessionToken) {
    return { ...previewStore.settings };
  }

  try {
    const headers = await buildAuthenticatedHeaders(sessionToken, false);
    const response = await fetch(
      '/api/admin/whatsapp-verifications/manage?resource=settings',
      {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      },
    );
    const payload = await readApiJsonSafe<Record<string, unknown>>(response);
    if (response.ok && payload?.settings && typeof payload.settings === 'object') {
      const s = payload.settings as Record<string, unknown>;
      return {
        requireWhatsappFirstLogin: s.require_whatsapp_first_login !== false,
        dispatchMode: normalizeDispatchMode(s.whatsapp_otp_dispatch_mode),
        expiryMinutes: Math.max(5, Number(s.whatsapp_otp_expiry_minutes ?? 15)),
        studioWhatsapp: String(s.studio_whatsapp ?? ''),
        updatedAt: typeof s.updated_at === 'string' ? s.updated_at : null,
      };
    }
  } catch {
    // fallback abaixo
  }

  return {
    requireWhatsappFirstLogin: true,
    dispatchMode: 'free_assisted',
    expiryMinutes: 15,
    studioWhatsapp: '',
    updatedAt: null,
  };
}

export async function updateWhatsappVerificationSettings(
  input: {
    readonly requireWhatsappFirstLogin: boolean;
    readonly dispatchMode: WhatsappOtpDispatchMode;
    readonly expiryMinutes: number;
  },
  sessionToken?: string | null,
): Promise<{
  readonly ok: boolean;
  readonly settings?: WhatsappVerificationSettings;
  readonly error?: string;
}> {
  if (isDevPreviewMode() && !sessionToken) {
    previewStore.settings = {
      ...previewStore.settings,
      requireWhatsappFirstLogin: input.requireWhatsappFirstLogin,
      dispatchMode: input.dispatchMode,
      expiryMinutes: input.expiryMinutes,
      updatedAt: new Date().toISOString(),
    };
    return { ok: true, settings: { ...previewStore.settings } };
  }

  const supabase = await bootstrapSupabaseClient();
  if (supabase) {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.access_token) {
      const { data, error } = await supabase.rpc(
        'admin_update_whatsapp_verification_settings',
        {
          p_require_whatsapp_first_login: input.requireWhatsappFirstLogin,
          p_dispatch_mode: input.dispatchMode,
          p_expiry_minutes: input.expiryMinutes,
        },
      );
      if (!error && data && typeof data === 'object') {
        const rec = data as Record<string, unknown>;
        const s = (
          rec.settings && typeof rec.settings === 'object' ? rec.settings : {}
        ) as Record<string, unknown>;
        return {
          ok: true,
          settings: {
            requireWhatsappFirstLogin:
              s.require_whatsapp_first_login !== false,
            dispatchMode: normalizeDispatchMode(s.whatsapp_otp_dispatch_mode),
            expiryMinutes: Math.max(
              5,
              Number(s.whatsapp_otp_expiry_minutes ?? input.expiryMinutes),
            ),
            studioWhatsapp: String(s.studio_whatsapp ?? ''),
            updatedAt:
              typeof s.updated_at === 'string'
                ? s.updated_at
                : new Date().toISOString(),
          },
        };
      }
    }
  }

  try {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);
    const response = await fetch('/api/admin/whatsapp-verifications/manage', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'update-settings',
        requireWhatsappFirstLogin: input.requireWhatsappFirstLogin,
        dispatchMode: input.dispatchMode,
        expiryMinutes: input.expiryMinutes,
      }),
    });
    const payload = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      return {
        ok: false,
        error: extractApiErrorMessage(
          payload,
          'Não foi possível salvar as configurações de confirmação de primeiro login.',
        ),
      };
    }

    const s = (
      payload?.settings && typeof payload.settings === 'object'
        ? payload.settings
        : {}
    ) as Record<string, unknown>;
    return {
      ok: true,
      settings: {
        requireWhatsappFirstLogin: s.require_whatsapp_first_login !== false,
        dispatchMode: normalizeDispatchMode(s.whatsapp_otp_dispatch_mode),
        expiryMinutes: Math.max(
          5,
          Number(s.whatsapp_otp_expiry_minutes ?? input.expiryMinutes),
        ),
        studioWhatsapp: String(s.studio_whatsapp ?? ''),
        updatedAt:
          typeof s.updated_at === 'string'
            ? s.updated_at
            : new Date().toISOString(),
      },
    };
  } catch {
    return {
      ok: false,
      error: 'Falha de conexão ao salvar as configurações.',
    };
  }
}
