import { emitAdminSessionExpired } from '../lib/safeSupabaseCall';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';

export interface SupabaseSessionLike {
  readonly access_token?: string | null;
  readonly expires_at?: number | null;
}

export interface SupabaseAuthLike {
  getSession(): Promise<{
    readonly data: { readonly session: SupabaseSessionLike | null };
  }>;
  refreshSession(): Promise<{
    readonly data: { readonly session: SupabaseSessionLike | null };
  }>;
}

export interface ResolveAuthTokenDeps {
  readonly getAuthClient: () => Promise<SupabaseAuthLike | null>;
  readonly nowSeconds?: () => number;
}

/**
 * Resolve o Bearer token ativo para chamadas autenticadas `/api/*`:
 * 1. Usa o token administrativo explícito (portal 2FA) quando presente.
 * 2. Caso contrário, busca a sessão oficial do Supabase Auth (owner/admin/client),
 *    renovando o JWT automaticamente se estiver próximo de expirar (< 60s).
 */
export async function resolveBearerTokenWithDeps(
  explicitToken: string | null | undefined,
  deps: ResolveAuthTokenDeps,
): Promise<string | null> {
  const trimmed =
    typeof explicitToken === 'string' ? explicitToken.trim() : '';
  if (trimmed.length > 0) {
    return trimmed;
  }

  const authClient = await deps.getAuthClient().catch(() => null);
  if (!authClient) {
    return null;
  }

  try {
    const { data } = await authClient.getSession();
    let accessToken = data.session?.access_token ?? null;
    const expiresAt = data.session?.expires_at ?? 0;
    const nowSec = (deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))();

    if (accessToken && expiresAt > 0 && expiresAt - nowSec < 60) {
      const refreshed = await authClient.refreshSession().catch(() => null);
      if (refreshed?.data.session?.access_token) {
        accessToken = refreshed.data.session.access_token;
      }
    }

    return accessToken && accessToken.trim().length > 0
      ? accessToken.trim()
      : null;
  } catch {
    return null;
  }
}

async function getBrowserSupabaseAuth(): Promise<SupabaseAuthLike | null> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  return client ? client.auth : null;
}

export async function resolveActiveBearerToken(
  explicitToken?: string | null,
): Promise<string | null> {
  return resolveBearerTokenWithDeps(explicitToken, {
    getAuthClient: getBrowserSupabaseAuth,
  });
}

export async function buildAuthenticatedHeaders(
  explicitToken?: string | null,
  json = false,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'MQ-App',
  };
  if (json) {
    headers['Content-Type'] = 'application/json';
  }
  const token = await resolveActiveBearerToken(explicitToken);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export function notifyIfAdminUnauthorized(
  response: Response,
  message?: string,
): void {
  if (response.status === 401) {
    emitAdminSessionExpired(
      message ??
        'Sua sessão administrativa expirou. Faça login novamente para continuar.',
    );
  }
}
