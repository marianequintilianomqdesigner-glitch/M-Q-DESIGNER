import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareVapidKeys,
  extractOtpFromBroadcastPayload,
  extractOtpFromSearch,
  extractOtpFromUrlString,
  normalizeSixDigitOtp,
} from './accessCodeOtp';
import { cleanVapidKey } from '../../serverless/push/dispatch';
import { getSlotsForRole } from '../routes/slots';

test('normalizeSixDigitOtp validates strictly 6 digits', () => {
  assert.equal(normalizeSixDigitOtp('123456'), '123456');
  assert.equal(normalizeSixDigitOtp(' 12-34 56 '), '123456');
  assert.equal(normalizeSixDigitOtp(987654), '987654');
  assert.equal(normalizeSixDigitOtp('12345'), null);
  assert.equal(normalizeSixDigitOtp('1234567'), null);
  assert.equal(normalizeSixDigitOtp(null), null);
});

test('extractOtpFromSearch parses ?code and auto flags cleanly', () => {
  assert.deepEqual(extractOtpFromSearch('?code=482910&auto=1'), {
    code: '482910',
    auto: true,
  });
  assert.deepEqual(extractOtpFromSearch('code=482910&auto=0'), {
    code: '482910',
    auto: false,
  });
  assert.deepEqual(extractOtpFromSearch('?code=482910'), {
    code: '482910',
    auto: true,
  });
  assert.equal(extractOtpFromSearch('?code=abc'), null);
  assert.equal(extractOtpFromSearch(''), null);
});

test('extractOtpFromUrlString pulls 6-digit code from relative or full URLs', () => {
  assert.equal(
    extractOtpFromUrlString('/confirmar-acesso?code=774411&auto=1'),
    '774411',
  );
  assert.equal(
    extractOtpFromUrlString('https://app.example.com/confirmar-acesso?code=112233'),
    '112233',
  );
  assert.equal(extractOtpFromUrlString('/confirmar-acesso'), null);
});

test('extractOtpFromBroadcastPayload enforces strict targetUserId account isolation', () => {
  assert.equal(
    extractOtpFromBroadcastPayload(
      {
        type: 'access_code_otp',
        otpCode: '654321',
        targetUserId: 'user-a',
      },
      'user-a',
    ),
    '654321',
  );

  // Another account's OTP must NEVER be auto-filled into this session
  assert.equal(
    extractOtpFromBroadcastPayload(
      {
        type: 'access_code_otp',
        otpCode: '654321',
        targetUserId: 'user-b',
      },
      'user-a',
    ),
    null,
  );

  // Supports notificationclick URL fallback
  assert.equal(
    extractOtpFromBroadcastPayload(
      {
        type: 'MQ_OPEN_NOTIFICATION_URL',
        url: '/confirmar-acesso?code=555000&auto=1',
      },
      'user-a',
    ),
    '555000',
  );

  assert.equal(
    extractOtpFromBroadcastPayload({ type: 'unrelated_event', otpCode: '123456' }, 'user-a'),
    null,
  );
});

test('compareVapidKeys compares applicationServerKey bytes accurately', () => {
  const expected = new Uint8Array([4, 10, 20, 30, 40]);
  const sameBuffer = new Uint8Array([4, 10, 20, 30, 40]).buffer;
  const diffBuffer = new Uint8Array([4, 10, 20, 30, 41]).buffer;
  const shortBuffer = new Uint8Array([4, 10, 20]).buffer;

  assert.equal(compareVapidKeys(sameBuffer, expected), true);
  assert.equal(compareVapidKeys(diffBuffer, expected), false);
  assert.equal(compareVapidKeys(shortBuffer, expected), false);
  assert.equal(compareVapidKeys(null, expected), false);
});

test('cleanVapidKey strips surrounding quotes, whitespace, and newlines', () => {
  assert.equal(cleanVapidKey('  "BEl62iUYgUivxIkv69yViEuiBIa" \r\n '), 'BEl62iUYgUivxIkv69yViEuiBIa');
  assert.equal(cleanVapidKey("'abc\ndef\tghi'"), 'abcdefghi');
  assert.equal(cleanVapidKey(undefined), '');
});

test('sidebar slots match exact order and role isolation with Configuracoes last', () => {
  const ownerSlots = getSlotsForRole('owner');
  assert.equal(ownerSlots.length, 12);
  assert.deepEqual(
    ownerSlots.map((s) => s.label),
    [
      'Dashboard',
      'Agenda',
      'Clientes',
      'Vitrine e Serviços',
      'Caixa',
      'Estoque',
      'Relatórios',
      'Horários',
      'Equipe',
      'Mensagens',
      'Notificações',
      'Configurações',
    ],
  );
  assert.equal(ownerSlots[ownerSlots.length - 1]?.id, 'perfil');

  const adminSlots = getSlotsForRole('admin');
  assert.equal(adminSlots.length, 11);
  assert.equal(adminSlots.some((s) => s.id === 'admin-equipe'), false);
  assert.equal(adminSlots[adminSlots.length - 1]?.id, 'perfil');
  assert.equal(adminSlots[adminSlots.length - 1]?.label, 'Configurações');

  const clientSlots = getSlotsForRole('client');
  assert.equal(clientSlots[clientSlots.length - 1]?.id, 'perfil');
});
