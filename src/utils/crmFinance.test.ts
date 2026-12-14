import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAccountingLedgerCsv,
  computeAppointmentPaymentStateFromPayments,
  computeConsolidatedCashSummary,
  computeDailyCashSummary,
  computeForecastRevenueSummary,
  computePaymentAmounts,
  computePaymentMethodBreakdown,
  filterNonMirroredCashTransactions,
  findMirroredCashTransactionIdsForPayment,
  formatPaymentMethodLabel,
  type CashTransactionRecord,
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

test('computeForecastRevenueSummary sums active appointments and returns latest scheduled date', () => {
  const summary = computeForecastRevenueSummary([
    { status: 'pending', price: 150, scheduledDate: '2026-12-12' },
    { status: 'confirmed', price: 220, scheduledDate: '2026-12-20' },
    { status: 'completed', price: 100, scheduledDate: '2026-12-10' },
    { status: 'cancelled_by_admin', price: 300, scheduledDate: '2026-12-28' },
    { status: 'rescheduled', price: 220, scheduledDate: '2026-12-29' },
    { status: 'no_show', price: 180, scheduledDate: '2026-12-30' },
    {
      status: 'confirmed',
      price: 500,
      scheduledDate: '2026-12-31',
      deletedAt: '2026-12-10T12:00:00.000Z',
    },
  ]);

  assert.equal(summary.forecastRevenue, 470);
  assert.equal(summary.appointmentsCount, 3);
  assert.equal(summary.lastAppointmentDate, '2026-12-20');

  const empty = computeForecastRevenueSummary([
    { status: 'cancelled_in_time', price: 200, scheduledDate: '2026-12-15' },
  ]);
  assert.equal(empty.forecastRevenue, 0);
  assert.equal(empty.appointmentsCount, 0);
  assert.equal(empty.lastAppointmentDate, null);
});

test('computeForecastRevenueSummary stays synchronized after create, reschedule, cancel, and soft-delete', () => {
  const initial = [
    { id: '1', status: 'confirmed', price: 180, scheduledDate: '2026-12-11' },
    { id: '2', status: 'confirmed', price: 220, scheduledDate: '2026-12-14' },
  ];
  const base = computeForecastRevenueSummary(initial);
  assert.equal(base.forecastRevenue, 400);
  assert.equal(base.lastAppointmentDate, '2026-12-14');

  // Reagendamento de #2 para 2026-12-22: antigo vira 'rescheduled', novo entra 'confirmed'
  const afterReschedule = [
    initial[0],
    { ...initial[1], status: 'rescheduled' },
    { id: '2-new', status: 'confirmed', price: 220, scheduledDate: '2026-12-22' },
  ];
  const rescheduledSummary = computeForecastRevenueSummary(afterReschedule);
  assert.equal(rescheduledSummary.forecastRevenue, 400);
  assert.equal(rescheduledSummary.appointmentsCount, 2);
  assert.equal(rescheduledSummary.lastAppointmentDate, '2026-12-22');

  // Cancelamento do novo #2-new: valor cai e última data recua automaticamente para 2026-12-11
  const afterCancel = afterReschedule.map((item) =>
    item.id === '2-new' ? { ...item, status: 'cancelled_by_admin' } : item,
  );
  const cancelledSummary = computeForecastRevenueSummary(afterCancel);
  assert.equal(cancelledSummary.forecastRevenue, 180);
  assert.equal(cancelledSummary.appointmentsCount, 1);
  assert.equal(cancelledSummary.lastAppointmentDate, '2026-12-11');
});

test('filterNonMirroredCashTransactions deduplicates mirrored Atendimento rows including UTC midnight boundary', () => {
  const payments: PaymentRecord[] = [
    {
      id: 'pay-utc-1',
      appointmentId: 'apt-1',
      clientId: 'cli-1',
      clientName: 'Juliana',
      serviceName: 'Alongamento em Fibra',
      method: 'pix',
      paymentType: 'full',
      status: 'paid',
      amountPaid: 220,
      amountPending: 0,
      notes: '',
      // 01:30 UTC em 11/12 equivale a 21:30 de 10/12 em Manaus (UTC-4)
      paidAt: '2026-12-11T01:30:00.000Z',
    },
  ];

  const transactions: CashTransactionRecord[] = [
    {
      id: 'tx-mirror',
      type: 'income',
      category: 'Atendimento',
      description: 'Quitação Juliana — Alongamento em Fibra',
      amount: 220,
      transactionDate: '2026-12-11',
      createdBy: 'owner-1',
      createdAt: '2026-12-11T01:30:00.000Z',
    },
    {
      id: 'tx-manual-in',
      type: 'income',
      category: 'Venda de produto',
      description: 'Óleo hidratante',
      amount: 45,
      transactionDate: '2026-12-10',
      createdBy: 'owner-1',
      createdAt: '2026-12-10T18:00:00.000Z',
    },
    {
      id: 'tx-expense',
      type: 'expense',
      category: 'Insumos e géis',
      description: 'Top coat e lixas',
      amount: 65,
      transactionDate: '2026-12-10',
      createdBy: 'owner-1',
      createdAt: '2026-12-10T14:00:00.000Z',
    },
  ];

  const deduped = filterNonMirroredCashTransactions(transactions, payments);
  assert.equal(deduped.length, 2);
  assert.deepEqual(
    deduped.map((t) => t.id),
    ['tx-manual-in', 'tx-expense'],
  );
});

