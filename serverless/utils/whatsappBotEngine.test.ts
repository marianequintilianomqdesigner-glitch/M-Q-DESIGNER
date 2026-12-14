import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  brPhoneCanonicalKey,
  buildClientOtpTriggerMessage,
  formatClientStatusReplyMessage,
  formatOtpReplyMessage,
  formatWelcomeMenuReplyMessage,
  parseBridgeInboundPayload,
  safeSecretCompare,
  verifyMetaWebhookSignature,
} from './whatsappBotEngine.ts';

test('brPhoneCanonicalKey normalizes 10, 11, 12, and 13 digit BR phone formats identically', () => {
  assert.equal(brPhoneCanonicalKey('(69) 99362-6777'), '5569993626777');
  assert.equal(brPhoneCanonicalKey('69993626777'), '5569993626777');
  assert.equal(brPhoneCanonicalKey('+55 (69) 99362-6777'), '5569993626777');
  // 12-digit legacy mobile without 9th digit gets normalized to 13 digits
  assert.equal(brPhoneCanonicalKey('556993626777'), '5569993626777');
  assert.equal(brPhoneCanonicalKey('6993626777'), '5569993626777');
  // Landline starting with 3 keeps 12 digits
  assert.equal(brPhoneCanonicalKey('6932211234'), '556932211234');
  assert.equal(brPhoneCanonicalKey(''), '');
});

test('formatOtpReplyMessage generates distinct PT-BR messages for first_login and password_reset', () => {
  const firstLoginMsg = formatOtpReplyMessage({
    purpose: 'first_login',
    clientName: 'Ana Paula Silva',
    code: '482910',
    expiryMinutes: 15,
  });
  assert.match(firstLoginMsg, /Ana/);
  assert.match(firstLoginMsg, /482910/);
  assert.match(firstLoginMsg, /confirmação do WhatsApp/i);
  assert.match(firstLoginMsg, /15 minutos/);

  const resetMsg = formatOtpReplyMessage({
    purpose: 'password_reset',
    clientName: 'Beatriz Costa',
    code: '913704',
    expiryMinutes: 10,
  });
  assert.match(resetMsg, /Beatriz/);
  assert.match(resetMsg, /913704/);
  assert.match(resetMsg, /redefinir sua senha/i);
  assert.match(resetMsg, /10 minutos/);
});

test('formatClientStatusReplyMessage includes active booking details or fallback portal link', () => {
  const withApt = formatClientStatusReplyMessage({
    clientName: 'Camila Ferreira',
    nextAppointment: {
      service_name: 'Alongamento em Gel',
      scheduled_date: '2026-12-20',
      start_time: '14:30:00',
      booking_code: 'MQ-2026-9911',
    },
    appBaseUrl: 'https://studio.example.com',
  });
  assert.match(withApt, /Camila/);
  assert.match(withApt, /Alongamento em Gel/);
  assert.match(withApt, /20\/12\/2026/);
  assert.match(withApt, /14:30/);
  assert.match(withApt, /MQ-2026-9911/);
  assert.match(withApt, /https:\/\/studio\.example\.com/);

  const withoutApt = formatClientStatusReplyMessage({
    clientName: 'Camila Ferreira',
    nextAppointment: null,
    appBaseUrl: 'https://studio.example.com',
  });
  assert.match(withoutApt, /não possui nenhum agendamento ativo/i);
  assert.match(withoutApt, /https:\/\/studio\.example\.com/);
});

test('formatWelcomeMenuReplyMessage handles unknown and pre-registered numbers', () => {
  const unknown = formatWelcomeMenuReplyMessage({
    preRegistrationName: null,
    appBaseUrl: 'https://studio.example.com',
  });
  assert.match(unknown, /Mariane Quintiliano — Nail Designer/);
  assert.match(unknown, /https:\/\/studio\.example\.com/);

  const preReg = formatWelcomeMenuReplyMessage({
    preRegistrationName: 'Juliana Mendes',
    appBaseUrl: 'https://studio.example.com',
  });
  assert.match(preReg, /Juliana/);
});

test('buildClientOtpTriggerMessage formats trigger tags cleanly', () => {
  assert.equal(
    buildClientOtpTriggerMessage({ purpose: 'first_login', requestToken: 'cod-4821' }),
    'Olá, Mariane! Solicito meu código de confirmação do WhatsApp (#COD-4821).',
  );
  assert.equal(
    buildClientOtpTriggerMessage({ purpose: 'password_reset', requestToken: 'COD-9900' }),
    'Olá, Mariane! Solicito meu código para redefinir minha senha (#COD-9900).',
  );
});

test('verifyMetaWebhookSignature validates HMAC-SHA256 signature safely', () => {
  const secret = 'test-app-secret-123';
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
  const digest = crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');

  assert.equal(verifyMetaWebhookSignature(raw, `sha256=${digest}`, secret), true);
  assert.equal(verifyMetaWebhookSignature(raw, `sha256=${'0'.repeat(64)}`, secret), false);
  assert.equal(verifyMetaWebhookSignature(raw, undefined, secret), false);
  assert.equal(verifyMetaWebhookSignature(raw, 'invalid-format', secret), false);
});

test('safeSecretCompare handles equal, different, and varying-length strings', () => {
  assert.equal(safeSecretCompare('my-secret-token', 'my-secret-token'), true);
  assert.equal(safeSecretCompare('my-secret-token', 'other'), false);
  assert.equal(safeSecretCompare('', 'non-empty'), false);
});

test('parseBridgeInboundPayload parses AutoResponder WA, Evolution API, and generic payloads', () => {
  const autoResp = parseBridgeInboundPayload({
    query: { sender: '+55 69 99362-6777', message: 'Olá #COD-4821', isGroup: false },
  });
  assert.ok(autoResp);
  assert.equal(autoResp.format, 'autoresponder_wa');
  assert.equal(autoResp.senderPhone, '+55 69 99362-6777');
  assert.equal(autoResp.inboundText, 'Olá #COD-4821');
  assert.equal(autoResp.ignore, false);

  const evo = parseBridgeInboundPayload({
    data: {
      key: { remoteJid: '5569993626777@s.whatsapp.net', fromMe: false, id: 'EVO-MSG-1' },
      message: { conversation: 'Quero meu código' },
    },
  });
  assert.ok(evo);
  assert.equal(evo.format, 'evolution_api');
  assert.equal(evo.senderPhone, '5569993626777');
  assert.equal(evo.waMessageId, 'EVO-MSG-1');
  assert.equal(evo.ignore, false);

  const evoFromMe = parseBridgeInboundPayload({
    data: {
      key: { remoteJid: '5569993626777@s.whatsapp.net', fromMe: true, id: 'EVO-MSG-2' },
      message: { conversation: 'Resposta do bot' },
    },
  });
  assert.ok(evoFromMe);
  assert.equal(evoFromMe.ignore, true);

  const generic = parseBridgeInboundPayload({
    senderPhone: '69993626777',
    messageText: 'Confirmar agendamento #MQ-1234',
    waMessageId: 'GEN-1',
  });
  assert.ok(generic);
  assert.equal(generic.format, 'generic');
  assert.equal(generic.senderPhone, '69993626777');
  assert.equal(generic.waMessageId, 'GEN-1');
});
