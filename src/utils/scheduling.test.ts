import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMinutesToTime,
  buildMergedShiftSpans,
  buildWeekDates,
  buildWeekScheduleDays,
  canClientCancelAppointment,
  computeDurationFromTimes,
  DEFAULT_BUSINESS_SETTINGS,
  derivePeriodFromTime,
  filterSlotsByBlocks,
  findAppointmentsImpactedByBlock,
  findAppointmentTimeConflicts,
  fitsWithinShiftSpans,
  formatDateBR,
  formatRoleLabel,
  generateAvailableSlots,
  getContiguousShiftLinks,
  getManausDateParts,
  getManausIsoDate,
  getManausMinutesNow,
  isOccupyingAppointmentStatus,
  isStaffRole,
  isValidIsoDate,
  manausDateTimeToUtcMs,
  shiftIsoDateByDays,
  STUDIO_TIMEZONE,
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

test('fuso oficial America/Manaus (UTC-4) converte data e hora com precisão sem antecipar em 1h', () => {
  assert.equal(STUDIO_TIMEZONE, 'America/Manaus');
  // 2026-12-10T01:30:00Z = 09/12/2026 21:30 em Manaus (UTC-4), enquanto em São Paulo (UTC-3) seria 22:30
  const utcInstant = new Date('2026-12-10T01:30:00.000Z');
  const parts = getManausDateParts(utcInstant);
  assert.equal(parts.year, 2026);
  assert.equal(parts.month, 12);
  assert.equal(parts.day, 9);
  assert.equal(parts.hour, 21);
  assert.equal(parts.minute, 30);
  assert.equal(getManausIsoDate(utcInstant), '2026-12-09');
  assert.equal(getManausMinutesNow(utcInstant), 21 * 60 + 30);

  // 09/12/2026 21:30 Manaus -> 2026-12-10T01:30:00.000Z
  assert.equal(
    manausDateTimeToUtcMs('2026-12-09', '21:30'),
    Date.parse('2026-12-10T01:30:00.000Z'),
  );
});

test('slotIntervalMinutes aceita 0 min (sem intervalo) e permite encaixe imediato após o término anterior', () => {
  const validZero = validateBusinessSettingsInput({
    slotIntervalMinutes: 0,
    morningStart: '09:00',
    morningEnd: '12:00',
    afternoonStart: null,
    afternoonEnd: null,
    nightStart: null,
    nightEnd: null,
  });
  assert.equal(validZero.ok, true);
  if (validZero.ok) {
    assert.equal(validZero.data.slotIntervalMinutes, 0);
  }

  const invalidNegative = validateBusinessSettingsInput({
    slotIntervalMinutes: -5,
    morningStart: '09:00',
    morningEnd: '12:00',
  });
  assert.equal(invalidNegative.ok, false);

  // Com atendimento de 09:00 às 10:20 e intervalo 0, o próximo serviço pode iniciar exatamente às 10:20
  const slots = generateAvailableSlots({
    settings: {
      ...DEFAULT_BUSINESS_SETTINGS,
      slotIntervalMinutes: 0,
      morningStart: '09:00',
      morningEnd: '12:00',
      afternoonStart: null,
      afternoonEnd: null,
      nightStart: null,
      nightEnd: null,
    },
    durationMinutes: 60,
    bufferMinutes: 15, // deve ser zerado quando slotIntervalMinutes === 0
    allowedPeriods: ['morning'],
    occupied: [{ startTime: '09:00', endTime: '10:20' }],
  });

  const starts = slots.map((slot) => slot.startTime);
  assert.equal(starts.includes('10:20'), true, 'Deve permitir encaixe imediato às 10:20 sem buffer');
  assert.equal(starts.includes('10:15'), false, '10:15 ainda sobrepõe 09:00-10:20');
  assert.equal(starts.includes('10:30'), true);
});

