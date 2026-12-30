import { APP_VERSION } from '../config/appVersion';
import { isChunkLoadFailure } from './pwaSelfHeal';

/**
 * Motor Global de Auto-Atualização Inteligente (Desktop e Mobile PWA).
 *
 * - Compara o `buildId` e `version` em `/version.json?t=...` (`cache: 'no-store'`)
 *   com o `__APP_BUILD_ID__` embutido no bundle atual.
 * - Trava anti-loop em `sessionStorage` (`mq_last_auto_update_build`, intervalo mínimo de 45s).
 * - Preserva 100% da sessão Supabase (`sb-*`, `authBootHint`, credenciais) e a
 *   assinatura Push (NUNCA chama `registration.unregister()`).
 * - Limpa apenas `CacheStorage`, solicita `registration.update()` e envia `SKIP_WAITING`.
 * - Se o usuário estiver digitando ou editando formulário, exibe barra fixa elegante no topo
 *   com botão "Atualizar agora" em 1 toque em vez de interromper o preenchimento.
 * - Caso contrário, exibe aviso rápido e recarrega automaticamente uma única vez.
 */

export const APP_KNOWN_BUILD_STORAGE_KEY = 'mq_known_build_id';
export const APP_LAST_AUTO_UPDATE_STORAGE_KEY = 'mq_last_auto_update_build';
export const AUTO_UPDATE_MIN_INTERVAL_MS = 45_000;
export const AUTO_UPDATE_VISIBILITY_THROTTLE_MS = 60_000;
export const AUTO_UPDATE_BANNER_ID = 'mq-global-auto-update-banner';

export interface RemoteVersionManifest {
  readonly version: string;
  readonly buildId: string;
  readonly builtAt: string | null;
}

export interface AutoUpdateLockRecord {
  readonly buildId: string;
  readonly at: number;
}

export function getCurrentAppBuildId(): string {
  try {
    if (typeof __APP_BUILD_ID__ === 'string' && __APP_BUILD_ID__.trim()) {
      return __APP_BUILD_ID__.trim();
    }
  } catch {
    // Ambiente de testes Node sem Vite define
  }
  return APP_VERSION;
}

export function parseRemoteVersionManifest(
  raw: unknown,
): RemoteVersionManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  const rawBuildId = typeof obj.buildId === 'string' ? obj.buildId.trim() : '';
  const buildId = rawBuildId || version;
  if (!version && !buildId) return null;
  const builtAt =
    typeof obj.builtAt === 'string' && obj.builtAt.trim()
      ? obj.builtAt.trim()
      : typeof obj.releasedAt === 'string' && obj.releasedAt.trim()
        ? obj.releasedAt.trim()
        : null;
  return {
    version: version || buildId,
    buildId,
    builtAt,
  };
}

export function hasNewRemoteBuild(
  currentBuildId: string,
  currentVersion: string,
  remote: RemoteVersionManifest,
): boolean {
  const localBuild = (currentBuildId ?? '').trim();
  const localVer = (currentVersion ?? '').trim();
  const remoteBuild = (remote.buildId ?? '').trim();
  const remoteVer = (remote.version ?? '').trim();
  if (!remoteBuild && !remoteVer) return false;
  if (localBuild && remoteBuild && localBuild !== remoteBuild) {
    return true;
  }
  if (localVer && remoteVer && localVer !== remoteVer) {
    return true;
  }
  return false;
}

