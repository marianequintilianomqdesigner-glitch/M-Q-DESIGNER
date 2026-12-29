/**
 * Auto-recuperação silenciosa do PWA contra telas brancas e erros de chunk
 * causados por deploys recentes na Vercel.
 *
 * - Registra `/sw.js` com `updateViaCache: 'none'` e pede atualização ao
 *   iniciar e ao voltar para o app (throttle de 5 minutos).
 * - Se uma nova versão estiver aguardando, envia SKIP_WAITING para ela
 *   assumir de imediato (o SW já chama skipWaiting no install e limpa
 *   todos os caches no activate).
 * - Em erro de preload do Vite ou de importação dinâmica, limpa somente
 *   o CacheStorage, atualiza o registro e recarrega uma vez. A sessão do
 *   usuário nunca é apagada: nada aqui toca tokens ou credenciais.
 * - Trava em sessionStorage garante no máximo 1 recarregamento automático
 *   a cada 30 segundos, sem loop.
 */

export const PWA_SELF_HEAL_STORAGE_KEY = 'mq_auto_heal_ts';
export const AUTO_HEAL_MIN_INTERVAL_MS = 30_000;
export const SW_UPDATE_MIN_INTERVAL_MS = 5 * 60 * 1000;

const CHUNK_LOAD_FAILURE_PATTERNS = [
  'Failed to fetch dynamically imported module',
  'Importing a module script failed',
  'Importing a module script',
  'error loading dynamically imported module',
  'dynamically imported module',
  'ChunkLoadError',
  'Loading chunk',
] as const;

export function isChunkLoadFailure(message: string): boolean {
  const normalized = (message ?? '').trim();
  if (!normalized) return false;
  return CHUNK_LOAD_FAILURE_PATTERNS.some((pattern) =>
    normalized.includes(pattern),
  );
}

export function shouldAutoHeal(
  lastHealAt: number | null,
  now: number,
  minIntervalMs: number = AUTO_HEAL_MIN_INTERVAL_MS,
): boolean {
  if (lastHealAt === null || !Number.isFinite(lastHealAt)) return true;
  return now - lastHealAt >= minIntervalMs;
}

export function shouldCheckSwUpdate(
  lastCheckAt: number,
  now: number,
  minIntervalMs: number = SW_UPDATE_MIN_INTERVAL_MS,
): boolean {
  return now - lastCheckAt >= minIntervalMs;
}

let initialized = false;
let healing = false;
let registrationPromise: Promise<ServiceWorkerRegistration | null> | null =
  null;
let lastUpdateCheckAt = 0;

function readLastHealAt(): number | null {
  try {
    const raw = window.sessionStorage.getItem(PWA_SELF_HEAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sendSkipWaiting(registration: ServiceWorkerRegistration): void {
  try {
    registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
  } catch {
    // Registro em encerramento: a nova versão assume sozinha no próximo boot.
  }
}

async function checkForSwUpdate(
  registration: ServiceWorkerRegistration | null,
): Promise<void> {
  if (!registration) return;
  const now = Date.now();
  if (!shouldCheckSwUpdate(lastUpdateCheckAt, now)) {
    sendSkipWaiting(registration);
    return;
  }
  lastUpdateCheckAt = now;
  sendSkipWaiting(registration);
  try {
    await registration.update();
  } catch {
    // Sem conexão ou SW temporariamente indisponível: tenta no próximo retorno ao app.
  }
  sendSkipWaiting(registration);
}

function ensureRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (registrationPromise) return registrationPromise;
  registrationPromise = (async () => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return null;
    }
    if (!import.meta.env.PROD) return null;
    try {
      const registration = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
        updateViaCache: 'none',
      });
      registration.addEventListener('updatefound', () => {
        sendSkipWaiting(registration);
      });
      sendSkipWaiting(registration);
      void checkForSwUpdate(registration);
      return registration;
    } catch {
      return null;
    }
  })();
  return registrationPromise;
}

async function clearAllCaches(): Promise<void> {
  try {
    if (!('caches' in window)) return;
    const keys = await window.caches.keys();
    await Promise.all(
      keys.map((key) => window.caches.delete(key).catch(() => false)),
    );
  } catch {
    // CacheStorage indisponível neste navegador: o reload segue mesmo assim.
  }
}

async function healNow(): Promise<void> {
  if (healing || typeof window === 'undefined') return;
  const now = Date.now();
  if (!shouldAutoHeal(readLastHealAt(), now)) return;
  healing = true;
  try {
    window.sessionStorage.setItem(PWA_SELF_HEAL_STORAGE_KEY, String(now));
  } catch {
    // sessionStorage restrito: healing em memória já evita repetição imediata.
  }
  await clearAllCaches();
  try {
    const registration = await ensureRegistration();
    if (registration) {
      sendSkipWaiting(registration);
      await registration.update().catch(() => undefined);
    }
  } catch {
    // Registro indisponível: o reload busca a versão atual direto da rede.
  }
  window.location.reload();
}

function rejectionMessage(reason: unknown): string {
  if (typeof reason === 'string') return reason;
  if (reason instanceof Error) return reason.message;
  return '';
}

export function initPwaSelfHeal(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener(
    'vite:preloadError',
    ((event: Event) => {
      event.preventDefault();
      void healNow();
    }) as EventListener,
  );

  window.addEventListener('error', (event) => {
    if (isChunkLoadFailure(event.message ?? '')) {
      void healNow();
    }
  });

  window.addEventListener('unhandledrejection', (event) => {
    if (isChunkLoadFailure(rejectionMessage(event.reason))) {
      void healNow();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    void ensureRegistration().then((registration) =>
      checkForSwUpdate(registration),
    );
  });

  if ('serviceWorker' in navigator) {
    void ensureRegistration();
  }
}
