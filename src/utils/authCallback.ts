/**
 * Regras puras para roteamento de callbacks de e-mail do Supabase Auth
 * e normalização segura das perguntas de verificação de titularidade.
 */

import { stripDigits } from './validators.ts';

export type EmailAuthActionType =
  | 'signup'
  | 'recovery'
  | 'email_change'
  | 'magiclink'
  | 'invite';

export interface ParsedAuthCallback {
  readonly actionType: EmailAuthActionType;
  readonly pathname: string;
  readonly tokenHash: string | null;
  readonly code: string | null;
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly errorCode: string | null;
  readonly errorDescription: string | null;
  readonly originHint: 'admin' | 'client' | null;
  readonly hasVerificationCredential: boolean;
}

const ROUTE_TO_ACTION: Readonly<Record<string, EmailAuthActionType>> = {
  '/auth/confirmar-cadastro': 'signup',
  '/auth/redefinir-senha': 'recovery',
  '/auth/confirmar-email': 'email_change',
  '/auth/acesso-magico': 'magiclink',
  '/auth/convite': 'invite',
};

export const AUTH_ACTION_ROUTES: Readonly<Record<EmailAuthActionType, string>> = {
  signup: '/auth/confirmar-cadastro',
  recovery: '/auth/redefinir-senha',
  email_change: '/auth/confirmar-email',
  magiclink: '/auth/acesso-magico',
  invite: '/auth/convite',
};

export function normalizePathname(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed) return '/';
  const cleaned = trimmed.replace(/\/+$/, '');
  return cleaned || '/';
}

export function isAuthCallbackPathname(pathname: string): boolean {
  const normalized = normalizePathname(pathname).toLowerCase();
  return Object.prototype.hasOwnProperty.call(ROUTE_TO_ACTION, normalized);
}

export function normalizeEmailAuthActionType(
  raw: string | null | undefined,
): EmailAuthActionType | null {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'signup' || value === 'email') return 'signup';
  if (value === 'recovery') return 'recovery';
  if (
    value === 'email_change' ||
    value === 'email_change_new' ||
    value === 'email_change_current'
  ) {
    return 'email_change';
  }
  if (value === 'magiclink') return 'magiclink';
  if (value === 'invite') return 'invite';
  return null;
}

