/**
 * Máquina de estados pura para blindagem de Boot e Autenticação.
 * Garante que a Vitrine Pública NUNCA pisque (zero flash) enquanto a sessão
 * e o perfil real (admin/owner ou client) ainda estão sendo verificados.
 */

import {
  clearAuthSessionHint,
  MQ_AUTH_SESSION_HINT_KEY,
  readSyncAuthSessionHint,
} from './authBootHint';

export type AuthBootStatus =
  | 'booting'
  | 'checking'
  | 'authenticated'
  | 'unauthenticated';
export type BootUserRole = 'owner' | 'admin' | 'client' | null | undefined;
export type AppBootScreen =
  | 'boot_gate'
  | 'admin'
  | 'client'
  | 'public_showcase';

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

const PRIVATE_STORAGE_KEYS_TO_CLEAR = [
  MQ_AUTH_SESSION_HINT_KEY,
  'mq_admin_session_token',
  'mq_admin_portal_token',
  'mq_last_auth_role',
  'mq_pending_access_code',
];

export function isAuthBootPending(status: AuthBootStatus): boolean {
  return status === 'booting' || status === 'checking';
}

/**
 * Detecta de forma síncrona (antes da primeira renderização de rota) se existe
 * algum indício de sessão persistida no navegador (Supabase Auth, hint ou portal admin).
 */
export function hasPersistedSessionHint(
  localStorageRef?: StorageLike | null,
  sessionStorageRef?: StorageLike | null,
): boolean {
  return readSyncAuthSessionHint(localStorageRef, sessionStorageRef).hasSession;
}

/**
 * Decide qual tela deve ser montada no boot principal.
 * Regra de ouro:
 * - Enquanto `authBootStatus` for `'booting'` ou `'checking'` -> SEMPRE `'boot_gate'` (NUNCA `'public_showcase'`).
 * - Quando `authBootStatus === 'authenticated'` e `hasUser === true`:
 *   - `role === 'admin' | 'owner'` -> `'admin'`
 *   - `role === 'client'` -> `'client'`
 * - Somente quando `authBootStatus === 'unauthenticated'` (ou sem usuário após resolução) -> `'public_showcase'`.
 */
export function resolveAppBootScreen(input: {
  readonly authBootStatus: AuthBootStatus;
  readonly role: BootUserRole;
  readonly hasUser: boolean;
}): AppBootScreen {
  if (isAuthBootPending(input.authBootStatus)) {
    return 'boot_gate';
  }
  if (input.authBootStatus === 'authenticated' && input.hasUser) {
    if (input.role === 'owner' || input.role === 'admin') {
      return 'admin';
    }
    return 'client';
  }
  return 'public_showcase';
}

/**
 * Regra pura de concorrência para chamadas simultâneas de hidratação
 * (`getSession()` + `onAuthStateChange(INITIAL_SESSION)` + `TOKEN_REFRESHED`):
 * - `'skip_in_flight'`: outra chamada para a mesma sessão está em andamento; NÃO alterar `authBootStatus`.
 * - `'already_hydrated'`: mesma sessão já hidratada; manter `'authenticated'`.
 * - `'hydrate'`: iniciar hidratação completa do perfil.
 */
export function resolveHydrationConcurrencyAction(input: {
  readonly sessionKey: string;
  readonly inFlightSessionKey: string | null;
  readonly lastHydratedSessionKey: string | null;
}): 'skip_in_flight' | 'already_hydrated' | 'hydrate' {
  if (input.inFlightSessionKey === input.sessionKey) {
    return 'skip_in_flight';
  }
  if (input.lastHydratedSessionKey === input.sessionKey) {
    return 'already_hydrated';
  }
  return 'hydrate';
}

/**
 * Limpa atomicamente chaves privadas de sessão/estado no storage local/sessão
 * ao efetuar logout ou detectar sessão inválida/expirada.
 */
export function clearPrivateBrowserSessionState(
  localStorageRef?: StorageLike | null,
  sessionStorageRef?: StorageLike | null,
  options?: { readonly preserveSupabaseAuthToken?: boolean },
): void {
  clearAuthSessionHint(localStorageRef);
  const preserveSupabaseAuthToken =
    options?.preserveSupabaseAuthToken === true;

  const stores: StorageLike[] = [];
  if (localStorageRef) {
    stores.push(localStorageRef);
  } else if (typeof window !== 'undefined') {
    try {
      stores.push(window.localStorage);
    } catch {
      // Storage bloqueado
    }
  }
  if (sessionStorageRef) {
    stores.push(sessionStorageRef);
  } else if (typeof window !== 'undefined') {
    try {
      stores.push(window.sessionStorage);
    } catch {
      // Storage bloqueado
    }
  }

  for (const store of stores) {
    try {
      const keysToRemove: string[] = [...PRIVATE_STORAGE_KEYS_TO_CLEAR];
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (!key) continue;
        const isSupabaseToken =
          (key.startsWith('sb-') && key.endsWith('-auth-token')) ||
          key === 'supabase.auth.token';
        if (isSupabaseToken && preserveSupabaseAuthToken) {
          continue;
        }
        const lower = key.toLowerCase();
        if (
          isSupabaseToken ||
          key.startsWith('mq_admin_') ||
          key.startsWith('mq_auth_') ||
          key.startsWith('mq_private_cache') ||
          key.startsWith('mq_notifications') ||
          key.startsWith('mq_pendencies') ||
          key.startsWith('mq_client_pendencies') ||
          key.startsWith('mq_push_preview:') ||
          lower.includes('admin_notifications') ||
          lower.includes('admin_pendencies') ||
          lower.includes('admin_filter')
        ) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        try {
          store.removeItem(key);
        } catch {
          // Ignora falha individual
        }
      }
    } catch {
      // Ignora erro de iteração
    }
  }
}
