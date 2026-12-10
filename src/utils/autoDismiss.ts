export type AutoDismissTone = 'success' | 'info' | 'warning' | 'error';

export const AUTO_DISMISS_DEFAULT_MS: Record<AutoDismissTone, number> = {
  success: 4500,
  info: 5000,
  warning: 6000,
  error: 6000,
};

export interface AutoDismissCandidateObject {
  readonly type?: string | null;
  readonly tone?: string | null;
  readonly text?: string | null;
  readonly message?: string | null;
}

/**
 * Resolve o tempo ideal de fechamento automático (em ms) para mensagens
 * transitórias de sucesso, pendências/alertas ou erro em todo o sistema.
 * Retorna `null` quando não há mensagem ativa.
 */
export function resolveAutoDismissMs(
  value: unknown,
  overrideMs?: number,
): number | null {
  if (value === null || value === undefined || value === false) {
    return null;
  }

  if (typeof value === 'string') {
    if (value.trim().length === 0) return null;
    if (
      typeof overrideMs === 'number' &&
      Number.isFinite(overrideMs) &&
      overrideMs > 0
    ) {
      return Math.round(overrideMs);
    }
    return AUTO_DISMISS_DEFAULT_MS.success;
  }

  if (typeof value === 'object') {
    const obj = value as AutoDismissCandidateObject;
    const text =
      typeof obj.text === 'string'
        ? obj.text.trim()
        : typeof obj.message === 'string'
          ? obj.message.trim()
          : '';
    if (!text && 'text' in obj) {
      return null;
    }
    if (
      typeof overrideMs === 'number' &&
      Number.isFinite(overrideMs) &&
      overrideMs > 0
    ) {
      return Math.round(overrideMs);
    }
    const rawTone = String(obj.type ?? obj.tone ?? '').toLowerCase();
    if (rawTone === 'error' || rawTone === 'danger') {
      return AUTO_DISMISS_DEFAULT_MS.error;
    }
    if (rawTone === 'warning' || rawTone === 'warn') {
      return AUTO_DISMISS_DEFAULT_MS.warning;
    }
    if (rawTone === 'info') {
      return AUTO_DISMISS_DEFAULT_MS.info;
    }
    return AUTO_DISMISS_DEFAULT_MS.success;
  }

  return null;
}

/**
 * Gera uma chave estável para o conteúdo da mensagem para que re-renderizações
 * não reiniciem o temporizador, mas uma nova mensagem sempre reinicie.
 */
export function buildAutoDismissKey(value: unknown): string {
  if (value === null || value === undefined || value === false) {
    return '';
  }
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'object') {
    const obj = value as AutoDismissCandidateObject;
    const tone = String(obj.type ?? obj.tone ?? '');
    const text = String(obj.text ?? obj.message ?? '');
    if (tone || text) {
      return `${tone}|${text}`;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return 'active';
    }
  }
  return String(value);
}
