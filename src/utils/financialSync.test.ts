import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_CASH_OVERVIEW,
  computeMethodBreakdownFromOverview,
  filterCashOverviewEntries,
  normalizeCashOverview,
  normalizeDeleteFinancialEntryResult,
} from './financialSync';

test('normalizeCashOverview handles null, undefined, and empty 0-record SQL payload safely', () => {
  assert.deepEqual(normalizeCashOverview(null), EMPTY_CASH_OVERVIEW);
  assert.deepEqual(normalizeCashOverview(undefined), EMPTY_CASH_OVERVIEW);

  const zeroPayload = normalizeCashOverview({
    summary: {
      total_received_services: 0,
      total_manual_income: 0,
      total_income: 0,
      total_expenses: 0,
      net_balance: 0,
      total_pending: 0,
      today_income: 0,
      today_expenses: 0,
      today_balance: 0,
      forecast_appointments_total: 0,
      forecast_appointments_count: 0,
      entries_count: 0,
      received_count: 0,
      manual_income_count: 0,
      expense_count: 0,
      pending_count: 0,
    },
    entries: [],
    received_entries: [],
    manual_income_entries: [],
    expense_entries: [],
    pending_entries: [],
    forecast_appointments: [],
  });

  assert.equal(zeroPayload.summary.net_balance, 0);
  assert.equal(zeroPayload.summary.forecast_appointments_total, 0);
  assert.equal(zeroPayload.entries.length, 0);
  assert.equal(zeroPayload.forecast_appointments.length, 0);
});

test('normalizeCashOverview matches SQL admin_get_cash_overview contract including remaining_amount on forecast appointments', () => {
  const normalized = normalizeCashOverview({
    summary: {
      total_received_services: 250,
      total_manual_income: 50,
      total_income: 300,
      total_expenses: 40,
      net_balance: 260,
      total_pending: 90,
      today_income: 300,
      today_expenses: 40,
      today_balance: 260,
      forecast_appointments_total: 120,
      forecast_appointments_count: 1,
    },
    entries: [
      {
        entry_type: 'payment',
        entry_id: 'pay-1',
        flow: 'received',
        title: 'Alongamento em Gel',
        subtitle: 'Camila Ferreira',
        category: 'Serviço',
        amount: 250,
        method: 'pix',
        date: '2026-12-17',
        created_at: '2026-12-17T14:00:00Z',
        can_delete: true,
      },
      {
        entry_type: 'cash_transaction',
        entry_id: 'tx-1',
        flow: 'manual_income',
        title: 'Venda de óleo de cutícula',
        subtitle: 'Produto',
        category: 'Produtos',
        amount: 50,
        method: null,
        date: '2026-12-17',
        created_at: '2026-12-17T15:00:00Z',
        can_delete: true,
      },
      {
        entry_type: 'cash_transaction',
        entry_id: 'tx-2',
        flow: 'expense',
        title: 'Reposição de gel',
        subtitle: 'Insumos',
        category: 'Insumos',
        amount: 40,
        method: null,
        date: '2026-12-17',
        created_at: '2026-12-17T16:00:00Z',
        can_delete: true,
      },
      {
        entry_type: 'payment',
        entry_id: 'pay-2',
        flow: 'pending',
        title: 'Manutenção',
        subtitle: 'Beatriz Oliveira',
        category: 'A receber',
        amount: 90,
        method: 'pix',
        date: '2026-12-20',
        created_at: '2026-12-17T16:30:00Z',
        can_delete: true,
      },
    ],
    // Exact SQL contract from admin_get_cash_overview: no `status` field, includes `remaining_amount`
    forecast_appointments: [
      {
        appointment_id: 'apt-10',
        id: 'apt-10',
        booking_code: 'MQ-1234',
        appointment_date: '2026-12-18',
        scheduled_date: '2026-12-18',
        start_time: '10:00:00',
        end_time: '12:00:00',
        client_name: 'Juliana',
        service_name: 'Fibra de Vidro',
        price: 200,
        paid_amount: 80,
        remaining_amount: 120,
        pre_client_id: 'pre-1',
      },
    ],
  });

  assert.equal(normalized.summary.net_balance, 260);
  assert.equal(normalized.received_entries.length, 1);
  assert.equal(normalized.manual_income_entries.length, 1);
  assert.equal(normalized.expense_entries.length, 1);
  assert.equal(normalized.pending_entries.length, 1);

  // Forecast appointment uses remaining_amount (120) rather than full price (200)
  assert.equal(normalized.forecast_appointments.length, 1);
  assert.equal(normalized.forecast_appointments[0].price, 120);
  assert.equal(normalized.forecast_appointments[0].status, 'confirmed');
  assert.equal(normalized.forecast_appointments[0].is_pre_registered, true);

  // Filtering and method breakdown
  assert.equal(filterCashOverviewEntries(normalized.entries, 'received').length, 1);
  assert.equal(filterCashOverviewEntries(normalized.entries, 'expense').length, 1);
  assert.equal(
    filterCashOverviewEntries(normalized.entries, 'all', 'camila').length,
    1,
  );
  assert.equal(
    filterCashOverviewEntries(normalized.entries, 'all', '', '2026-12-17').length,
    3,
  );

  const breakdown = computeMethodBreakdownFromOverview(normalized.entries, null);
  assert.equal(breakdown.pix, 250);
  assert.equal(breakdown.cash, 0);
  assert.equal(breakdown.card, 0);
  assert.equal(breakdown.receivedCount, 1);
});

test('normalizeDeleteFinancialEntryResult parses atomic RPC response and rejects invalid payloads', () => {
  assert.equal(normalizeDeleteFinancialEntryResult(null), null);
  assert.equal(normalizeDeleteFinancialEntryResult({ deleted: false }), null);

  const parsed = normalizeDeleteFinancialEntryResult({
    deleted: true,
    entry_type: 'cash_transaction',
    entry_id: 'tx-99',
    removed_amount: 45.5,
    appointment_id: null,
    appointment_payment_status: null,
    updated_overview: {
      summary: { total_income: 100, total_expenses: 0, net_balance: 100 },
      entries: [],
      forecast_appointments: [],
    },
  });

  assert.ok(parsed);
  assert.equal(parsed.deleted, true);
  assert.equal(parsed.removed_amount, 45.5);
  assert.equal(parsed.updated_overview.summary.net_balance, 100);
});
