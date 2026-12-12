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
