import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSettlementForExistingPendingPayments,
  computeStalePendencyIds,
  findDuplicatePendencyIds,
  type AppointmentStateSnapshot,
  type PaymentStateSnapshot,
  type PendencyRowSnapshot,
} from './pendencyReconciliation';

test('computeStalePendencyIds closes legacy service_closure and snoozed past appointment pendencies when completed', () => {
  const pendencies: PendencyRowSnapshot[] = [
    {
      id: 'p-legacy-open',
      pendency_type: 'service_closure',
      status: 'open',
      appointment_id: 'apt-1',
    },
    {
      id: 'p-modern-snoozed',
      pendency_type: 'unresolved_past_appointment',
      status: 'snoozed',
      appointment_id: 'apt-1',
    },
    {
      id: 'p-still-open',
      pendency_type: 'unresolved_past_appointment',
      status: 'open',
      appointment_id: 'apt-2',
    },
  ];

  const appointmentsById = new Map<string, AppointmentStateSnapshot>([
    [
      'apt-1',
      {
        id: 'apt-1',
        status: 'completed',
        scheduled_date: '2026-12-10',
        start_time: '09:00',
        end_time: '10:30',
        payment_status: 'paid',
      },
    ],
    [
      'apt-2',
      {
        id: 'apt-2',
        status: 'confirmed',
        scheduled_date: '2026-12-10',
        start_time: '09:00',
        end_time: '10:30',
        payment_status: 'unpaid',
      },
    ],
  ]);

  const stale = computeStalePendencyIds({
    pendencies,
    appointmentsById,
    paymentsById: new Map(),
    todayIso: '2026-12-17',
    nowTimeHHMM: '14:00',
  });

  assert.deepEqual(stale.sort(), ['p-legacy-open', 'p-modern-snoozed']);
});

test('computeStalePendencyIds closes overdue payment pendencies (legacy & modern, open & snoozed) once paid or deferred to future', () => {
  const pendencies: PendencyRowSnapshot[] = [
    {
      id: 'pay-pend-1',
      pendency_type: 'deferred_payment_due',
      status: 'open',
      appointment_id: 'apt-1',
      payment_id: 'pay-1',
    },
    {
      id: 'pay-pend-2',
      pendency_type: 'overdue_deferred_payment',
      status: 'snoozed',
      appointment_id: 'apt-2',
      payment_id: 'pay-2',
    },
    {
      id: 'pay-pend-3',
      pendency_type: 'partial_payment_due',
      status: 'open',
      appointment_id: 'apt-3',
      payment_id: 'pay-3',
    },
  ];

  const paymentsById = new Map<string, PaymentStateSnapshot>([
    [
      'pay-1',
      {
        id: 'pay-1',
        appointment_id: 'apt-1',
        status: 'paid',
        amount_paid: 180,
        amount_pending: 0,
        due_date: null,
      },
    ],
    [
      'pay-2',
      {
        id: 'pay-2',
        appointment_id: 'apt-2',
        status: 'pending',
        amount_paid: 0,
        amount_pending: 120,
        due_date: '2026-12-25',
      },
    ],
    [
      'pay-3',
      {
        id: 'pay-3',
        appointment_id: 'apt-3',
        status: 'pending',
        amount_paid: 50,
        amount_pending: 70,
        due_date: '2026-12-15',
      },
    ],
  ]);

  const stale = computeStalePendencyIds({
    pendencies,
    appointmentsById: new Map(),
    paymentsById,
    todayIso: '2026-12-17',
    nowTimeHHMM: '14:00',
  });

  assert.deepEqual(stale.sort(), ['pay-pend-1', 'pay-pend-2']);
});

