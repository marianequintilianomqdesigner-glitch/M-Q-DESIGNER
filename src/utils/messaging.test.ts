import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPreRegistrationInviteMessage,
  buildPreRegistrationWhatsappHref,
  DIRECT_MESSAGE_MAX_LENGTH,
  hasAtLeastOneLetter,
  resolveInstagramDirectInboxUrl,
  validateDirectMessageContent,
} from './messaging.ts';
import {
  classifyNotificationDetailKind,
  getNotificationCategoryLabel,
} from './archivesNotifications.ts';
import {
  normalizePushPreferences,
  urlBase64ToUint8Array,
} from './pushNotifications.ts';

test('hasAtLeastOneLetter rejects blank, numeric-only, symbol-only, and emoji-only messages', () => {
  assert.equal(hasAtLeastOneLetter(''), false);
  assert.equal(hasAtLeastOneLetter('     '), false);
  assert.equal(hasAtLeastOneLetter('1234567890'), false);
  assert.equal(hasAtLeastOneLetter('😍😍✨💅'), false);
  assert.equal(hasAtLeastOneLetter('123 😍!!! ...'), false);
});

test('hasAtLeastOneLetter accepts Latin and Portuguese accented letters', () => {
  assert.equal(hasAtLeastOneLetter('Olá'), true);
  assert.equal(hasAtLeastOneLetter('Á'), true);
  assert.equal(hasAtLeastOneLetter('ç'), true);
  assert.equal(hasAtLeastOneLetter('Oi! 😍 14:30'), true);
});

test('validateDirectMessageContent enforces min 1 letter and max length', () => {
  assert.equal(validateDirectMessageContent('   ').valid, false);
  assert.equal(validateDirectMessageContent('12345 😍').valid, false);
  assert.equal(
    validateDirectMessageContent('a'.repeat(DIRECT_MESSAGE_MAX_LENGTH + 1)).valid,
    false,
  );

  const ok = validateDirectMessageContent('  Bom dia, posso remarcar?  ');
  assert.equal(ok.valid, true);
  assert.equal(ok.normalized, 'Bom dia, posso remarcar?');
});

test('buildPreRegistrationInviteMessage includes name, optional appointment, and exclusive link', () => {
  const msg = buildPreRegistrationInviteMessage({
    firstName: 'Ana Paula',
    linkUrl: 'https://mq.app/concluir-cadastro?token=abc',
    lastAppointment: {
      serviceName: 'Alongamento em Gel',
      scheduledDate: '2026-12-15',
      startTime: '14:30:00',
    },
  });
  assert.match(msg, /Ana Paula/);
  assert.match(msg, /Alongamento em Gel/);
  assert.match(msg, /15\/12\/2026/);
  assert.match(msg, /14:30/);
  assert.match(msg, /https:\/\/mq\.app\/concluir-cadastro\?token=abc/);

  const waHref = buildPreRegistrationWhatsappHref('69 99362-6777', msg);
  assert.ok(waHref && waHref.startsWith('https://wa.me/5569993626777'));
});

test('resolveInstagramDirectInboxUrl adapts to Android, iOS, and Desktop', () => {
  assert.match(
    resolveInstagramDirectInboxUrl('Mozilla/5.0 (Linux; Android 14)'),
    /^intent:\/\/direct-inbox/,
  );
  assert.equal(
    resolveInstagramDirectInboxUrl('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)'),
    'instagram://direct-inbox',
  );
  assert.equal(
    resolveInstagramDirectInboxUrl('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'),
    'https://www.instagram.com/direct/inbox/',
  );
});

test('classifyNotificationDetailKind handles direct messages, moderation, preregistration, and pendencies', () => {
  assert.equal(
    classifyNotificationDetailKind('direct_message_received', 'messages'),
    'direct_message',
  );
  assert.equal(
    getNotificationCategoryLabel('messages', 'direct_message_received'),
    'Mensagem Direta',
  );
  assert.equal(
    classifyNotificationDetailKind('client_account_blocked', 'accounts'),
    'account_moderation',
  );
  assert.equal(
    classifyNotificationDetailKind('client_account_banned', 'moderation'),
    'account_moderation',
  );
  assert.equal(
    classifyNotificationDetailKind('preregistration_converted', 'accounts'),
    'preregistration',
  );
  assert.equal(
    classifyNotificationDetailKind('deferred_payment_due', 'pendencies'),
    'pendency',
  );
  assert.equal(
    classifyNotificationDetailKind('service_pendency_due'),
    'pendency',
  );
});

test('normalizePushPreferences includes messages and accounts toggles and urlBase64ToUint8Array validates input', () => {
  const prefs = normalizePushPreferences({ messages: false, accounts: 'false' });
  assert.equal(prefs.messages, false);
  assert.equal(prefs.accounts, false);
  assert.equal(prefs.new_booking, true);

  assert.throws(() => urlBase64ToUint8Array(''), /inválida/);
  assert.throws(() => urlBase64ToUint8Array('bad key!'), /inválida/);
  assert.ok(urlBase64ToUint8Array('SGVsbG8').byteLength > 0);
});
