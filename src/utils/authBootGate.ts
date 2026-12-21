/**
 * Máquina de estados pura para blindagem de Boot e Autenticação.
 * Garante que a Vitrine Pública NUNCA pisque (zero flash) enquanto a sessão
 * e o perfil real (admin/owner ou client) ainda estão sendo verificados.
 */

export type AuthBootStatus = 'checking' | 'authenticated' | 'unauthenticated';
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

const SESSION_HINT_PREFIXES = ['sb-', 'supabase.auth.', 'mq_admin_session', 'mq_auth_'];
const PRIVATE_STORAGE_KEYS_TO_CLEAR = [
  'mq_admin_session_token',
  'mq_admin_portal_token',
  'mq_last_auth_role',
  'mq_pending_access_code',
];

function isSupabaseAuthTokenKey(key: string): boolean {
  return (
    (key.startsWith('sb-') && key.endsWith('-auth-token')) ||
    key === 'supabase.auth.token' ||
    key.startsWith('mq_admin_session')
  );
}

/**
 * Detecta de forma síncrona (antes da primeira renderização de rota) se existe
 * algum indício de sessão persistida no navegador (Supabase Auth ou portal admin).
 */
export function hasPersistedSessionHint(
  localStorageRef?: StorageLike | null,
  sessionStorageRef?: StorageLike | null,
): boolean {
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
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (!key) continue;
        if (!SESSION_HINT_PREFIXES.some((prefix) => key.startsWith(prefix))) {
          continue;
        }
        if (!isSupabaseAuthTokenKey(key) && key !== 'mq_last_auth_role') {
          continue;
        }
        const raw = store.getItem(key);
        if (!raw || raw.trim() === '' || raw === 'null' || raw === '{}') {
          continue;
        }
        // Para tokens JSON do Supabase, garante que há access_token ou refresh_token
        if (key.startsWith('sb-') && key.endsWith('-auth-token')) {
          try {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            const hasToken =
              (typeof parsed.access_token === 'string' &&
                parsed.access_token.length > 10) ||
              (typeof parsed.refresh_token === 'string' &&
                parsed.refresh_token.length > 5) ||
              (parsed.currentSession &&
                typeof parsed.currentSession === 'object');
            if (hasToken) return true;
          } catch {
            // Valor malformado não conta como sessão válida
          }
          continue;
        }
        return true;
      }
    } catch {
      // Ignora erro de leitura do storage
    }
  }

  return false;
}

/**
 * Decide qual tela deve ser montada no boot principal.
 * Regra de ouro:
 * - Enquanto `authBootStatus === 'checking'` -> SEMPRE `'boot_gate'` (NUNCA `'public_showcase'`).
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
  if (input.authBootStatus === 'checking') {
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
 * Limpa atomicamente chaves privadas de sessão/estado no storage local/sessão
 * ao efetuar logout ou detectar sessão inválida/expirada.
 */
export function clearPrivateBrowserSessionState(
  localStorageRef?: StorageLike | null,
  sessionStorageRef?: StorageLike | null,
): void {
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
        if (
          (key.startsWith('sb-') && key.endsWith('-auth-token')) ||
          key === 'supabase.auth.token' ||
          key.startsWith('mq_admin_session') ||
          key.startsWith('mq_private_cache')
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