test('computeDurationFromTimes e findAppointmentTimeConflicts suportam múltiplos agendamentos da mesma cliente no mesmo dia', () => {
  assert.equal(computeDurationFromTimes('09:00', '10:45'), 105);
  assert.equal(computeDurationFromTimes('10:00', '10:00'), null);
  assert.equal(computeDurationFromTimes('11:00', '10:00'), null);

  assert.equal(isOccupyingAppointmentStatus('pending'), true);
  assert.equal(isOccupyingAppointmentStatus('confirmed'), true);
  assert.equal(isOccupyingAppointmentStatus('in_progress'), true);
  assert.equal(isOccupyingAppointmentStatus('completed'), false);
  assert.equal(isOccupyingAppointmentStatus('cancelled_in_time'), false);
  assert.equal(isOccupyingAppointmentStatus('suspended'), false);
  assert.equal(isOccupyingAppointmentStatus('no_show'), false);

  const sameDayAppointments: AppointmentRecord[] = [
    {
      id: 'apt-a',
      clientId: 'client-same',
      serviceId: 'svc-1',
      serviceName: 'Alongamento',
      price: 180,
      durationMinutes: 90,
      scheduledDate: '2026-12-20',
      startTime: '09:00',
      endTime: '10:30',
      status: 'confirmed',
      notes: '',
      cancellationReason: '',
      period: 'morning',
    },
    {
      id: 'apt-done',
      clientId: 'client-same',
      serviceId: 'svc-1',
      serviceName: 'Concluído',
      price: 100,
      durationMinutes: 60,
      scheduledDate: '2026-12-20',
      startTime: '10:30',
      endTime: '11:30',
      status: 'completed',
      notes: '',
      cancellationReason: '',
      period: 'morning',
    },
  ];

  // Mesmo cliente, mesmo dia, encaixe exato às 10:30 (término de 09:00-10:30) -> sem conflito
  const backToBackConflicts = findAppointmentTimeConflicts({
    appointments: sameDayAppointments,
    scheduledDate: '2026-12-20',
    startTime: '10:30',
    endTime: '11:30',
  });
  assert.equal(backToBackConflicts.length, 0);

  // Sobreposição parcial (10:15-11:15) -> conflita com apt-a
  const overlapping = findAppointmentTimeConflicts({
    appointments: sameDayAppointments,
    scheduledDate: '2026-12-20',
    startTime: '10:15',
    endTime: '11:15',
  });
  assert.deepEqual(
    overlapping.map((item) => item.id),
    ['apt-a'],
  );

  // Editar o próprio apt-a ignorando seu próprio ID -> sem conflito
  const selfEdit = findAppointmentTimeConflicts({
    appointments: sameDayAppointments,
    scheduledDate: '2026-12-20',
    startTime: '09:15',
    endTime: '10:45',
    excludeAppointmentId: 'apt-a',
  });
  assert.equal(selfEdit.length, 0);
});

test('turnos contínuos (ex.: Manhã até 12:50 e Tarde a partir de 12:50, ou Tarde→Noite) permitem agendamentos entre turnos', () => {
  const settings = {
    ...DEFAULT_BUSINESS_SETTINGS,
    slotIntervalMinutes: 30,
    morningStart: '08:00',
    morningEnd: '12:50',
    afternoonStart: '12:50',
    afternoonEnd: '18:00',
    nightStart: '18:00',
    nightEnd: '22:00',
  };

  // Validação aceita exatamente 12:50 → 12:50 e 18:00 → 18:00
  const validated = validateBusinessSettingsInput(settings);
  assert.equal(validated.ok, true);

  // Detecta vínculos contínuos
  const links = getContiguousShiftLinks(settings);
  assert.equal(links.morningToAfternoon, true);
  assert.equal(links.afternoonToNight, true);

  // Mescla em uma única faixa contínua de 08:00 até 22:00 quando todos os turnos são permitidos
  const spans = buildMergedShiftSpans(settings, ['morning', 'afternoon', 'night']);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].startMin, 8 * 60);
  assert.equal(spans[0].endMin, 22 * 60);

  // Agendamento de 10:00 às 14:00 (240 min) atravessando Manhã + Tarde
  const fitMorningAfternoon = fitsWithinShiftSpans(
    settings,
    10 * 60,
    14 * 60,
    ['morning', 'afternoon'],
  );
  assert.equal(fitMorningAfternoon.fits, true);
  assert.equal(fitMorningAfternoon.startPeriod, 'morning');
  assert.deepEqual(fitMorningAfternoon.spannedPeriods, ['morning', 'afternoon']);

  // Agendamento de 16:00 às 20:00 (240 min) atravessando Tarde + Noite
  const fitAfternoonNight = fitsWithinShiftSpans(
    settings,
    16 * 60,
    20 * 60,
    ['afternoon', 'night'],
  );
  assert.equal(fitAfternoonNight.fits, true);
  assert.equal(fitAfternoonNight.startPeriod, 'afternoon');
  assert.deepEqual(fitAfternoonNight.spannedPeriods, ['afternoon', 'night']);

  // generateAvailableSlots deve gerar 10:00-14:00 e 16:00-20:00
  const slots = generateAvailableSlots({
    settings,
    durationMinutes: 240,
    bufferMinutes: 0,
    allowedPeriods: ['morning', 'afternoon', 'night'],
    occupied: [],
  });
  const slot10 = slots.find((s) => s.startTime === '10:00' && s.endTime === '14:00');
  assert.ok(slot10, 'Deve gerar vaga 10:00–14:00 cruzando Manhã e Tarde');
  assert.equal(slot10.period, 'morning');
  assert.deepEqual(slot10.spannedPeriods, ['morning', 'afternoon']);

  const slot16 = slots.find((s) => s.startTime === '16:00' && s.endTime === '20:00');
  assert.ok(slot16, 'Deve gerar vaga 16:00–20:00 cruzando Tarde e Noite');
  assert.equal(slot16.period, 'afternoon');
  assert.deepEqual(slot16.spannedPeriods, ['afternoon', 'night']);

  // Se o turno da tarde estiver bloqueado, 10:00–14:00 deve ser removido por filterSlotsByBlocks
  const afterBlock = filterSlotsByBlocks(slots, '2026-12-20', [
    {
      id: 'blk-afternoon',
      blockType: 'period',
      startDate: '2026-12-20',
      endDate: '2026-12-20',
      periodName: 'afternoon',
      startTime: null,
      endTime: null,
      reason: 'Curso à tarde',
    },
  ]);
  assert.equal(
    afterBlock.some((s) => s.startTime === '10:00' && s.endTime === '14:00'),
    false,
    'Vaga 10:00–14:00 não pode passar quando o turno da tarde está bloqueado',
  );
  // Mas 08:00–12:00 (100% na manhã) continua disponível
  assert.equal(
    afterBlock.some((s) => s.startTime === '08:00' && s.endTime === '12:00'),
    true,
  );
});

