import crypto from 'node:crypto';
import type { UserRole } from '../../src/types/database.ts';

export type AdminSubroute =
  | 'login'
  | 'dashboard'
  | 'agenda'
  | 'crm'
  | 'caixa'
  | 'relatorios'
  | 'estoque'
  | 'fidelizacao'
  | 'avaliacoes'
  | 'metas'
  | 'servicos'
  | 'horarios'
  | 'arquivos'
  | 'notificacoes'
  | 'mensagens'
  | 'moderacao'
  | 'convites'
  | 'aceitar-convite';

export interface AdminSessionPayload {
  readonly sub: string;
  readonly role: Extract<UserRole, 'owner' | 'admin'>;
  readonly email: string;
  readonly fullName: string;
  readonly iat: number;
  readonly exp: number;
}

const SESSION_DURATION_SECONDS = 2 * 60 * 60; // 2 horas

let ephemeralFallbackSecret: string | null = null;

/**
 * Segredo usado para assinar sessões administrativas, hashes de código 2FA e
 * tokens de convite.
 *
 * Importante: cada instância serverless tem memória própria, então um segredo
 * aleatório gerado em tempo de execução invalidaria tokens emitidos por outra
 * instância. Use exclusivamente segredos dedicados do ambiente — nunca derive
 * a partir da SUPABASE_SERVICE_ROLE_KEY.
 */
function getLoginCodeSecret(): string {
  const configured = process.env.ADMIN_LOGIN_CODE_SECRET?.trim();
  if (configured) {
    return configured;
  }

  if (!ephemeralFallbackSecret) {
    ephemeralFallbackSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralFallbackSecret;
}

/**
 * Segredo dedicado para assinar cookies/ tokens de sessão administrativa.
 * Usa ADMIN_SESSION_SECRET; mantém compatibilidade temporária apenas com
 * ADMIN_LOGIN_CODE_SECRET (nunca com a service_role).
 */
function getAdminSessionSecret(): string {
  const configured = process.env.ADMIN_SESSION_SECRET?.trim();
  if (configured) {
    return configured;
  }
  return getLoginCodeSecret();
}

function getInviteSecret(): string {
  return process.env.ADMIN_INVITE_SECRET?.trim() || getLoginCodeSecret();
}

/**
 * Slug do Portal Administrativo Oculto lido estritamente no servidor.
 * Nunca exposto como variável VITE_* no bundle público.
 */
export function getAdminPortalSlug(): string {
  const raw = process.env.ADMIN_PORTAL_SLUG?.trim() || 'gestao-mq-privado';
  return raw.replace(/^\/+|\/+$/g, '') || 'gestao-mq-privado';
}

export function getAppBaseUrl(
  requestHost?: string | string[],
  protocol?: string | string[],
  originHeader?: string | string[],
): string {
  const configured = (
    process.env.APP_BASE_URL ??
    process.env.APP_URL ??
    ''
  ).trim();

  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }

  const vercelUrl = (process.env.VERCEL_URL ?? '').trim();
  if (vercelUrl) {
    const normalized = /^https?:\/\//i.test(vercelUrl)
      ? vercelUrl
      : `https://${vercelUrl}`;
    return normalized.replace(/\/+$/, '');
  }

  const rawOrigin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  if (rawOrigin && /^https?:\/\/[^/\s]+/i.test(rawOrigin.trim())) {
    return rawOrigin.trim().replace(/\/+$/, '');
  }

  const rawHost = Array.isArray(requestHost) ? requestHost[0] : requestHost;
  const rawProto = Array.isArray(protocol) ? protocol[0] : protocol;
  const safeProto = (rawProto || 'https').split(',')[0].trim() || 'https';
  if (rawHost && rawHost.trim()) {
    return `${safeProto}://${rawHost.trim()}`.replace(/\/+$/, '');
  }

  return 'http://localhost:3000';
}

