import { bootstrapSupabaseClient, getSupabaseClient } from './supabase.ts';

export const ADMIN_SESSION_EXPIRED_EVENT = 'mq:admin-session-expired';

const OPTIONAL_NULLABLE_KEYS = new Set([
  'phone',
  'p_phone',
  'due_date',
  'p_due_date',
  'p_new_due_date',
  'payment_due_date',
  'notes',
  'p_notes',
  'description',
  'reason',
  'p_reason',
  'cancellation_reason',
  'p_cancellation_reason',
  'admin_note',
  'p_admin_note',
  'justification',
  'p_justification',
  'resolution_notes',
  'client_id',
  'p_client_id',
  'pre_registered_client_id',
  'p_pre_registered_client_id',
  'pre_client_id',
  'service_id',
  'p_service_id',
  'appointment_id',
  'p_appointment_id',
  'end_time',
  'p_end_time',
  'new_end_time',
  'p_new_end_time',
  'payment_method',
  'p_payment_method',
  'period_name',
]);

/**
 * Normaliza payloads antes de enviar ao Supabase/API:
 * - Converte strings vazias ou apenas espaços de campos opcionais em `null`
 * - Quando `contact_channel === 'instagram'` ou `p_contact_channel === 'instagram'`,
 *   força `phone` / `p_phone` como `null`
 * - Quando `contact_channel === 'whatsapp'` ou `p_contact_channel === 'whatsapp'`,
 *   normaliza telefone para apenas dígitos (ou `null` se vazio)
 */
export function normalizePayload<T>(payload: T): T {
  if (payload === null || payload === undefined) {
    return payload;
  }

  if (Array.isArray(payload)) {
    return payload.map((item) => normalizePayload(item)) as unknown as T;
  }

  if (typeof payload !== 'object' || payload instanceof Date) {
    return payload;
  }

  const record = payload as Record<string, unknown>;
  const normalized: Record<string, unknown> = {};

  for (const [key, rawValue] of Object.entries(record)) {
    if (rawValue === undefined) {
      continue;
    }

    if (typeof rawValue === 'string') {
      const trimmed = rawValue.trim();
      if (trimmed.length === 0 && OPTIONAL_NULLABLE_KEYS.has(key)) {
        normalized[key] = null;
      } else {
        normalized[key] = trimmed;
      }
      continue;
    }

    if (
      rawValue !== null &&
      typeof rawValue === 'object' &&
      !(rawValue instanceof Date)
    ) {
      normalized[key] = normalizePayload(rawValue);
      continue;
    }

    normalized[key] = rawValue;
  }

  const channel =
    normalized.p_contact_channel ?? normalized.contact_channel ?? null;
  if (channel === 'instagram') {
    if ('phone' in normalized) normalized.phone = null;
    if ('p_phone' in normalized) normalized.p_phone = null;
  } else if (channel === 'whatsapp') {
    if (typeof normalized.phone === 'string') {
      const digits = normalized.phone.replace(/\D/g, '');
      normalized.phone = digits.length > 0 ? digits : null;
    }
    if (typeof normalized.p_phone === 'string') {
      const digits = normalized.p_phone.replace(/\D/g, '');
      normalized.p_phone = digits.length > 0 ? digits : null;
    }
  }

  return normalized as T;
}

/**
 * Traduz erros do PostgreSQL, PostgREST e RLS para mensagens claras em português.
 */
