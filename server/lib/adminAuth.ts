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

function isProductionEnv(): boolean {
  return (
    process.env.VERCEL === '1' ||
    process.env.NODE_ENV === 'production'
  );
}

/**
 * Segredo dedicado para hashes de código 2FA administrativo.
 * Em produção, falha fechado se ADMIN_LOGIN_CODE_SECRET estiver ausente —
 * jamais deriva da SUPABASE_SERVICE_ROLE_KEY.
 */
function getLoginCodeSecret(): string {
  const configured = process.env.ADMIN_LOGIN_CODE_SECRET?.trim();
  if (configured) {
    return configured;
  }

  if (isProductionEnv()) {
    throw new Error('ADMIN_LOGIN_CODE_SECRET_MISSING');
  }

  if (!ephemeralFallbackSecret) {
    ephemeralFallbackSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralFallbackSecret;
}

/**
 * Segredo exclusivo para assinar cookies/tokens de sessão administrativa.
 * Usa exclusivamente ADMIN_SESSION_SECRET (em produção falha fechado se ausente,
 * sem fallback para ADMIN_LOGIN_CODE_SECRET nem SUPABASE_SERVICE_ROLE_KEY).
 */
function getAdminSessionSecret(): string {
  const configured = process.env.ADMIN_SESSION_SECRET?.trim();
  if (configured) {
    return configured;
  }

  if (isProductionEnv()) {
    throw new Error('ADMIN_SESSION_SECRET_MISSING');
  }

  if (!ephemeralFallbackSecret) {
    ephemeralFallbackSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralFallbackSecret;
}

export function isAdminSessionSecretConfigured(): boolean {
  return Boolean(process.env.ADMIN_SESSION_SECRET?.trim()) || !isProductionEnv();
}

function getInviteSecret(): string {
  return process.env.ADMIN_INVITE_SECRET?.trim() || getLoginCodeSecret();
}

/**
 * Slug do Portal Administrativo Oculto lido estritamente no servidor.
 * Em produção, falha fechado (retorna string vazia) se ADMIN_PORTAL_SLUG não estiver configurada.
 * Jamais usa fallback previsível em produção.
 */
export function getAdminPortalSlug(): string {
  const raw = process.env.ADMIN_PORTAL_SLUG?.trim();
  if (raw) {
    return raw.replace(/^\/+|\/+$/g, '');
  }
  if (isProductionEnv()) {
    return '';
  }
  return 'gestao-mq-privado';
}

export function isAdminPortalSlugConfigured(): boolean {
  return getAdminPortalSlug().length > 0;
}

function timingSafeStringMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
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
  if (!slug) {
    return { isAdminPortal: false, subroute: null };
  }

  const normalized = pathname.trim().replace(/\/+$/, '') || '/';
  const segments = normalized.split('/').filter(Boolean);
  const firstSegment = segments[0] ?? '';

  if (!firstSegment || !timingSafeStringMatch(firstSegment, slug)) {
    return { isAdminPortal: false, subroute: null };
  }

  const restPath = segments.slice(1).join('/');

  if (restPath === '') {
    return { isAdminPortal: true, subroute: 'login' };
  }
  if (restPath === 'dashboard') {
    return { isAdminPortal: true, subroute: 'dashboard' };
  }
  if (restPath === 'agenda') {
    return { isAdminPortal: true, subroute: 'agenda' };
  }
  if (
    restPath === 'crm' ||
    restPath === 'clientes' ||
    restPath === 'verificacoes'
  ) {
    return { isAdminPortal: true, subroute: 'crm' };
  }
  if (restPath === 'caixa') {
    return { isAdminPortal: true, subroute: 'caixa' };
  }
  if (restPath === 'relatorios') {
    return { isAdminPortal: true, subroute: 'relatorios' };
  }
  if (restPath === 'estoque') {
    return { isAdminPortal: true, subroute: 'estoque' };
  }
  if (restPath === 'fidelizacao') {
    return { isAdminPortal: true, subroute: 'fidelizacao' };
  }
  if (restPath === 'avaliacoes') {
    return { isAdminPortal: true, subroute: 'avaliacoes' };
  }
  if (restPath === 'metas') {
    return { isAdminPortal: true, subroute: 'metas' };
  }
  if (restPath === 'servicos') {
    return { isAdminPortal: true, subroute: 'servicos' };
  }
  if (restPath === 'horarios') {
    return { isAdminPortal: true, subroute: 'horarios' };
  }
  if (restPath === 'arquivos') {
    return { isAdminPortal: true, subroute: 'arquivos' };
  }
  if (
    restPath === 'notificacoes' ||
    restPath.startsWith('notificacoes/')
  ) {
    return { isAdminPortal: true, subroute: 'notificacoes' };
  }
  if (
    restPath === 'mensagens' ||
    restPath.startsWith('mensagens/')
  ) {
    return { isAdminPortal: true, subroute: 'mensagens' };
  }
  if (restPath === 'moderacao') {
    return { isAdminPortal: true, subroute: 'moderacao' };
  }
  if (restPath === 'convites') {
    return { isAdminPortal: true, subroute: 'convites' };
  }
  if (restPath === 'aceitar-convite') {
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

  let sessionSecret: string;
  try {
    sessionSecret = getAdminSessionSecret();
  } catch {
    return null;
  }

  const expectedSig = crypto
    .createHmac('sha256', sessionSecret)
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
