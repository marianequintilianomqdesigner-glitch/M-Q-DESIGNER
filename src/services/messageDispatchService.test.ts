import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeferredPaymentThankYouMessage,
  buildServiceThankYouMessage,
  detectServiceThankYouCategory,
} from './messageDispatchService';

test('detectServiceThankYouCategory identifies manicure, pedicure, trancas, cabelo, and generic', () => {
  assert.equal(
    detectServiceThankYouCategory('Manicure', 'Alongamento em Fibra de Vidro'),
    'manicure',
  );
  assert.equal(
    detectServiceThankYouCategory(null, 'Esmaltação em Gel Premium'),
    'manicure',
  );
  assert.equal(
    detectServiceThankYouCategory('Pedicure', 'Spa dos Pés'),
    'pedicure',
  );
  assert.equal(
    detectServiceThankYouCategory(null, 'Box Braids Longas'),
    'trancas',
  );
  assert.equal(
    detectServiceThankYouCategory('Tranças', 'Nagô Desenhada'),
    'trancas',
  );
  assert.equal(
    detectServiceThankYouCategory('Cabelo', 'Escova Modelada'),
    'cabelo',
  );
  assert.equal(
    detectServiceThankYouCategory(null, 'Atendimento Personalizado'),
    'generic',
  );
});

test('buildServiceThankYouMessage personalizes first name, formatted value, and category tips', () => {
  const manicureMsg = buildServiceThankYouMessage({
    clientName: 'Camila Ferreira',
    serviceName: 'Alongamento em Gel',
    serviceCategory: 'manicure',
    totalPaid: 180,
  });
  assert.match(manicureMsg, /Olá, Camila!/);
  assert.match(manicureMsg, /cuidar das suas unhas/i);
  assert.match(manicureMsg, /180,00/);
  assert.match(manicureMsg, /cutículas/i);

  const trancasMsg = buildServiceThankYouMessage({
    clientName: 'Beatriz Oliveira',
    serviceName: 'Box Braids',
    serviceCategory: 'trancas',
    totalPaid: 320,
  });
  assert.match(trancasMsg, /Olá, Beatriz!/);
  assert.match(trancasMsg, /tranças/i);
  assert.match(trancasMsg, /touca ou fronha de cetim/i);

  const pedicureMsg = buildServiceThankYouMessage({
    clientName: 'Larissa Costa',
    serviceName: 'Spa dos Pés',
    serviceCategory: 'pedicure',
    totalPaid: 95,
  });
  assert.match(pedicureMsg, /cuidar dos seus pés/i);
  assert.match(pedicureMsg, /95,00/);

  const cabeloMsg = buildServiceThankYouMessage({
    clientName: 'Fernanda',
    serviceName: 'Hidratação Profunda',
    serviceCategory: 'cabelo',
    totalPaid: 150,
  });
  assert.match(cabeloMsg, /protetor térmico/i);
});

test('buildDeferredPaymentThankYouMessage formats due date DD/MM/AAAA and category tips', () => {
  const msg = buildDeferredPaymentThankYouMessage({
    clientName: 'Larissa Mendonça',
    serviceName: 'Blindagem em Gel',
    serviceCategory: 'manicure',
    amountPending: 140,
    dueDateIso: '2026-12-20',
  });
  assert.match(msg, /Olá, Larissa!/);
  assert.match(msg, /Blindagem em Gel/);
  assert.match(msg, /140,00/);
  assert.match(msg, /20\/12\/2026/);
  assert.match(msg, /cutículas/i);

  const noDateMsg = buildDeferredPaymentThankYouMessage({
    clientName: 'Ana',
    serviceName: 'Atendimento Especial',
    amountPending: 85.5,
    dueDateIso: null,
  });
  assert.match(noDateMsg, /data combinada/);
  assert.match(noDateMsg, /85,50/);
});