test('shiftIsoDateByDays e buildWeekScheduleDays montam todos os 7 dias da semana ordenados com bloqueios e navegação', () => {
  assert.equal(shiftIsoDateByDays('2026-12-11', 7), '2026-12-18');
  assert.equal(shiftIsoDateByDays('2026-12-11', -7), '2026-12-04');
  assert.equal(shiftIsoDateByDays('2026-12-30', 5), '2027-01-04');

  const sampleAppointments: AppointmentRecord[] = [
    {
      id: 'w-2',
      clientId: 'cli-1',
      serviceId: 'svc-1',
      serviceName: 'Gel na Tips',
      price: 160,
      durationMinutes: 90,
      scheduledDate: '2026-12-11',
      startTime: '14:00',
      endTime: '15:30',
      status: 'confirmed',
      notes: '',
      cancellationReason: '',
      period: 'afternoon',
    },
    {
      id: 'w-1',
      clientId: 'cli-2',
      serviceId: 'svc-2',
      serviceName: 'Manicure',
      price: 80,
      durationMinutes: 60,
      scheduledDate: '2026-12-11',
      startTime: '09:00',
      endTime: '10:00',
      status: 'confirmed',
      notes: '',
      cancellationReason: '',
      period: 'morning',
    },
    {
      id: 'w-3',
      clientId: 'cli-3',
      serviceId: 'svc-1',
      serviceName: 'Banho de Gel',
      price: 120,
      durationMinutes: 60,
      scheduledDate: '2026-12-12',
      startTime: '10:00',
      endTime: '11:00',
      status: 'pending',
      notes: '',
      cancellationReason: '',
      period: 'morning',
    },
  ];

  const days = buildWeekScheduleDays({
    referenceIso: '2026-12-11',
    todayIso: '2026-12-11',
    appointments: sampleAppointments,
    blocks: [
      {
        id: 'blk-w',
        blockType: 'full_day',
        startDate: '2026-12-13',
        endDate: '2026-12-13',
        periodName: null,
        startTime: null,
        endTime: null,
        reason: 'Folga',
      },
    ],
  });

  assert.equal(days.length, 7);
  const friday = days.find((d) => d.iso === '2026-12-11');
  assert.ok(friday);
  assert.equal(friday.isToday, true);
  assert.deepEqual(
    friday.appointments.map((a) => a.id),
    ['w-1', 'w-2'],
    'Agendamentos do dia devem vir ordenados por startTime',
  );
  const saturday = days.find((d) => d.iso === '2026-12-12');
  assert.equal(saturday?.appointments.length, 1);
  const sunday = days.find((d) => d.iso === '2026-12-13');
  assert.equal(sunday?.blocks.length, 1);

  const nextWeek = buildWeekScheduleDays({
    referenceIso: '2026-12-11',
    todayIso: '2026-12-11',
    appointments: sampleAppointments,
    blocks: [],
    weekOffsetDays: 7,
  });
  assert.equal(nextWeek.length, 7);
  assert.equal(
    nextWeek.some((d) => d.iso === '2026-12-18'),
    true,
  );
});


