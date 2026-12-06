import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { appEnv, isSupabaseConfigured } from '../../config/env';
import type { Database } from '../../types/database';

export type TypedSupabaseClient = SupabaseClient<Database>;

let cachedClient: TypedSupabaseClient | null = null;

/**
 * Retorna a instância singleton tipada do cliente Supabase, ou `null`
 * enquanto `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` não estiverem definidas.
 */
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

/**
 * Retorna o cliente Supabase garantindo sua inicialização.
 * Útil em serviços que exigem conexão ativa antes de executar consultas.
 */
export function requireSupabaseClient(): TypedSupabaseClient {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error(
      'Supabase não configurado. Defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY no arquivo .env.',
    );
  }
  return client;
}

export const supabase = getSupabaseClient();
