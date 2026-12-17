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
export function installGlobalApiCsrfInterceptor(): void {
  if (typeof window === 'undefined' || fetchInterceptorInstalled) return;
  if (typeof window.fetch !== 'function') return;

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isSameOriginApiRequest(input)) {
      return nativeFetch(input, init);
    }
    const [nextInput, nextInit] = attachCsrfHeader(input, init);
    return nativeFetch(nextInput, nextInit);
  };
  fetchInterceptorInstalled = true;
}
