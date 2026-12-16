import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/types/database.ts';

export type AdminSupabaseClient = SupabaseClient<Database>;

let cachedAdminClient: AdminSupabaseClient | null = null;

function readAdminCredentials(): { url: string; serviceRoleKey: string } | null {
  const url = (
    process.env.SUPABASE_URL ??
    process.env.VITE_SUPABASE_URL ??
    ''
  ).trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();

  if (!url || !serviceRoleKey) {
    return null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
  } catch {
    return null;
  }

  return { url, serviceRoleKey };
}

export function isSupabaseAdminConfigured(): boolean {
  return readAdminCredentials() !== null;
}

/**
 * Cliente administrativo Supabase (USO ESTRITAMENTE SERVER-SIDE).
 * Nunca importe este módulo em arquivos sob src/.
 */
export function getSupabaseAdmin(): AdminSupabaseClient | null {
  const creds = readAdminCredentials();
  if (!creds) {
    return null;
  }

  if (!cachedAdminClient) {
    cachedAdminClient = createClient<Database>(creds.url, creds.serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }

  return cachedAdminClient;
}

export type DatabaseHealthStatus = 'connected' | 'not_configured' | 'unreachable';

export async function checkDatabaseHealth(): Promise<DatabaseHealthStatus> {
  const client = getSupabaseAdmin();
  if (!client) {
    return 'not_configured';
  }

  try {
    const { error } = await client
      .from('business_settings')
      .select('id', { head: true, count: 'exact' })
      .limit(1);

    if (error) {
      return 'unreachable';
    }
    return 'connected';
  } catch {
    return 'unreachable';
  }
}
