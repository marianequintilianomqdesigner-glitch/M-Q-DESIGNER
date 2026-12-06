import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { appEnv, isSupabaseConfigured } from '../config/env';
import type { Database } from '../types/database';

/**
 * Cliente público do Supabase para o Frontend.
 * Utiliza exclusivamente import.meta.env.VITE_SUPABASE_URL e
 * import.meta.env.VITE_SUPABASE_ANON_KEY (via appEnv).
 * Nenhuma chave de service_role ou credencial privada é aceita no cliente.
 */
export type TypedSupabaseClient = SupabaseClient<Database>;

let cachedClient: TypedSupabaseClient | null = null;

export function getSupabaseClient(): TypedSupabaseClient | null {
  if (!isSupabaseConfigured(appEnv)) {
    return null;
  }

  if (!cachedClient && appEnv.supabaseUrl && appEnv.supabaseAnonKey) {
    cachedClient = createClient<Database>(
      appEnv.supabaseUrl,
      appEnv.supabaseAnonKey,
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
