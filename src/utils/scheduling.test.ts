import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMinutesToTime,
  buildWeekDates,
  canClientCancelAppointment,
  DEFAULT_BUSINESS_SETTINGS,
  derivePeriodFromTime,
  filterSlotsByBlocks,
  findAppointmentsImpactedByBlock,
  formatDateBR,
  formatRoleLabel,
  generateAvailableSlots,
  isStaffRole,
  isValidIsoDate,
  validateBlockedTimeDraft,
  validateBusinessSettingsInput,
  type AppointmentRecord,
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
  assert.equal(derivePeriodFromTime('09:00'), 'morning');
  assert.equal(derivePeriodFromTime('14:30'), 'afternoon');
  assert.equal(derivePeriodFromTime('19:00'), 'night');
  assert.equal(isStaffRole('owner'), true);
  assert.equal(isStaffRole('admin'), true);
  assert.equal(isStaffRole('client'), false);
  assert.equal(formatRoleLabel('owner'), 'Proprietária');
  assert.equal(formatRoleLabel('admin'), 'Administradora');
  assert.equal(formatRoleLabel('client'), 'Cliente');

  const week = buildWeekDates('2026-12-09'); // quarta-feira
  assert.equal(week.length, 7);
  assert.equal(week[0].iso, '2026-12-07');
  assert.equal(week[6].iso, '2026-12-13');
});

test('validateBlockedTimeDraft valida bloqueio de dia inteiro, turno e horário específico', () => {
  assert.equal(
    validateBlockedTimeDraft({
      blockType: 'full_day',
      startDate: '2026-12-25',
      endDate: '2026-12-24',
    }).ok,
    false,
  );
  assert.equal(
    validateBlockedTimeDraft({
      blockType: 'period',
      startDate: '2026-12-25',
      endDate: '2026-12-25',
      periodName: 'afternoon',
      reason: 'Curso de aperfeiçoamento',
    }).ok,
    true,
  );
  assert.equal(
    validateBlockedTimeDraft({
      blockType: 'custom_slot',
      startDate: '2026-12-25',
      endDate: '2026-12-25',
      startTime: '15:00',
      endTime: '14:00',
    }).ok,
    false,
  );
});

test('findAppointmentsImpactedByBlock alerta sem modificar nem remover reservas pré-existentes', () => {
  const existing: AppointmentRecord[] = [
    {
      id: 'apt-1',
      clientId: 'cli-1',
      serviceId: 'svc-1',
      serviceName: 'Manicure',
      price: 80,
      durationMinutes: 60,
      scheduledDate: '2026-12-15',
      startTime: '09:30',
      endTime: '10:30',
      status: 'confirmed',
      notes: '',
      cancellationReason: '',
      period: 'morning',
    },
    {
      id: 'apt-2',
      clientId: 'cli-2',
      serviceId: 'svc-1',
      serviceName: 'Pedicure',
      price: 90,
      durationMinutes: 60,
      scheduledDate: '2026-12-15',
      startTime: '14:00',
      endTime: '15:00',
      status: 'confirmed',
      notes: '',
      cancellationReason: '',
      period: 'afternoon',
    },
    {
      id: 'apt-3',
      clientId: 'cli-3',
      serviceId: 'svc-1',
      serviceName: 'Cancelado',
      price: 90,
      durationMinutes: 60,
      scheduledDate: '2026-12-15',
      startTime: '10:00',
      endTime: '11:00',
      status: 'cancelled_in_time',
      notes: '',
      cancellationReason: '',
      period: 'morning',
    },
  ];

  const morningImpacted = findAppointmentsImpactedByBlock(existing, {
    blockType: 'period',
    startDate: '2026-12-15',
    endDate: '2026-12-15',
    periodName: 'morning',
    startTime: null,
    endTime: null,
  });

  assert.equal(morningImpacted.length, 1);
  assert.equal(morningImpacted[0].id, 'apt-1');
  // Garante imutabilidade / preservação das reservas existentes
  assert.equal(existing.length, 3);
  assert.equal(existing[0].status, 'confirmed');

  const filteredSlots = filterSlotsByBlocks(
    [
      { startTime: '09:00', endTime: '10:00', period: 'morning' },
      { startTime: '14:00', endTime: '15:00', period: 'afternoon' },
    ],
    '2026-12-15',
    [
      {
        id: 'blk-1',
        blockType: 'period',
        startDate: '2026-12-15',
        endDate: '2026-12-15',
        periodName: 'morning',
        startTime: null,
        endTime: null,
        reason: 'Manutenção',
      },
    ],
  );
  assert.deepEqual(
    filteredSlots.map((s) => s.startTime),
    ['14:00'],
  );
});
