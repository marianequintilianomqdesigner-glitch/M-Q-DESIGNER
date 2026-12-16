import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonthlyClosingCsv,
  buildMonthlyClosingCsvFilename,
  computeFreeWindowsForDay,
  formatOccupancyLabel,
  parseAttendanceConfirmQuery,
  parseBookingDeepLink,
  sanitizeCsvCell,
  type MonthlyClosingReport,
} from './retentionAndClosing';
import { validateServiceDraft } from './catalog';

test('parseBookingDeepLink extrai serviço, data e origem válidos', () => {
  const parsed = parseBookingDeepLink(
    '?servico=svc-alongamento-gel&data=2026-12-20&origem=manutencao',
  );
  assert.equal(parsed.serviceId, 'svc-alongamento-gel');
  assert.equal(parsed.date, '2026-12-20');
  assert.equal(parsed.origin, 'manutencao');

  const invalid = parseBookingDeepLink('?servico=x&data=invalida&origem=outro');
  assert.equal(invalid.serviceId, null);
  assert.equal(invalid.date, null);
  assert.equal(invalid.origin, null);
});

test('parseAttendanceConfirmQuery valida parâmetro confirmar', () => {
  assert.equal(parseAttendanceConfirmQuery('?confirmar=apt-12345'), 'apt-12345');
  assert.equal(parseAttendanceConfirmQuery('?confirmar=ab'), null);
  assert.equal(parseAttendanceConfirmQuery(''), null);
});

test('computeFreeWindowsForDay subtrai agendamentos ativos e bloqueios corretamente', () => {
  const basePeriods = [
    { period_name: 'morning' as const, start_time: '09:00', end_time: '12:00' },
    { period_name: 'afternoon' as const, start_time: '13:30', end_time: '18:00' },
  ];

  // Dia inteiro bloqueado => nenhuma janela livre
  const fullBlocked = computeFreeWindowsForDay({
    availabilityPeriods: basePeriods,
    blockedTimes: [
      {
        id: 'b1',
        block_type: 'full_day',
        period_name: null,
        start_time: null,
        end_time: null,
        reason: 'Feriado',
      },
    ],
    appointments: [],
  });
  assert.equal(fullBlocked.length, 0);

  // Período da manhã bloqueado + 1 atendimento à tarde + 1 cancelado (ignorado) + 1 bloqueio custom_slot
  const partial = computeFreeWindowsForDay({
    availabilityPeriods: basePeriods,
    blockedTimes: [
      {
        id: 'b2',
        block_type: 'period',
        period_name: 'morning',
        start_time: null,
        end_time: null,
        reason: null,
      },
      {
        id: 'b3',
        block_type: 'custom_slot',
        period_name: null,
        start_time: '16:30',
        end_time: '17:30',
        reason: 'Estoque',
      },
    ],
    appointments: [
      { start_time: '14:00', end_time: '15:30', status: 'confirmed' },
      { start_time: '15:30', end_time: '16:30', status: 'cancelled' },
    ],
  });

  assert.deepEqual(
    partial.map((w) => `${w.startTime}-${w.endTime}`),
    ['13:30-14:00', '15:30-16:30', '17:30-18:00'],
  );
});

test('formatOccupancyLabel limita percentual entre 0 e 100', () => {
  assert.equal(formatOccupancyLabel(64.6), '65% ocupado');
  assert.equal(formatOccupancyLabel(140), '100% ocupado');
  assert.equal(formatOccupancyLabel(-10), '0% ocupado');
});

test('sanitizeCsvCell neutraliza injeção de fórmulas e escapa delimitadores', () => {
  assert.equal(sanitizeCsvCell('=SUM(A1:A5)'), "'=SUM(A1:A5)");
  assert.equal(sanitizeCsvCell('+cmd|calc'), "'+cmd|calc");
  assert.equal(sanitizeCsvCell('-1+1'), "'-1+1");
  assert.equal(sanitizeCsvCell('@evil'), "'@evil");
  assert.equal(sanitizeCsvCell('Gel; Top "Coat"'), '"Gel; Top ""Coat"""');
});

test('buildMonthlyClosingCsv gera UTF-8 BOM, separador ponto-e-vírgula e valores BR', () => {
  const report: MonthlyClosingReport = {
    ok: true,
    year: 2026,
    month: 12,
    period_label: '12/2026',
    period_start: '2026-12-01',
    period_end: '2026-12-31',
    studio_name: 'Mariane Quintiliano - Nail Designer',
    generated_at: '2026-12-16T12:00:00Z',
    totals: {
      total_income: 1500.5,
      total_services_income: 1300.5,
      total_manual_income: 200,
      total_expenses: 320.25,
      net_profit: 1180.25,
      total_pending: 90,
      appointments_completed_count: 10,
    },
    by_payment_method: [{ method: 'pix', label: 'Pix', total: 1300.5, count: 10 }],
    expenses_by_category: [{ category: 'Insumos', total: 320.25, count: 2 }],
    ledger_rows: [
      {
        row_type: 'service_payment',
        flow: 'income',
        entry_id: 'p1',
        date: '2026-12-05',
        description: '=Formula Maliciosa; Gel',
        client_name: 'Camila',
        category: 'Serviço',
        method: 'Pix',
        receipt_code: 'REC-1',
        appointment_id: 'a1',
        payment_id: 'p1',
        amount: 180.5,
      },
      {
        row_type: 'manual_transaction',
        flow: 'expense',
        entry_id: 't1',
        date: '2026-12-07',
        description: 'Compra de gel',
        client_name: null,
        category: 'Insumos',
        method: 'Caixa',
        receipt_code: null,
        appointment_id: null,
        payment_id: null,
        amount: 120.25,
      },
    ],
  };

  assert.equal(
    buildMonthlyClosingCsvFilename(2026, 3),
    'Fechamento_Mariane_Quintiliano_2026_03.csv',
  );

  const csv = buildMonthlyClosingCsv(report);
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.match(csv, /Total de Entradas;1500,50/);
  assert.match(csv, /Lucro Líquido Estimado;1180,25/);
  assert.match(csv, /"'=Formula Maliciosa; Gel"/);
  assert.match(csv, /-120,25/);
});

test('validateServiceDraft valida maintenanceIntervalDays entre 5 e 90 ou nulo', () => {
  const base = {
    name: 'Alongamento em Gel',
    description: 'Alongamento estruturado com acabamento impecável.',
    price: 180,
    durationMinutes: 120,
    bufferMinutes: 15,
    allowedPeriods: ['morning' as const],
    categoryId: 'cat-alongamento',
    imageUrl: null,
    isActive: true,
    maintenanceIntervalDays: 21 as number | null,
  };

  assert.equal(validateServiceDraft(base).valid, true);
  assert.equal(
    validateServiceDraft({ ...base, maintenanceIntervalDays: null }).valid,
    true,
  );
  assert.equal(
    validateServiceDraft({ ...base, maintenanceIntervalDays: 4 }).valid,
    false,
  );
  assert.equal(
    validateServiceDraft({ ...base, maintenanceIntervalDays: 95 }).valid,
    false,
  );
});