export function translateSupabaseError(
  error: unknown,
  fallback = 'Não foi possível concluir a operação. Tente novamente.',
): string {
  if (!error) return fallback;

  const rawObj =
    typeof error === 'object' && error !== null
      ? (error as {
          code?: unknown;
          message?: unknown;
          details?: unknown;
          hint?: unknown;
          status?: unknown;
        })
      : null;

  const code = typeof rawObj?.code === 'string' ? rawObj.code : '';
  const status = typeof rawObj?.status === 'number' ? rawObj.status : 0;
  const rawMessage =
    typeof error === 'string'
      ? error
      : typeof rawObj?.message === 'string'
        ? rawObj.message
        : '';
  const details = typeof rawObj?.details === 'string' ? rawObj.details : '';
  const combined = `${rawMessage} ${details}`.toLowerCase();

  if (
    status === 401 ||
    code === 'PGRST301' ||
    combined.includes('jwt expired') ||
    combined.includes('invalid jwt') ||
    combined.includes('not authenticated') ||
    combined.includes('sessão expirada')
  ) {
    return 'Sua sessão expirou. Faça login novamente para continuar salvando.';
  }

  if (
    code === '42501' ||
    code === 'forbidden' ||
    combined.includes('row-level security') ||
    combined.includes('permission denied') ||
    combined.includes('forbidden')
  ) {
    return 'Sem permissão para salvar esta alteração. Confirme se você está autenticada como proprietária ou administradora.';
  }

  if (
    code === '23505' ||
    combined.includes('duplicate key') ||
    combined.includes('already exists') ||
    combined.includes('horário ocupado') ||
    combined.includes('conflito')
  ) {
    if (combined.includes('phone') || combined.includes('telefone')) {
      return 'Já existe um cadastro com este telefone.';
    }
    if (combined.includes('cpf')) {
      return 'Já existe uma conta cadastrada com este CPF.';
    }
    if (combined.includes('email')) {
      return 'Já existe uma conta cadastrada com este e-mail.';
    }
    if (combined.includes('appointment') || combined.includes('slot') || combined.includes('time')) {
      return 'Este horário já está ocupado na agenda. Escolha outro horário disponível.';
    }
    return 'Já existe um registro igual salvo no sistema.';
  }

  if (
    code === '23514' ||
    combined.includes('violates check constraint') ||
    combined.includes('pre_registered_clients_channel_phone_chk') ||
    combined.includes('telefone') && combined.includes('whatsapp')
  ) {
    if (combined.includes('phone') || combined.includes('whatsapp')) {
      return 'Informe um número de WhatsApp válido com DDD (10 ou 11 dígitos) ou selecione o canal Instagram.';
    }
    return 'Algum campo informado não atende às regras do formulário. Revise os dados e tente novamente.';
  }

  if (code === '23503' || combined.includes('foreign key constraint')) {
    return 'Registro vinculado não encontrado. Atualize a tela e tente novamente.';
  }

  if (code === '22P02' || combined.includes('invalid input syntax')) {
    return 'Formato de data, horário ou valor inválido. Revise os campos antes de salvar.';
  }

  if (
    combined.includes('failed to fetch') ||
    combined.includes('networkerror') ||
    combined.includes('load failed') ||
    combined.includes('network request failed')
  ) {
    return 'Sem conexão com o servidor. Verifique sua internet e tente novamente.';
  }

  if (rawMessage.trim()) {
    return rawMessage.trim();
  }

  return fallback;
}

export function emitAdminSessionExpired(reason?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(ADMIN_SESSION_EXPIRED_EVENT, {
      detail: {
        message:
          reason ??
          'Sua sessão administrativa expirou. Entre novamente para continuar.',
      },
    }),
  );
}

export interface EnsureSessionOptions {
  readonly requireAdminSession?: boolean;
  readonly adminSessionToken?: string | null;
  readonly onSessionExpired?: (message: string) => void;
}

export interface SessionCheckResult {
  readonly ok: boolean;
  readonly accessToken: string | null;
  readonly userId: string | null;
  readonly error?: string;
}

/**
 * Confirma se há sessão Supabase Auth válida (renovando via refreshSession() se próximo do vencimento).
 * Em ambiente administrativo oculto, se não houver token administrativo nem sessão Supabase ativa,
 * dispara redirecionamento limpo para o login sem simular salvamento.
 */
export async function ensureAuthenticatedSupabaseSession(
  options: EnsureSessionOptions = {},
): Promise<SessionCheckResult> {
  const activeClient = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!activeClient) {
    return {
      ok: true,
      accessToken: options.adminSessionToken ?? null,
      userId: null,
    };
  }

  const { data, error } = await activeClient.auth.getSession();
  let session = error ? null : data.session;

  if (session) {
    const expiresAtSec = Number(session.expires_at ?? 0);
    const nowSec = Math.floor(Date.now() / 1000);
    if (expiresAtSec > 0 && expiresAtSec - nowSec <= 90) {
      const refreshed = await activeClient.auth.refreshSession();
      if (!refreshed.error && refreshed.data.session) {
        session = refreshed.data.session;
      }
    }
  } else {
    const refreshed = await activeClient.auth.refreshSession();
    if (!refreshed.error && refreshed.data.session) {
      session = refreshed.data.session;
    }
  }

  if (session?.access_token) {
    return {
      ok: true,
      accessToken: session.access_token,
      userId: session.user?.id ?? null,
    };
  }

  // O portal administrativo autenticado também pode operar com cookie HttpOnly + sessionToken
  // validados server-side via /api/admin/* quando o admin entrou por código 2FA sem JWT local.
  if (options.adminSessionToken && options.adminSessionToken.trim().length > 0) {
    return {
      ok: true,
      accessToken: null,
      userId: null,
    };
  }

  if (options.requireAdminSession) {
    const message =
      'Sua sessão expirou no portal administrativo. Faça login novamente antes de salvar.';
    options.onSessionExpired?.(message);
    emitAdminSessionExpired(message);
    return {
      ok: false,
      accessToken: null,
      userId: null,
      error: message,
    };
  }

  return {
    ok: false,
    accessToken: null,
    userId: null,
    error: 'Sessão não autenticada. Entre na sua conta para continuar.',
  };
}