test('computeConsolidatedCashSummary and computePaymentMethodBreakdown synchronize all historical received payments with manual in/out', () => {
  const payments: PaymentRecord[] = [
    {
      id: 'pay-prev-1',
      appointmentId: 'apt-1',
      clientId: 'cli-1',
      clientName: 'Ana',
      serviceName: 'Fibra',
      method: 'pix',
      paymentType: 'full',
      status: 'paid',
      amountPaid: 200,
      amountPending: 0,
      notes: '',
      paidAt: '2026-12-08T15:00:00.000Z',
    },
    {
      id: 'pay-prev-2',
      appointmentId: 'apt-2',
      clientId: 'cli-2',
      clientName: 'Bia',
      serviceName: 'Blindagem',
      method: 'card',
      paymentType: 'partial',
      status: 'paid',
      amountPaid: 80,
      amountPending: 40,
      notes: '',
      paidAt: null,
      dueDate: '2026-12-09',
    },
    {
      id: 'pay-pending-3',
      appointmentId: 'apt-3',
      clientId: 'cli-3',
      clientName: 'Clara',
      serviceName: 'Banho de Gel',
      method: null,
      paymentType: 'deferred',
      status: 'pending',
      amountPaid: 0,
      amountPending: 140,
      notes: '',
      paidAt: null,
      dueDate: '2026-12-15',
    },
    {
      id: 'pay-refunded',
      appointmentId: 'apt-4',
      clientId: 'cli-4',
      clientName: 'Dani',
      serviceName: 'Remoção',
      method: 'cash',
      paymentType: 'full',
      status: 'refunded',
      amountPaid: 50,
      amountPending: 0,
      notes: '',
      paidAt: '2026-12-08T16:00:00.000Z',
    },
  ];

  const transactions: CashTransactionRecord[] = [
    {
      id: 'tx-mirror-ana',
      type: 'income',
      category: 'Atendimento',
      description: 'Ana — Fibra',
      amount: 200,
      transactionDate: '2026-12-08',
      createdBy: 'owner-1',
      createdAt: '2026-12-08T15:00:00.000Z',
    },
    {
      id: 'tx-in-1',
      type: 'income',
      category: 'Venda de produto',
      description: 'Óleo',
      amount: 30,
      transactionDate: '2026-12-10',
      createdBy: 'owner-1',
      createdAt: '2026-12-10T12:00:00.000Z',
    },
    {
      id: 'tx-out-1',
      type: 'expense',
      category: 'Descartáveis',
      description: 'Luvas',
      amount: 50,
      transactionDate: '2026-12-10',
      createdBy: 'owner-1',
      createdAt: '2026-12-10T13:00:00.000Z',
    },
  ];

  const consolidated = computeConsolidatedCashSummary(transactions, payments);
  assert.equal(consolidated.paymentsIncome, 280);
  assert.equal(consolidated.manualIncome, 30);
  assert.equal(consolidated.totalIncome, 310);
  assert.equal(consolidated.totalExpense, 50);
  assert.equal(consolidated.balance, 260);
  assert.equal(consolidated.pendingTotal, 140);
  assert.equal(consolidated.receivedPaymentsCount, 2);

  const allMethods = computePaymentMethodBreakdown(payments);
  assert.equal(allMethods.pix, 200);
  assert.equal(allMethods.card, 80);
  assert.equal(allMethods.cash, 0);

  const dayMethods = computePaymentMethodBreakdown(payments, '2026-12-09');
  assert.equal(dayMethods.pix, 0);
  assert.equal(dayMethods.card, 80);
});

