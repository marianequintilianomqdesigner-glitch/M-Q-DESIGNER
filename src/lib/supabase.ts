import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured, parseAppEnv } from '../config/env';
import type { Database } from '../types/database';
import { parseAuthCallbackFromLocation } from '../utils/authCallback';

/**
 * Cliente público do Supabase para o Frontend.
 *
 * A configuração vem de VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY quando o
 * bundle é gerado com essas variáveis. Como o deploy da Vercel pode não tê-las
 * no build, também existe o bootstrap em tempo de execução:
 * GET /api/client/config devolve a URL e a chave anon públicas (nunca a
 * service_role).
 */
export type TypedSupabaseClient = SupabaseClient<Database>;

interface PublicSupabaseConfig {
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
}

function readBuildTimeConfig(): PublicSupabaseConfig | null {
  const env = parseAppEnv({
    VITE_SUPABASE_URL:
      typeof import.meta !== 'undefined' && import.meta.env
        ? (import.meta.env.VITE_SUPABASE_URL as string | undefined)
        : undefined,
    VITE_SUPABASE_ANON_KEY:
      typeof import.meta !== 'undefined' && import.meta.env
        ? (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)
        : undefined,
  });

  if (isSupabaseConfigured(env) && env.supabaseUrl && env.supabaseAnonKey) {
    return {
      supabaseUrl: env.supabaseUrl,
      supabaseAnonKey: env.supabaseAnonKey,
    };
  }
  return null;
}

/**
 * Identifica se a URL atual é uma tela de retorno de e-mail (`/auth/*`,
 * `?token_hash=`, `?code=`, `#access_token=`). Nessas telas, o cliente
 * persistente principal NÃO deve consumir tokens automaticamente nem gravar
 * sessões temporárias de recuperação no localStorage.
 */
export function isCurrentLocationEmailAuthCallback(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    parseAuthCallbackFromLocation(
      window.location.pathname,
      window.location.search,
      window.location.hash,
    ),
  );
}

function buildClient(url: string, anonKey: string): TypedSupabaseClient {
  return createClient<Database>(url, anonKey, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: !isCurrentLocationEmailAuthCallback(),
      flowType: 'pkce',
    },
  });
}

const PUBLIC_CONFIG_CACHE_KEY = 'mq_public_sb_cfg_v1';

function readCachedSessionConfig(): PublicSupabaseConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PUBLIC_CONFIG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      supabaseUrl?: string;
      supabaseAnonKey?: string;
    };
    const runtimeEnv = parseAppEnv({
      VITE_SUPABASE_URL: parsed.supabaseUrl,
      VITE_SUPABASE_ANON_KEY: parsed.supabaseAnonKey,
    });
    if (
      isSupabaseConfigured(runtimeEnv) &&
      runtimeEnv.supabaseUrl &&
      runtimeEnv.supabaseAnonKey
    ) {
      return {
        supabaseUrl: runtimeEnv.supabaseUrl,
        supabaseAnonKey: runtimeEnv.supabaseAnonKey,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedSessionConfig(config: PublicSupabaseConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      PUBLIC_CONFIG_CACHE_KEY,
      JSON.stringify(config),
    );
  } catch {
    // Ignora storage bloqueado
  }
}

let resolvedPublicConfig: PublicSupabaseConfig | null =
  readBuildTimeConfig() ?? readCachedSessionConfig();
let configFetchPromise: Promise<PublicSupabaseConfig | null> | null = null;

// Evita instanciar o cliente persistente na carga inicial quando a página é um
// link de recuperação/confirmação por e-mail — impede login automático indevido.
let cachedClient: TypedSupabaseClient | null =
  resolvedPublicConfig && !isCurrentLocationEmailAuthCallback()
    ? buildClient(
        resolvedPublicConfig.supabaseUrl,
        resolvedPublicConfig.supabaseAnonKey,
      )
    : null;

/** Exportado como `let` para que o bootstrap atualize todos os importadores. */
export let supabase: TypedSupabaseClient | null = cachedClient;

let bootstrapPromise: Promise<TypedSupabaseClient | null> | null = null;

export function getSupabaseClient(): TypedSupabaseClient | null {
  return cachedClient;
}

