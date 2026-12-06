/**
 * Leitura e validação tipada das variáveis de ambiente do front-end (Vite).
 */

export interface RawAppEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

export interface AppEnv {
  readonly appName: string;
  readonly supabaseUrl: string | null;
  readonly supabaseAnonKey: string | null;
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function parseAppEnv(raw: RawAppEnv): AppEnv {
  const rawUrl = raw.VITE_SUPABASE_URL?.trim() ?? '';
  const rawKey = raw.VITE_SUPABASE_ANON_KEY?.trim() ?? '';

  return {
    appName: 'M&Q DESIGNER',
    supabaseUrl: rawUrl && isValidHttpUrl(rawUrl) ? rawUrl : null,
    supabaseAnonKey: rawKey.length > 0 ? rawKey : null,
  };
}

export function isSupabaseConfigured(env: AppEnv): boolean {
  return env.supabaseUrl !== null && env.supabaseAnonKey !== null;
}

function readViteEnv(): RawAppEnv {
  const metaEnv =
    typeof import.meta !== 'undefined' &&
    'env' in import.meta &&
    import.meta.env
      ? (import.meta.env as Record<string, string | undefined>)
      : {};

  return {
    VITE_SUPABASE_URL: metaEnv.VITE_SUPABASE_URL,
    VITE_SUPABASE_ANON_KEY: metaEnv.VITE_SUPABASE_ANON_KEY,
  };
}

export const appEnv: AppEnv = parseAppEnv(readViteEnv());
