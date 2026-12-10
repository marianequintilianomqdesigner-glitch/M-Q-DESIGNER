import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAccountingLedgerCsv,
  computeDailyCashSummary,
  computePaymentAmounts,
  formatPaymentMethodLabel,
  type PaymentRecord,
} from './crmFinance';

test('computePaymentAmounts handles deferred payment with zero paid and full pending', () => {
  const res = computePaymentAmounts({
    totalPrice: 220,
    paymentType: 'deferred',
    amountPaidInput: 99,
  });

  assert.equal(res.ok, true);
  assert.equal(res.amountPaid, 0);
  assert.equal(res.amountPending, 220);
  assert.equal(res.status, 'pending');
});

test('computeDailyCashSummary excludes unpaid deferred payments from daily cash income and counts pending total', () => {
  const payments: PaymentRecord[] = [
    {
      id: 'pay-1',
      appointmentId: 'apt-1',
      clientId: 'cli-1',
      clientName: 'Camila',
      serviceName: 'Alongamento',
      method: 'pix',
      paymentType: 'full',
      status: 'paid',
      amountPaid: 200,
      amountPending: 0,
      notes: '',
      paidAt: '2026-12-10T14:00:00.000Z',
    },
    {
      id: 'pay-2',
      appointmentId: 'apt-2',
      clientId: 'cli-2',
      clientName: 'Larissa',
      serviceName: 'Blindagem',
      method: null,
      paymentType: 'deferred',
      status: 'pending',
      amountPaid: 0,
      amountPending: 140,
      notes: 'Combinado para dia 15',
      paidAt: null,
      dueDate: '2026-12-15',
    },
  ];

  const summaryToday = computeDailyCashSummary([], payments, '2026-12-10');
  assert.equal(summaryToday.paymentsIncome, 200);
  assert.equal(summaryToday.totalIncome, 200);
  assert.equal(summaryToday.pendingTotal, 140);

  const summaryDueDay = computeDailyCashSummary([], payments, '2026-12-15');
  assert.equal(summaryDueDay.paymentsIncome, 0);
  assert.equal(summaryDueDay.totalIncome, 0);
  assert.equal(summaryDueDay.pendingTotal, 140);
});

test('formatPaymentMethodLabel and buildAccountingLedgerCsv handle null method and unpaid deferred payments cleanly', () => {
  assert.equal(formatPaymentMethodLabel(null), 'A definir');
  assert.equal(formatPaymentMethodLabel('pix'), 'Pix');
  assert.equal(formatPaymentMethodLabel('card'), 'Cartão');
  assert.equal(formatPaymentMethodLabel('cash'), 'Dinheiro');

  const csv = buildAccountingLedgerCsv(
    [
      {
        id: 'pay-def-1',
        appointmentId: 'apt-2',
        clientId: 'cli-2',
        clientName: 'Larissa',
        serviceName: 'Blindagem',
        method: null,
        paymentType: 'deferred',
        status: 'pending',
        amountPaid: 0,
        amountPending: 140,
        notes: '',
        paidAt: null,
        dueDate: '2026-12-15',
      },
    ],
    [],
    '2026-12-15',
  );

  assert.match(csv, /15\/12\/2026/);
  assert.match(csv, /A definir/);
  assert.match(csv, /0,00;0,00;0,00;140,00/);
});
