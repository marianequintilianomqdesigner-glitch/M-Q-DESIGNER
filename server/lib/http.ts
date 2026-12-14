import { createClient } from '@supabase/supabase-js';
import type { Database, UserRole } from '../../src/types/database.ts';
import {
  extractBearerToken,
  verifyAdminSession,
  type AdminSessionPayload,
} from './adminAuth.ts';
import { getSupabaseAdmin } from './supabaseAdmin.ts';

export interface ApiRequest {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  body?: unknown;
  rawBody?: Buffer | string;
}

export interface ApiResponse {
  status(code: number): ApiResponse;
  setHeader(name: string, value: string | string[]): void;
  json(payload: unknown): void;
  send?(payload: string | Buffer): void;
  end?(chunk?: string | Buffer): void;
}

export const ADMIN_SESSION_COOKIE_NAME = 'mq_admin_session';

export function applyApiSecurityHeaders(
  res: ApiResponse,
  options: { readonly noIndex?: boolean } = {},
): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (options.noIndex) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
}

function normalizeHostValue(rawHost: string, protocol?: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return '';
  if (protocol === 'https:' && trimmed.endsWith(':443')) {
    return trimmed.slice(0, -4);
  }
  if (protocol === 'http:' && trimmed.endsWith(':80')) {
    return trimmed.slice(0, -3);
  }
  if (!protocol) {
    if (trimmed.endsWith(':443')) return trimmed.slice(0, -4);
    if (trimmed.endsWith(':80')) return trimmed.slice(0, -3);
  }
  return trimmed;
}

function collectCandidateHosts(
  headerValue: string | string[] | undefined,
): string[] {
  const values = Array.isArray(headerValue)
    ? headerValue
    : headerValue
      ? [headerValue]
      : [];
  const hosts: string[] = [];
  for (const value of values) {
    for (const part of value.split(',')) {
      const normalized = normalizeHostValue(part);
      if (normalized && !hosts.includes(normalized)) {
        hosts.push(normalized);
      }
    }
  }
  return hosts;
}

/**
 * Valida que mutações (POST/PATCH/DELETE) originadas por navegador correspondam
 * ao mesmo host do aplicativo, tolerando proxies reversos (Vercel/CDN) com
 * múltiplos valores em `x-forwarded-host`, portas padrão (`:443`/`:80`) e caixa.
 */
export function isSameOriginMutation(req: ApiRequest): boolean {
  const originHeader = req.headers?.origin;
  const origin = (
    Array.isArray(originHeader) ? originHeader[0] : originHeader
  )?.trim();

  if (!origin) {
    return true;
  }

  const candidateHosts = [
    ...collectCandidateHosts(req.headers?.['x-forwarded-host']),
    ...collectCandidateHosts(req.headers?.host),
  ];

  const appBaseUrl = (
    process.env.APP_BASE_URL ??
    process.env.VITE_APP_BASE_URL ??
    ''
  ).trim();
  if (appBaseUrl) {
    try {
      const baseHost = normalizeHostValue(
        new URL(appBaseUrl).host,
        new URL(appBaseUrl).protocol,
      );
      if (baseHost && !candidateHosts.includes(baseHost)) {
        candidateHosts.push(baseHost);
      }
    } catch {
      // Ignora APP_BASE_URL malformado
    }
  }

  if (candidateHosts.length === 0) {
    return true;
  }

  try {
    const parsedOrigin = new URL(origin);
    const normalizedOrigin = normalizeHostValue(
      parsedOrigin.host,
      parsedOrigin.protocol,
    );
    return candidateHosts.includes(normalizedOrigin);
  } catch {
    return false;
  }
}

export function readQueryParam(req: ApiRequest, key: string): string {
  const fromQuery = req.query?.[key];
  if (typeof fromQuery === 'string') {
    return fromQuery;
  }
  if (Array.isArray(fromQuery) && typeof fromQuery[0] === 'string') {
    return fromQuery[0];
  }

  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      return parsed.searchParams.get(key) ?? '';
    } catch {
      return '';
    }
  }

  return '';
}

