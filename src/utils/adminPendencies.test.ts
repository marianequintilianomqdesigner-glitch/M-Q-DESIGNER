import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDeferredPaymentBadge,
  isDeferredPaymentOverdue,
  isPendencyAlertDueNow,
  normalizePendencyRow,
  summarizeAdminPendencies,
  type AdminPendencyRecord,
} from './adminPendencies';

const baseRecord: AdminPendencyRecord = {
  id: 'p-1',
  pendencyType: 'service_closure',
  status: 'open',
  appointmentId: 'apt-1',
  paymentId: null,
  clientId: 'cli-1',
  preRegisteredClientId: null,
  isPreRegistered: false,
  clientName: 'Beatriz Oliveira',
  clientPhone: '(69) 99222-3344',
  contactChannel: 'whatsapp',
  serviceName: 'Blindagem em Gel',
  serviceCategory: 'Manicure',
  scheduledDate: '2026-12-10',
  startTime: '09:00',
  endTime: '10:30',
  bookingCode: 'MQ-1001',
  totalPrice: 150,
  amountPaid: 0,
  amountPending: 150,
  dueDate: null,
  snoozedUntil: null,
  notes: '',
  createdAt: '2026-12-10T15:00:00.000Z',
};

test('isPendencyAlertDueNow respeita snooze de 24h e reaparece após expirar', () => {
  const now = Date.parse('2026-12-10T18:00:00.000Z');
  const snoozed = {
    ...baseRecord,
    status: 'snoozed' as const,
    snoozedUntil: '2026-12-11T18:00:00.000Z',
  };

  assert.equal(isPendencyAlertDueNow(snoozed, { nowMs: now, todayIso: '2026-12-10' }), false);

  const after24h = Date.parse('2026-12-11T18:05:00.000Z');
  assert.equal(isPendencyAlertDueNow(snoozed, { nowMs: after24h, todayIso: '2026-12-11' }), true);
});

test('isDeferredPaymentOverdue diferencia pagamento vencido de pagamento futuro', () => {
  const overdue = {
    ...baseRecord,
    pendencyType: 'deferred_payment_due' as const,
    dueDate: '2026-12-09',
  };
  const future = {
    ...baseRecord,
    pendencyType: 'deferred_payment_due' as const,
    dueDate: '2026-12-15',
  };

  assert.equal(isDeferredPaymentOverdue(overdue, '2026-12-10'), true);
  assert.equal(isDeferredPaymentOverdue(future, '2026-12-10'), false);
});

test('normalizePendencyRow lê exatamente os campos retornados por sync_and_get_admin_pendencies', () => {
  const row = normalizePendencyRow({
    id: 'uuid-1',
    pendency_type: 'deferred_payment_due',
    amount_due: 240,
    due_date: '2026-12-09',
    appointment_id: 'apt-2',
    payment_id: 'pay-2',
    client_name: 'Larissa',
    client_type: 'pre_registered',
    contact_channel: 'instagram',
    client_phone: null,
    service_name: 'Tranças Box Braids',
    service_category: 'Tranças',
    appointment_date: '2026-12-06',
    start_time: '14:00:00',
  });

  assert.equal(row.isPreRegistered, true);
  assert.equal(row.contactChannel, 'instagram');
  assert.equal(row.amountPending, 240);
  assert.equal(row.paymentId, 'pay-2');
  assert.equal(row.scheduledDate, '2026-12-06');
  assert.equal(row.startTime, '14:00');
});

test('summarizeAdminPendencies totaliza valores e formatDeferredPaymentBadge formata DD/MM/AAAA', () => {
  const list: AdminPendencyRecord[] = [
    baseRecord,
    {
      ...baseRecord,
      id: 'p-2',
      pendencyType: 'deferred_payment_due',
      dueDate: '2026-12-09',
      amountPending: 240,
      totalPrice: 240,
    },
    {
      ...baseRecord,
      id: 'p-3',
      pendencyType: 'deferred_payment_due',
      dueDate: '2026-12-20',
      amountPending: 95,
      totalPrice: 95,
    },
  ];

  const summary = summarizeAdminPendencies(list, {
    nowMs: Date.parse('2026-12-10T18:00:00.000Z'),
    todayIso: '2026-12-10',
  });

  assert.equal(summary.allPendencies.length, 3);
  assert.equal(summary.dueAlerts.length, 2);
  assert.equal(summary.overdueCount, 1);
  assert.equal(summary.totalPendingAmount, 485);
  assert.equal(
    formatDeferredPaymentBadge('2026-12-20'),
    'Aguardando Pagamento (Data: 20/12/2026)',
  );
  assert.equal(formatDeferredPaymentBadge(null), null);
});

