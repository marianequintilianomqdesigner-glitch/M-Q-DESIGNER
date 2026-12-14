import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAdminSendWhatsappLoginCodeUrl,
  buildClientRequestWhatsappLoginCodeUrl,
  maskEmailForWhatsapp,
  parseClientOtpIdentifier,
} from './whatsappOtp.ts';
import { STUDIO_OFFICIAL_WHATSAPP_DIGITS } from './whatsapp.ts';
import {
  classifyNotificationDetailKind,
  getNotificationCategoryLabel,
} from './archivesNotifications.ts';

test('parseClientOtpIdentifier reconhece e-mail, telefone nacional/internacional e rejeita inválidos', () => {
  const emailRes = parseClientOtpIdentifier('  Maria@Estudio.com.br ');
  assert.equal(emailRes.ok, true);
  if (emailRes.ok && emailRes.kind === 'email') {
    assert.equal(emailRes.normalized, 'maria@estudio.com.br');
  } else {
    assert.fail('Era esperado kind=email');
  }

  const phoneRes = parseClientOtpIdentifier('(69) 99999-8888');
  assert.equal(phoneRes.ok, true);
  if (phoneRes.ok && phoneRes.kind === 'phone') {
    assert.equal(phoneRes.digits, '5569999998888');
    assert.equal(phoneRes.localDigits, '69999998888');
  } else {
    assert.fail('Era esperado kind=phone');
  }

  assert.equal(parseClientOtpIdentifier('').ok, false);
  assert.equal(parseClientOtpIdentifier('abc').ok, false);
  assert.equal(parseClientOtpIdentifier('12345').ok, false);
  assert.equal(parseClientOtpIdentifier('invalido@').ok, false);
});

test('maskEmailForWhatsapp protege privacidade preservando identificação', () => {
  assert.equal(maskEmailForWhatsapp('maria.silva@gmail.com'), 'm***a@gmail.com');
  assert.equal(maskEmailForWhatsapp('ab@teste.com'), 'a***@teste.com');
});

test('buildClientRequestWhatsappLoginCodeUrl aponta para o WhatsApp Business do estúdio sem expor código OTP', () => {
  const result = buildClientRequestWhatsappLoginCodeUrl({
    clientFirstName: 'Mariana Souza',
    maskedEmail: 'm***a@gmail.com',
    requestRef: 'MQ-84A2',
  });

  assert.equal(result.studioPhoneDigits, STUDIO_OFFICIAL_WHATSAPP_DIGITS);
  assert.ok(result.url.startsWith(`https://wa.me/${STUDIO_OFFICIAL_WHATSAPP_DIGITS}?text=`));
  assert.ok(result.message.includes('Mariana'));
  assert.ok(result.message.includes('MQ-84A2'));
  assert.ok(result.message.includes('WhatsApp Business'));
});

test('buildAdminSendWhatsappLoginCodeUrl gera link direto com código de 6 dígitos para a cliente', () => {
  const result = buildAdminSendWhatsappLoginCodeUrl({
    clientPhone: '(69) 99999-8888',
    clientName: 'Ana Paula Costa',
    code: '482910',
    expiresInMinutes: 10,
    requestRef: 'MQ-84A2',
  });

  assert.equal(result.phoneDigits, '5569999998888');
  assert.ok(result.url?.startsWith('https://wa.me/5569999998888?text='));
  assert.ok(result.message.includes('482910'));
  assert.ok(result.message.includes('10 minutos'));
  assert.ok(result.message.includes('Ana'));
});

test('classifyNotificationDetailKind classifica alertas de código WhatsApp Business corretamente', () => {
  assert.equal(
    classifyNotificationDetailKind('whatsapp_login_code_request', 'accounts'),
    'whatsapp_login_code',
  );
  assert.equal(
    getNotificationCategoryLabel('accounts', 'whatsapp_login_code_request'),
    'Código de Login (WhatsApp)',
  );
});
