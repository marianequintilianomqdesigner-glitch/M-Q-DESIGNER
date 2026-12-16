import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkEarlyAppointmentCompletion,
  formatCompletionPaymentMethodLabel,
  parseStrictCompletionError,
  validateStrictCompletionDraft,
} from './appointmentCompletion';

test('detecta conclusão antecipada quando data agendada é futura', () => {
  // 2026-12-16 14:00 Manaus (18:00 UTC)
  const now = new Date('2026-12-16T18:00:00.000Z');
  const check = checkEarlyAppointmentCompletion({
    scheduledDate: '2026-12-18',
    startTime: '10:00',
    now,
  });

  assert.equal(check.isEarly, true);
  assert.equal(check.todayIso, '2026-12-16');
  assert.ok(check.alertMessage?.includes('18/12/2026'));
  assert.ok(check.alertMessage?.includes('10:00'));
});

test('detecta conclusão antecipada quando é hoje mas horário ainda não chegou', () => {
  // 2026-12-16 09:30 Manaus (13:30 UTC)
  const now = new Date('2026-12-16T13:30:00.000Z');
  const check = checkEarlyAppointmentCompletion({
    scheduledDate: '2026-12-16',
    startTime: '14:00',
    now,
  });

  assert.equal(check.isEarly, true);
  assert.ok(check.alertMessage?.includes('14:00'));
});

test('não marca antecipado quando horário agendado já iniciou ou passou', () => {
  // 2026-12-16 15:00 Manaus (19:00 UTC)
  const now = new Date('2026-12-16T19:00:00.000Z');
  const check = checkEarlyAppointmentCompletion({
    scheduledDate: '2026-12-16',
    startTime: '14:00',
    now,
  });

  assert.equal(check.isEarly, false);
  assert.equal(check.alertMessage, null);
});

test('bloqueia validação quando nenhuma forma de pagamento foi selecionada', () => {
  const result = validateStrictCompletionDraft({
    paymentMethod: null,
    amountPaid: 150,
    paymentDueDate: '',
    isEarly: false,
    actualCompletionDate: '2026-12-16',
    confirmEarlyCompletion: false,
    todayIso: '2026-12-16',
  });

  assert.equal(result.valid, false);
  assert.match(result.firstError ?? '', /forma de pagamento/i);
});

test('exige data combinada quando pagamento é deferred', () => {
  const missingDate = validateStrictCompletionDraft({
    paymentMethod: 'deferred',
    amountPaid: 0,
    paymentDueDate: '',
    isEarly: false,
    actualCompletionDate: '2026-12-16',
    confirmEarlyCompletion: false,
    todayIso: '2026-12-16',
  });
  assert.equal(missingDate.valid, false);

  const validDeferred = validateStrictCompletionDraft({
    paymentMethod: 'deferred',
    amountPaid: 0,
    paymentDueDate: '2026-12-20',
    isEarly: false,
    actualCompletionDate: '2026-12-16',
    confirmEarlyCompletion: false,
    todayIso: '2026-12-16',
  });
  assert.equal(validDeferred.valid, true);
});

test('exige checkbox e data real não futura para conclusão antecipada', () => {
  const missingCheckbox = validateStrictCompletionDraft({
    paymentMethod: 'pix',
    amountPaid: 120,
    paymentDueDate: '',
    isEarly: true,
    actualCompletionDate: '2026-12-16',
    confirmEarlyCompletion: false,
    todayIso: '2026-12-16',
  });
  assert.equal(missingCheckbox.valid, false);

  const futureActualDate = validateStrictCompletionDraft({
    paymentMethod: 'pix',
    amountPaid: 120,
    paymentDueDate: '',
    isEarly: true,
    actualCompletionDate: '2026-12-18',
    confirmEarlyCompletion: true,
    todayIso: '2026-12-16',
  });
  assert.equal(futureActualDate.valid, false);
  assert.match(futureActualDate.firstError ?? '', /futuro/i);

  const validEarly = validateStrictCompletionDraft({
    paymentMethod: 'mixed',
    amountPaid: 120,
    paymentDueDate: '',
    isEarly: true,
    actualCompletionDate: '2026-12-16',
    confirmEarlyCompletion: true,
    todayIso: '2026-12-16',
  });
  assert.equal(validEarly.valid, true);
});

test('traduz códigos de erro da RPC e formata métodos corretamente', () => {
  assert.equal(formatCompletionPaymentMethodLabel('mixed'), 'Pagamento Misto');
  assert.equal(
    formatCompletionPaymentMethodLabel('deferred'),
    'Pagamento em Outra Data',
  );
  assert.match(
    parseStrictCompletionError(new Error('PAYMENT_METHOD_REQUIRED: selecione')),
    /forma de pagamento/i,
  );
  assert.match(
    parseStrictCompletionError(new Error('ACTUAL_COMPLETION_DATE_IN_FUTURE')),
    /posterior/i,
  );
});
