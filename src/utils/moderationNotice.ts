import { formatDateTimeManausPtBr } from './notificationMetadataFormatter.ts';

export type ModerationNoticeStatus =
  | 'blocked_temporary'
  | 'blocked_indefinite'
  | 'banned';

export interface ModerationNoticePayload {
  readonly status: ModerationNoticeStatus;
  readonly reason: string | null;
  readonly violatedClause: string | null;
  readonly blockedUntil: string | null;
  readonly remainingDays: number | null;
  readonly message: string | null;
}

export interface ModerationNoticePresentation {
  readonly status: ModerationNoticeStatus;
  readonly badgeLabel: string;
  readonly title: string;
  readonly body: string;
  readonly periodLine: string | null;
  readonly reason: string | null;
  readonly violatedClause: string | null;
  readonly contactNote: string;
  readonly buttonLabel: string;
}

export interface SignupIdentityRestrictionResult {
  readonly allowed: boolean;
  readonly restrictionKind: 'none' | 'blocked' | 'banned';
  readonly matchedFields: readonly string[];
  readonly respectfulMessage: string | null;
  readonly reason: string | null;
  readonly violatedClause: string | null;
  readonly blockedUntil: string | null;
  readonly remainingDays: number | null;
}

export interface PreregistrationPhoneRestrictionResult {
  readonly hasRestriction: boolean;
  readonly restrictionKind: 'none' | 'blocked' | 'banned';
  readonly clientId: string | null;
  readonly clientName: string | null;
  readonly blockType: 'temporary' | 'indefinite' | null;
  readonly blockedUntil: string | null;
  readonly remainingDays: number | null;
  readonly reason: string | null;
  readonly violatedClause: string | null;
  readonly message: string | null;
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readCleanString(obj: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

function readCleanNumber(obj: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() !== '') {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function normalizeModerationStatus(
  raw: string | null,
  blockedUntil: string | null,
): ModerationNoticeStatus | null {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'banned' || s === 'banido' || s === 'banida') {
    return 'banned';
  }
  if (s === 'blocked_temporary' || s === 'temporary' || s === 'block_temporary') {
    return 'blocked_temporary';
  }
  if (s === 'blocked_indefinite' || s === 'indefinite' || s === 'block_indefinite') {
    return 'blocked_indefinite';
  }
  if (s === 'blocked' || s === 'bloqueado' || s === 'bloqueada') {
    return blockedUntil ? 'blocked_temporary' : 'blocked_indefinite';
  }
  return null;
}

/**
 * Interpreta o retorno de `check_client_login_moderation_status`, de respostas HTTP 403
 * `{ code: 'ACCOUNT_MODERATED', ... }` ou de um `profile` com `account_status` moderado.
 */
export function parseModerationStatusPayload(
  raw: unknown,
): ModerationNoticePayload | null {
  const obj = asObj(raw);
  if (Object.keys(obj).length === 0) return null;

  const isExplicitlyAllowed =
    obj.allowed === true &&
    obj.is_moderated !== true &&
    obj.moderated !== true &&
    obj.code !== 'ACCOUNT_MODERATED';
  if (isExplicitlyAllowed) return null;

  const blockedUntil = readCleanString(obj, 'blocked_until', 'blockedUntil');
  const rawStatus = readCleanString(
    obj,
    'moderation_status',
    'moderationStatus',
    'account_status',
    'accountStatus',
    'status',
  );
  const status = normalizeModerationStatus(rawStatus, blockedUntil);
  if (!status) return null;

  if (status === 'blocked_temporary' && blockedUntil) {
    const endMs = new Date(blockedUntil).getTime();
    if (!Number.isNaN(endMs) && endMs <= Date.now()) {
      return null;
    }
  }

  let remainingDays = readCleanNumber(
    obj,
    'remaining_days',
    'remainingDays',
    'duration_days',
    'days',
  );
  if (remainingDays === null && status === 'blocked_temporary' && blockedUntil) {
    const endMs = new Date(blockedUntil).getTime();
    if (!Number.isNaN(endMs) && endMs > Date.now()) {
      remainingDays = Math.max(
        1,
        Math.ceil((endMs - Date.now()) / (24 * 60 * 60 * 1000)),
      );
    }
  }

  return {
    status,
    reason: readCleanString(
      obj,
      'reason',
      'block_reason',
      'ban_reason',
      'clause_title',
      'clauseTitle',
    ),
    violatedClause: readCleanString(
      obj,
      'violated_clause',
      'violatedClause',
      'clause_code',
      'clauseCode',
      'blocked_clause_code',
    ),
    blockedUntil,
    remainingDays: remainingDays !== null ? Math.max(1, Math.ceil(remainingDays)) : null,
    message: readCleanString(obj, 'message', 'respectful_message', 'respectfulMessage'),
  };
}

/**
 * Gera os textos respeitosos e claros exibidos no `ModerationNoticeModal`.
 */
export function buildModerationNoticePresentation(
  payload: ModerationNoticePayload,
): ModerationNoticePresentation {
  if (payload.status === 'blocked_temporary') {
    const days = payload.remainingDays;
    const formattedUntil = payload.blockedUntil
      ? formatDateTimeManausPtBr(payload.blockedUntil)
      : null;

    let periodLine: string | null = null;
    if (days !== null && formattedUntil) {
      periodLine = `Período de bloqueio: ${days} ${days === 1 ? 'dia' : 'dias'} — liberação prevista em ${formattedUntil}`;
    } else if (formattedUntil) {
      periodLine = `Liberação prevista em ${formattedUntil}`;
    } else if (days !== null) {
      periodLine = `Período de bloqueio: ${days} ${days === 1 ? 'dia' : 'dias'}`;
    }

    return {
      status: 'blocked_temporary',
      badgeLabel: 'Suspensão Temporária',
      title: 'Acesso temporariamente suspenso',
      body:
        payload.message ||
        'Informamos com respeito que o acesso à sua conta encontra-se temporariamente suspenso pela administração do estúdio. Seu histórico e informações permanecem preservados.',
      periodLine,
      reason: payload.reason,
      violatedClause: payload.violatedClause,
      contactNote:
        'Caso tenha dúvidas ou precise de esclarecimentos, entre em contato diretamente com a administração do estúdio Mariane Quintiliano.',
      buttonLabel: 'Entendi',
    };
  }

  if (payload.status === 'blocked_indefinite') {
    return {
      status: 'blocked_indefinite',
      badgeLabel: 'Suspensão por Tempo Indeterminado',
      title: 'Acesso suspenso por tempo indeterminado',
      body:
        payload.message ||
        'Informamos com respeito que o acesso à sua conta está suspenso por tempo indeterminado pela administração do estúdio. Seu histórico permanece preservado.',
      periodLine: null,
      reason: payload.reason,
      violatedClause: payload.violatedClause,
      contactNote:
        'Para solicitar revisão ou obter mais informações, entre em contato diretamente com a administração do estúdio Mariane Quintiliano.',
      buttonLabel: 'Entendi',
    };
  }

  return {
    status: 'banned',
    badgeLabel: 'Conta Desativada',
    title: 'Conta desativada permanentemente',
    body:
      payload.message ||
      'Informamos que esta conta foi banida permanentemente pela administração e não possui mais acesso à plataforma.',
    periodLine: null,
    reason: payload.reason,
    violatedClause: payload.violatedClause,
    contactNote:
      'Em caso de dúvidas formais sobre este encerramento, entre em contato com a administração do estúdio Mariane Quintiliano.',
    buttonLabel: 'Entendi',
  };
}

export function parseSignupIdentityRestrictionPayload(
  raw: unknown,
): SignupIdentityRestrictionResult {
  const obj = asObj(raw);
  const allowed = obj.allowed !== false;
  const rawKind = (
    readCleanString(obj, 'restriction_kind', 'restrictionKind', 'status') ?? ''
  ).toLowerCase();

  const restrictionKind: 'none' | 'blocked' | 'banned' = allowed
    ? 'none'
    : rawKind.includes('ban')
      ? 'banned'
      : 'blocked';

  const matchedFields = Array.isArray(obj.matched_fields)
    ? obj.matched_fields.map((v) => String(v))
    : Array.isArray(obj.matchedFields)
      ? obj.matchedFields.map((v) => String(v))
      : [];

  const blockedUntil = readCleanString(obj, 'blocked_until', 'blockedUntil');
  const remainingDays = readCleanNumber(obj, 'remaining_days', 'remainingDays');
  const reason = readCleanString(obj, 'reason', 'block_reason', 'ban_reason');
  const violatedClause = readCleanString(
    obj,
    'violated_clause',
    'violatedClause',
    'clause_code',
  );

  let respectfulMessage = readCleanString(
    obj,
    'respectful_message',
    'respectfulMessage',
    'message',
  );

  if (!allowed && !respectfulMessage) {
    if (restrictionKind === 'banned') {
      respectfulMessage =
        'Não foi possível concluir o cadastro porque os dados informados estão vinculados a uma conta desativada permanentemente. Para esclarecimentos, entre em contato com a administração do estúdio.';
    } else {
      respectfulMessage =
        'Não foi possível concluir o cadastro porque os dados informados estão vinculados a uma conta atualmente bloqueada. Entre em contato com a administração do estúdio para mais orientações.';
    }
  }

  return {
    allowed,
    restrictionKind,
    matchedFields,
    respectfulMessage,
    reason,
    violatedClause,
    blockedUntil,
    remainingDays: remainingDays !== null ? Math.max(1, Math.ceil(remainingDays)) : null,
  };
}

export function parsePreregistrationPhoneRestrictionPayload(
  raw: unknown,
): PreregistrationPhoneRestrictionResult {
  const obj = asObj(raw);
  const rawKind = (
    readCleanString(obj, 'restriction_kind', 'restrictionKind', 'status') ?? 'none'
  ).toLowerCase();

  const restrictionKind: 'none' | 'blocked' | 'banned' =
    rawKind.includes('ban')
      ? 'banned'
      : rawKind.includes('block') || obj.is_blocked === true
        ? 'blocked'
        : 'none';

  const hasRestriction =
    restrictionKind !== 'none' || obj.has_restriction === true || obj.restricted === true;

  if (!hasRestriction || restrictionKind === 'none') {
    return {
      hasRestriction: false,
      restrictionKind: 'none',
      clientId: null,
      clientName: null,
      blockType: null,
      blockedUntil: null,
      remainingDays: null,
      reason: null,
      violatedClause: null,
      message: null,
    };
  }

  const blockedUntil = readCleanString(obj, 'blocked_until', 'blockedUntil');
  const rawBlockType = (
    readCleanString(obj, 'block_type', 'blockType', 'account_status') ?? ''
  ).toLowerCase();
  const blockType: 'temporary' | 'indefinite' | null =
    restrictionKind === 'blocked'
      ? rawBlockType.includes('temp') || Boolean(blockedUntil)
        ? 'temporary'
        : 'indefinite'
      : null;

  let remainingDays = readCleanNumber(
    obj,
    'remaining_days',
    'remainingDays',
    'duration_days',
  );
  if (remainingDays === null && blockType === 'temporary' && blockedUntil) {
    const endMs = new Date(blockedUntil).getTime();
    if (!Number.isNaN(endMs) && endMs > Date.now()) {
      remainingDays = Math.max(
        1,
        Math.ceil((endMs - Date.now()) / (24 * 60 * 60 * 1000)),
      );
    }
  }

  return {
    hasRestriction: true,
    restrictionKind,
    clientId: readCleanString(obj, 'client_id', 'clientId', 'profile_id', 'user_id'),
    clientName: readCleanString(obj, 'client_name', 'clientName', 'full_name'),
    blockType,
    blockedUntil,
    remainingDays: remainingDays !== null ? Math.max(1, Math.ceil(remainingDays)) : null,
    reason: readCleanString(obj, 'reason', 'block_reason', 'ban_reason'),
    violatedClause: readCleanString(
      obj,
      'violated_clause',
      'violatedClause',
      'clause_code',
    ),
    message: readCleanString(obj, 'message', 'respectful_message'),
  };
}
