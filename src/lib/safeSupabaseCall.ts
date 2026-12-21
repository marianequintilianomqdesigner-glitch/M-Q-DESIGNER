import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';
import { bootstrapSupabaseClient, getSupabaseClient } from './supabase';

export const ADMIN_SESSION_EXPIRED_EVENT = 'mq:admin-session-expired';

export class SafeSupabaseCallError extends Error {
  readonly code?: string;
  readonly sessionExpired: boolean;

  constructor(
    message: string,
    options: { readonly code?: string; readonly sessionExpired?: boolean } = {},
  ) {
    super(message);
    this.name = 'SafeSupabaseCallError';
    this.code = options.code;
    this.sessionExpired = Boolean(options.sessionExpired);
  }
}

/**
 * Converte recursivamente strings vazias ("") ou somente espaços em `null`
 * nos payloads enviados ao Supabase (ex.: `phone` no pré-cadastro Instagram,
 * `due_date`, `notes`, `reason`), preservando objetos, arrays, números e booleanos.
 */
export function normalizeSupabasePayload<T>(payload: T): T {
  if (payload === null || payload === undefined) {
    return payload;
  }

  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    return (trimmed.length === 0 ? null : trimmed) as unknown as T;
  }

  if (Array.isArray(payload)) {
    return payload.map((item) => normalizeSupabasePayload(item)) as unknown as T;
  }

  if (typeof payload === 'object') {
    if (payload instanceof Date || payload instanceof Blob) {
      return payload;
    }
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      if (value === undefined) continue;
      normalized[key] = normalizeSupabasePayload(value);
    }
    return normalized as T;
  }

  return payload;
}

/**
 * Traduz erros PostgreSQL / PostgREST / RLS para português claro e acionável.
 */
export function translateSupabaseError(
  err: unknown,
  fallback = 'Não foi possível concluir o salvamento no banco de dados.',
): string {
  if (!err) return fallback;

  const rawCode =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const rawMessage =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message?: unknown }).message ?? '')
          : '';
  const lower = rawMessage.toLowerCase();

  const isGenericPermissionMessage =
    rawMessage.trim().length === 0 ||
    lower.includes('row-level security') ||
    lower.includes('permission denied') ||
    lower.includes('not allowed') ||
    lower.includes('forbidden');

  if (
    rawCode === '42501' ||
    lower.includes('row-level security') ||
    lower.includes('permission denied') ||
    lower.includes('not allowed') ||
    lower.includes('forbidden')
  ) {
    // RPCs do portal do cliente devolvem mensagens próprias em pt-BR com
    // SQLSTATE 42501 (ex.: sessão expirada). Elas não devem citar permissão
    // administrativa, porque o cliente nunca precisa desse papel.
    if (
      rawCode === '42501' &&
      !isGenericPermissionMessage &&
      rawMessage.trim().length <= 240
    ) {
      return rawMessage.trim();
    }
    return 'Sem permissão administrativa para gravar este registro. Verifique sua sessão e tente novamente.';
  }

  if (
    lower.includes('jwt expired') ||
    lower.includes('invalid jwt') ||
    lower.includes('session_not_found') ||
    lower.includes('refresh_token_not_found') ||
    lower.includes('sessão administrativa ausente') ||
    lower.includes('sessão expirada')
  ) {
    return 'Sua sessão administrativa expirou. Faça login novamente para salvar alterações.';
  }

  if (rawCode === '23505' || lower.includes('duplicate key') || lower.includes('already exists')) {
    if (lower.includes('phone') || lower.includes('whatsapp')) {
      return 'Já existe um registro ativo com este telefone/WhatsApp.';
    }
    if (lower.includes('cpf')) {
      return 'Já existe um cadastro com este CPF.';
    }
    if (lower.includes('email')) {
      return 'Já existe um cadastro com este e-mail.';
    }
    if (lower.includes('appointment') || lower.includes('slot') || lower.includes('start_time')) {
      return 'Este horário já está ocupado na agenda.';
    }
    return 'Já existe um registro igual cadastrado no sistema.';
  }

  if (rawCode === '23514' || lower.includes('check constraint')) {
    if (lower.includes('phone')) {
      return 'Telefone inválido. Para WhatsApp informe DDD + número; para Instagram deixe sem telefone.';
    }
    if (lower.includes('due_date')) {
      return 'Data combinada para pagamento inválida.';
    }
    return 'Um dos campos enviados está fora do formato aceito pelo banco de dados.';
  }

  if (rawCode === '23503' || lower.includes('foreign key')) {
    return 'Registro relacionado não encontrado (cliente, serviço ou agendamento removido). Atualize a tela.';
  }

  if (rawCode === '22P02' || lower.includes('invalid input syntax')) {
    return 'Formato de dado inválido (verifique datas, valores numéricos ou identificadores).';
  }

  if (lower.includes('slot_unavailable') || lower.includes('conflito') || lower.includes('ocupado')) {
    return 'Horário indisponível ou ocupado por outro agendamento.';
  }

  if (lower.includes('failed to fetch') || lower.includes('networkerror')) {
    return 'Falha de conexão com o servidor. Verifique sua internet e tente novamente.';
  }

  if (rawMessage.trim().length > 0 && rawMessage.trim().length <= 240) {
    return rawMessage.trim();
  }

  return fallback;
}

export const normalizePayload = normalizeSupabasePayload;

export function notifyAdminSessionExpired(message?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(ADMIN_SESSION_EXPIRED_EVENT, {
      detail: {
        message:
          message ??
          'Sua sessão administrativa expirou. Faça login novamente para continuar.',
      },
    }),
  );
}

export const emitAdminSessionExpired = notifyAdminSessionExpired;

