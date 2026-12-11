import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDirectPortalMessageFromReceipt,
  classifyClientAccount,
  sanitizeOutboundRegistrationLink,
} from './clientAccountClassification';
import {
  buildWhatsappUrl,
  resolveInstagramDirectHref,
  resolveStudioWhatsappPhone,
  STUDIO_OFFICIAL_INSTAGRAM_DM_URL,
  STUDIO_OFFICIAL_INSTAGRAM_HANDLE,
  STUDIO_OFFICIAL_INSTAGRAM_PROFILE_URL,
  STUDIO_OFFICIAL_WHATSAPP_DIGITS,
} from './whatsapp';
import type { PaymentReceiptData } from './receiptFormatting';

test('classifies registered client accurately and blocks registration link', () => {
  const result = classifyClientAccount({
    clientId: 'client-123',
    preRegisteredClientId: null,
    isPreRegistered: false,
    clientPhone: '(69) 99362-6777',
  });

  assert.equal(result.status, 'registered');
  assert.equal(result.isRegistered, true);
  assert.equal(result.isPreRegistered, false);
  assert.equal(result.canSendInAppToClientPortal, true);
  assert.equal(result.shouldAttachRegistrationLink, false);
  assert.equal(
    sanitizeOutboundRegistrationLink(result, 'https://app.test/concluir-cadastro?token=abc'),
    null,
  );
});

test('migrated client with clientId is always treated as registered even if stale preClientId flag exists', () => {
  const result = classifyClientAccount({
    clientId: 'client-migrated-99',
    preRegisteredClientId: 'old-pre-id',
    isPreRegistered: true,
    contactChannel: 'instagram',
  });

  assert.equal(result.status, 'registered');
  assert.equal(result.isRegistered, true);
  assert.equal(result.canSendInAppToClientPortal, true);
  assert.equal(result.shouldAttachRegistrationLink, false);
  assert.equal(
    sanitizeOutboundRegistrationLink(result, 'https://app.test/concluir-cadastro?token=xyz'),
    null,
  );
});

test('classifies WhatsApp pre-registered client and preserves registration link', () => {
  const result = classifyClientAccount({
    clientId: null,
    preRegisteredClientId: 'pre-wa-1',
    contactChannel: 'whatsapp',
    clientPhone: '(69) 99876-5432',
  });

  assert.equal(result.status, 'pre_registered');
  assert.equal(result.isPreRegistered, true);
  assert.equal(result.canSendInAppToClientPortal, false);
  assert.equal(result.shouldAttachRegistrationLink, true);
  assert.equal(result.preferredExternalChannel, 'whatsapp');
  assert.equal(
    sanitizeOutboundRegistrationLink(result, 'https://app.test/concluir-cadastro?token=wa1'),
    'https://app.test/concluir-cadastro?token=wa1',
  );
});

test('classifies Instagram pre-registered client without phone and preserves registration link', () => {
  const result = classifyClientAccount({
    clientId: null,
    preRegisteredClientId: 'pre-ig-2',
    contactChannel: 'instagram',
    clientPhone: null,
  });

  assert.equal(result.status, 'pre_registered');
  assert.equal(result.isPreRegistered, true);
  assert.equal(result.canSendInAppToClientPortal, false);
  assert.equal(result.shouldAttachRegistrationLink, true);
  assert.equal(result.preferredExternalChannel, 'instagram');
  assert.equal(
    sanitizeOutboundRegistrationLink(result, 'https://app.test/concluir-cadastro?token=ig2'),
    'https://app.test/concluir-cadastro?token=ig2',
  );
});

test('official studio WhatsApp (69 99362-6777) and Instagram (@mari_naildesigner16) links resolve cleanly', () => {
  assert.equal(STUDIO_OFFICIAL_WHATSAPP_DIGITS, '5569993626777');
  assert.equal(STUDIO_OFFICIAL_INSTAGRAM_HANDLE, 'mari_naildesigner16');
  assert.equal(
    STUDIO_OFFICIAL_INSTAGRAM_PROFILE_URL,
    'https://www.instagram.com/mari_naildesigner16?evlk=NGRzbnp6ZGI2MDBl',
  );
  assert.equal(
    STUDIO_OFFICIAL_INSTAGRAM_DM_URL,
    'https://ig.me/m/mari_naildesigner16',
  );

  assert.equal(resolveStudioWhatsappPhone(''), '5569993626777');
  assert.equal(resolveStudioWhatsappPhone(null), '5569993626777');
  assert.equal(resolveStudioWhatsappPhone('(69) 99362-6777'), '5569993626777');

  const waUrl = buildWhatsappUrl(resolveStudioWhatsappPhone(''), 'Olá, Mariane!');
  assert.ok(waUrl?.startsWith('https://wa.me/5569993626777?text='));

  assert.equal(
    resolveInstagramDirectHref('Mozilla/5.0', 'studio'),
    'https://ig.me/m/mari_naildesigner16',
  );
  assert.equal(
    resolveInstagramDirectHref('Mozilla/5.0', 'inbox'),
    'https://www.instagram.com/direct/inbox/',
  );
});

test('builds direct portal receipt payload only for registered clients', () => {
  const baseReceipt: PaymentReceiptData = {
    receiptId: 'rcpt-1',
    receiptNumber: 1,
    receiptCode: 'MQ-2026-000001',
    paymentId: 'pay-1',
    appointmentId: 'apt-1',
    clientId: 'client-1',
    preClientId: null,
    issuedAt: '2026-12-10T15:00:00.000Z',
    studioName: 'Mariane Quintiliano — Nail Designer',
    studioWhatsapp: '5569993626777',
    clientName: 'Camila Ferreira',
    clientCpfMasked: '***.***.***-09',
    clientPhone: '(69) 99111-2222',
    contactChannel: 'whatsapp',
    serviceName: 'Alongamento em Fibra de Vidro',
    serviceCategory: 'Alongamento',
    appointmentDate: '2026-12-10',
    appointmentTime: '14:00',
    bookingCode: 'MQ-261210-CF01',
    paymentMethod: 'pix',
    paymentType: 'full',
    paymentStatus: 'paid',
    amountPaid: 220,
    amountPending: 0,
    totalServiceValue: 220,
    notes: 'Atendimento impecável',
    paidAt: '2026-12-10T15:00:00.000Z',
  };

  const registeredPayload = buildDirectPortalMessageFromReceipt({
    receipt: baseReceipt,
    thankYouMessage: 'Obrigada pela confiança, Camila!',
  });
  assert.ok(registeredPayload);
  assert.equal(registeredPayload.clientId, 'client-1');
  assert.equal(registeredPayload.receiptCode, 'MQ-2026-000001');
  assert.equal(registeredPayload.amountPaid, 220);

  const preRegPayload = buildDirectPortalMessageFromReceipt({
    receipt: { ...baseReceipt, clientId: null, preClientId: 'pre-99' },
    thankYouMessage: 'Obrigada!',
  });
  assert.equal(preRegPayload, null);
});
