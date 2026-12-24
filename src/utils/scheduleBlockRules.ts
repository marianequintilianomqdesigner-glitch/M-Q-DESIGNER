/**
 * Regras determinísticas de expiração e filtragem para bloqueios de agenda
 * e bloqueios temporários de conta de clientes.
 *
 * Alinhado 100% à migração Supabase `20261223150000_exclusao_automatica_bloqueios_vencidos.sql`:
 * - Fuso horário padrão do estúdio: `America/Porto_Velho` (nunca `toISOString().slice(0, 10)`).
 * - Um bloqueio de agenda é considerado encerrado quando sua data final (`end_date` / `block_date` / `start_date`)
 *   for estritamente menor que `studioTodayYmd` (`YYYY-MM-DD`).
 * - Bloqueios recorrentes semanais (`is_recurring === true`) nunca expiram por data.
 * - Bloqueios de HOJE (`=== studioTodayYmd`) e FUTUROS (`> studioTodayYmd`) permanecem ativos.
 */

export const STUDIO_TIMEZONE_DEFAULT = 'America/Porto_Velho';

export const EXPIRED_BLOCK_ERROR_MESSAGE =
  'Não é possível bloquear uma data que já foi encerrada.';

export const AUTO_CLEANUP_BLOCKS_NOTICE =
  'Bloqueios com data encerrada são excluídos automaticamente pelo sistema.';

export const SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS = [
  'schedule_blocks',
  'agenda_grid',
  'day_slots',
  'appointments',
  'admin:agenda',
  'client:booking',
  'slots:',
] as const;

export interface ScheduleBlockLike {
  readonly block_date?: string | null;
  readonly blockDate?: string | null;
  readonly start_date?: string | null;
  readonly startDate?: string | null;
  readonly end_date?: string | null;
  readonly endDate?: string | null;
  readonly is_recurring?: boolean | null;
  readonly isRecurring?: boolean | null;
}

const ISO_YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Retorna a data atual (`YYYY-MM-DD`) no fuso horário local do estúdio (`America/Porto_Velho`).
 * Se `serverToday` vier preenchido do servidor no formato `YYYY-MM-DD`, usa-o como fonte autoritativa.
 * Nunca utiliza `Date.prototype.toISOString().slice(0, 10)` (UTC).
 */
