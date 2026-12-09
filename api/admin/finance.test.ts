import test from 'node:test';
import assert from 'node:assert/strict';
import adminFinanceHandler from './finance';
import clientActionHandler from '../client/[action]';
import type { ApiRequest, ApiResponse } from '../../server/lib/http';

function createMockResponse() {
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

test('GET /api/admin/finance rejects unauthenticated requests with 401 and sets noindex', async () => {
  const req: ApiRequest = {
    method: 'GET',
    query: { resource: 'crm' },
    headers: {},
  };
  const mock = createMockResponse();
  await adminFinanceHandler(req, mock.res);

  assert.equal(mock.getStatus(), 401);
  assert.equal(mock.getHeaders()['x-robots-tag'], 'noindex, nofollow');
  assert.equal(mock.getBody().notes, undefined);
  assert.equal(mock.getBody().transactions, undefined);
});

test('POST /api/admin/finance rejects cross-origin mutation attempts with 403', async () => {
  const req: ApiRequest = {
    method: 'POST',
    headers: {
      origin: 'https://evil.example.com',
      host: 'mqdesigner.vercel.app',
    },
    body: { action: 'create-note', clientId: '00000000-0000-4000-8000-000000000001', noteText: 'Teste' },
  };
  const mock = createMockResponse();
  await adminFinanceHandler(req, mock.res);

  assert.equal(mock.getStatus(), 403);
});

test('GET /api/client/payments requires client Bearer token and never exposes admin notes/cash', async () => {
  const req: ApiRequest = {
    method: 'GET',
    query: { action: 'payments' },
    headers: {},
  };
  const mock = createMockResponse();
  await clientActionHandler(req, mock.res);

  assert.equal(mock.getStatus(), 401);
  const body = mock.getBody();
  assert.equal(body.notes, undefined);
  assert.equal(body.client_notes, undefined);
  assert.equal(body.cash_transactions, undefined);
});
