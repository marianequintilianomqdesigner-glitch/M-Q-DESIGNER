import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMaskedCpfHint,
  buildMaskedEmailHint,
  buildMaskedFirstNameHint,
  buildMaskedPhoneHint,
  extractLast4Digits,
  isAuthCallbackPathname,
  isPendingPlaceholder,
  matchesFirstName,
  parseAuthCallbackFromLocation,
} from './authCallback.ts';

test('reconhece todas as rotas dedicadas de e-mail (/auth/*)', () => {
  assert.equal(isAuthCallbackPathname('/auth/confirmar-cadastro'), true);
  assert.equal(isAuthCallbackPathname('/auth/redefinir-senha/'), true);
  assert.equal(isAuthCallbackPathname('/auth/confirmar-email'), true);
  assert.equal(isAuthCallbackPathname('/auth/acesso-magico'), true);
  assert.equal(isAuthCallbackPathname('/auth/convite'), true);
  assert.equal(isAuthCallbackPathname('/'), false);
  assert.equal(isAuthCallbackPathname('/gestao-mq-privado'), false);
});

test('parseAuthCallbackFromLocation lê token_hash e type na rota de redefinição', () => {
  const parsed = parseAuthCallbackFromLocation(
    '/auth/redefinir-senha',
    '?token_hash=abc123token&type=recovery&origin=admin',
    '',
  );
  assert.ok(parsed);
  assert.equal(parsed.actionType, 'recovery');
  assert.equal(parsed.tokenHash, 'abc123token');
  assert.equal(parsed.originHint, 'admin');
  assert.equal(parsed.hasVerificationCredential, true);
});

test('parseAuthCallbackFromLocation intercepta rota /auth/* mesmo sem token para exibir bloqueio seguro', () => {
  const parsed = parseAuthCallbackFromLocation(
    '/auth/redefinir-senha',
    '',
    '',
  );
  assert.ok(parsed);
  assert.equal(parsed.actionType, 'recovery');
  assert.equal(parsed.hasVerificationCredential, false);
});

test('parseAuthCallbackFromLocation intercepta fluxo implícito (#access_token) na raiz mas ignora #entrar', () => {
  const ignored = parseAuthCallbackFromLocation('/', '', '#entrar');
  assert.equal(ignored, null);

  const implicit = parseAuthCallbackFromLocation(
    '/',
    '',
    '#access_token=jwt_abc&refresh_token=ref_123&type=recovery',
  );
  assert.ok(implicit);
  assert.equal(implicit.actionType, 'recovery');
  assert.equal(implicit.accessToken, 'jwt_abc');
  assert.equal(implicit.refreshToken, 'ref_123');
  assert.equal(implicit.hasVerificationCredential, true);
});

test('parseAuthCallbackFromLocation lê código PKCE (?code=...) em /auth/confirmar-email', () => {
  const parsed = parseAuthCallbackFromLocation(
    '/auth/confirmar-email',
    '?code=pkce_code_987',
    '',
  );
  assert.ok(parsed);
  assert.equal(parsed.actionType, 'email_change');
  assert.equal(parsed.code, 'pkce_code_987');
  assert.equal(parsed.hasVerificationCredential, true);
});

test('helpers de verificação de identidade mascaram corretamente sem vazar respostas', () => {
  assert.equal(isPendingPlaceholder('PENDENTE-123'), true);
  assert.equal(isPendingPlaceholder('123.456.789-09'), false);

  const cpfHint = buildMaskedCpfHint('123.456.789-09');
  assert.equal(cpfHint, '12*.***.***-**');

  const phoneHint = buildMaskedPhoneHint('(69) 99988-7766');
  assert.equal(phoneHint, '(69) *****-••••');
  assert.equal(phoneHint?.includes('7766'), false);
  assert.equal(extractLast4Digits('(69) 99988-7766'), '7766');

  assert.equal(buildMaskedFirstNameHint('Mariane Quintiliano'), 'M******');
  assert.equal(matchesFirstName('Mariane Quintiliano', 'mariane'), true);
  assert.equal(matchesFirstName('Máriane Quintiliano', 'Mariane'), true);
  assert.equal(matchesFirstName('Mariane Quintiliano', 'Camila'), false);
  assert.equal(buildMaskedEmailHint('mariane@studio.com'), 'ma***@studio.com');
});