test('normalizePendencyRow e summarizeAdminPendencies suportam os 5 tipos restaurados', () => {
  const rows: AdminPendencyRecord[] = [
    normalizePendencyRow({
      id: 'r-1',
      pendency_type: 'unresolved_past_appointment',
      status: 'open',
      appointment_id: 'apt-1',
      client_name: 'Ana Paula',
      service_name: 'Alongamento em Gel',
      appointment_date: '2026-12-08',
      start_time: '10:00:00',
      amount_due: 180,
    }),
    normalizePendencyRow({
      id: 'r-2',
      pendency_type: 'overdue_deferred_payment',
      status: 'open',
      appointment_id: 'apt-2',
      payment_id: 'pay-2',
      client_name: 'Camila',
      service_name: 'Blindagem',
      appointment_date: '2026-12-05',
      start_time: '14:00:00',
      due_date: '2026-12-09',
      amount_due: 110,
    }),
    normalizePendencyRow({
      id: 'r-3',
      pendency_type: 'late_renewal_request',
      status: 'open',
      appointment_id: 'apt-3',
      renewal_request_id: 'ren-3',
      client_name: 'Fernanda',
      service_name: 'Manutenção',
      appointment_date: '2026-12-10',
      start_time: '09:00:00',
      reason: 'Atraso por trânsito',
    }),
    normalizePendencyRow({
      id: 'r-4',
      pendency_type: 'client_reschedule_request',
      status: 'open',
      appointment_id: 'apt-4',
      client_name: 'Juliana',
      service_name: 'Spa dos Pés',
      appointment_date: '2026-12-12',
      start_time: '15:00:00',
    }),
    normalizePendencyRow({
      id: 'r-5',
      pendency_type: 'rescheduled_appointment_review',
      status: 'open',
      appointment_id: 'apt-5',
      client_name: 'Beatriz',
      service_name: 'Alongamento',
      appointment_date: '2026-12-13',
      start_time: '16:30:00',
      previous_appointment_date: '2026-12-11',
      previous_start_time: '11:00:00',
      rescheduled_by_role: 'client',
    }),
    normalizePendencyRow({
      id: 'r-6-dismissed',
      pendency_type: 'rescheduled_appointment_review',
      status: 'dismissed',
      appointment_id: 'apt-6',
      client_name: 'Ignorada',
      service_name: 'Serviço',
      appointment_date: '2026-12-13',
      start_time: '17:00:00',
    }),
  ];

  assert.equal(rows[2].renewalRequestId, 'ren-3');
  assert.equal(rows[4].previousAppointmentDate, '2026-12-11');
  assert.equal(rows[4].previousStartTime, '11:00');
  assert.equal(rows[4].rescheduledByRole, 'client');

  const summary = summarizeAdminPendencies(rows, {
    nowMs: Date.parse('2026-12-10T18:00:00.000Z'),
    todayIso: '2026-12-10',
  });

  assert.equal(summary.allPendencies.length, 5);
  assert.equal(summary.dueAlerts.length, 5);
  assert.equal(summary.countsByType?.unresolved_past_appointment, 1);
  assert.equal(summary.countsByType?.overdue_deferred_payment, 1);
  assert.equal(summary.countsByType?.late_renewal_request, 1);
  assert.equal(summary.countsByType?.client_reschedule_request, 1);
  assert.equal(summary.countsByType?.rescheduled_appointment_review, 1);
  assert.equal(summary.overdueCount, 1);
});


test('normalizePendencyRow reconhece cancelamento tardio, perda de tempo e reagendamento tardio', () => {
  const lateCancel = normalizePendencyRow({
    id: 'n-1',
    pendency_type: 'late_cancellation_request',
    status: 'open',
    appointment_id: 'apt-n1',
    client_name: 'Marina',
    service_name: 'Alongamento',
    appointment_date: '2026-12-11',
    start_time: '10:00:00',
    amount_due: 0,
    metadata: { forecast_amount: 180 },
  });
  const missedTime = normalizePendencyRow({
    id: 'n-2',
    pendency_type: 'missed_time_reschedule',
    status: 'open',
    appointment_id: 'apt-n2',
    renewal_request_id: 'ren-n2',
    client_name: 'Paula',
    service_name: 'Blindagem',
    appointment_date: '2026-12-10',
    start_time: '09:00:00',
    metadata: {
      requested_new_date: '2026-12-15',
      requested_new_start_time: '14:00:00',
    },
  });
  const lateReschedule = normalizePendencyRow({
    id: 'n-3',
    pendency_type: 'late_reschedule_request',
    status: 'open',
    appointment_id: 'apt-n3',
    renewal_request_id: 'ren-n3',
    client_name: 'Rita',
    service_name: 'Manutenção',
    appointment_date: '2026-12-11',
    start_time: '13:00:00',
  });

  assert.equal(lateCancel.pendencyType, 'late_cancellation_request');
  assert.equal(lateCancel.amountPending, 0);
  assert.equal(missedTime.pendencyType, 'missed_time_reschedule');
  assert.equal(missedTime.newAppointmentDate, '2026-12-15');
  assert.equal(missedTime.newStartTime, '14:00');
  assert.equal(lateReschedule.pendencyType, 'late_reschedule_request');

  const summary = summarizeAdminPendencies(
    [lateCancel, missedTime, lateReschedule],
    {
      nowMs: Date.parse('2026-12-10T18:00:00.000Z'),
      todayIso: '2026-12-10',
    },
  );
  assert.equal(summary.countsByType?.late_cancellation_request, 1);
  assert.equal(summary.countsByType?.missed_time_reschedule, 1);
  assert.equal(summary.countsByType?.late_reschedule_request, 1);
  assert.equal(summary.dueAlerts.length, 3);
});