export function canAttemptAutoUpdate(
  lastLockRaw: string | null,
  targetBuildId: string,
  now: number,
  minIntervalMs: number = AUTO_UPDATE_MIN_INTERVAL_MS,
): boolean {
  if (!lastLockRaw) return true;
  try {
    const parsed = JSON.parse(lastLockRaw) as Partial<AutoUpdateLockRecord> | null;
    if (!parsed || typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) {
      return true;
    }
    const elapsed = now - parsed.at;
    if (elapsed < 0) return true;
    // Bloqueia qualquer repetição dentro da janela mínima de segurança (45s)
    if (elapsed < minIntervalMs) {
      return false;
    }
    // Se já tentou exatamente este buildId há menos de 3 minutos, evita loop
    if (parsed.buildId === targetBuildId && elapsed < minIntervalMs * 4) {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

export function isUserActivelyEditingForm(doc?: Document | null): boolean {
  const targetDoc =
    doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) return false;

  const active = targetDoc.activeElement as HTMLElement | null;
  if (active) {
    const tag = active.tagName?.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      const inputEl = active as HTMLInputElement;
      const type = (inputEl.type ?? '').toLowerCase();
      if (
        type !== 'button' &&
        type !== 'submit' &&
        type !== 'reset' &&
        type !== 'hidden' &&
        !inputEl.readOnly &&
        !inputEl.disabled
      ) {
        return true;
      }
    }
    if (active.isContentEditable) {
      return true;
    }
  }

  // Verifica se existe formulário explicitamente marcado como editado/sujo
  try {
    if (targetDoc.querySelector('form[data-dirty="true"], [data-form-dirty="true"]')) {
      return true;
    }
  } catch {
    // Ignora seletores indisponíveis em ambientes minimalistas
  }

  return false;
}

let updaterInitialized = false;
let isApplyingUpdate = false;
let lastVisibilityCheckAt = 0;
let pendingRemoteManifest: RemoteVersionManifest | null = null;

function readSessionUpdateLock(): string | null {
  try {
    return window.sessionStorage.getItem(APP_LAST_AUTO_UPDATE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeSessionUpdateLock(buildId: string, now: number): void {
  try {
    const record: AutoUpdateLockRecord = { buildId, at: now };
    window.sessionStorage.setItem(
      APP_LAST_AUTO_UPDATE_STORAGE_KEY,
      JSON.stringify(record),
    );
  } catch {
    // Segue sem interromper atualização
  }
}

function persistKnownBuildId(buildId: string): void {
  try {
    window.localStorage.setItem(APP_KNOWN_BUILD_STORAGE_KEY, buildId);
  } catch {
    // Armazenamento restrito: ignora sem apagar nenhum dado do usuário
  }
}

async function clearRuntimeCachesPreservingSession(): Promise<void> {
  try {
    if (!('caches' in window)) return;
    const keys = await window.caches.keys();
    await Promise.all(
      keys.map((key) => window.caches.delete(key).catch(() => false)),
    );
  } catch {
    // Segue normalmente se CacheStorage não estiver disponível
  }
}

async function updateServiceWorkerWithoutUnregister(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker
      .getRegistration('/')
      .catch(() => navigator.serviceWorker.getRegistration().catch(() => undefined));
    if (!registration) return;
    registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
    await registration.update().catch(() => undefined);
    registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
  } catch {
    // Nunca chama unregister() para preservar assinatura Push PWA
  }
}

function removeUpdateBanner(): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(AUTO_UPDATE_BANNER_ID);
  if (existing) {
    existing.remove();
  }
}

function renderAutoUpdateUi(mode: 'reloading' | 'manual_prompt'): void {
  if (typeof document === 'undefined' || !document.body) return;
  removeUpdateBanner();

  const wrapper = document.createElement('div');
  wrapper.id = AUTO_UPDATE_BANNER_ID;
  wrapper.setAttribute('role', 'status');
  wrapper.setAttribute('aria-live', 'polite');
  wrapper.setAttribute(
    'data-testid',
    mode === 'manual_prompt' ? 'app-update-banner' : 'app-update-toast',
  );
  wrapper.className =
    'fixed inset-x-0 top-0 z-[200] flex justify-center px-3 pt-[max(0.65rem,env(safe-area-inset-top))] pointer-events-none';

  const card = document.createElement('div');
  card.className =
    'pointer-events-auto flex w-full max-w-md items-center justify-between gap-3 rounded-xl border border-mq-gold/70 bg-mq-charcoal/95 px-3.5 py-2.5 text-xs text-mq-white shadow-2xl backdrop-blur-md';

  const text = document.createElement('span');
  text.className = 'font-medium leading-snug text-mq-white';
  text.textContent =
    mode === 'manual_prompt'
      ? 'Nova atualização disponível para o aplicativo.'
      : 'Nova atualização disponível. Atualizando aplicativo...';

  card.appendChild(text);

  if (mode === 'manual_prompt') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-testid', 'app-update-now-btn');
    btn.className =
      'shrink-0 rounded-lg bg-mq-gold px-3 py-1.5 text-[11px] font-bold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap';
    btn.textContent = 'Atualizar agora';
    btn.addEventListener('click', () => {
      if (pendingRemoteManifest) {
        void applyAppUpdateNow(pendingRemoteManifest, { skipFormCheck: true });
      } else {
        window.location.reload();
      }
    });
    card.appendChild(btn);
  }

  wrapper.appendChild(card);
  document.body.appendChild(wrapper);
}

export async function applyAppUpdateNow(
  remote: RemoteVersionManifest,
  options: { readonly skipFormCheck?: boolean } = {},
): Promise<boolean> {
  if (typeof window === 'undefined' || isApplyingUpdate) return false;

  const now = Date.now();
  if (!options.skipFormCheck && isUserActivelyEditingForm()) {
    pendingRemoteManifest = remote;
    renderAutoUpdateUi('manual_prompt');
    return false;
  }

  if (
    !options.skipFormCheck &&
    !canAttemptAutoUpdate(readSessionUpdateLock(), remote.buildId, now)
  ) {
    return false;
  }

  isApplyingUpdate = true;
  writeSessionUpdateLock(remote.buildId, now);
  persistKnownBuildId(remote.buildId);
  renderAutoUpdateUi('reloading');

  await Promise.all([
    clearRuntimeCachesPreservingSession(),
    updateServiceWorkerWithoutUnregister(),
  ]);

  window.setTimeout(() => {
    window.location.reload();
  }, 750);

  return true;
}

export async function checkForAppUpdate(
  options: { readonly force?: boolean; readonly allowInDev?: boolean } = {},
): Promise<boolean> {
  if (typeof window === 'undefined' || isApplyingUpdate) return false;
  if (!import.meta.env.PROD && !options.allowInDev) return false;

  const now = Date.now();
  if (
    !options.force &&
    now - lastVisibilityCheckAt < AUTO_UPDATE_VISIBILITY_THROTTLE_MS
  ) {
    return false;
  }
  lastVisibilityCheckAt = now;

  try {
    const response = await fetch(`/version.json?t=${now}`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Cache-Control': 'no-cache',
      },
    });
    if (!response.ok) return false;

    const raw = (await response.json().catch(() => null)) as unknown;
    const remote = parseRemoteVersionManifest(raw);
    if (!remote) return false;

    const currentBuildId = getCurrentAppBuildId();
    if (!hasNewRemoteBuild(currentBuildId, APP_VERSION, remote)) {
      persistKnownBuildId(currentBuildId);
      return false;
    }

    return applyAppUpdateNow(remote);
  } catch {
    return false;
  }
}

