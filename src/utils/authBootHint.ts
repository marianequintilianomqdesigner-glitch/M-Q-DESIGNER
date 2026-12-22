/**
 * Leitura e escrita síncrona do indício de sessão autenticada para Boot Zero-Flash.
 * Executado ANTES da primeira pintura de rotas (frame 0) em Mobile PWA e Desktop.
 */

export const MQ_AUTH_SESSION_HINT_KEY = 'mq_auth_session_hint';

export type AuthHintRole = 'owner' | 'admin' | 'client' | null;

export interface AuthSessionHintStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem?(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SyncAuthSessionHint {
  readonly hasSession: boolean;
  readonly role: AuthHintRole;
  readonly fullName: string | null;
  readonly source: 'supabase_token' | 'session_hint' | 'admin_token' | 'none';
}

function parseHintRole(value: unknown): AuthHintRole {
  if (value === 'owner' || value === 'admin' || value === 'client') {
    return value;
  }
  return null;
}

function hasValidSupabaseTokenPayload(raw: string): boolean {
  if (!raw || raw.trim() === '' || raw === 'null' || raw === '{}') {
    return false;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const accessToken =
      typeof parsed.access_token === 'string'
        ? parsed.access_token
        : typeof (parsed.currentSession as Record<string, unknown> | undefined)
              ?.access_token === 'string'
          ? String(
              (parsed.currentSession as Record<string, unknown>).access_token,
            )
          : '';
    const refreshToken =
      typeof parsed.refresh_token === 'string'
        ? parsed.refresh_token
        : typeof (parsed.currentSession as Record<string, unknown> | undefined)
              ?.refresh_token === 'string'
          ? String(
              (parsed.currentSession as Record<string, unknown>).refresh_token,
            )
          : '';
    return accessToken.length > 10 || refreshToken.length > 5;
  } catch {
    return false;
  }
}

function resolveDefaultLocalStorage(): AuthSessionHintStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function resolveDefaultSessionStorage(): AuthSessionHintStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Lê de forma síncrona (sem await) se há sessão persistida no navegador
 * (token Supabase `sb-*-auth-token`, hint `mq_auth_session_hint` ou token admin).
 */
export function readSyncAuthSessionHint(
  localStorageRef?: AuthSessionHintStorage | null,
  sessionStorageRef?: AuthSessionHintStorage | null,
): SyncAuthSessionHint {
  const localStore =
    localStorageRef !== undefined
      ? localStorageRef
      : resolveDefaultLocalStorage();
  const sessionStore =
    sessionStorageRef !== undefined
      ? sessionStorageRef
      : resolveDefaultSessionStorage();

  let hintRole: AuthHintRole = null;
  let hintFullName: string | null = null;
  let explicitHintHasSession = false;

  // 1. Lê o hint explícito salvo na última hidratação autenticada
  if (localStore) {
    try {
      const rawHint = localStore.getItem(MQ_AUTH_SESSION_HINT_KEY);
      if (rawHint && rawHint.trim().length > 2) {
        const parsed = JSON.parse(rawHint) as Record<string, unknown>;
        if (parsed.hasSession === true) {
          explicitHintHasSession = true;
          hintRole = parseHintRole(parsed.role);
          hintFullName =
            typeof parsed.fullName === 'string' && parsed.fullName.trim()
              ? parsed.fullName.trim()
              : null;
        }
      }
    } catch {
      // Ignora JSON inválido
    }
  }

  // 2. Verifica tokens reais do Supabase Auth (`sb-*-auth-token` / `supabase.auth.token`)
  const stores: AuthSessionHintStorage[] = [];
  if (localStore) stores.push(localStore);
  if (sessionStore) stores.push(sessionStore);

  for (const store of stores) {
    try {
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (!key) continue;
        if (
          (key.startsWith('sb-') && key.endsWith('-auth-token')) ||
          key === 'supabase.auth.token'
        ) {
          const raw = store.getItem(key);
          if (raw && hasValidSupabaseTokenPayload(raw)) {
            return {
              hasSession: true,
              role: hintRole,
              fullName: hintFullName,
              source: 'supabase_token',
            };
          }
        }
        if (key.startsWith('mq_admin_session')) {
          const raw = store.getItem(key);
          if (raw && raw.trim().length > 4 && raw !== 'null') {
            return {
              hasSession: true,
              role: hintRole ?? 'admin',
              fullName: hintFullName,
              source: 'admin_token',
            };
          }
        }
      }
    } catch {
      // Ignora erro de acesso ao storage
    }
  }

  if (explicitHintHasSession) {
    return {
      hasSession: true,
      role: hintRole,
      fullName: hintFullName,
      source: 'session_hint',
    };
  }

  return {
    hasSession: false,
    role: null,
    fullName: null,
    source: 'none',
  };
}

/**
 * Grava o hint de sessão autenticada após hidratação confirmada pelo banco.
 */
export function writeAuthSessionHint(
  input: {
    readonly hasSession: boolean;
    readonly role?: AuthHintRole;
    readonly fullName?: string | null;
  },
  localStorageRef?: AuthSessionHintStorage | null,
): void {
  const store =
    localStorageRef !== undefined
      ? localStorageRef
      : resolveDefaultLocalStorage();
  if (!store || typeof store.setItem !== 'function') return;

  try {
    if (!input.hasSession) {
      store.removeItem(MQ_AUTH_SESSION_HINT_KEY);
      return;
    }
    store.setItem(
      MQ_AUTH_SESSION_HINT_KEY,
      JSON.stringify({
        hasSession: true,
        role: parseHintRole(input.role),
        fullName:
          typeof input.fullName === 'string' && input.fullName.trim()
            ? input.fullName.trim()
            : null,
        updatedAt: Date.now(),
      }),
    );
  } catch {
    // Storage indisponível ou cheio
  }
}

/**
 * Remove o hint de sessão autenticada no logout explícito ou sessão revogada.
 */
export function clearAuthSessionHint(
  localStorageRef?: AuthSessionHintStorage | null,
): void {
  const store =
    localStorageRef !== undefined
      ? localStorageRef
      : resolveDefaultLocalStorage();
  if (!store) return;
  try {
    store.removeItem(MQ_AUTH_SESSION_HINT_KEY);
  } catch {
    // Ignora erro
  }
}
