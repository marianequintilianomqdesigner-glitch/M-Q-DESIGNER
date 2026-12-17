export const MQ_CSRF_HEADER_NAME = 'X-Requested-With';
export const MQ_CSRF_HEADER_VALUE = 'MQ-App';

let fetchInterceptorInstalled = false;

function isSameOriginApiRequest(input: RequestInfo | URL): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (!rawUrl) return false;
    if (rawUrl.startsWith('/api/')) return true;

    const resolved = new URL(rawUrl, window.location.origin);
    return (
      resolved.origin === window.location.origin &&
      resolved.pathname.startsWith('/api/')
    );
  } catch {
    return false;
  }
}

function attachCsrfHeader(
  input: RequestInfo | URL,
  init?: RequestInit,
): [RequestInfo | URL, RequestInit] {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  if (!headers.has(MQ_CSRF_HEADER_NAME)) {
    headers.set(MQ_CSRF_HEADER_NAME, MQ_CSRF_HEADER_VALUE);
  }
  return [
    input,
    {
      ...init,
      headers,
    },
  ];
}

/**
 * Wrapper oficial de chamadas `/api/*` no frontend, anexando sempre o cabeçalho
 * anti-CSRF `X-Requested-With: MQ-App` e `credentials: 'same-origin'`.
 */
export function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const [nextInput, nextInit] = attachCsrfHeader(input, {
    credentials: 'same-origin',
    ...init,
  });
  return fetch(nextInput, nextInit);
}

/**
 * Instala um interceptador leve em `window.fetch` exclusivamente para requisições
 * same-origin `/api/*`, garantindo que 100% das rotas da plataforma enviem
 * `X-Requested-With: MQ-App` sem quebrar chamadas de terceiros (Supabase, storage, etc.).
 */
export function installGlobalApiCsrfInterceptor(
  target: Pick<typeof globalThis, 'fetch'> & Record<string, unknown> =
    typeof window !== 'undefined' ? (window as unknown as Pick<typeof globalThis, 'fetch'> & Record<string, unknown>) : (globalThis as unknown as Pick<typeof globalThis, 'fetch'> & Record<string, unknown>),
): boolean {
  if (typeof target === 'undefined' || !target) return false;
  if (target === (typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null) && fetchInterceptorInstalled) {
    return true;
  }
  if (typeof target.fetch !== 'function') return false;

  const nativeFetch = target.fetch.bind(target);
  const wrappedFetch: typeof fetch = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (!isSameOriginApiRequest(input)) {
      return nativeFetch(input, init);
    }
    const [nextInput, nextInit] = attachCsrfHeader(input, init);
    return nativeFetch(nextInput, nextInit);
  };

  let installed = false;
  try {
    const ownDesc = Object.getOwnPropertyDescriptor(target, 'fetch');
    const canAssignDirectly =
      !ownDesc || Boolean(ownDesc.writable) || typeof ownDesc.set === 'function';

    if (canAssignDirectly) {
      target.fetch = wrappedFetch;
      installed = target.fetch === wrappedFetch;
    } else if (ownDesc.configurable) {
      Object.defineProperty(target, 'fetch', {
        value: wrappedFetch,
        writable: true,
        configurable: true,
        enumerable: ownDesc.enumerable ?? true,
      });
      installed = target.fetch === wrappedFetch;
    }
  } catch {
    // Fallback para ambientes onde `window.fetch` é somente leitura (ex.: iframe sandbox ou extensão)
    try {
      const ownDesc = Object.getOwnPropertyDescriptor(target, 'fetch');
      if (!ownDesc || ownDesc.configurable) {
        Object.defineProperty(target, 'fetch', {
          value: wrappedFetch,
          writable: true,
          configurable: true,
          enumerable: ownDesc?.enumerable ?? true,
        });
        installed = target.fetch === wrappedFetch;
      }
    } catch {
      installed = false;
    }
  }

  if (
    installed &&
    typeof window !== 'undefined' &&
    target === (window as unknown as Record<string, unknown>)
  ) {
    fetchInterceptorInstalled = true;
  }
  return installed;
}
