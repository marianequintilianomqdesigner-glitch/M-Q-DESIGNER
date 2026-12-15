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

test('getAppBaseUrl falls back cleanly across env, VERCEL_URL, origin, and host', () => {
  const prevAppBase = process.env.APP_BASE_URL;
  const prevAppUrl = process.env.APP_URL;
  const prevVercel = process.env.VERCEL_URL;
  try {
    delete process.env.APP_BASE_URL;
    delete process.env.APP_URL;
    process.env.VERCEL_URL = 'mq-designer-preview.vercel.app';
    assert.equal(getAppBaseUrl(), 'https://mq-designer-preview.vercel.app');

    delete process.env.VERCEL_URL;
    assert.equal(
      getAppBaseUrl('ignored.example.com', 'https', 'https://cliente.mq.app/'),
      'https://cliente.mq.app',
    );
    assert.equal(
      getAppBaseUrl('studio.mq.app', 'https'),
      'https://studio.mq.app',
    );
  } finally {
    if (prevAppBase !== undefined) process.env.APP_BASE_URL = prevAppBase;
    else delete process.env.APP_BASE_URL;
    if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl;
    else delete process.env.APP_URL;
    if (prevVercel !== undefined) process.env.VERCEL_URL = prevVercel;
    else delete process.env.VERCEL_URL;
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