function parseHashParams(hash: string): URLSearchParams {
  const cleaned = hash.replace(/^#/, '').trim();
  if (!cleaned || !cleaned.includes('=')) {
    return new URLSearchParams();
  }
  return new URLSearchParams(cleaned);
}

/**
 * Identifica se a URL atual corresponde a uma tela dedicada de retorno de e-mail
 * (`/auth/*`) ou a um callback direto do Supabase Auth na raiz (`?token_hash=`,
 * `?code=`, `#access_token=`, `#error=`).
 */
export function parseAuthCallbackFromLocation(
  pathname: string,
  search: string,
  hash: string,
): ParsedAuthCallback | null {
  const normalizedPath = normalizePathname(pathname).toLowerCase();
  const routeAction = ROUTE_TO_ACTION[normalizedPath] ?? null;

  const searchParams = new URLSearchParams(search);
  const hashParams = parseHashParams(hash);

  const tokenHash =
    searchParams.get('token_hash')?.trim() ||
    hashParams.get('token_hash')?.trim() ||
    null;
  const code =
    searchParams.get('code')?.trim() ||
    hashParams.get('code')?.trim() ||
    null;
  const accessToken = hashParams.get('access_token')?.trim() || null;
  const refreshToken = hashParams.get('refresh_token')?.trim() || null;
  const errorCode =
    searchParams.get('error_code')?.trim() ||
    searchParams.get('error')?.trim() ||
    hashParams.get('error_code')?.trim() ||
    hashParams.get('error')?.trim() ||
    null;
  const errorDescription =
    searchParams.get('error_description')?.trim() ||
    hashParams.get('error_description')?.trim() ||
    null;

  const rawType =
    searchParams.get('type') ??
    hashParams.get('type') ??
    null;
  const parsedType = normalizeEmailAuthActionType(rawType);

  const rawOrigin = searchParams.get('origin')?.trim().toLowerCase();
  const originHint: 'admin' | 'client' | null =
    rawOrigin === 'admin' ? 'admin' : rawOrigin === 'client' ? 'client' : null;

  const hasVerificationCredential = Boolean(
    tokenHash || code || accessToken,
  );

  if (routeAction) {
    return {
      actionType: parsedType ?? routeAction,
      pathname: normalizedPath,
      tokenHash,
      code,
      accessToken,
      refreshToken,
      errorCode,
      errorDescription,
      originHint,
      hasVerificationCredential,
    };
  }

  // Na raiz, somente intercepta se houver parâmetro explícito de callback de e-mail
  const hasRootAuthSignal = Boolean(
    (tokenHash && parsedType) ||
      code ||
      (accessToken && parsedType) ||
      (errorCode && (errorDescription || parsedType)),
  );

  if (!hasRootAuthSignal) {
    return null;
  }

  return {
    actionType: parsedType ?? 'recovery',
    pathname: normalizedPath,
    tokenHash,
    code,
    accessToken,
    refreshToken,
    errorCode,
    errorDescription,
    originHint,
    hasVerificationCredential,
  };
}

/**
 * Detecta placeholders técnicos gerados quando o perfil foi criado sem CPF/telefone.
 */
export function isPendingPlaceholder(value: string | null | undefined): boolean {
  const cleaned = (value ?? '').trim();
  if (!cleaned) return true;
  return cleaned.toUpperCase().startsWith('PENDENTE-');
}

/**
 * Normaliza nome para comparação segura sem diferenciar acentos ou maiúsculas.
 */
export function normalizeIdentityName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractFirstName(fullName: string): string {
  const normalized = normalizeIdentityName(fullName);
  return normalized.split(' ')[0] ?? '';
}

export function matchesFirstName(
  storedFullName: string,
  candidateInput: string,
): boolean {
  const expected = extractFirstName(storedFullName);
  const provided = extractFirstName(candidateInput);
  if (expected.length < 2 || provided.length < 2) {
    return false;
  }
  return expected === provided;
}

export function extractLast4Digits(value: string): string {
  const digits = stripDigits(value);
  if (digits.length < 4) return '';
  return digits.slice(-4);
}

/**
 * Dica mascarada de CPF: revela apenas os 2 primeiros dígitos para
 * reconhecimento do titular sem expor o número completo.
 */
export function buildMaskedCpfHint(cpf: string): string | null {
  if (isPendingPlaceholder(cpf)) return null;
  const digits = stripDigits(cpf);
  if (digits.length !== 11) return null;
  return `${digits.slice(0, 2)}*.***.***-**`;
}

/**
 * Dica mascarada de telefone: revela apenas o DDD e oculta completamente
 * os últimos 4 dígitos (que são a resposta da pergunta de segurança).
 */
export function buildMaskedPhoneHint(phone: string): string | null {
  if (isPendingPlaceholder(phone)) return null;
  const digits = stripDigits(phone);
  if (digits.length < 8) return null;
  const localDigits =
    digits.length > 11 && digits.startsWith('55') ? digits.slice(2) : digits;
  const ddd = localDigits.length >= 10 ? localDigits.slice(0, 2) : '**';
  return `(${ddd}) *****-••••`;
}

/**
 * Dica mascarada do primeiro nome (para contas administrativas):
 * exibe somente a inicial maiúscula seguida de asteriscos.
 */
export function buildMaskedFirstNameHint(fullName: string): string | null {
  const first = extractFirstName(fullName);
  if (first.length < 2) return null;
  return `${first[0].toUpperCase()}${'*'.repeat(Math.min(6, first.length - 1))}`;
}

export function buildMaskedEmailHint(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const prefix = local.length <= 2 ? local[0] ?? '*' : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}