export function resolveAdminPortalRoute(pathname: string): {
  readonly isAdminPortal: boolean;
  readonly subroute: AdminSubroute | null;
} {
  const slug = getAdminPortalSlug();
  const normalized = pathname.trim().replace(/\/+$/, '') || '/';
  const basePath = `/${slug}`;

  if (normalized === basePath) {
    return { isAdminPortal: true, subroute: 'login' };
  }
  if (normalized === `${basePath}/dashboard`) {
    return { isAdminPortal: true, subroute: 'dashboard' };
  }
  if (normalized === `${basePath}/agenda`) {
    return { isAdminPortal: true, subroute: 'agenda' };
  }
  if (
    normalized === `${basePath}/crm` ||
    normalized === `${basePath}/clientes` ||
    normalized === `${basePath}/verificacoes`
  ) {
    return { isAdminPortal: true, subroute: 'crm' };
  }
  if (normalized === `${basePath}/caixa`) {
    return { isAdminPortal: true, subroute: 'caixa' };
  }
  if (normalized === `${basePath}/relatorios`) {
    return { isAdminPortal: true, subroute: 'relatorios' };
  }
  if (normalized === `${basePath}/estoque`) {
    return { isAdminPortal: true, subroute: 'estoque' };
  }
  if (normalized === `${basePath}/fidelizacao`) {
    return { isAdminPortal: true, subroute: 'fidelizacao' };
  }
  if (normalized === `${basePath}/avaliacoes`) {
    return { isAdminPortal: true, subroute: 'avaliacoes' };
  }
  if (normalized === `${basePath}/metas`) {
    return { isAdminPortal: true, subroute: 'metas' };
  }
  if (normalized === `${basePath}/servicos`) {
    return { isAdminPortal: true, subroute: 'servicos' };
  }
  if (normalized === `${basePath}/horarios`) {
    return { isAdminPortal: true, subroute: 'horarios' };
  }
  if (normalized === `${basePath}/arquivos`) {
    return { isAdminPortal: true, subroute: 'arquivos' };
  }
  if (
    normalized === `${basePath}/notificacoes` ||
    normalized.startsWith(`${basePath}/notificacoes/`)
  ) {
    return { isAdminPortal: true, subroute: 'notificacoes' };
  }
  if (
    normalized === `${basePath}/mensagens` ||
    normalized.startsWith(`${basePath}/mensagens/`)
  ) {
    return { isAdminPortal: true, subroute: 'mensagens' };
  }
  if (normalized === `${basePath}/moderacao`) {
    return { isAdminPortal: true, subroute: 'moderacao' };
  }
  if (normalized === `${basePath}/convites`) {
    return { isAdminPortal: true, subroute: 'convites' };
  }
  if (normalized === `${basePath}/aceitar-convite`) {
    return { isAdminPortal: true, subroute: 'aceitar-convite' };
  }

  return { isAdminPortal: false, subroute: null };
}

export function sha256Hex(value: string, pepper = ''): string {
  return crypto
    .createHash('sha256')
    .update(pepper ? `${pepper}:${value}` : value, 'utf8')
    .digest('hex');
}

export function hashLoginCode(code: string): string {
  return sha256Hex(code.trim(), getLoginCodeSecret());
}

export function hashInviteToken(token: string): string {
  return sha256Hex(token.trim(), getInviteSecret());
}

export function hashClientIp(ip: string | undefined): string {
  const normalized = (ip ?? 'unknown').trim() || 'unknown';
  return sha256Hex(normalized, getLoginCodeSecret());
}

export function generateNumericOtp6(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function generateInviteToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function signAdminSession(input: {
  readonly sub: string;
  readonly role: Extract<UserRole, 'owner' | 'admin'>;
  readonly email: string;
  readonly fullName: string;
}): { readonly token: string; readonly expiresAt: string } {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: AdminSessionPayload = {
    ...input,
    iat: nowSec,
    exp: nowSec + SESSION_DURATION_SECONDS,
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  const signature = crypto
    .createHmac('sha256', getAdminSessionSecret())
    .update(encodedPayload, 'utf8')
    .digest('base64url');

  return {
    token: `${encodedPayload}.${signature}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

export function verifyAdminSession(token: string): AdminSessionPayload | null {
  const parts = token.trim().split('.');
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return null;
  }

  const expectedSig = crypto
    .createHmac('sha256', getAdminSessionSecret())
    .update(encodedPayload, 'utf8')
    .digest('base64url');

  if (!timingSafeEqualHex(providedSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as Partial<AdminSessionPayload>;

    if (
      typeof parsed.sub !== 'string' ||
      (parsed.role !== 'owner' && parsed.role !== 'admin') ||
      typeof parsed.email !== 'string' ||
      typeof parsed.fullName !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }

    if (Math.floor(Date.now() / 1000) >= parsed.exp) {
      return null;
    }

    return parsed as AdminSessionPayload;
  } catch {
    return null;
  }
}

export function extractBearerToken(
  authorizationHeader: string | string[] | undefined,
): string | null {
  const header = Array.isArray(authorizationHeader)
    ? authorizationHeader[0]
    : authorizationHeader;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function extractRequestIp(headers: Record<string, string | string[] | undefined>): string {
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0]?.trim() || 'unknown';
  }
  const realIp = headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  return 'unknown';
}