test('findDuplicatePendencyIds collapses legacy + modern duplicates for the same appointment/payment', () => {
  const rows: PendencyRowSnapshot[] = [
    {
      id: 'legacy-1',
      pendency_type: 'service_closure',
      status: 'open',
      appointment_id: 'apt-9',
    },
    {
      id: 'modern-1',
      pendency_type: 'unresolved_past_appointment',
      status: 'open',
      appointment_id: 'apt-9',
    },
    {
      id: 'legacy-pay',
      pendency_type: 'deferred_payment_due',
      status: 'open',
      appointment_id: 'apt-10',
      payment_id: 'pay-10',
    },
    {
      id: 'modern-pay',
      pendency_type: 'overdue_deferred_payment',
      status: 'open',
      appointment_id: 'apt-10',
      payment_id: 'pay-10',
    },
  ];

  const dups = findDuplicatePendencyIds(rows);
  assert.deepEqual(dups.sort(), ['legacy-1', 'legacy-pay']);
});

test('computeSettlementForExistingPendingPayments settles prior pending payments when a Caixa payment is recorded', () => {
  const existingPending: PaymentStateSnapshot[] = [
    {
      id: 'old-pay-1',
      appointment_id: 'apt-5',
      status: 'pending',
      amount_paid: 0,
      amount_pending: 150,
      due_date: '2026-12-15',
    },
  ];

  const fullPatches = computeSettlementForExistingPendingPayments({
    existingPendingPayments: existingPending,
    newAmountPaid: 150,
    newPaymentIsFullSettlement: true,
    excludePaymentId: 'new-pay-2',
  });

  assert.equal(fullPatches.length, 1);
  assert.equal(fullPatches[0].id, 'old-pay-1');
  assert.equal(fullPatches[0].status, 'paid');
  assert.equal(fullPatches[0].amount_pending, 0);
  assert.equal(fullPatches[0].due_date, null);

  const partialPatches = computeSettlementForExistingPendingPayments({
    existingPendingPayments: existingPending,
    newAmountPaid: 60,
    newPaymentIsFullSettlement: false,
    excludePaymentId: 'new-pay-3',
  });

  assert.equal(partialPatches.length, 1);
  assert.equal(partialPatches[0].status, 'pending');
  assert.equal(partialPatches[0].payment_type, 'partial');
  assert.equal(partialPatches[0].amount_pending, 90);
});

test('computeStalePendencyIds keeps past-appointment pendencies actionable while appointment is suspended', () => {
  const pendencies: PendencyRowSnapshot[] = [
    {
      id: 'p-suspended-open',
      pendency_type: 'unresolved_past_appointment',
      status: 'open',
      appointment_id: 'apt-suspended',
    },
    {
      id: 'p-suspended-legacy',
      pendency_type: 'service_closure',
      status: 'snoozed',
      appointment_id: 'apt-suspended-legacy',
    },
    {
      id: 'p-suspended-future',
      pendency_type: 'unresolved_past_appointment',
      status: 'open',
      appointment_id: 'apt-suspended-future',
    },
  ];

  const appointmentsById = new Map<string, AppointmentStateSnapshot>([
    [
      'apt-suspended',
      {
        id: 'apt-suspended',
        status: 'suspended',
        scheduled_date: '2026-12-22',
        start_time: '15:00',
        end_time: '17:50',
        payment_status: 'unpaid',
      },
    ],
    [
      'apt-suspended-legacy',
      {
        id: 'apt-suspended-legacy',
        status: 'suspended',
        scheduled_date: '2026-12-22',
        start_time: '10:00',
        end_time: '11:30',
        payment_status: 'unpaid',
      },
    ],
    [
      'apt-suspended-future',
      {
        id: 'apt-suspended-future',
        status: 'suspended',
        scheduled_date: '2026-12-23',
        start_time: '09:00',
        end_time: '10:00',
        payment_status: 'unpaid',
      },
    ],
  ]);

  const stale = computeStalePendencyIds({
    pendencies,
    appointmentsById,
    paymentsById: new Map(),
    todayIso: '2026-12-22',
    nowTimeHHMM: '20:38',
  });

  assert.deepEqual(stale, ['p-suspended-future']);
});
