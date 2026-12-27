import type { ApiRequest, ApiResponse } from '../../server/lib/http.ts';

export const APP_CSRF_HEADER_NAME = 'x-requested-with';
export const APP_CSRF_HEADER_VALUE = 'MQ-App';

const MUTABLE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface OriginGuardOptions {
  /** Exige `X-Requested-With: MQ-App` em chamadas mutáveis originadas do navegador (padrão: true). */
  readonly requireRequestedWith?: boolean;
  /** Permite bypass de origem/CSRF quando o header de segredo interno/cron estiver válido. */
  readonly hasValidServerSecret?: boolean;
  /** Se verdadeiro, aplica validação mesmo em rotas GET/HEAD (padrão: false, apenas métodos mutáveis). */
  readonly enforceOnSafeMethods?: boolean;
}

export interface OriginGuardCheckResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

function getHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string {
  if (!headers) return '';
  const direct = headers[name] ?? headers[name.toLowerCase()];
  const value = Array.isArray(direct) ? direct[0] : direct;
  return typeof value === 'string' ? value.trim() : '';
}

export function isProductionRuntime(): boolean {
  return (
    process.env.VERCEL === '1' ||
    process.env.NODE_ENV === 'production'
  );
}

function normalizeOriginUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return null;
  }
}

function collectAllowedOrigins(req: ApiRequest): Set<string> {
  const allowed = new Set<string>();

  // URLs de deployment/preview da Vercel nunca são usadas como origem
  // confiável: chamadas vindas de um preview continuam aceitas pela origem
  // da própria requisição (host abaixo), sem depender do host protegido
  // pelo login SSO.
  const envCandidates = [
    process.env.PUBLIC_APP_URL,
    process.env.APP_BASE_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VITE_APP_BASE_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '',
  ];

  for (const candidate of envCandidates) {
    if (!candidate) continue;
    const normalized = normalizeOriginUrl(
      candidate.startsWith('http://') || candidate.startsWith('https://')
        ? candidate
        : `https://${candidate}`,
    );
    if (normalized) allowed.add(normalized);
  }

  const host =
    getHeader(req.headers, 'x-forwarded-host') ||
    getHeader(req.headers, 'host');
  const proto = getHeader(req.headers, 'x-forwarded-proto') || 'https';
  if (host) {
    const hostOrigin = normalizeOriginUrl(`${proto}://${host}`);
    if (hostOrigin) allowed.add(hostOrigin);
    if (proto !== 'https') {
      const httpsOrigin = normalizeOriginUrl(`https://${host}`);
      if (httpsOrigin) allowed.add(httpsOrigin);
    }
  }

  return allowed;
}

/**
 * Verifica proteção estrita de Origin / Referer + header anti-CSRF `X-Requested-With: MQ-App`
 * para requisições mutáveis (`POST`, `PUT`, `PATCH`, `DELETE`).
 */
export function evaluateOriginAndCsrf(
  req: ApiRequest,
  options: OriginGuardOptions = {},
): OriginGuardCheckResult {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!options.enforceOnSafeMethods && !MUTABLE_METHODS.has(method)) {
    return { allowed: true };
  }

  if (options.hasValidServerSecret) {
    return { allowed: true };
  }

  const prod = isProductionRuntime();
  const originHeader = getHeader(req.headers, 'origin');
  const refererHeader = getHeader(req.headers, 'referer');
  const requestedWith = getHeader(req.headers, APP_CSRF_HEADER_NAME);
  const allowedOrigins = collectAllowedOrigins(req);

  const parsedOrigin = originHeader ? normalizeOriginUrl(originHeader) : null;
  const parsedReferer = refererHeader ? normalizeOriginUrl(refererHeader) : null;
  const candidateOrigin = parsedOrigin ?? parsedReferer;

  if (prod) {
    if (!candidateOrigin) {
      return {
        allowed: false,
        reason: 'Cabeçalho Origin/Referer obrigatório ausente.',
      };
    }

    if (allowedOrigins.size > 0 && !allowedOrigins.has(candidateOrigin)) {
      return {
        allowed: false,
        reason: 'Origem da requisição não autorizada.',
      };
    }

    if (
      options.requireRequestedWith !== false &&
      requestedWith !== APP_CSRF_HEADER_VALUE
    ) {
      return {
        allowed: false,
        reason: 'Cabeçalho de proteção CSRF ausente ou inválido.',
      };
    }
  } else {
    // Em ambiente local/dev: bloqueia apenas origens explicitamente divergentes
    if (
      candidateOrigin &&
      allowedOrigins.size > 0 &&
      !allowedOrigins.has(candidateOrigin)
    ) {
      try {
        const parsed = new URL(candidateOrigin);
        const isLocal =
          parsed.hostname === 'localhost' ||
          parsed.hostname === '127.0.0.1';
        if (!isLocal) {
          return {
            allowed: false,
            reason: 'Origem externa não autorizada.',
          };
        }
      } catch {
        return {
          allowed: false,
          reason: 'Origem inválida.',
        };
      }
    }
  }

  return { allowed: true };
}

/**
 * Middleware helper: se a verificação falhar, responde HTTP 403 e retorna `false`.
 */
export function enforceOriginAndCsrf(
  req: ApiRequest,
  res: ApiResponse,
  options: OriginGuardOptions = {},
): boolean {
  const verdict = evaluateOriginAndCsrf(req, options);
  if (!verdict.allowed) {
    res.status(403).json({
      ok: false,
      code: 'origin_csrf_rejected',
      error: 'Requisição bloqueada pela política de segurança de origem.',
    });
    return false;
  }
  return true;
}
