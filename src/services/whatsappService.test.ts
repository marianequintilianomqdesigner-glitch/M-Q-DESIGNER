import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveWhatsappAdapter,
  syncLiveWhatsappConfig,
  whatsappService,
} from './whatsappService';

test('whatsappService reads live business_settings phone and late tolerance dynamically with zero hardcoded numbers', () => {
  syncLiveWhatsappConfig({
    phoneWhatsapp: '',
    lateToleranceMinutes: 20,
    whatsappMode: 'wa_me_business',
  });

  const withoutPhone = whatsappService.buildNewBooking({
    clientName: 'Ana Clara',
    serviceName: 'Alongamento em Gel',
    scheduledDate: '2026-12-10',
    period: 'morning',
    startTime: '09:00',
    endTime: '11:00',
    price: 180,
    bookingCode: 'MQ-261210-AAA111',
  });
  assert.equal(withoutPhone.url, null);

  // Admin atualiza número e tolerância -> propaga imediatamente
  syncLiveWhatsappConfig({
    phoneWhatsapp: '(69) 99988-7766',
    lateToleranceMinutes: 10,
    whatsappMode: 'wa_me_business',
  });

  const withPhone = whatsappService.buildSuspendedRenewalRequest({
    clientName: 'Ana Clara',
    serviceName: 'Alongamento em Gel',
    scheduledDate: '2026-12-10',
    startTime: '09:00',
    bookingCode: 'MQ-261210-AAA111',
    justification: 'Trânsito intenso',
  });
  assert.ok(withPhone.url?.startsWith('https://wa.me/5569999887766?text='));
  assert.ok(withPhone.message.includes('10 min'));
  assert.ok(withPhone.message.includes('Trânsito intenso'));
});

test('Fluxo A (admin pre-registered booking) includes unique registration link and tolerance', () => {
  syncLiveWhatsappConfig({
    phoneWhatsapp: '5569999887766',
    lateToleranceMinutes: 15,
    whatsappMode: 'wa_me_business',
  });

  const fluxA = whatsappService.buildAdminPreRegisteredBooking({
    firstName: 'Fernanda',
    clientPhone: '(69) 99876-5432',
    serviceName: 'Banho de Gel',
    scheduledDate: '2026-12-12',
    startTime: '14:00',
    endTime: '15:30',
    price: 130,
    bookingCode: 'MQ-261212-PRE123',
    registrationLink: 'https://mq.app/concluir-cadastro?token=abc123',
  });

  assert.ok(fluxA.url?.startsWith('https://wa.me/5569998765432?text='));
  assert.ok(fluxA.message.includes('https://mq.app/concluir-cadastro?token=abc123'));
  assert.ok(fluxA.message.includes('15 minutos'));
  assert.equal(resolveWhatsappAdapter('wa_me_business').mode, 'wa_me_business');
  assert.equal(resolveWhatsappAdapter('cloud_api').mode, 'cloud_api');
});
