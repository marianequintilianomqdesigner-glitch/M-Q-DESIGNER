import { getSupabaseClient, type TypedSupabaseClient } from '../lib/supabase/client';

export interface ServiceError {
  readonly code: string;
  readonly message: string;
}

export type ServiceResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ServiceError };

export function createSuccessResult<T>(data: T): ServiceResult<T> {
  return { ok: true, data };
}

export function createErrorResult<T>(
  code: string,
  message: string,
): ServiceResult<T> {
  return {
    ok: false,
    error: { code, message },
  };
}

export function createUnconfiguredResult<T>(): ServiceResult<T> {
  return createErrorResult<T>(
    'SUPABASE_NOT_CONFIGURED',
    'Defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY para habilitar consultas ao Supabase.',
  );
}

export function normalizeServiceError(error: unknown): ServiceError {
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
  ) {
    const code =
      'code' in error && typeof (error as { code: unknown }).code === 'string'
        ? (error as { code: string }).code
        : 'SUPABASE_ERROR';
    return {
      code,
      message: (error as { message: string }).message,
    };
  }

  return {
    code: 'UNKNOWN_ERROR',
    message: 'Ocorreu um erro inesperado ao comunicar com a camada de dados.',
  };
}

/**
 * Wrapper padrão para consultas tipadas ao Supabase nas futuras telas do M&Q DESIGNER.
 */
export async function executeSupabaseQuery<T>(
  operation: (
    client: TypedSupabaseClient,
  ) => Promise<{ data: T | null; error: unknown }>,
): Promise<ServiceResult<T>> {
  const client = getSupabaseClient();
  if (!client) {
    return createUnconfiguredResult<T>();
  }

  try {
    const { data, error } = await operation(client);
    if (error) {
      return { ok: false, error: normalizeServiceError(error) };
    }
    if (data === null) {
      return createErrorResult<T>('EMPTY_RESPONSE', 'Nenhum registro retornado.');
    }
    return createSuccessResult(data);
  } catch (err) {
    return { ok: false, error: normalizeServiceError(err) };
  }
}