test('deleting a payment removes mirrored cash_transactions (Atendimento / Recebimento Pendente) and drops totals cleanly', () => {
  const payments: PaymentRecord[] = [
    {
      id: 'pay-1',
      appointmentId: 'apt-1',
      clientId: 'cli-1',
      clientName: 'Camila Ferreira',
      serviceName: 'Alongamento em Fibra de Vidro',
      method: 'pix',
      paymentType: 'full',
      status: 'paid',
      amountPaid: 220,
      amountPending: 0,
      notes: '',
      paidAt: '2026-12-13T14:00:00.000Z',
    },
  ];
  const transactions: CashTransactionRecord[] = [
    {
      id: 'tx-mirror-1',
      type: 'income',
      category: 'Atendimento',
      description: 'Alongamento em Fibra de Vidro — Camila Ferreira',
      amount: 220,
      transactionDate: '2026-12-13',
      createdBy: 'owner-1',
      createdAt: '2026-12-13T14:00:00.000Z',
    },
    {
      id: 'tx-manual-sale',
      type: 'income',
      category: 'Venda de produto',
      description: 'Óleo de cutículas',
      amount: 35,
      transactionDate: '2026-12-13',
      createdBy: 'owner-1',
      createdAt: '2026-12-13T15:00:00.000Z',
    },
  ];

  // Antes da exclusão: R$ 220 (pagamento) + R$ 35 (venda) = R$ 255 (sem duplicar espelho)
  const beforeDaily = computeDailyCashSummary(transactions, payments, '2026-12-13');
  assert.equal(beforeDaily.totalIncome, 255);

  // Ao excluir pay-1, localiza e remove o espelho tx-mirror-1 preservando tx-manual-sale
  const mirroredIds = findMirroredCashTransactionIdsForPayment(
    payments[0],
    transactions,
    { serviceName: payments[0].serviceName, clientName: payments[0].clientName },
  );
  assert.deepEqual(mirroredIds, ['tx-mirror-1']);

  const remainingPayments = payments.filter((p) => p.id !== 'pay-1');
  const remainingTx = transactions.filter((t) => !mirroredIds.includes(t.id));

  const afterDaily = computeDailyCashSummary(remainingTx, remainingPayments, '2026-12-13');
  const afterConsolidated = computeConsolidatedCashSummary(remainingTx, remainingPayments);
  assert.equal(afterDaily.totalIncome, 35);
  assert.equal(afterDaily.balance, 35);
  assert.equal(afterConsolidated.totalIncome, 35);
  assert.equal(afterConsolidated.paymentsIncome, 0);
});

test('findMirroredCashTransactionIdsForPayment handles split partial + Recebimento Pendente mirrors and recomputes appointment status', () => {
  const splitTx: CashTransactionRecord[] = [
    {
      id: 'tx-part-1',
      type: 'income',
      category: 'Atendimento',
      description: 'Blindagem em Gel — Beatriz Oliveira',
      amount: 50,
      transactionDate: '2026-12-10',
      createdBy: 'owner-1',
      createdAt: '2026-12-10T10:00:00.000Z',
    },
    {
      id: 'tx-part-2',
      type: 'income',
      category: 'Recebimento Pendente',
      description: 'Blindagem em Gel — Beatriz Oliveira',
      amount: 100,
      transactionDate: '2026-12-13',
      createdBy: 'owner-1',
      createdAt: '2026-12-13T11:00:00.000Z',
    },
  ];

  const matched = findMirroredCashTransactionIdsForPayment(
    { amountPaid: 150, paidAt: '2026-12-13T11:00:00.000Z' },
    splitTx,
    { serviceName: 'Blindagem em Gel', clientName: 'Beatriz Oliveira' },
  );
  assert.deepEqual(matched, ['tx-part-1', 'tx-part-2']);

  assert.deepEqual(computeAppointmentPaymentStateFromPayments([]), {
    paymentStatus: 'unpaid',
    paymentDueDate: null,
  });
  assert.deepEqual(
    computeAppointmentPaymentStateFromPayments([
      { status: 'pending', amountPaid: 50, amountPending: 100, dueDate: '2026-12-20' },
    ]),
    { paymentStatus: 'partial', paymentDueDate: '2026-12-20' },
  );
  assert.deepEqual(
    computeAppointmentPaymentStateFromPayments([
      { status: 'paid', amountPaid: 150, amountPending: 0, dueDate: null },
    ]),
    { paymentStatus: 'paid', paymentDueDate: null },
  );
});
