import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDeferredPaymentThankYouMessage,
  buildServiceThankYouMessage,
  classifyThankYouServiceDomain,
} from './messageDispatchService';

test('classifyThankYouServiceDomain identifica manicure, pedicure, tranças, cabelo e genérico', () => {
  assert.equal(classifyThankYouServiceDomain('Blindagem em Gel'), 'manicure');
  assert.equal(classifyThankYouServiceDomain('Spa dos Pés e Pedicure'), 'pedicure');
  assert.equal(classifyThankYouServiceDomain('Tranças Box Braids Média'), 'trancas');
  assert.equal(classifyThankYouServiceDomain('Escova Modelada', 'Cabelo'), 'cabelo');
  assert.equal(classifyThankYouServiceDomain('Design de Sobrancelhas'), 'generic');
});

test('buildServiceThankYouMessage personaliza o texto conforme cada serviço e inclui recibo', () => {
  const nails = buildServiceThankYouMessage({
    clientName: 'Camila Ferreira',
    serviceName: 'Alongamento em Fibra',
    receiptCode: 'MQ-2026-0001',
    amountPaid: 180,
  });
  assert.match(nails, /Camila/);
  assert.match(nails, /unhas/i);
  assert.match(nails, /MQ-2026-0001/);

  const braids = buildServiceThankYouMessage({
    clientName: 'Larissa',
    serviceName: 'Tranças Nagô',
  });
  assert.match(braids, /tranças/i);
  assert.match(braids, /cetim/i);

  const generic = buildServiceThankYouMessage({
    clientName: 'Ana Paula',
    serviceName: 'Spa Relaxante',
  });
  assert.match(generic, /Spa Relaxante/);
});

test('buildDeferredPaymentThankYouMessage agradece sem emitir recibo de pago e registra data combinada', () => {
  const msg = buildDeferredPaymentThankYouMessage({
    clientName: 'Juliana Costa',
    serviceName: 'Banho de Gel',
    dueDateIso: '2026-12-20',
    amountPending: 140,
  });
  assert.match(msg, /Juliana/);
  assert.match(msg, /20\/12\/2026/);
  assert.match(msg, /140,00/);
  assert.doesNotMatch(msg, /\bPAGO\b/);
});
