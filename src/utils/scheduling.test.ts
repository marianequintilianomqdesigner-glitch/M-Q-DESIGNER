import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMinutesToTime,
  canClientCancelAppointment,
  DEFAULT_BUSINESS_SETTINGS,
  formatDateBR,
  formatRoleLabel,
  generateAvailableSlots,
  isStaffRole,
  isValidIsoDate,
  validateBusinessSettingsInput,
} from './scheduling';

test('generateAvailableSlots respeita turnos permitidos, duração e evita conflitos com reservas', () => {
  const slots = generateAvailableSlots({
    settings: {
      ...DEFAULT_BUSINESS_SETTINGS,
      slotIntervalMinutes: 30,
      morningStart: '09:00',
      morningEnd: '12:00',
      afternoonStart: '13:00',
      afternoonEnd: '16:00',
      nightStart: null,
      nightEnd: null,
    },
    durationMinutes: 60,
    bufferMinutes: 0,
    allowedPeriods: ['morning', 'afternoon'],
    occupied: [{ startTime: '09:30:00', endTime: '10:30:00' }],
  });

  const startTimes = slots.map((slot) => slot.startTime);
  assert.equal(startTimes.includes('09:00'), false, '09:00-10:00 conflita com 09:30-10:30');
  assert.equal(startTimes.includes('09:30'), false);
  assert.equal(startTimes.includes('10:00'), false);
  assert.equal(startTimes.includes('10:30'), true);
  assert.equal(startTimes.includes('11:00'), true);
  assert.equal(startTimes.includes('11:30'), false, '11:30 + 60m ultrapassa 12:00');
  assert.equal(startTimes.includes('13:00'), true);
  assert.equal(startTimes.includes('15:00'), true);
  assert.equal(startTimes.includes('15:30'), false);
});

test('canClientCancelAppointment respeita prazo de antecedência e status ativo', () => {
  const now = new Date(2026, 11, 10, 10, 0, 0); // 10/12/2026 10:00

  const allowedFuture = canClientCancelAppointment(
    { scheduledDate: '2026-12-12', startTime: '14:00', status: 'confirmed' },
    24,
    now,
  );
  assert.equal(allowedFuture.allowed, true);

  const tooClose = canClientCancelAppointment(
    { scheduledDate: '2026-12-10', startTime: '18:00', status: 'pending' },
    24,
    now,
  );
  assert.equal(tooClose.allowed, false);

  const alreadyCompleted = canClientCancelAppointment(
    { scheduledDate: '2026-12-15', startTime: '14:00', status: 'completed' },
    24,
    now,
  );
  assert.equal(alreadyCompleted.allowed, false);
});

test('validateBusinessSettingsInput rejeita turnos invertidos ou sem turno ativo e aceita configuração válida', () => {
  const invalidInverted = validateBusinessSettingsInput({
    morningStart: '12:00',
    morningEnd: '09:00',
  });
  assert.equal(invalidInverted.ok, false);

  const invalidEmpty = validateBusinessSettingsInput({
    morningStart: null,
    morningEnd: null,
    afternoonStart: null,
    afternoonEnd: null,
    nightStart: null,
    nightEnd: null,
  });
  assert.equal(invalidEmpty.ok, false);

  const valid = validateBusinessSettingsInput({
    studioName: 'Mariane Quintiliano',
    phoneWhatsapp: '(11) 99999-0000',
    cancellationLimitHours: 12,
    slotIntervalMinutes: 30,
    morningStart: '09:00',
    morningEnd: '12:00',
    afternoonStart: '13:30',
    afternoonEnd: '18:00',
    nightStart: null,
    nightEnd: null,
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.slotIntervalMinutes, 30);
    assert.equal(valid.data.nightStart, null);
  }
});

test('helpers de data, hora e papéis de conta funcionam com precisão', () => {
  assert.equal(isValidIsoDate('2026-12-07'), true);
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(formatDateBR('2026-12-07'), '07/12/2026');
  assert.equal(addMinutesToTime('09:30', 90), '11:00');
  assert.equal(isStaffRole('owner'), true);
  assert.equal(isStaffRole('admin'), true);
  assert.equal(isStaffRole('client'), false);
  assert.equal(formatRoleLabel('owner'), 'Proprietária');
  assert.equal(formatRoleLabel('admin'), 'Administradora');
  assert.equal(formatRoleLabel('client'), 'Cliente');
});
