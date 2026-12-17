import { createHash } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

export interface PersistentRateLimitOptions {
  /** Nome lógico da ação auditada (ex: 'admin_login', 'client_otp_send'). */
  readonly actionName: string;
  /** Identificador do bucket (IP, e-mail normalizado ou user_id). Será hashado com SHA-256 + salt. */
  readonly identifier: string;
  /** Quantidade máxima de hits dentro da janela antes de bloquear. */
  readonly maxHits: number;
  /** Duração da janela de contagem em segundos. */
  readonly windowSeconds: number;
  /** Duração base do bloqueio em segundos (padrão: 900 = 15 minutos). */
  readonly lockSeconds?: number;
  /** Se verdadeiro, aplica lockout progressivo no banco (ex: 15m -> 30m -> 60m). */
  readonly progressive?: boolean;
}

export interface PersistentRateLimitResult {
  readonly allowed: boolean;
  readonly locked: boolean;
  readonly retryAfterSeconds: number;
  readonly remaining: number;
  readonly hitCount: number;
  readonly consecutiveLockouts: number;
  readonly bucketKey: string;
  readonly degraded?: boolean;
}

function getRateLimitSalt(): string {
  const configured =
    process.env.RATE_LIMIT_SALT?.trim() ||
    process.env.TOKEN_ENCRYPTION_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    process.env.ADMIN_LOGIN_CODE_SECRET?.trim();
  if (configured) return configured;
  return 'mq-rate-limit-local-dev-salt';
}

/**
 * Extrai o IP real do requisitante a partir dos headers padrão da Vercel/proxy.
 */
export function extractClientIp(
  headers: Record<string, string | string[] | undefined> | undefined,
): string {
  if (!headers) return 'unknown';
  const forwarded = headers['x-forwarded-for'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (rawForwarded && rawForwarded.trim()) {
    const first = rawForwarded.split(',')[0]?.trim();
    if (first) return first;
  }

  const realIp = headers['x-real-ip'];
  const rawReal = Array.isArray(realIp) ? realIp[0] : realIp;
  if (rawReal && rawReal.trim()) {
    return rawReal.trim();
  }

  return 'unknown';
}

/**
 * Gera chave determinística com SHA-256 + salt do servidor para nunca persistir
 * IPs ou e-mails em texto puro na tabela `security_rate_limits`.
 */
export function hashRateLimitKey(actionName: string, identifier: string): string {
  const normalizedAction = actionName.trim().toLowerCase();
  const normalizedId = identifier.trim().toLowerCase() || 'anonymous';
  const digest = createHash('sha256')
    .update(`${getRateLimitSalt()}:${normalizedAction}:${normalizedId}`)
    .digest('hex');
  return `${normalizedAction}:${digest}`;
}

function normalizeRpcResult(
  raw: unknown,
  bucketKey: string,
  maxHits: number,
  lockSeconds: number,
): PersistentRateLimitResult {
  if (!raw || typeof raw !== 'object') {
    return {
      allowed: true,
      locked: false,
      retryAfterSeconds: 0,
      remaining: maxHits,
      hitCount: 0,
      consecutiveLockouts: 0,
      bucketKey,
      degraded: true,
    };
  }

  const obj = raw as Record<string, unknown>;
  const allowed = obj.allowed !== false;
  const locked = Boolean(obj.locked) || !allowed;
  const retryRaw = Number(obj.retry_after_seconds ?? 0);
  const retryAfterSeconds = locked
    ? Math.max(1, Number.isFinite(retryRaw) && retryRaw > 0 ? Math.ceil(retryRaw) : lockSeconds)
    : 0;
  const remainingRaw = Number(obj.remaining ?? 0);
  const hitRaw = Number(obj.hit_count ?? 0);
  const lockoutsRaw = Number(obj.consecutive_lockouts ?? 0);

  return {
    allowed,
    locked,
    retryAfterSeconds,
    remaining: Number.isFinite(remainingRaw) ? Math.max(0, remainingRaw) : 0,
    hitCount: Number.isFinite(hitRaw) ? Math.max(0, hitRaw) : 0,
    consecutiveLockouts: Number.isFinite(lockoutsRaw) ? Math.max(0, lockoutsRaw) : 0,
    bucketKey,
  };
}

/**
 * Consulta e incrementa atomicamente o bucket persistente no Supabase
 * via RPC `check_and_increment_rate_limit` (service_role).
 */
export async function checkPersistentRateLimit(
  options: PersistentRateLimitOptions,
): Promise<PersistentRateLimitResult> {
  const lockSeconds = options.lockSeconds ?? 900;
  const bucketKey = hashRateLimitKey(options.actionName, options.identifier);
  const supabaseAdmin = getSupabaseAdmin();

  if (!supabaseAdmin) {
    return {
      allowed: true,
      locked: false,
      retryAfterSeconds: 0,
      remaining: options.maxHits,
      hitCount: 0,
      consecutiveLockouts: 0,
      bucketKey,
      degraded: true,
    };
  }

  try {
    const { data, error } = await supabaseAdmin.rpc(
      'check_and_increment_rate_limit',
      {
        p_bucket_key: bucketKey,
        p_action_name: options.actionName,
        p_max_hits: options.maxHits,
        p_window_seconds: options.windowSeconds,
        p_lock_seconds: lockSeconds,
        p_progressive: options.progressive !== false,
      },
    );

    if (error) {
      console.error(
        `[rateLimit] Erro na RPC check_and_increment_rate_limit (${options.actionName}):`,
        error.message,
      );
      return {
        allowed: true,
        locked: false,
        retryAfterSeconds: 0,
        remaining: options.maxHits,
        hitCount: 0,
        consecutiveLockouts: 0,
        bucketKey,
        degraded: true,
      };
    }

    return normalizeRpcResult(data, bucketKey, options.maxHits, lockSeconds);
  } catch (err) {
    console.error(
      `[rateLimit] Falha inesperada ao consultar rate limit (${options.actionName}):`,
      err,
    );
    return {
      allowed: true,
      locked: false,
      retryAfterSeconds: 0,
      remaining: options.maxHits,
      hitCount: 0,
      consecutiveLockouts: 0,
      bucketKey,
      degraded: true,
    };
  }
}

/**
 * Limpa o bucket no banco após conclusão legítima (ex.: 2FA confirmado).
 */
export async function resetPersistentRateLimit(
  actionName: string,
  identifier: string,
): Promise<void> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return;
  const bucketKey = hashRateLimitKey(actionName, identifier);
  try {
    await supabaseAdmin.rpc('reset_rate_limit_bucket', {
      p_bucket_key: bucketKey,
    });
  } catch {
    // Melhor esforço — nunca bloqueia o login após 2FA validado
  }
}

