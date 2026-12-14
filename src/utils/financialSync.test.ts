import assert from 'node:assert/strict';
import test from 'node:test';
import type { CashTransactionRecord, PaymentRecord } from './crmFinance.ts';
import {
  buildCashOverviewFromRecords,
  computeMethodBreakdownFromOverview,
  filterCashOverviewEntries,
  normalizeCashOverview,
  normalizeDeleteFinancialEntryResult,
} from './financialSync.ts';

test('buildCashOverviewFromRecords deduplicates mirrored payment cash_transactions and computes accurate summary', () => {
  const payments: PaymentRecord[] = [
    {
      id: 'pay-1',
      appointmentId: 'apt-1',
      clientId: 'cli-1',
      clientName: 'Ana Paula',
      serviceName: 'Alongamento em Fibra',
      bookingCode: 'MQ-1001',
      paymentType: 'full',
      amountPaid: 180,
      amountPending: 0,
      method: 'pix',
      status: 'paid',
      paidAt: '2026-12-13T15:00:00Z',
      dueDate: null,
      notes: '',
    },
    {
      id: 'pay-2',
      appointmentId: 'apt-2',
      clientId: 'cli-2',
      clientName: 'Camila Souza',
      serviceName: 'Banho de Gel',
      bookingCode: 'MQ-1002',
      paymentType: 'partial',
      amountPaid: 40,
      amountPending: 100,
      method: 'card',
      status: 'pending',
      paidAt: '2026-12-13T16:00:00Z',
      dueDate: '2026-12-15',
      notes: '',
    },
  ];

  const transactions: CashTransactionRecord[] = [
    {
      // Mirrored entry matching pay-1 -> must NOT double-count
      id: 'tx-mirror-1',
      type: 'income',
      category: 'Atendimento',
      description: 'Alongamento em Fibra — Ana Paula (MQ-1001)',
      amount: 180,
      transactionDate: '2026-12-13',
      createdBy: null,
      createdAt: '2026-12-13T15:00:05Z',
    },
    {
      id: 'tx-manual-1',
      type: 'income',
      category: 'Venda de produto',
      description: 'Venda óleo de cutícula',
      amount: 35,
      transactionDate: '2026-12-13',
      createdBy: null,
      createdAt: '2026-12-13T17:00:00Z',
    },
    {
      id: 'tx-exp-1',
      type: 'expense',
      category: 'Insumos e géis',
      description: 'Compra de gel construtor',
      amount: 75,
      transactionDate: '2026-12-13',
      createdBy: null,
      createdAt: '2026-12-13T18:00:00Z',
    },
  ];

  const overview = buildCashOverviewFromRecords({
    payments,
    transactions,
    todayIso: '2026-12-13',
  });

  // Received = 180 + 40 = 220 (NO double count from tx-mirror-1!)
  assert.equal(overview.summary.total_received_services, 220);
  assert.equal(overview.summary.total_manual_income, 35);
  assert.equal(overview.summary.total_income, 255);
  assert.equal(overview.summary.total_expenses, 75);
  assert.equal(overview.summary.net_balance, 180);
  assert.equal(overview.summary.total_pending, 100);
  assert.equal(overview.summary.today_income, 255);
  assert.equal(overview.summary.today_expenses, 75);
  assert.equal(overview.summary.today_balance, 180);

  // Filter tabs check
  assert.equal(filterCashOverviewEntries(overview.entries, 'received').length, 2);
  assert.equal(filterCashOverviewEntries(overview.entries, 'manual_income').length, 1);
  assert.equal(filterCashOverviewEntries(overview.entries, 'expense').length, 1);
  assert.equal(filterCashOverviewEntries(overview.entries, 'pending').length, 1);

  // Method breakdown check
  const breakdown = computeMethodBreakdownFromOverview(overview.entries);
  assert.equal(breakdown.pix, 180);
  assert.equal(breakdown.card, 40);
  assert.equal(breakdown.cash, 0);
  assert.equal(breakdown.receivedCount, 2);
});

test('normalizeDeleteFinancialEntryResult parses RPC payload and updated_overview cleanly', () => {
  const rpcRaw = {
    deleted: true,
    entry_type: 'payment',
    entry_id: 'pay-99',
    removed_amount: 150,
    appointment_id: 'apt-99',
    appointment_payment_status: 'unpaid',
    updated_overview: {
      period_start: '2026-12-01',
      period_end: '2026-12-31',
      summary: {
        total_received_services: 300,
        total_manual_income: 50,
        total_income: 350,
        total_expenses: 80,
        net_balance: 270,
        total_pending: 40,
        today_income: 100,
        today_expenses: 20,
        today_balance: 80,
      },
      entries: [
        {
          entry_type: 'cash_transaction',
          entry_id: 'tx-1',
          flow: 'expense',
          amount: 80,
          date: '2026-12-13',
          title: 'Aluguel estúdio',
          subtitle: 'Saída / despesa',
          category: 'Fixo',
          method: null,
          receipt_code: null,
          client_id: null,
          appointment_id: null,
          can_delete: true,
        },
      ],
    },
  };

  const parsed = normalizeDeleteFinancialEntryResult(rpcRaw);
  assert.ok(parsed);
  assert.equal(parsed.deleted, true);
  assert.equal(parsed.removed_amount, 150);
  assert.equal(parsed.updated_overview.summary.net_balance, 270);
  assert.equal(parsed.updated_overview.entries.length, 1);

  // Invalid / error response returns null
  assert.equal(normalizeDeleteFinancialEntryResult({ deleted: false }), null);
  assert.equal(normalizeCashOverview(null).summary.net_balance, 0);
});
