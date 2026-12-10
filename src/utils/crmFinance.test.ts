import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAccountingLedgerCsv,
  buildCrmWhatsappTemplates,
  buildDigitalPaymentReceiptText,
  buildTelHref,
  computeDailyCashSummary,
  computePaymentAmounts,
  computePaymentMethodBreakdown,
  filterClientsPredictive,
  formatCountdownParts,
  getCurrentWeekRangeIso,
  isClientActiveLast30Days,
  type CashTransactionRecord,
  type PaymentRecord,
} from './crmFinance';

test('computePaymentAmounts calculates full, deposit and partial balances accurately', () => {
  const full = computePaymentAmounts({
    totalPrice: 180,
    paymentType: 'full',
  });
  assert.equal(full.ok, true);
  assert.equal(full.amountPaid, 180);
  assert.equal(full.amountPending, 0);
  assert.equal(full.status, 'paid');

  const partial = computePaymentAmounts({
    totalPrice: 180,
    paymentType: 'partial',
    amountPaidInput: 65.5,
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.amountPaid, 65.5);
  assert.equal(partial.amountPending, 114.5);
  assert.equal(partial.status, 'paid');

  const deposit = computePaymentAmounts({
    totalPrice: 320,
    paymentType: 'deposit',
    amountPaidInput: 100,
  });
  assert.equal(deposit.ok, true);
  assert.equal(deposit.amountPaid, 100);
  assert.equal(deposit.amountPending, 220);

  const overpaid = computePaymentAmounts({
    totalPrice: 100,
    paymentType: 'partial',
    amountPaidInput: 150,
  });
  assert.equal(overpaid.ok, false);
  assert.ok(overpaid.error);
});

test('isClientActiveLast30Days classifies active vs inactive clients accurately', () => {
  const ref = new Date(2026, 11, 8); // 2026-12-08

  assert.equal(
    isClientActiveLast30Days(
      [{ scheduledDate: '2026-11-20', status: 'completed' }],
      ref,
    ),
    true,
  );

  assert.equal(
    isClientActiveLast30Days(
      [{ scheduledDate: '2026-10-15', status: 'completed' }],
      ref,
    ),
    false,
  );

  assert.equal(
    isClientActiveLast30Days(
      [{ scheduledDate: '2026-12-01', status: 'cancelled' }],
      ref,
    ),
    false,
  );
});

test('filterClientsPredictive matches by name (accent-insensitive), CPF digits, or phone digits', () => {
  const clients = [
    {
      fullName: 'Camila Ferreira',
      cpf: '123.456.789-09',
      phone: '(69) 99111-2222',
      email: 'camila@cliente.com',
    },
    {
      fullName: 'Bárbara Oliveira',
      cpf: '987.654.321-00',
      phone: '(69) 99888-7766',
      email: 'barbara@cliente.com',
    },
  ];

  assert.equal(filterClientsPredictive(clients, 'barbara').length, 1);
  assert.equal(filterClientsPredictive(clients, '123456789').length, 1);
  assert.equal(filterClientsPredictive(clients, '99888').length, 1);
  assert.equal(filterClientsPredictive(clients, 'inexistente').length, 0);
});

test('computeDailyCashSummary aggregates payments, manual incomes, expenses and net balance', () => {
  const transactions: CashTransactionRecord[] = [
    {
      id: 'tx-1',
      type: 'expense',
      category: 'Café e copa',
      description: 'Café para clientes',
      amount: 35.5,
      transactionDate: '2026-12-08',
      createdBy: null,
      createdAt: '2026-12-08T10:00:00Z',
    },
    {
      id: 'tx-2',
      type: 'income',
      category: 'Venda de produto',
      description: 'Óleo hidratante de cutículas',
      amount: 45,
      transactionDate: '2026-12-08',
      createdBy: null,
      createdAt: '2026-12-08T11:00:00Z',
    },
    {
      id: 'tx-other-day',
      type: 'expense',
      category: 'Insumos',
      description: 'Outro dia',
      amount: 200,
      transactionDate: '2026-12-07',
      createdBy: null,
      createdAt: '2026-12-07T11:00:00Z',
    },
  ];

  const payments: PaymentRecord[] = [
    {
      id: 'pay-1',
      appointmentId: 'apt-1',
      clientId: 'cli-1',
      method: 'pix',
      paymentType: 'partial',
      status: 'pending',
      amountPaid: 80,
      amountPending: 100,
      notes: '',
      paidAt: '2026-12-08T14:00:00Z',
    },
  ];

  const summary = computeDailyCashSummary(transactions, payments, '2026-12-08');
  assert.equal(summary.paymentsIncome, 80);
  assert.equal(summary.manualIncome, 45);
  assert.equal(summary.totalIncome, 125);
  assert.equal(summary.totalExpense, 35.5);
  assert.equal(summary.balance, 89.5);
  assert.equal(summary.pendingTotal, 100);
  assert.equal(summary.transactionsCount, 2);
});

test('formatCountdownParts computes remaining days, hours and minutes', () => {
  const now = new Date(2026, 11, 8, 10, 0, 0).getTime();
  const twoHoursLater = formatCountdownParts('2026-12-08', '12:30', now);
  assert.equal(twoHoursLater.isPast, false);
  assert.equal(twoHoursLater.hours, 2);
  assert.equal(twoHoursLater.minutes, 30);
  assert.equal(twoHoursLater.label, '2h 30min');

  const nextDay = formatCountdownParts('2026-12-10', '10:00', now);
  assert.equal(nextDay.days, 2);
});

test('buildDigitalPaymentReceiptText and buildCrmWhatsappTemplates format clean messages and wa.me URLs', () => {
  const receipt = buildDigitalPaymentReceiptText({
    receiptId: 'abcdef12-3456',
    clientName: 'Camila Ferreira',
    serviceName: 'Alongamento em Gel',
    scheduledDate: '2026-12-08',
    startTime: '14:00',
    bookingCode: 'MQ-261208-ABCD',
    method: 'pix',
    paymentType: 'partial',
    amountPaid: 90,
    amountPending: 90,
    paidAt: '2026-12-08T14:30:00Z',
  });

  assert.match(receipt, /RECIBO DIGITAL/);
  assert.match(receipt, /Saldo restante pendente/);
  assert.match(receipt, /livro caixa do estúdio/i);

  const templates = buildCrmWhatsappTemplates({
    clientName: 'Camila Ferreira',
    clientPhone: '(69) 99111-2222',
    portalUrl: 'https://mqdesigner.vercel.app',
  });
  assert.equal(templates.length, 3);
  for (const tpl of templates) {
    assert.ok(tpl.url?.startsWith('https://wa.me/5569991112222?text='));
  }

  assert.equal(buildTelHref('(69) 99111-2222'), 'tel:+5569991112222');

  const weekRange = getCurrentWeekRangeIso(new Date('2026-12-09T16:00:00.000Z')); // Qua 09/12/2026 12:00 Manaus
  assert.equal(weekRange.startIso, '2026-12-07');
  assert.equal(weekRange.endIso, '2026-12-09');
});

test('computePaymentMethodBreakdown and buildAccountingLedgerCsv produce formal ledger totals', () => {
  const payments: PaymentRecord[] = [
    {
      id: 'pay-pix-1',
      appointmentId: 'apt-1',
      clientId: 'cli-1',
      clientName: 'Camila',
      serviceName: 'Alongamento',
      bookingCode: 'MQ-1001',
      method: 'pix',
      paymentType: 'full',
      status: 'paid',
      amountPaid: 200,
      amountPending: 0,
      notes: '',
      paidAt: '2026-12-08T10:00:00Z',
    },
    {
      id: 'pay-card-1',
      appointmentId: 'apt-2',
      clientId: 'cli-2',
      clientName: 'Beatriz',
      serviceName: 'Blindagem',
      method: 'card',
      paymentType: 'deposit',
      status: 'paid',
      amountPaid: 50,
      amountPending: 100,
      notes: '',
      paidAt: '2026-12-08T12:00:00Z',
    },
  ];
  const transactions: CashTransactionRecord[] = [
    {
      id: 'tx-exp-1',
      type: 'expense',
      category: 'Insumos e géis',
      description: 'Compra de gel',
      amount: 40,
      transactionDate: '2026-12-08',
      createdBy: null,
      createdAt: '2026-12-08T13:00:00Z',
    },
  ];

  const breakdown = computePaymentMethodBreakdown(payments, '2026-12-08');
  assert.equal(breakdown.pix, 200);
  assert.equal(breakdown.card, 50);
  assert.equal(breakdown.cash, 0);

  const csv = buildAccountingLedgerCsv(payments, transactions, '2026-12-08');
  assert.ok(csv.startsWith('\uFEFFData;Protocolo;Natureza;Categoria Contábil'));
  assert.match(csv, /#MQ-1001;Receita;/);
  assert.match(csv, /210,00;0,00$/);
});