export function initAppAutoUpdater(): void {
  if (updaterInitialized || typeof window === 'undefined') return;
  updaterInitialized = true;

  const currentBuildId = getCurrentAppBuildId();
  persistKnownBuildId(currentBuildId);

  // Em desenvolvimento local não dispara auto-reload contra /version.json estático
  if (!import.meta.env.PROD) {
    return;
  }

  // 1. Verificação logo após a abertura inicial sem travar o boot
  window.setTimeout(() => {
    void checkForAppUpdate({ force: true });
  }, 1600);

  // 2. Ao voltar para a aba / retomar PWA em segundo plano (throttle >= 60s)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void checkForAppUpdate({ force: false });
    }
  });

  // 3. Ao recuperar conexão com a internet
  window.addEventListener('online', () => {
    void checkForAppUpdate({ force: false });
  });

  // 4. Quando um novo Service Worker assume o controle da página
  if ('serviceWorker' in navigator) {
    let hadControllerAtBoot = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadControllerAtBoot) {
        hadControllerAtBoot = true;
        return;
      }
      const swBuildId = `${APP_VERSION}-sw-${Math.floor(Date.now() / 60_000)}`;
      void applyAppUpdateNow({
        version: APP_VERSION,
        buildId: swBuildId,
        builtAt: new Date().toISOString(),
      });
    });
  }

  // 5. Fallback adicional para erros de chunk/preload
  window.addEventListener(
    'vite:preloadError',
    ((event: Event) => {
      event.preventDefault();
      void checkForAppUpdate({ force: true });
    }) as EventListener,
  );

  window.addEventListener('error', (event) => {
    if (isChunkLoadFailure(event.message ?? '')) {
      void checkForAppUpdate({ force: true });
    }
  });
}
