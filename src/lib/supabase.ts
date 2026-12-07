import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured, parseAppEnv } from '../config/env';
import type { Database } from '../types/database';

/**
 * Cliente público do Supabase para o Frontend.
 * Utiliza exclusivamente import.meta.env.VITE_SUPABASE_URL e
 * import.meta.env.VITE_SUPABASE_ANON_KEY.
 * Nenhuma chave de service_role ou credencial privada é aceita no cliente.
 */
export type TypedSupabaseClient = SupabaseClient<Database>;

const clientEnv = parseAppEnv({
  VITE_SUPABASE_URL:
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_SUPABASE_URL as string | undefined)
      : undefined,
  VITE_SUPABASE_ANON_KEY:
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)
      : undefined,
});

let cachedClient: TypedSupabaseClient | null = null;

export function getSupabaseClient(): TypedSupabaseClient | null {
  if (!isSupabaseConfigured(clientEnv)) {
    return null;
  }

  if (!cachedClient && clientEnv.supabaseUrl && clientEnv.supabaseAnonKey) {
    cachedClient = createClient<Database>(
      clientEnv.supabaseUrl,
      clientEnv.supabaseAnonKey,
      {
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: true,
          flowType: 'pkce',
        },
      },
    );
  }

  return cachedClient;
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

export const supabase = getSupabaseClient();
