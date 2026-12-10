import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isSameOriginMutation } from './http.ts';

describe('isSameOriginMutation', () => {
  it('allows requests with matching host or x-forwarded-host', () => {
    assert.equal(
      isSameOriginMutation({
        headers: {
          origin: 'https://studio.marianequintiliano.com.br',
          host: 'studio.marianequintiliano.com.br',
        },
      }),
      true,
    );
  });

  it('tolerates comma-separated x-forwarded-host chains and default ports behind proxies', () => {
    assert.equal(
      isSameOriginMutation({
        headers: {
          origin: 'https://Studio.Mariane.App:443',
          'x-forwarded-host': 'studio.mariane.app, internal-edge.vercel.net',
          host: 'internal-lambda.local',
        },
      }),
      true,
    );
  });

  it('falls back to matching host header when x-forwarded-host differs', () => {
    assert.equal(
      isSameOriginMutation({
        headers: {
          origin: 'http://localhost:3000',
          'x-forwarded-host': 'proxy.internal',
          host: 'localhost:3000',
        },
      }),
      true,
    );
  });

  it('allows non-browser requests without Origin header', () => {
    assert.equal(
      isSameOriginMutation({
        headers: {
          host: 'localhost:3000',
        },
      }),
      true,
    );
  });

  it('rejects cross-origin browser mutations', () => {
    assert.equal(
      isSameOriginMutation({
        headers: {
          origin: 'https://evil.example.com',
          host: 'studio.marianequintiliano.com.br',
        },
      }),
      false,
    );
  });
});
