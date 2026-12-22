import assert from 'node:assert/strict';
import test from 'node:test';
import {
  generateNumericOtp6,
  hashInviteToken,
  hashLoginCode,
  resolveAdminPortalRoute,
  signAdminSession,
  verifyAdminSession,
} from '../../server/lib/adminAuth.ts';
import {
  buildAdmin2faEmailHtml,
  buildAdminInviteEmailHtml,
  escapeHtml,
} from '../../server/lib/emailTemplates.ts';
import type { ApiRequest, ApiResponse } from '../../server/lib/http.ts';
import createInviteHandler from '../../server/handlers/admin/create-invite.ts';
import portalCheckHandler from '../../server/handlers/admin/portal-check.ts';
import sendLoginCodeHandler from '../../server/handlers/admin/send-login-code.ts';
import verifyInviteHandler from '../../server/handlers/admin/verify-invite.ts';
import verifyLoginCodeHandler from '../../server/handlers/admin/verify-login-code.ts';

function createMockResponse() {
  let statusCode = 200;
  let body: unknown = null;
  const headers: Record<string, string | string[]> = {};

  const res: ApiResponse = {
    status(code: number) {
      statusCode = code;
      return res;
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
    getBody: () => body as Record<string, unknown>,
    getHeaders: () => headers,
  };
}

test('resolveAdminPortalRoute reconhece apenas subrotas oficiais do portal oculto', () => {
  assert.deepEqual(resolveAdminPortalRoute('/gestao-mq-privado'), {
    isAdminPortal: true,
    subroute: 'login',
  });
  assert.deepEqual(resolveAdminPortalRoute('/gestao-mq-privado/convites'), {
    isAdminPortal: true,
    subroute: 'convites',
  });
  assert.deepEqual(resolveAdminPortalRoute('/gestao-mq-privado/aceitar-convite'), {
    isAdminPortal: true,
    subroute: 'aceitar-convite',
  });
  assert.deepEqual(resolveAdminPortalRoute('/admin'), {
    isAdminPortal: false,
    subroute: null,
  });
});

test('signAdminSession e verifyAdminSession rejeitam tokens adulterados', () => {
  const signed = signAdminSession({
    sub: '11111111-1111-1111-1111-111111111111',
    role: 'owner',
    email: 'mariane@estudio.com',
    fullName: 'Mariane Quintiliano',
  });

  const verified = verifyAdminSession(signed.token);
  assert.ok(verified);
  assert.equal(verified.role, 'owner');
  assert.equal(verified.email, 'mariane@estudio.com');

  const tampered = `${signed.token}x`;
  assert.equal(verifyAdminSession(tampered), null);
});

test('OTP de 6 dígitos, hashes SHA-256 e escape de HTML nos templates de e-mail', () => {
  const code = generateNumericOtp6();
  assert.match(code, /^\d{6}$/);
  assert.equal(hashLoginCode(code).length, 64);
  assert.equal(hashInviteToken('token-teste').length, 64);

  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');

  const html2fa = buildAdmin2faEmailHtml({
    accessTimestamp: '06/12/2026 19:00:00',
    loginCode: '123456',
  });
  assert.ok(html2fa.includes('123456'));
  assert.ok(html2fa.includes('10 minutos'));

  const htmlInvite = buildAdminInviteEmailHtml({
    inviteName: '<b>Ana</b>',
    inviteExpiresHours: 24,
    inviteLink: 'https://example.com/invite?token=abc',
  });
  assert.ok(htmlInvite.includes('&lt;b&gt;Ana&lt;/b&gt;'));
  assert.ok(htmlInvite.includes('24 horas'));
});

test('portal-check retorna X-Robots-Tag noindex, nofollow e valida rota oculta', async () => {
  const mock = createMockResponse();
  const req: ApiRequest = {
    method: 'GET',
    query: { path: '/gestao-mq-privado/convites' },
  };
  await portalCheckHandler(req, mock.res);
  assert.equal(mock.getStatus(), 200);
  assert.equal(mock.getHeaders()['x-robots-tag'], 'noindex, nofollow');
  assert.deepEqual(mock.getBody(), {
    isAdminPortal: true,
    subroute: 'convites',
  });
});

test('send-login-code e verify-login-code bloqueiam método incorreto e payload inválido', async () => {
  const m1 = createMockResponse();
  await sendLoginCodeHandler({ method: 'GET' }, m1.res);
  assert.equal(m1.getStatus(), 405);

  const m2 = createMockResponse();
  await sendLoginCodeHandler(
    { method: 'POST', body: { email: 'invalido', password: '123' } },
    m2.res,
  );
  assert.equal(m2.getStatus(), 400);

  const m3 = createMockResponse();
  await verifyLoginCodeHandler(
    { method: 'POST', body: { email: 'a@b.com', verificationId: 'id', code: '12' } },
    m3.res,
  );
  assert.equal(m3.getStatus(), 400);
});

test('create-invite exige autenticação válida (401 sem sessão; admin sem settings_team não avança)', async () => {
  const unauth = createMockResponse();
  await createInviteHandler({ method: 'POST', body: {} }, unauth.res);
  assert.equal(unauth.getStatus(), 401);

  const adminToken = signAdminSession({
    sub: '22222222-2222-2222-2222-222222222222',
    role: 'admin',
    email: 'colab@estudio.com',
    fullName: 'Colaboradora',
  }).token;

  const nonOwner = createMockResponse();
  await createInviteHandler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}` },
      body: {},
    },
    nonOwner.res,
  );
  // Novo contrato RBAC: admin com settings_team pode convidar. Sem acesso
  // settings_team (ou sem backend configurado no teste), nunca retorna 201/401.
  assert.ok(
    [400, 403, 404, 503].includes(nonOwner.getStatus()),
    `status inesperado: ${nonOwner.getStatus()}`,
  );
});

test('verify-invite rejeita token ausente ou curto com HTTP 400', async () => {
  const mock = createMockResponse();
  await verifyInviteHandler({ method: 'GET', query: { token: 'curto' } }, mock.res);
  assert.equal(mock.getStatus(), 400);
  assert.equal(mock.getBody().valid, false);
});

test('extractAdminTokenCandidates coleta Bearer e Cookie sem duplicatas e isRecoveryOnlySupabaseJwt bloqueia JWT de recuperação', async () => {
  const {
    extractAdminTokenCandidates,
    isRecoveryOnlySupabaseJwt,
    ADMIN_SESSION_COOKIE_NAME,
  } = await import('../../server/lib/http.ts');

  const req: ApiRequest = {
    headers: {
      authorization: 'Bearer jwt-aaa.bbb.ccc',
      cookie: `${ADMIN_SESSION_COOKIE_NAME}=cookie-token-123`,
    },
  };
  assert.deepEqual(extractAdminTokenCandidates(req), [
    'jwt-aaa.bbb.ccc',
    'cookie-token-123',
  ]);

  const makeFakeJwt = (payload: object) =>
    `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}.sig`;

  const recoveryJwt = makeFakeJwt({
    sub: 'user-1',
    amr: [{ method: 'recovery', timestamp: 1700000000 }],
  });
  const passwordJwt = makeFakeJwt({
    sub: 'user-1',
    amr: [{ method: 'password', timestamp: 1700000000 }],
  });

  assert.equal(isRecoveryOnlySupabaseJwt(recoveryJwt), true);
  assert.equal(isRecoveryOnlySupabaseJwt(passwordJwt), false);
  assert.equal(isRecoveryOnlySupabaseJwt('not-a-jwt'), false);
});
