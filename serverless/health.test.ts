import test from 'node:test';
import assert from 'node:assert/strict';
import healthHandler, {
  type ApiResponseLike,
  type HealthPayload,
} from './health.ts';
import { isMailerConfigured, sendTransactionalEmail } from '../server/lib/mailer.ts';
import { isSupabaseAdminConfigured } from '../server/lib/supabaseAdmin.ts';

function createMockResponse() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown = null;

  const res: ApiResponseLike = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, value: string) {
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

test('GET /api/health returns 200 with sanitized infrastructure status and security headers', async () => {
  const mock = createMockResponse();
  await healthHandler({ method: 'GET' }, mock.res);

  assert.equal(mock.getStatus(), 200);
  const headers = mock.getHeaders();
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(headers['x-content-type-options'], 'nosniff');

  const payload = mock.getBody() as HealthPayload;
  assert.equal(payload.service, 'mariane-quintiliano-api');
  assert.equal(payload.checks.api, 'operational');
  assert.ok(['connected', 'not_configured', 'unreachable'].includes(payload.checks.database));
  assert.ok(['configured', 'not_configured'].includes(payload.checks.smtp));

  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes('SUPABASE_SERVICE_ROLE_KEY'), false);
  assert.equal(serialized.includes('GMAIL_SMTP_APP_PASSWORD'), false);
});

test('POST /api/health returns 405 Method Not Allowed', async () => {
  const mock = createMockResponse();
  await healthHandler({ method: 'POST' }, mock.res);

  assert.equal(mock.getStatus(), 405);
  assert.equal(mock.getHeaders()['allow'], 'GET');
});

test('mailer and supabaseAdmin handle unconfigured env gracefully without throwing', async () => {
  if (!isMailerConfigured()) {
    const result = await sendTransactionalEmail({
      to: 'teste@example.com',
      subject: 'Teste',
      html: '<p>Teste</p>',
    });
    assert.equal(result.ok, false);
  }
  assert.equal(typeof isSupabaseAdminConfigured(), 'boolean');
});
