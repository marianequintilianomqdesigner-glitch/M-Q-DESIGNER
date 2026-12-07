import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured, parseAppEnv } from '../config/env';
import type { Database } from '../types/database';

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

function readBuildTimeEnv() {
  return parseAppEnv({
    VITE_SUPABASE_URL:
      typeof import.meta !== 'undefined' && import.meta.env
        ? (import.meta.env.VITE_SUPABASE_URL as string | undefined)
        : undefined,
    VITE_SUPABASE_ANON_KEY:
      typeof import.meta !== 'undefined' && import.meta.env
        ? (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)
        : undefined,
  });
}

function buildClient(url: string, anonKey: string): TypedSupabaseClient {
  return createClient<Database>(url, anonKey, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
    },
  });
}

const buildTimeEnv = readBuildTimeEnv();

let cachedClient: TypedSupabaseClient | null =
  isSupabaseConfigured(buildTimeEnv) &&
  buildTimeEnv.supabaseUrl &&
  buildTimeEnv.supabaseAnonKey
    ? buildClient(buildTimeEnv.supabaseUrl, buildTimeEnv.supabaseAnonKey)
    : null;

/** Exportado como `let` para que o bootstrap atualize todos os importadores. */
export let supabase: TypedSupabaseClient | null = cachedClient;

let bootstrapPromise: Promise<TypedSupabaseClient | null> | null = null;

export function getSupabaseClient(): TypedSupabaseClient | null {
  return cachedClient;
}

/**
 * Obtém a configuração pública no servidor e cria o cliente Supabase quando o
 * bundle não recebeu VITE_SUPABASE_*. Retorna o cliente existente quando já há
 * configuração no build.
 */
export function bootstrapSupabaseClient(): Promise<TypedSupabaseClient | null> {
  if (cachedClient) {
    return Promise.resolve(cachedClient);
  }
  if (bootstrapPromise) {
    return bootstrapPromise;
  }

  bootstrapPromise = (async () => {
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

      cachedClient = buildClient(
        runtimeEnv.supabaseUrl,
        runtimeEnv.supabaseAnonKey,
      );
      supabase = cachedClient;
      return cachedClient;
    } catch {
      return null;
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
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
