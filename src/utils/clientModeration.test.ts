import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTemporaryBlockUntilIso,
  countActiveFutureAppointments,
  extractUpdatedCashOverviewFromRpc,
  isActiveFutureAppointmentStatus,
  isClientBannedStatus,
  isClientBlockedStatus,
  partitionCrmClientsByModeration,
  resolveArchivedClientName,
} from './clientModeration';
import {
  normalizeCashForecastAppointment,
  normalizeCashOverviewEntry,
} from './financialSync';

test('resolveArchivedClientName resolves snapshot names and rejects null/Sem nome', () => {
  assert.equal(
    resolveArchivedClientName({ client_name: 'Maria Clara' }),
    'Maria Clara',
  );
  assert.equal(
    resolveArchivedClientName({
      client_name: null,
      client_name_snapshot: 'Ana Paula (WhatsApp)',
    }),
    'Ana Paula (WhatsApp)',
  );
  assert.equal(
    resolveArchivedClientName({
      client_name: 'Sem nome',
      metadata: { client_name: 'Fernanda Rocha' },
    }),
    'Fernanda Rocha',
  );
  assert.equal(
    resolveArchivedClientName({
      client_name: 'undefined',
      payload: { client_name_snapshot: 'Juliana Alves' },
    }),
    'Juliana Alves',
  );

  for (const invalid of [
    null,
    undefined,
    '',
    '   ',
    'null',
    'undefined',
    'Sem nome',
    'Sem identificação',
    'sem identificacao',
    'N/A',
    '—',
  ]) {
    assert.equal(
      resolveArchivedClientName({ client_name: invalid }),
      'Cliente arquivado',
    );
  }
});

test('normalizeCashOverviewEntry and normalizeCashForecastAppointment sanitize unlinked names', () => {
  const paymentEntry = normalizeCashOverviewEntry({
    entry_type: 'payment',
    entry_id: 'pay-1',
    flow: 'received',
    amount: 180,
    date: '2026-05-10',
    title: 'Alongamento em Fibra',
    subtitle: 'Sem nome',
    client_name_snapshot: 'Camila Duarte',
    client_id: null,
  });
  assert.ok(paymentEntry);
  assert.equal(paymentEntry.subtitle, 'Camila Duarte');

  const unlinkedPaymentEntry = normalizeCashOverviewEntry({
    entry_type: 'payment',
    entry_id: 'pay-2',
    flow: 'received',
    amount: 120,
    date: '2026-05-10',
    title: 'Manutenção',
    subtitle: 'null',
    client_id: null,
  });
  assert.ok(unlinkedPaymentEntry);
  assert.equal(unlinkedPaymentEntry.subtitle, 'Cliente arquivado');

  const forecast = normalizeCashForecastAppointment({
    id: 'apt-1',
    scheduled_date: '2026-05-15',
    start_time: '14:00',
    end_time: '15:30',
    status: 'confirmed',
    client_name: 'Sem identificação',
    service_name: 'Banho em Gel',
    price: 150,
  });
  assert.ok(forecast);
  assert.equal(forecast.client_name, 'Cliente arquivado');
});

test('countActiveFutureAppointments counts only confirmed/suspended future bookings and never blocks on completed history', () => {
  assert.equal(isActiveFutureAppointmentStatus('confirmed'), true);
  assert.equal(isActiveFutureAppointmentStatus('suspended'), true);
  assert.equal(isActiveFutureAppointmentStatus('completed'), false);
  assert.equal(isActiveFutureAppointmentStatus('cancelled'), false);
  assert.equal(isActiveFutureAppointmentStatus('cancelled_by_admin'), false);
  assert.equal(isActiveFutureAppointmentStatus('no_show'), false);

  const appointments = [
    { status: 'completed', scheduledDate: '2026-05-20' },
    { status: 'completed', scheduledDate: '2026-04-01' },
    { status: 'cancelled_by_admin', scheduledDate: '2026-05-25' },
    { status: 'no_show', scheduledDate: '2026-05-25' },
    { status: 'confirmed', scheduledDate: '2026-05-01' }, // passado
    { status: 'confirmed', scheduledDate: '2026-05-10', deleted_at: '2026-05-09T10:00:00Z' },
    { status: 'confirmed', scheduledDate: '2026-05-10' }, // hoje (ativo)
    { status: 'suspended', scheduledDate: '2026-05-18' }, // futuro suspenso (ativo)
  ];

  assert.equal(countActiveFutureAppointments(appointments, '2026-05-10'), 2);

  // Cliente com apenas histórico concluído deve retornar 0
  assert.equal(
    countActiveFutureAppointments(
      [
        { status: 'completed', scheduledDate: '2026-05-02' },
        { status: 'completed', scheduledDate: '2026-05-08' },
      ],
      '2026-05-10',
    ),
    0,
  );
});

test('partitionCrmClientsByModeration hides banned clients from active lists and isolates them', () => {
  assert.equal(isClientBannedStatus('banned'), true);
  assert.equal(isClientBannedStatus('blocked_indefinite'), false);
  assert.equal(isClientBlockedStatus('blocked'), true);
  assert.equal(isClientBlockedStatus('blocked_temporary'), true);
  assert.equal(isClientBlockedStatus('blocked_indefinite'), true);
  assert.equal(isClientBlockedStatus('banned'), false);

  const clients = [
    { id: 'c1', accountStatus: 'active' as const },
    { id: 'c2', accountStatus: 'blocked_temporary' as const },
    { id: 'c3', accountStatus: 'blocked_indefinite' as const },
    { id: 'c4', accountStatus: 'banned' as const },
    { id: 'c5', accountStatus: 'blocked' as const },
  ];

  const partitioned = partitionCrmClientsByModeration(clients);
  assert.deepEqual(
    partitioned.nonBanned.map((c) => c.id),
    ['c1', 'c2', 'c3', 'c5'],
  );
  assert.deepEqual(
    partitioned.blocked.map((c) => c.id),
    ['c2', 'c3', 'c5'],
  );
  assert.deepEqual(
    partitioned.banned.map((c) => c.id),
    ['c4'],
  );
});

test('computeTemporaryBlockUntilIso supports days and explicit target date', () => {
  const baseMs = Date.parse('2026-05-10T12:00:00.000Z');
  const sevenDaysIso = computeTemporaryBlockUntilIso({
    mode: 'days',
    days: 7,
    nowMs: baseMs,
  });
  assert.equal(sevenDaysIso, '2026-05-17T12:00:00.000Z');

  const dateIso = computeTemporaryBlockUntilIso({
    mode: 'date',
    untilDateIso: '2026-06-01',
  });
  assert.equal(dateIso, '2026-06-02T03:59:59.000Z');

  assert.equal(
    computeTemporaryBlockUntilIso({ mode: 'days', days: 0, nowMs: baseMs }),
    null,
  );
  assert.equal(
    computeTemporaryBlockUntilIso({ mode: 'date', untilDateIso: 'invalida' }),
    null,
  );
});

test('extractUpdatedCashOverviewFromRpc extracts normalized overview from RPC response', () => {
  const result = extractUpdatedCashOverviewFromRpc({
    deleted: true,
    updated_cash_overview: {
      summary: {
        today_income: 250,
        forecast_appointments_total: 400,
        forecast_appointments_count: 2,
      },
      entries: [],
      forecast_appointments: [],
    },
  });
  assert.ok(result);
  assert.equal(result.summary.today_income, 250);
  assert.equal(result.summary.forecast_appointments_total, 400);
  assert.equal(result.summary.forecast_appointments_count, 2);

  assert.equal(extractUpdatedCashOverviewFromRpc({ deleted: true }), null);
});
