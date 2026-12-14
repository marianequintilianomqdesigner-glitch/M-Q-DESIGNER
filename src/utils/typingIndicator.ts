export const TYPING_IDLE_TIMEOUT_MS = 3500;
export const TYPING_THROTTLE_MS = 1200;
export const DIRECT_TYPING_CHANNEL_NAME = 'mq-direct-typing-v1';
export const DIRECT_TYPING_LOCAL_CHANNEL = 'mq-direct-typing-local-v1';

export type TypingActorRole = 'admin' | 'client';

export interface TypingSignalPayload {
  readonly conversationId: string | null;
  readonly clientId: string | null;
  readonly adminId: string | null;
  readonly senderRole: TypingActorRole;
  readonly senderName: string;
  readonly isTyping: boolean;
  readonly sentAt: number;
}

export interface TypingEntry {
  readonly key: string;
  readonly conversationId: string | null;
  readonly clientId: string | null;
  readonly adminId: string | null;
  readonly senderRole: TypingActorRole;
  readonly senderName: string;
  readonly expiresAt: number;
}

export type TypingStateMap = Record<string, TypingEntry>;

/**
 * Gera uma chave estável para correlacionar o evento de digitação com a conversa
 * ou com o par (cliente + administradora), mesmo antes da primeira mensagem gravada.
 */
export function buildTypingEntryKey(
  payload: Pick<
    TypingSignalPayload,
    'conversationId' | 'clientId' | 'adminId' | 'senderRole'
  >,
): string | null {
  if (payload.conversationId && payload.conversationId.trim().length > 0) {
    return `${payload.senderRole}:conv:${payload.conversationId.trim()}`;
  }
  if (payload.clientId && payload.adminId) {
    return `${payload.senderRole}:pair:${payload.clientId.trim()}:${payload.adminId.trim()}`;
  }
  if (payload.clientId) {
    return `${payload.senderRole}:client:${payload.clientId.trim()}`;
  }
  if (payload.adminId) {
    return `${payload.senderRole}:admin:${payload.adminId.trim()}`;
  }
  return null;
}

/**
 * Aplica um sinal de digitação recebido ao mapa imutável de estados ativos,
 * ignorando eventos enviados pelo próprio papel local.
 */
export function applyTypingSignal(
  current: TypingStateMap,
  signal: TypingSignalPayload,
  viewerRole: TypingActorRole,
  nowMs: number = Date.now(),
): TypingStateMap {
  if (signal.senderRole === viewerRole) {
    return current;
  }

  const key = buildTypingEntryKey(signal);
  if (!key) return current;

  if (!signal.isTyping) {
    if (!(key in current)) return current;
    const next = { ...current };
    delete next[key];
    return next;
  }

  return {
    ...current,
    [key]: {
      key,
      conversationId: signal.conversationId,
      clientId: signal.clientId,
      adminId: signal.adminId,
      senderRole: signal.senderRole,
      senderName: signal.senderName.trim() || (signal.senderRole === 'admin' ? 'Administração' : 'Cliente'),
      expiresAt: nowMs + TYPING_IDLE_TIMEOUT_MS,
    },
  };
}

/** Remove indicadores de digitação expirados após o tempo de inatividade. */
export function pruneExpiredTypingEntries(
  current: TypingStateMap,
  nowMs: number = Date.now(),
): TypingStateMap {
  let changed = false;
  const next: TypingStateMap = {};
  for (const [key, entry] of Object.entries(current)) {
    if (entry.expiresAt > nowMs) {
      next[key] = entry;
    } else {
      changed = true;
    }
  }
  return changed ? next : current;
}

/**
 * Busca se existe digitação ativa para uma conversa específica ou par (cliente/admin).
 */
export function findActiveTypingForChat(
  state: TypingStateMap,
  query: {
    readonly conversationId?: string | null;
    readonly clientId?: string | null;
    readonly adminId?: string | null;
    readonly expectedSenderRole: TypingActorRole;
  },
  nowMs: number = Date.now(),
): TypingEntry | null {
  for (const entry of Object.values(state)) {
    if (entry.expiresAt <= nowMs) continue;
    if (entry.senderRole !== query.expectedSenderRole) continue;
    if (
      query.conversationId &&
      entry.conversationId &&
      entry.conversationId === query.conversationId
    ) {
      return entry;
    }
    if (
      query.clientId &&
      query.adminId &&
      entry.clientId === query.clientId &&
      entry.adminId === query.adminId
    ) {
      return entry;
    }
    if (
      query.expectedSenderRole === 'client' &&
      query.clientId &&
      entry.clientId === query.clientId
    ) {
      return entry;
    }
    if (
      query.expectedSenderRole === 'admin' &&
      query.adminId &&
      entry.adminId === query.adminId &&
      (!entry.clientId || !query.clientId || entry.clientId === query.clientId)
    ) {
      return entry;
    }
  }
  return null;
}

/** Decide se um novo heartbeat de "digitando" já pode ser enviado respeitando o throttle. */
export function shouldEmitTypingHeartbeat(
  lastSentAtMs: number,
  nowMs: number = Date.now(),
): boolean {
  return nowMs - lastSentAtMs >= TYPING_THROTTLE_MS;
}

/** Formata o texto exibido no cabeçalho e na bolha quando o outro lado está digitando. */
export function formatTypingBubbleText(
  senderRole: TypingActorRole,
  senderName?: string | null,
): string {
  const cleanName = (senderName ?? '').trim();
  if (senderRole === 'client') {
    return cleanName
      ? `${cleanName} está digitando...`
      : 'Cliente está digitando...';
  }
  return cleanName
    ? `${cleanName} está digitando...`
    : 'Administração está digitando...';
}

export function formatTypingShortLabel(senderRole: TypingActorRole): string {
  return senderRole === 'client'
    ? 'Cliente digitando...'
    : 'Administrador digitando...';
}