/**
 * Garante sessão Supabase Auth ativa antes de escritas diretas no banco.
 * Executa `refreshSession()` automaticamente quando o token estiver próximo do vencimento.
 */
export async function ensureActiveSupabaseSession(
  options: { readonly emitExpiredEvent?: boolean } = {},
): Promise<SupabaseClient<Database>> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    throw new SafeSupabaseCallError(
      'Conexão com o banco de dados não configurada neste ambiente.',
      { code: 'NO_SUPABASE_CLIENT' },
    );
  }

  const { data: sessionData, error: sessionErr } = await client.auth.getSession();
  let session = sessionData?.session ?? null;

  const expiresSoon =
    session?.expires_at !== undefined &&
    session.expires_at * 1000 - Date.now() < 60_000;

  if (sessionErr || !session || expiresSoon) {
    const { data: refreshed, error: refreshErr } = await client.auth.refreshSession();
    session = refreshed?.session ?? session;
    if (refreshErr && !session) {
      const msg =
        'Sua sessão administrativa expirou. Faça login novamente para salvar alterações.';
      if (options.emitExpiredEvent !== false) {
        notifyAdminSessionExpired(msg);
      }
      throw new SafeSupabaseCallError(msg, {
        code: 'SESSION_EXPIRED',
        sessionExpired: true,
      });
    }
  }

  if (!session?.access_token) {
    const msg =
      'Sua sessão administrativa expirou. Faça login novamente para salvar alterações.';
    if (options.emitExpiredEvent !== false) {
      notifyAdminSessionExpired(msg);
    }
    throw new SafeSupabaseCallError(msg, {
      code: 'SESSION_EXPIRED',
      sessionExpired: true,
    });
  }

  return client;
}

/**
 * Valida se há sessão autenticada (seja via token administrativo do portal oculto
 * ou via sessão Supabase Auth no navegador, com refresh automático).
 * Retorna `{ ok, error }` sem lançar exceção para fluxos que preferem validação explícita.
 */
export async function ensureAuthenticatedSupabaseSession(
  options: {
    readonly requireAdminSession?: boolean;
    readonly adminSessionToken?: string | null;
    readonly emitExpiredEvent?: boolean;
  } = {},
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  if (
    typeof options.adminSessionToken === 'string' &&
    options.adminSessionToken.trim().length > 0
  ) {
    return { ok: true };
  }

  try {
    await ensureActiveSupabaseSession({
      emitExpiredEvent:
        options.emitExpiredEvent ?? Boolean(options.requireAdminSession),
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Sua sessão expirou. Faça login novamente para salvar alterações.',
    };
  }
}

export interface SafeSupabaseCallOptions {
  readonly requireSession?: boolean;
  readonly emitSessionExpiredOnFail?: boolean;
  readonly fallbackErrorMessage?: string;
}

/**
 * Executa uma chamada Supabase (escrita/leitura/RPC) garantindo:
 * 1. Sessão ativa validada (com refresh automático).
 * 2. Nunca engole `{ error }`.
 * 3. Tradução clara de erros PostgreSQL/RLS para português.
 */
export async function safeSupabaseCall<T>(
  operation: (
    client: SupabaseClient<Database>,
  ) => Promise<{ data: T; error: { message?: string; code?: string } | null }>,
  options: SafeSupabaseCallOptions = {},
): Promise<T> {
  const requireSession = options.requireSession !== false;
  const emitExpired = options.emitSessionExpiredOnFail !== false;

  const client = requireSession
    ? await ensureActiveSupabaseSession({ emitExpiredEvent: emitExpired })
    : getSupabaseClient() ?? (await bootstrapSupabaseClient());

  if (!client) {
    throw new SafeSupabaseCallError(
      'Conexão com o banco de dados indisponível no momento.',
      { code: 'NO_SUPABASE_CLIENT' },
    );
  }

  const { data, error } = await operation(client);

  if (error) {
    const translated = translateSupabaseError(
      error,
      options.fallbackErrorMessage,
    );
    const isAuthError =
      error.code === '42501' ||
      /jwt|session|expired|unauthorized/i.test(error.message ?? '');
    if (isAuthError && emitExpired) {
      notifyAdminSessionExpired(translated);
    }
    throw new SafeSupabaseCallError(translated, {
      code: error.code,
      sessionExpired: isAuthError,
    });
  }

  return data;
}

/**
 * Helper dedicado para RPCs Supabase que normaliza automaticamente o payload
 * (`""` -> `null`) e verifica `{ ok: false }` nos retornos JSONB do banco.
 */
export async function safeSupabaseRpc<TResult = Record<string, unknown>>(
  fnName: string,
  params: Record<string, unknown> = {},
  options: SafeSupabaseCallOptions = {},
): Promise<TResult> {
  const cleanParams = normalizeSupabasePayload(params);

  const data = await safeSupabaseCall<unknown>(
    async (client) => {
      const result = await (
        client.rpc as unknown as (
          name: string,
          args?: Record<string, unknown>,
        ) => Promise<{
          data: unknown;
          error: { message?: string; code?: string } | null;
        }>
      )(fnName, cleanParams);
      return result;
    },
    options,
  );

  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>;
    if (rec.ok === false || rec.success === false) {
      const msg =
        typeof rec.message === 'string' && rec.message.trim()
          ? rec.message.trim()
          : typeof rec.error === 'string' && rec.error.trim()
            ? rec.error.trim()
            : options.fallbackErrorMessage ?? 'A operação não pôde ser concluída.';
      throw new SafeSupabaseCallError(translateSupabaseError(msg, msg), {
        code: typeof rec.code === 'string' ? rec.code : undefined,
      });
    }
  }

  return data as TResult;
}
