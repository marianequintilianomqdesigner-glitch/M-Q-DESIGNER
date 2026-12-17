import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPriceBRL } from './catalog.ts';
import type { CashTransactionRecord, PaymentRecord } from './crmFinance.ts';
import {
  buildCashOverviewFromRecords,
  computeMethodBreakdownFromOverview,
  filterCashOverviewEntries,
  normalizeCashOverview,
  normalizeDeleteFinancialEntryResult,
} from './financialSync.ts';
import {
  formatDateBR,
  formatTimeShort,
  type AppointmentRecord,
} from './scheduling.ts';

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

test('normalizeCashOverview never throws on null, empty, or malformed RPC shapes', () => {
  const fromUndefined = normalizeCashOverview(undefined);
  assert.equal(fromUndefined.summary.net_balance, 0);
  assert.equal(fromUndefined.summary.forecast_appointments_total, 0);
  assert.deepEqual(fromUndefined.entries, []);
  assert.deepEqual(fromUndefined.forecast_appointments, []);

  const fromMalformed = normalizeCashOverview({
    summary: {
      net_balance: 'NaN',
      total_income: '150.5',
      forecast_appointments_total: '290.00',
    },
    entries: null,
    received_entries: [null, { entry_id: '', amount: 'abc' }, { entry_id: 'p1', amount: '90', date: null }],
    forecast_appointments: [
      null,
      { id: 'apt-ok', scheduled_date: '2026-12-20', start_time: '10:00:00', status: 'confirmed', price: '180' },
      { id: 'apt-cancelled', scheduled_date: '2026-12-20', start_time: '11:00:00', status: 'cancelled', price: '150' },
    ],
  });

  assert.equal(fromMalformed.summary.net_balance, 0);
  assert.equal(fromMalformed.summary.total_income, 150.5);
  assert.equal(fromMalformed.summary.forecast_appointments_total, 290);
  assert.equal(fromMalformed.entries.length, 1);
  assert.equal(fromMalformed.entries[0]?.entry_id, 'p1');
  assert.equal(fromMalformed.forecast_appointments.length, 1);
  assert.equal(fromMalformed.forecast_appointments[0]?.id, 'apt-ok');
});

test('buildCashOverviewFromRecords counts only confirmed unpaid appointments in forecast', () => {
  const appointments: AppointmentRecord[] = [
    {
      id: 'apt-confirmed',
      clientId: 'cli-1',
      clientName: 'Ana',
      clientPhone: '',
      serviceId: 'svc-1',
      serviceName: 'Gel Moldado',
      scheduledDate: '2026-12-20',
      startTime: '09:00',
      endTime: '11:00',
      status: 'confirmed',
      price: 180,
      notes: '',
      paymentStatus: 'unpaid',
      createdAt: '2026-12-17T00:00:00Z',
    },
    {
      id: 'apt-paid',
      clientId: 'cli-2',
      clientName: 'Bia',
      clientPhone: '',
      serviceId: 'svc-2',
      serviceName: 'Blindagem',
      scheduledDate: '2026-12-20',
      startTime: '11:00',
      endTime: '12:00',
      status: 'confirmed',
      price: 110,
      notes: '',
      paymentStatus: 'paid',
      createdAt: '2026-12-17T00:00:00Z',
    },
    {
      id: 'apt-cancelled',
      clientId: 'cli-3',
      clientName: 'Carla',
      clientPhone: '',
      serviceId: 'svc-3',
      serviceName: 'Spa',
      scheduledDate: '2026-12-20',
      startTime: '14:00',
      endTime: '15:00',
      status: 'cancelled_by_admin',
      price: 95,
      notes: '',
      paymentStatus: 'unpaid',
      createdAt: '2026-12-17T00:00:00Z',
    },
  ];

  const overview = buildCashOverviewFromRecords({
    payments: [],
    transactions: [],
    appointments,
    todayIso: '2026-12-17',
  });

  assert.equal(overview.summary.forecast_appointments_total, 180);
  assert.equal(overview.summary.forecast_appointments_count, 1);
  assert.equal(overview.forecast_appointments.length, 1);
  assert.equal(overview.forecast_appointments[0]?.id, 'apt-confirmed');
});

test('formatters tolerate null, undefined, and NaN without throwing', () => {
  assert.equal(formatDateBR(null), '—');
  assert.equal(formatDateBR(undefined), '—');
  assert.equal(formatDateBR('2026-12-17'), '17/12/2026');
  assert.equal(formatTimeShort(null), '--:--');
  assert.equal(formatTimeShort('09:30:00'), '09:30');
  assert.match(formatPriceBRL(null), /0,00/);
  assert.match(formatPriceBRL(Number.NaN), /0,00/);
  assert.match(formatPriceBRL('180.50'), /180,50/);
});
