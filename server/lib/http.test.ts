import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAdminSessionCookie,
  isSameOriginMutation,
} from './http.ts';
import {
  APP_CSRF_HEADER_NAME,
  APP_CSRF_HEADER_VALUE,
  evaluateOriginAndCsrf,
} from '../../api/_utils/originGuard.ts';
import { getAdminPortalSlug } from './adminAuth.ts';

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

  it('allows non-browser requests without Origin header when CSRF header is not required', () => {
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

describe('Security hardening: SameSite=Strict, CSRF guard, and fail-closed admin slug', () => {
  it('builds admin session cookie with HttpOnly and SameSite=Strict', () => {
    const cookie = buildAdminSessionCookie(
      'token.sig',
      { 'x-forwarded-proto': 'https' },
      3600,
    );
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Secure/);
    assert.doesNotMatch(cookie, /SameSite=Lax/);
  });

  it('enforces X-Requested-With: MQ-App and matching Origin on browser mutations in production', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const blockedNoHeader = evaluateOriginAndCsrf(
        {
          method: 'POST',
          headers: {
            origin: 'https://studio.marianequintiliano.com.br',
            host: 'studio.marianequintiliano.com.br',
          },
        },
        { requireRequestedWith: true },
      );
      assert.equal(blockedNoHeader.allowed, false);

      const allowedWithHeader = evaluateOriginAndCsrf(
        {
          method: 'POST',
          headers: {
            origin: 'https://studio.marianequintiliano.com.br',
            host: 'studio.marianequintiliano.com.br',
            [APP_CSRF_HEADER_NAME]: APP_CSRF_HEADER_VALUE,
          },
        },
        { requireRequestedWith: true },
      );
      assert.equal(allowedWithHeader.allowed, true);

      const blockedCrossOrigin = evaluateOriginAndCsrf(
        {
          method: 'POST',
          headers: {
            origin: 'https://attacker.example',
            host: 'studio.marianequintiliano.com.br',
            [APP_CSRF_HEADER_NAME]: APP_CSRF_HEADER_VALUE,
          },
        },
        { requireRequestedWith: true },
      );
      assert.equal(blockedCrossOrigin.allowed, false);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('fails closed on missing ADMIN_PORTAL_SLUG in production', () => {
    const prevSlug = process.env.ADMIN_PORTAL_SLUG;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    try {
      delete process.env.ADMIN_PORTAL_SLUG;
      process.env.NODE_ENV = 'production';
      process.env.VERCEL = '1';
      assert.equal(getAdminPortalSlug(), '');
    } finally {
      if (prevSlug === undefined) delete process.env.ADMIN_PORTAL_SLUG;
      else process.env.ADMIN_PORTAL_SLUG = prevSlug;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });
});
