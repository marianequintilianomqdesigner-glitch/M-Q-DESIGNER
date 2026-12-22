/**
 * Ponto único de disparo não-bloqueante do Robô Gmail e Push PWA.
 *
 * Regras:
 * - Nunca bloquear salvamentos, cliques ou confirmações (fire-and-forget).
 * - Deduplicação automática (throttle de 1.5s) e keepalive: true.
 * - Falhas silenciosas (catch(() => {})) para nunca interromper a UX.
 */

import {
  triggerBotWorker as dispatchBotWorker,
  triggerGmailPushBotEvent,
} from './gmailPushBotService';

export function triggerBotWorker(
  sessionToken?: string | null,
  limit = 10,
): void {
  try {
    dispatchBotWorker(sessionToken ?? null, limit);
  } catch {
    // Nunca interrompe a experiência da cliente ou administradora
  }
}

export { triggerGmailPushBotEvent };
