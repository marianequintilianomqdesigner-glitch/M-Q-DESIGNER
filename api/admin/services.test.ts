import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAdminPortalRoute } from '../../server/lib/adminAuth.ts';
import type { ApiRequest, ApiResponse } from '../../server/lib/http.ts';
import {
  detectMediaMimeFromBuffer,
  validateServiceWritePayload,
} from '../../server/lib/mediaValidation.ts';
import adminServicesHandler from './services.ts';

function createMockResponse() {
  let statusCode = 200;
  const headers: Record<string, string | string[]> = {};
  let body: unknown = null;

  const res: ApiResponse = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
    },
    json(payload: unknown) {
      body = payload;
    },
  };

  return {
    res,
    getStatus: () => statusCode,
    getHeaders: () => headers,
    getBody: () => body,
  };
}

test('resolveAdminPortalRoute reconhece /servicos sob o slug administrativo oculto', () => {
  const prev = process.env.ADMIN_PORTAL_SLUG;
  process.env.ADMIN_PORTAL_SLUG = 'portal-interno-teste';
  try {
    assert.deepEqual(resolveAdminPortalRoute('/portal-interno-teste/servicos'), {
      isAdminPortal: true,
      subroute: 'servicos',
    });
  } finally {
    if (prev === undefined) delete process.env.ADMIN_PORTAL_SLUG;
    else process.env.ADMIN_PORTAL_SLUG = prev;
  }
});

test('detectMediaMimeFromBuffer valida magic bytes reais e rejeita spoofing', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const png = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
  ]);
  const webp = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from('WEBP'),
  ]);
  const mp4 = Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from('ftypmp42'),
  ]);
  const spoofedHtml = Buffer.from('<html><script>alert(1)</script></html>');

  assert.equal(detectMediaMimeFromBuffer(jpeg), 'image/jpeg');
  assert.equal(detectMediaMimeFromBuffer(png), 'image/png');
  assert.equal(detectMediaMimeFromBuffer(webp), 'image/webp');
  assert.equal(detectMediaMimeFromBuffer(mp4), 'video/mp4');
  assert.equal(detectMediaMimeFromBuffer(spoofedHtml), null);
});

test('validateServiceWritePayload valida criação completa e atualizações parciais de toggles', () => {
  const toggleOnly = validateServiceWritePayload(
    { isPublished: false },
    { partial: true },
  );
  assert.equal(toggleOnly.ok, true);
  if (toggleOnly.ok) {
    assert.deepEqual(toggleOnly.fields, { is_published: false });
  }

  const invalidCreate = validateServiceWritePayload(
    { name: 'Oi', categoryId: '', price: -5, durationMinutes: 0 },
    { partial: false },
  );
  assert.equal(invalidCreate.ok, false);
});

test('/api/admin/services exige sessão administrativa (401) e rejeita método não permitido (405)', async () => {
  const mock401 = createMockResponse();
  await adminServicesHandler({ method: 'GET', headers: {} } as ApiRequest, mock401.res);
  assert.equal(mock401.getStatus(), 401);
  assert.equal(mock401.getHeaders()['x-robots-tag'], 'noindex, nofollow');

  const mock405 = createMockResponse();
  await adminServicesHandler({ method: 'PUT', headers: {} } as ApiRequest, mock405.res);
  assert.equal(mock405.getStatus(), 405);
});