export function getStudioTodayYmd(
  serverToday?: string | null,
  studioTimezone: string = STUDIO_TIMEZONE_DEFAULT,
  referenceDate: Date = new Date(),
): string {
  if (typeof serverToday === 'string') {
    const candidate = serverToday.trim().slice(0, 10);
    if (ISO_YMD_REGEX.test(candidate)) {
      return candidate;
    }
  }

  const safeTz =
    typeof studioTimezone === 'string' && studioTimezone.trim().length > 0
      ? studioTimezone.trim()
      : STUDIO_TIMEZONE_DEFAULT;

  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: safeTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(referenceDate);
    if (ISO_YMD_REGEX.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback para o fuso oficial do estúdio caso o timezone informado seja inválido
    try {
      const fallbackFormatted = new Intl.DateTimeFormat('en-CA', {
        timeZone: STUDIO_TIMEZONE_DEFAULT,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(referenceDate);
      if (ISO_YMD_REGEX.test(fallbackFormatted)) {
        return fallbackFormatted;
      }
    } catch {
      // Último fallback seguro usando partes locais
    }
  }

  const year = referenceDate.getFullYear();
  const month = String(referenceDate.getMonth() + 1).padStart(2, '0');
  const day = String(referenceDate.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Extrai a data final (`YYYY-MM-DD`) de um bloqueio de agenda, suportando formatos
 * snake_case (banco/RPC) e camelCase (frontend).
 */
export function resolveScheduleBlockFinalDate(
  block: ScheduleBlockLike | null | undefined,
): string | null {
  if (!block) return null;
  const raw =
    block.end_date ??
    block.endDate ??
    block.block_date ??
    block.blockDate ??
    block.start_date ??
    block.startDate ??
    null;
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().slice(0, 10);
  return ISO_YMD_REGEX.test(normalized) ? normalized : null;
}

/**
 * Retorna `true` se o bloqueio de agenda já teve sua data final encerrada (`finalDate < studioTodayYmd`).
 * - Bloqueios recorrentes (`is_recurring === true` ou `isRecurring === true`) retornam `false`.
 * - Bloqueios sem data válida retornam `false` (não descarta registros estruturais por engano).
 * - Bloqueios de HOJE (`finalDate === studioTodayYmd`) e FUTUROS (`finalDate > studioTodayYmd`) retornam `false`.
 */
export function isScheduleBlockExpired(
  block: ScheduleBlockLike | null | undefined,
  studioTodayYmd: string,
): boolean {
  if (!block) return false;
  if (block.is_recurring === true || block.isRecurring === true) {
    return false;
  }

  const todayYmd =
    typeof studioTodayYmd === 'string'
      ? studioTodayYmd.trim().slice(0, 10)
      : '';
  if (!ISO_YMD_REGEX.test(todayYmd)) {
    return false;
  }

  const finalDate = resolveScheduleBlockFinalDate(block);
  if (!finalDate) {
    return false;
  }

  return finalDate < todayYmd;
}

/**
 * Filtra uma coleção de bloqueios mantendo apenas os bloqueios ativos (hoje, futuros ou recorrentes).
 */
export function filterActiveScheduleBlocks<T extends ScheduleBlockLike>(
  blocks: readonly T[] | null | undefined,
  studioTodayYmd: string,
): T[] {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return [];
  }
  return blocks.filter((block) => !isScheduleBlockExpired(block, studioTodayYmd));
}

/**
 * Verifica se a data final (ou única) escolhida para criar um novo bloqueio já está encerrada.
 */
export function isScheduleBlockDraftInPast(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  studioTodayYmd: string,
): boolean {
  const todayYmd =
    typeof studioTodayYmd === 'string'
      ? studioTodayYmd.trim().slice(0, 10)
      : '';
  if (!ISO_YMD_REGEX.test(todayYmd)) {
    return false;
  }

  const normalizedEnd =
    typeof endDate === 'string' && endDate.trim().length > 0
      ? endDate.trim().slice(0, 10)
      : typeof startDate === 'string'
        ? startDate.trim().slice(0, 10)
        : '';

  if (!ISO_YMD_REGEX.test(normalizedEnd)) {
    return false;
  }

  return normalizedEnd < todayYmd;
}

/**
 * Verifica se um bloqueio temporário de conta de cliente já venceu em relação a `nowMs`.
 */
export function isTemporaryClientBlockExpired(
  accountStatus: string | null | undefined,
  blockedUntil: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const normalizedStatus = String(accountStatus ?? '')
    .trim()
    .toLowerCase();
  if (
    normalizedStatus !== 'blocked_temporary' &&
    normalizedStatus !== 'blocked'
  ) {
    return false;
  }
  if (!blockedUntil || typeof blockedUntil !== 'string') {
    return false;
  }
  const expiresAtMs = new Date(blockedUntil).getTime();
  if (!Number.isFinite(expiresAtMs)) {
    return false;
  }
  return expiresAtMs <= nowMs;
}

/**
 * Resolve o status efetivo da conta de um cliente na interface.
 * Se o cache ainda mostrar `blocked_temporary` com `blockedUntil` já vencido,
 * trata visualmente como `active` e sinaliza `isExpiredTemporaryBlock: true`
 * para revalidação silenciosa no banco.
 */
export function resolveEffectiveClientAccountStatus(
  accountStatus: string | null | undefined,
  blockedUntil: string | null | undefined,
  nowMs: number = Date.now(),
): {
  readonly status: string;
  readonly isExpiredTemporaryBlock: boolean;
} {
  const normalizedStatus =
    String(accountStatus ?? 'active')
      .trim()
      .toLowerCase() || 'active';

  if (isTemporaryClientBlockExpired(normalizedStatus, blockedUntil, nowMs)) {
    return {
      status: 'active',
      isExpiredTemporaryBlock: true,
    };
  }

  return {
    status: normalizedStatus,
    isExpiredTemporaryBlock: false,
  };
}
