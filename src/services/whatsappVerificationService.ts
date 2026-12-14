import { getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';

/**
 * Serviço da confirmação de WhatsApp no primeiro login.
 *
 * O status e a correção do telefone usam RPCs (`SECURITY DEFINER`) com a sessão
 * da própria cliente. O código é gerado no servidor (`service_role`), porque a
 * tabela `client_whatsapp_verifications` não tem acesso para `authenticated`.
 */

export interface WhatsappActiveRequest {
  readonly id: string;
  readonly status: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly cooldownSecondsRemaining: number;
}

export interface WhatsappVerificationStatus {
  readonly role: string;
  readonly requiresVerification: boolean;
  readonly whatsappVerified: boolean;
  readonly whatsappVerifiedAt: string | null;
  readonly phone: string;
  readonly studioWhatsapp: string;
  readonly dispatchMode: string;
  readonly expiryMinutes: number;
  readonly activeRequest: WhatsappActiveRequest | null;
}

export interface WhatsappVerificationCodeResult {
  readonly code: string;
  readonly expiresAt: string;
  readonly expiresInMinutes: number;
  readonly studioWhatsappUrl: string | null;
  readonly studioWhatsappDigits: string | null;
  readonly message: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function mapStatus(raw: unknown): WhatsappVerificationStatus {
  const data = asRecord(raw);
  const active = data.active_request ? asRecord(data.active_request) : null;

  return {
    role: asString(data.role, 'client'),
    requiresVerification: data.requires_verification === true,
    whatsappVerified: data.whatsapp_verified === true,
    whatsappVerifiedAt:
      typeof data.whatsapp_verified_at === 'string'
        ? data.whatsapp_verified_at
        : null,
    phone: asString(data.phone),
    studioWhatsapp: asString(data.studio_whatsapp),
    dispatchMode: asString(data.dispatch_mode, 'free_assisted'),
    expiryMinutes: asNumber(data.expiry_minutes, 15),
    activeRequest: active
      ? {
          id: asString(active.id),
          status: asString(active.status, 'pending'),
          attempts: asNumber(active.attempts),
          maxAttempts: asNumber(active.max_attempts, 5),
          expiresAt: asString(active.expires_at),
          createdAt: asString(active.created_at),
          cooldownSecondsRemaining: asNumber(active.cooldown_seconds_remaining),
        }
      : null,
  };
}

export async function fetchMyWhatsappVerificationStatus(): Promise<WhatsappVerificationStatus | null> {
  const client = getSupabaseClient();
  if (!client) return null;

  const { data, error } = await client.rpc(
    'get_my_whatsapp_verification_status',
  );
  if (error) {
    throw new Error(error.message || 'Não foi possível ler o status.');
  }

  return mapStatus(data);
}

export interface UpdatePhoneResult {
  readonly ok: boolean;
  readonly phone?: string;
  readonly error?: string;
}

export async function updateMyUnverifiedPhone(
  phone: string,
): Promise<UpdatePhoneResult> {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, error: 'Conexão indisponível. Tente novamente.' };
  }

  const { data, error } = await client.rpc('client_update_unverified_phone', {
    p_new_phone: phone,
  });

  if (error) {
    return {
      ok: false,
      error: error.message || 'Não foi possível salvar o número.',
    };
  }

  const result = asRecord(data);
  return {
    ok: result.updated === true,
    phone: typeof result.phone === 'string' ? result.phone : undefined,
  };
}

export interface RequestCodeResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly retryAfterSeconds?: number;
  readonly result?: WhatsappVerificationCodeResult;
}

export async function requestWhatsappVerificationCode(): Promise<RequestCodeResult> {
  const headers = await buildAuthenticatedHeaders(null, true);

  try {
    const response = await fetch('/api/client/whatsapp-verification', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({}),
    });

    const payload = asRecord(await response.json().catch(() => ({})));

    if (!response.ok) {
      return {
        ok: false,
        error:
          asString(payload.error) ||
          'Não foi possível gerar o código agora. Tente novamente.',
        retryAfterSeconds:
          typeof payload.retryAfterSeconds === 'number'
            ? payload.retryAfterSeconds
            : undefined,
      };
    }

    return {
      ok: true,
      result: {
        code: asString(payload.code),
        expiresAt: asString(payload.expiresAt),
        expiresInMinutes: asNumber(payload.expiresInMinutes, 15),
        studioWhatsappUrl:
          typeof payload.studioWhatsappUrl === 'string'
            ? payload.studioWhatsappUrl
            : null,
        studioWhatsappDigits:
          typeof payload.studioWhatsappDigits === 'string'
            ? payload.studioWhatsappDigits
            : null,
        message: asString(payload.message),
      },
    };
  } catch {
    return {
      ok: false,
      error: 'Sem conexão com o servidor. Tente novamente.',
    };
  }
}
