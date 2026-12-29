import assert from 'node:assert/strict';
import test from 'node:test';
import { getAppBaseUrl } from './adminAuth.ts';
import {
  formatSmtpErrorMessage,
  maskMailerSender,
  sanitizeGmailAppPassword,
} from './mailer.ts';
import { hashClientAccessCode } from '../../serverless/auth/send-access-code.ts';

test('sanitizeGmailAppPassword removes all internal spaces and newlines', () => {
  assert.equal(
    sanitizeGmailAppPassword('  abcd efgh ijkl mnop \n'),
    'abcdefghijklmnop',
  );
  assert.equal(sanitizeGmailAppPassword(undefined), '');
});

test('formatSmtpErrorMessage maps EAUTH/535 to clear Portuguese diagnostic', () => {
  const eauth = Object.assign(new Error('535-5.7.8 Username and Password not accepted'), {
    code: 'EAUTH',
    responseCode: 535,
  });
  const msg = formatSmtpErrorMessage(eauth);
  assert.match(msg, /EAUTH\/535/);
  assert.match(msg, /Senha de App/i);

  const timeout = Object.assign(new Error('Connection timeout'), {
    code: 'ETIMEDOUT',
  });
  assert.match(formatSmtpErrorMessage(timeout), /smtp\.gmail\.com:465/);
});

test('maskMailerSender hides local part safely', () => {
  assert.equal(
    maskMailerSender('marianestudio@gmail.com'),
    'mar***@gmail.com',
  );
  assert.equal(maskMailerSender(null), null);
});

test('getAppBaseUrl always resolves to the official production origin', () => {
  const urlEnvKeys = [
    'PUBLIC_APP_URL',
    'APP_URL',
    'SITE_URL',
    'APP_BASE_URL',
    'VERCEL_PROJECT_PRODUCTION_URL',
    'VERCEL_URL',
    'VERCEL_BRANCH_URL',
  ] as const;
  const saved = new Map(urlEnvKeys.map((key) => [key, process.env[key]]));
  try {
    for (const key of urlEnvKeys) delete process.env[key];
    // Preview/deployment URLs (protegidas pelo login SSO da Vercel) e os
    // argumentos de host/origin são sempre ignorados na geração de links.
    process.env.VERCEL_URL =
      'm-q-designer-marianequintilianomqdesigner-glitch.vercel.app';
    process.env.VERCEL_BRANCH_URL =
      'm-q-designer-git-main-marianequintilianomqdesigner-glitch.vercel.app';
    assert.equal(getAppBaseUrl(), 'https://www.marianemqnaildesigner.com.br');
    assert.equal(
      getAppBaseUrl('ignored.example.com', 'https', 'https://cliente.mq.app/'),
      'https://www.marianemqnaildesigner.com.br',
    );
    assert.equal(
      getAppBaseUrl('studio.mq.app', 'https'),
      'https://www.marianemqnaildesigner.com.br',
    );

    // Uma origem pública oficial configurada tem prioridade, desde que não
    // seja host de preview protegido pelo SSO.
    process.env.PUBLIC_APP_URL = 'https://www.marianemqnaildesigner.com.br/';
    assert.equal(getAppBaseUrl(), 'https://www.marianemqnaildesigner.com.br');
  } finally {
    for (const key of urlEnvKeys) {
      const previous = saved.get(key);
      if (previous !== undefined) process.env[key] = previous;
      else delete process.env[key];
    }
  }
});

test('hashClientAccessCode is deterministic and isolated across purposes', () => {
  const h1 = hashClientAccessCode('user-1', 'first_login', '123456');
  const h2 = hashClientAccessCode('user-1', 'first_login', '123456');
  const h3 = hashClientAccessCode('user-1', 'password_reset', '123456');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.equal(h1.length, 64);
});
