import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installGlobalApiCsrfInterceptor,
  MQ_CSRF_HEADER_NAME,
  MQ_CSRF_HEADER_VALUE,
} from './apiFetch.ts';

test('installGlobalApiCsrfInterceptor handles writable fetch target', () => {
  const spy = (async () => new Response('ok')) as typeof fetch;
  const target: { fetch: typeof fetch } & Record<string, unknown> = {
    fetch: spy,
  };

  const installed = installGlobalApiCsrfInterceptor(target);
  assert.equal(installed, true);
  assert.notEqual(target.fetch, spy);
});

test('installGlobalApiCsrfInterceptor handles own getter-only configurable fetch', () => {
  const spy = (async () => new Response('ok')) as typeof fetch;
  const target = {} as { fetch: typeof fetch } & Record<string, unknown>;
  Object.defineProperty(target, 'fetch', {
    get: () => spy,
    configurable: true,
    enumerable: true,
  });

  const installed = installGlobalApiCsrfInterceptor(target);
  assert.equal(installed, true);
  assert.notEqual(target.fetch, spy);
});

test('installGlobalApiCsrfInterceptor handles prototype getter-only fetch without throwing', () => {
  const spy = (async () => new Response('ok')) as typeof fetch;
  const proto = {};
  Object.defineProperty(proto, 'fetch', {
    get: () => spy,
    configurable: true,
    enumerable: true,
  });
  const target = Object.create(proto) as { fetch: typeof fetch } & Record<
    string,
    unknown
  >;

  const installed = installGlobalApiCsrfInterceptor(target);
  assert.equal(installed, true);
  assert.notEqual(target.fetch, spy);
});

test('installGlobalApiCsrfInterceptor fails gracefully on non-configurable getter-only fetch', () => {
  const spy = (async () => new Response('ok')) as typeof fetch;
  const target = {} as { fetch: typeof fetch } & Record<string, unknown>;
  Object.defineProperty(target, 'fetch', {
    get: () => spy,
    configurable: false,
    enumerable: true,
  });

  const installed = installGlobalApiCsrfInterceptor(target);
  assert.equal(installed, false);
  assert.equal(target.fetch, spy);
});

test('installGlobalApiCsrfInterceptor attaches CSRF header only for same-origin /api/ requests', async () => {
  const calls: Array<{ url: string; csrf: string | null }> = [];
  const spy = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: typeof input === 'string' ? input : input.toString(),
      csrf: headers.get(MQ_CSRF_HEADER_NAME),
    });
    return new Response('ok');
  }) as typeof fetch;

  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    location: { origin: 'https://studio.example.com' },
  };
  try {
    const target: { fetch: typeof fetch } & Record<string, unknown> = {
      fetch: spy,
    };
    assert.equal(installGlobalApiCsrfInterceptor(target), true);

    await target.fetch('/api/admin/services', { method: 'POST' });
    await target.fetch('https://external.example.org/data', { method: 'GET' });

    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.csrf, MQ_CSRF_HEADER_VALUE);
    assert.equal(calls[1]?.csrf, null);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
});