export function readJsonBody<T extends object>(
  req: ApiRequest,
): Partial<T> {
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    return req.body as Partial<T>;
  }
  if (typeof req.body === 'string' && req.body.trim().length > 0) {
    try {
      const parsed = JSON.parse(req.body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Partial<T>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function readCookieValue(
  cookieHeader: string | string[] | undefined,
  cookieName: string,
): string | null {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
  if (!raw) {
    return null;
  }
  const segments = raw.split(';');
  for (const segment of segments) {
    const idx = segment.indexOf('=');
    if (idx === -1) continue;
    const name = segment.slice(0, idx).trim();
    if (name === cookieName) {
      const val = segment.slice(idx + 1).trim();
      return val ? decodeURIComponent(val) : null;
    }
  }
  return null;
}

export function buildAdminSessionCookie(
  token: string,
  reqHeaders: Record<string, string | string[] | undefined> | undefined,
  maxAgeSeconds = 7200,
): string {
  const protoHeader = reqHeaders?.['x-forwarded-proto'];
  const isHttps =
    process.env.NODE_ENV === 'production' ||
    protoHeader === 'https' ||
    (Array.isArray(protoHeader) && protoHeader.includes('https'));

  const parts = [
    `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function extractAdminToken(req: ApiRequest): string | null {
  const bearer = extractBearerToken(req.headers?.authorization);
  if (bearer) {
    return bearer;
  }
  return readCookieValue(req.headers?.cookie, ADMIN_SESSION_COOKIE_NAME);
}

export function extractAdminTokenCandidates(req: ApiRequest): string[] {
  const candidates: string[] = [];
  const bearer = extractBearerToken(req.headers?.authorization);
  if (bearer) {
    candidates.push(bearer);
  }
  const cookie = readCookieValue(req.headers?.cookie, ADMIN_SESSION_COOKIE_NAME);
  if (cookie && !candidates.includes(cookie)) {
    candidates.push(cookie);
  }
  return candidates;
}

/**
 * Inspeciona as claims `amr` de um JWT já verificado criptograficamente pelo
 * Supabase Auth para impedir que um token temporário de recuperação de senha
 * seja aceito em rotas administrativas.
 */
export function isRecoveryOnlySupabaseJwt(verifiedJwt: string): boolean {
  const parts = verifiedJwt.trim().split('.');
  if (parts.length !== 3 || !parts[1]) {
    return false;
  }
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8'),
    ) as {
      amr?: Array<{ method?: string } | string>;
    };
    if (!Array.isArray(payload.amr) || payload.amr.length === 0) {
      return false;
    }
    const methods = payload.amr
      .map((entry) =>
        typeof entry === 'string'
          ? entry.toLowerCase()
          : typeof entry?.method === 'string'
            ? entry.method.toLowerCase()
            : '',
      )
      .filter(Boolean);
    return methods.includes('recovery') && !methods.includes('password');
  } catch {
    return false;
  }
}

export type PasswordVerification =
  | { readonly ok: true; readonly userId: string; readonly email: string }
  | { readonly ok: false; readonly reason: 'invalid_credentials' | 'email_not_confirmed' };

/**
 * Verifica credenciais de e-mail e senha usando um cliente Supabase efêmero,
 * sem poluir o estado do singleton administrativo (service_role).
 *
 * Distingue credencial inválida de e-mail ainda não confirmado para que o
 * portal possa pedir a confirmação em vez de acusar senha errada.
 */
export async function verifyPasswordWithSupabase(
  email: string,
  password: string,
): Promise<PasswordVerification> {
  const url = (
    process.env.SUPABASE_URL ??
    process.env.VITE_SUPABASE_URL ??
    ''
  ).trim();
  const key = (
    process.env.VITE_SUPABASE_ANON_KEY ??
    process.env.SUPABASE_ANON_KEY ??
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    ''
  ).trim();

  if (!url || !key) {
    return { ok: false, reason: 'invalid_credentials' };
  }

  const ephemeral = createClient<Database>(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  const { data, error } = await ephemeral.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });

  if (error || !data.user) {
    const message = (error?.message ?? '').toLowerCase();
    const unconfirmed =
      message.includes('email not confirmed') ||
      message.includes('email_not_confirmed') ||
      message.includes('not confirmed');
    return { ok: false, reason: unconfirmed ? 'email_not_confirmed' : 'invalid_credentials' };
  }

  return {
    ok: true,
    userId: data.user.id,
    email: data.user.email ?? email.trim().toLowerCase(),
  };
}

export interface VerifiedAdminContext {
  readonly session: AdminSessionPayload;
  readonly profile: {
    readonly id: string;
    readonly role: Extract<UserRole, 'owner' | 'admin'>;
    readonly full_name: string;
    readonly email: string;
    readonly is_active: boolean;
  };
}

export interface RequireAdminRoleOptions {
  /**
   * Permite autenticar administradoras via Bearer JWT do Supabase Auth (validado
   * via supabaseAdmin.auth.getUser + tabela profiles), além do cookie/token 2FA.
   * Padrão: true.
   */
  readonly allowSupabaseJwt?: boolean;
}

/**
 * Valida a sessão administrativa (token 2FA assinado ou Bearer JWT do Supabase
 * Auth) e revalida a role e o status ativo diretamente na tabela `profiles`.
 */
export async function requireAdminRole(
  req: ApiRequest,
  allowedRoles: readonly Extract<UserRole, 'owner' | 'admin'>[],
  options: RequireAdminRoleOptions = {},
): Promise<
  | { readonly ok: true; readonly context: VerifiedAdminContext }
  | { readonly ok: false; readonly status: number; readonly error: string }
> {
  const candidates = extractAdminTokenCandidates(req);
  if (candidates.length === 0) {
    return {
      ok: false,
      status: 401,
      error: 'Sessão administrativa ausente ou expirada. Faça login novamente.',
    };
  }

  const allowSupabaseJwt = options.allowSupabaseJwt !== false;

  // 1) Tenta validar como token de sessão 2FA assinado pelo servidor (cookie ou Bearer)
  let hmacSession: AdminSessionPayload | null = null;
  for (const candidate of candidates) {
    const verified = verifyAdminSession(candidate);
    if (verified) {
      hmacSession = verified;
      break;
    }
  }

  if (hmacSession) {
    if (!allowedRoles.includes(hmacSession.role)) {
      return {
        ok: false,
        status: 403,
        error:
          'Acesso restrito. Esta operação exige permissão exclusiva da proprietária.',
      };
    }

    const supabaseAdmin = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return {
        ok: false,
        status: 503,
        error:
          'Serviço de banco de dados administrativo não configurado no servidor.',
      };
    }

    const { data: profile, error } = await supabaseAdmin
      .from('profiles')
      .select('id, role, full_name, email, is_active')
      .eq('id', hmacSession.sub)
      .maybeSingle();

    if (error || !profile || !profile.is_active) {
      return {
        ok: false,
        status: 403,
        error: 'Perfil administrativo inativo ou não encontrado.',
      };
    }

    if (
      (profile.role !== 'owner' && profile.role !== 'admin') ||
      !allowedRoles.includes(profile.role)
    ) {
      return {
        ok: false,
        status: 403,
        error: 'Permissão insuficiente para executar esta ação.',
      };
    }

    return {
      ok: true,
      context: {
        session: hmacSession,
        profile: {
          id: profile.id,
          role: profile.role,
          full_name: profile.full_name,
          email: profile.email,
          is_active: profile.is_active,
        },
      },
    };
  }

  // 2) Tenta validar como JWT oficial do Supabase Auth (3 partes) com role owner/admin ativa
  if (allowSupabaseJwt) {
    const jwtCandidates = candidates.filter(
      (token) => token.trim().split('.').length === 3,
    );

    if (jwtCandidates.length > 0) {
      const supabaseAdmin = getSupabaseAdmin();
      if (supabaseAdmin) {
        for (const jwt of jwtCandidates) {
          const { data: userData, error: userError } =
            await supabaseAdmin.auth.getUser(jwt);

          if (userError || !userData.user) {
            continue;
          }

          if (isRecoveryOnlySupabaseJwt(jwt)) {
            return {
              ok: false,
              status: 401,
              error:
                'Sessão de recuperação de senha não autoriza acesso administrativo. Conclua a redefinição e faça login novamente.',
            };
          }

          const { data: profile, error: profileError } = await supabaseAdmin
            .from('profiles')
            .select('id, role, full_name, email, is_active')
            .eq('id', userData.user.id)
            .maybeSingle();

          if (profileError || !profile || !profile.is_active) {
            return {
              ok: false,
              status: 403,
              error: 'Perfil administrativo inativo ou não encontrado.',
            };
          }

          if (
            (profile.role !== 'owner' && profile.role !== 'admin') ||
            !allowedRoles.includes(profile.role)
          ) {
            return {
              ok: false,
              status: 403,
              error: 'Permissão insuficiente para executar esta ação.',
            };
          }

          const nowSec = Math.floor(Date.now() / 1000);
          return {
            ok: true,
            context: {
              session: {
                sub: profile.id,
                role: profile.role,
                email: profile.email,
                fullName: profile.full_name,
                iat: nowSec,
                exp: nowSec + 3600,
              },
              profile: {
                id: profile.id,
                role: profile.role,
                full_name: profile.full_name,
                email: profile.email,
                is_active: profile.is_active,
              },
            },
          };
        }
      }
    }
  }

  return {
    ok: false,
    status: 401,
    error: 'Sessão administrativa inválida ou expirada.',
  };
}