async function resolvePublicSupabaseConfig(): Promise<PublicSupabaseConfig | null> {
  if (resolvedPublicConfig) {
    return resolvedPublicConfig;
  }
  if (configFetchPromise) {
    return configFetchPromise;
  }

  configFetchPromise = (async () => {
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), 3500)
        : null;

    try {
      const response = await fetch('/api/client/config', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        signal: controller?.signal,
      });
      if (!response.ok) {
        return null;
      }

      const data = (await response.json()) as {
        supabaseUrl?: string;
        supabaseAnonKey?: string;
      };

      const runtimeEnv = parseAppEnv({
        VITE_SUPABASE_URL: data.supabaseUrl,
        VITE_SUPABASE_ANON_KEY: data.supabaseAnonKey,
      });

      if (
        !isSupabaseConfigured(runtimeEnv) ||
        !runtimeEnv.supabaseUrl ||
        !runtimeEnv.supabaseAnonKey
      ) {
        return null;
      }

      resolvedPublicConfig = {
        supabaseUrl: runtimeEnv.supabaseUrl,
        supabaseAnonKey: runtimeEnv.supabaseAnonKey,
      };
      writeCachedSessionConfig(resolvedPublicConfig);
      return resolvedPublicConfig;
    } catch {
      return null;
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
      configFetchPromise = null;
    }
  })();

  return configFetchPromise;
}

/**
 * Cria um cliente Supabase estritamente efêmero (somente em memória) para
 * validar links de e-mail (redefinição de senha, confirmação, troca de e-mail).
 *
 * - `persistSession: false` e `storage.setItem` no-op: NUNCA grava tokens de
 *   recuperação no localStorage/sessionStorage.
 * - Se o usuário fechar a aba ou sair sem concluir a redefinição, o sistema
 *   permanece completamente deslogado.
 * - Permite apenas ler/remover o `code-verifier` PKCE temporário quando um link
 *   com `?code=` precisar ser trocado.
 */
export async function createEphemeralAuthClient(): Promise<TypedSupabaseClient | null> {
  const config = await resolvePublicSupabaseConfig();
  if (!config) {
    return null;
  }

  const readOnlyVerifierStorage = {
    getItem: (key: string): string | null => {
      if (typeof window === 'undefined') return null;
      if (!key.endsWith('-code-verifier')) return null;
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (_key: string, _value: string): void => {
      // Intencionalmente vazio: nunca persiste sessão temporária em disco
    },
    removeItem: (key: string): void => {
      if (typeof window === 'undefined') return;
      if (!key.endsWith('-code-verifier')) return;
      try {
        window.localStorage.removeItem(key);
      } catch {
        // Ignora indisponibilidade de storage
      }
    },
  };

  return createClient<Database>(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
      flowType: 'pkce',
      storage: readOnlyVerifierStorage,
    },
  });
}

/**
 * Remove qualquer sessão Supabase persistida localmente no navegador sem
 * revogar tokens temporários no servidor (usado ao abrir ou encerrar fluxos de
 * redefinição de senha para garantir que ninguém volte logado).
 */
export function clearLocalPersistedSupabaseSession(): void {
  if (cachedClient) {
    void cachedClient.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (
        key &&
        ((key.startsWith('sb-') && key.endsWith('-auth-token')) ||
          key === 'supabase.auth.token')
      ) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignora caso localStorage esteja bloqueado
  }
}

/**
 * Obtém a configuração pública no servidor e cria o cliente Supabase principal
 * quando o bundle não recebeu VITE_SUPABASE_*.
 */
export function bootstrapSupabaseClient(): Promise<TypedSupabaseClient | null> {
  if (cachedClient) {
    return Promise.resolve(cachedClient);
  }
  if (bootstrapPromise) {
    return bootstrapPromise;
  }

  bootstrapPromise = (async () => {
    try {
      const config = await resolvePublicSupabaseConfig();
      if (!config) {
        return null;
      }

      cachedClient = buildClient(config.supabaseUrl, config.supabaseAnonKey);
      supabase = cachedClient;
      return cachedClient;
    } finally {
      bootstrapPromise = null;
    }
  })();

  return bootstrapPromise;
}

export function requireSupabaseClient(): TypedSupabaseClient {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error(
      'Supabase não configurado no frontend. Defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY.',
    );
  }
  return client;
}
