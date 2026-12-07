import assert from 'node:assert/strict';
import test from 'node:test';
import clientHandler from './[action].ts';
import type { ApiRequest, ApiResponse } from '../../server/lib/http.ts';

function createMockRes() {
  let statusCode = 200;
  let body: unknown = null;
  const headers: Record<string, string | string[]> = {};

  const res: ApiResponse = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
    },
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
    },
  };

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body as Record<string, unknown>,
    getHeaders: () => headers,
  };
}

test('GET /api/client/security-challenge rejeita sem Bearer token e aplica X-Robots-Tag noindex', async () => {
  const mock = createMockRes();
  const req: ApiRequest = {
    method: 'GET',
    query: { action: 'security-challenge' },
    headers: {},
  };

  await clientHandler(req, mock.res);
  assert.equal(mock.getStatus(), 401);
  assert.equal(mock.getHeaders()['x-robots-tag'], 'noindex, nofollow');
});

test('POST /api/client/security-challenge retorna 405 Method Not Allowed', async () => {
  const mock = createMockRes();
  const req: ApiRequest = {
    method: 'POST',
    query: { action: 'security-challenge' },
    headers: {},
  };

  await clientHandler(req, mock.res);
  assert.equal(mock.getStatus(), 405);
  assert.equal(mock.getHeaders().allow, 'GET');
});

test('POST /api/client/complete-auth-action rejeita sem Bearer token', async () => {
  const mock = createMockRes();
  const req: ApiRequest = {
    method: 'POST',
    query: { action: 'complete-auth-action' },
    headers: {},
    body: { actionType: 'recovery' },
  };

  await clientHandler(req, mock.res);
  assert.equal(mock.getStatus(), 401);
  assert.equal(mock.getHeaders()['x-robots-tag'], 'noindex, nofollow');
});

test('GET /api/client/complete-auth-action retorna 405 Method Not Allowed', async () => {
  const mock = createMockRes();
  const req: ApiRequest = {
    method: 'GET',
    query: { action: 'complete-auth-action' },
    headers: {},
  };

  await clientHandler(req, mock.res);
  assert.equal(mock.getStatus(), 405);
  assert.equal(mock.getHeaders().allow, 'POST');
});