export function showSupabaseFeedbackToast(
  message: string,
  tone: 'error' | 'success' | 'info' = 'error',
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('mq:toast', {
      detail: { message, tone },
    }),
  );
}

export interface SafeSupabaseCallOptions extends EnsureSessionOptions {
  readonly requireSession?: boolean;
  readonly notifyOnError?: boolean;
  readonly fallbackErrorMessage?: string;
}

export interface SafeSupabaseResult<T> {
  readonly ok: boolean;
  readonly data: T | null;
  readonly error: string | null;
}

/**
 * Executa uma RPC do Supabase com verificação de sessão, normalização de payload (`""` -> `null`),
 * detecção de `{ ok: false }` no retorno JSONB e tradução amigável de erros.
 */
export async function safeSupabaseRpc<T = unknown>(
  fnName: string,
  rawParams?: Record<string, unknown>,
  options: SafeSupabaseCallOptions = {},
): Promise<SafeSupabaseResult<T>> {
  if (options.requireSession !== false) {
    const sessionCheck = await ensureAuthenticatedSupabaseSession(options);
    if (!sessionCheck.ok) {
      const msg =
        sessionCheck.error ??
        'Sua sessão expirou. Faça login novamente para continuar.';
      if (options.notifyOnError) {
        showSupabaseFeedbackToast(msg, 'error');
      }
      return { ok: false, data: null, error: msg };
    }
  }

  const normalizedParams = rawParams ? normalizePayload(rawParams) : undefined;
  const activeClient = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!activeClient) {
    const msg = 'Conexão com o banco de dados não configurada.';
    if (options.notifyOnError) {
      showSupabaseFeedbackToast(msg, 'error');
    }
    return { ok: false, data: null, error: msg };
  }

  try {
    const { data, error } = await (
      activeClient.rpc as unknown as (
        name: string,
        args?: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: unknown }>
    )(fnName, normalizedParams);

    if (error) {
      const translated = translateSupabaseError(
        error,
        options.fallbackErrorMessage,
      );
      if (
        options.requireAdminSession &&
        translated.toLowerCase().includes('sessão expirou')
      ) {
        emitAdminSessionExpired(translated);
      }
      if (options.notifyOnError) {
        showSupabaseFeedbackToast(translated, 'error');
      }
      return { ok: false, data: null, error: translated };
    }

    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      if (record.ok === false || record.success === false) {
        const msg = translateSupabaseError(
          {
            code: record.code,
            message: record.message ?? record.error,
          },
          options.fallbackErrorMessage,
        );
        if (options.notifyOnError) {
          showSupabaseFeedbackToast(msg, 'error');
        }
        return { ok: false, data: null, error: msg };
      }
    }

    return { ok: true, data: data as T, error: null };
  } catch (err) {
    const translated = translateSupabaseError(err, options.fallbackErrorMessage);
    if (options.notifyOnError) {
      showSupabaseFeedbackToast(translated, 'error');
    }
    return { ok: false, data: null, error: translated };
  }
}

/**
 * Executa qualquer mutação direta no Supabase (`insert`, `update`, `upsert`, `delete`)
 * garantindo sessão autenticada e captura explícita de `{ error }`.
 */
export async function safeSupabaseWrite<T>(
  operation: () => Promise<{ data: T | null; error: unknown }>,
  options: SafeSupabaseCallOptions = {},
): Promise<SafeSupabaseResult<T>> {
  if (options.requireSession !== false) {
    const sessionCheck = await ensureAuthenticatedSupabaseSession(options);
    if (!sessionCheck.ok) {
      const msg =
        sessionCheck.error ??
        'Sua sessão expirou. Faça login novamente para continuar.';
      if (options.notifyOnError) {
        showSupabaseFeedbackToast(msg, 'error');
      }
      return { ok: false, data: null, error: msg };
    }
  }

  try {
    const { data, error } = await operation();
    if (error) {
      const translated = translateSupabaseError(
        error,
        options.fallbackErrorMessage,
      );
      if (
        options.requireAdminSession &&
        translated.toLowerCase().includes('sessão expirou')
      ) {
        emitAdminSessionExpired(translated);
      }
      if (options.notifyOnError) {
        showSupabaseFeedbackToast(translated, 'error');
      }
      return { ok: false, data: null, error: translated };
    }

    return { ok: true, data, error: null };
  } catch (err) {
    const translated = translateSupabaseError(err, options.fallbackErrorMessage);
    if (options.notifyOnError) {
      showSupabaseFeedbackToast(translated, 'error');
    }
    return { ok: false, data: null, error: translated };
  }
}
