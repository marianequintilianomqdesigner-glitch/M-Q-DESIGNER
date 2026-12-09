/**
 * Extrai com segurança uma mensagem de erro legível em texto puro a partir de
 * qualquer resposta JSON de API, erro de gateway (ex.: `{ error: { code, message } }`
 * da Vercel) ou exceção JavaScript — garantindo que `[object Object]` nunca seja
 * exibido na interface.
 */
export function extractApiErrorMessage(
  payload: unknown,
  fallback: string,
): string {
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (trimmed && trimmed !== '[object Object]') {
      return trimmed;
    }
    return fallback;
  }

  if (payload instanceof Error) {
    const msg = payload.message?.trim();
    if (msg && msg !== '[object Object]') {
      return msg;
    }
    return fallback;
  }

  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;

    if ('error' in record && record.error !== undefined && record.error !== null) {
      if (typeof record.error === 'string') {
        const trimmed = record.error.trim();
        if (trimmed && trimmed !== '[object Object]') {
          return trimmed;
        }
      } else if (typeof record.error === 'object') {
        const nested = record.error as Record<string, unknown>;
        const nestedMsg =
          typeof nested.message === 'string'
            ? nested.message.trim()
            : typeof nested.error === 'string'
              ? nested.error.trim()
              : '';
        if (nestedMsg && nestedMsg !== '[object Object]') {
          return nestedMsg;
        }
        const nestedCode =
          typeof nested.code === 'string' ? nested.code.trim() : '';
        if (nestedCode) {
          return `${fallback} (${nestedCode})`;
        }
      }
    }

    if (typeof record.message === 'string') {
      const trimmed = record.message.trim();
      if (trimmed && trimmed !== '[object Object]') {
        return trimmed;
      }
    }

    if (typeof record.details === 'string') {
      const trimmed = record.details.trim();
      if (trimmed && trimmed !== '[object Object]') {
        return trimmed;
      }
    }
  }

  return fallback;
}

/**
 * Faz parse seguro de respostas HTTP JSON sem quebrar caso o servidor ou proxy
 * devolva HTML/texto em caso de falha de rede ou erro 5xx.
 */
export async function readApiJsonSafe<T extends Record<string, unknown>>(
  response: Response,
): Promise<T> {
  const text = await response.text();
  if (!text.trim()) {
    return {} as T;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as T;
    }
    return {} as T;
  } catch {
    return {
      error: response.ok
        ? undefined
        : `Erro no servidor (HTTP ${response.status}).`,
    } as unknown as T;
  }
}