export function formatRetryWaitPtBr(retryAfterSeconds: number): string {
  const secs = Math.max(1, Math.ceil(retryAfterSeconds));
  if (secs < 60) {
    return `${secs} segundo${secs === 1 ? '' : 's'}`;
  }
  const mins = Math.ceil(secs / 60);
  if (mins < 60) {
    return `${mins} minuto${mins === 1 ? '' : 's'}`;
  }
  const hours = Math.ceil(mins / 60);
  return `${hours} hora${hours === 1 ? '' : 's'}`;
}

export function sendRateLimitExceeded(
  res: ApiResponse,
  retryAfterSeconds: number,
  customMessage?: string,
): void {
  const safeRetry = Math.max(1, Math.ceil(retryAfterSeconds));
  res.setHeader('Retry-After', String(safeRetry));
  res.status(429).json({
    ok: false,
    code: 'rate_limit_exceeded',
    retryAfterSeconds: safeRetry,
    error:
      customMessage ??
      `Muitas tentativas em sequência. Por segurança, aguarde ${formatRetryWaitPtBr(safeRetry)} e tente novamente.`,
  });
}

/**
 * Executa um ou mais buckets persistentes de rate limit e, se qualquer um bloquear,
 * responde automaticamente HTTP 429 com header `Retry-After` e retorna `false`.
 */
export async function enforcePersistentRateLimits(
  res: ApiResponse,
  checks: readonly PersistentRateLimitOptions[],
  customMessage?: string,
): Promise<boolean> {
  for (const check of checks) {
    const result = await checkPersistentRateLimit(check);
    if (!result.allowed) {
      sendRateLimitExceeded(res, result.retryAfterSeconds, customMessage);
      return false;
    }
  }
  return true;
}

export function extractIpFromRequest(req: ApiRequest): string {
  return extractClientIp(req.headers);
}
