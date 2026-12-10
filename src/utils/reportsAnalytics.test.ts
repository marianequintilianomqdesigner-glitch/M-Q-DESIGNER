import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateConsolidatedReport,
  buildConsolidatedReportCsv,
  computeReportDateRange,
  escapeCsvCell,
} from './reportsAnalytics.ts';

test('computeReportDateRange builds expected bucket counts for monthly, quarterly and annual periods', () => {
  const anchor = new Date(2026, 11, 9); // 2026-12-09
  const monthly = computeReportDateRange('monthly', anchor);
  assert.equal(monthly.buckets.length, 4);
  assert.equal(monthly.endDate, '2026-12-09');

  const quarterly = computeReportDateRange('quarterly', anchor);
  assert.equal(quarterly.buckets.length, 3);
  assert.equal(quarterly.buckets[0]?.key, '2026-10');
  assert.equal(quarterly.buckets[2]?.key, '2026-12');

  const annual = computeReportDateRange('annual', anchor);
  assert.equal(annual.buckets.length, 12);
  assert.equal(annual.buckets[0]?.key, '2026-01');
  assert.equal(annual.buckets[11]?.key, '2026-12');
});

test('aggregateConsolidatedReport calculates revenue, expenses, net balance, ticket average and breakdowns', () => {
  const anchor = new Date(2026, 11, 9);
  const report = aggregateConsolidatedReport(
    {
      appointments: [
        {
          id: 'apt-1',
          scheduledDate: '2026-12-08',
          startTime: '09:00',
          serviceName: 'Alongamento em Fibra de Vidro',
          clientName: 'Ana Paula',
          status: 'completed',
          price: 220,
          bookingCode: 'MQ-101',
        },
        {
          id: 'apt-2',
          scheduledDate: '2026-12-09',
          startTime: '14:00',
          serviceName: 'Banho de Gel Natural',
          clientName: 'Juliana Costa',
          status: 'completed',
          price: 140,
          bookingCode: 'MQ-102',
        },
        {
          id: 'apt-3',
          scheduledDate: '2026-12-07',
          startTime: '16:00',
          serviceName: 'Esmaltação em Gel',
          clientName: 'Camila Rocha',
          status: 'cancelled_by_admin',
          price: 90,
          bookingCode: 'MQ-103',
        },
      ],
      payments: [
        {
          id: 'pay-1',
          appointmentId: 'apt-1',
          clientName: 'Ana Paula',
          serviceName: 'Alongamento em Fibra de Vidro',
          method: 'pix',
          paymentType: 'full',
          status: 'paid',
          amountPaid: 220,
          amountPending: 0,
          paidAt: '2026-12-08T15:00:00.000Z',
        },
        {
          id: 'pay-2',
          appointmentId: 'apt-2',
          clientName: 'Juliana Costa',
          serviceName: 'Banho de Gel Natural',
          method: 'card',
          paymentType: 'full',
          status: 'paid',
          amountPaid: 140,
          amountPending: 0,
          paidAt: '2026-12-09T17:00:00.000Z',
        },
      ],
      cashTransactions: [
        {
          id: 'tx-1',
          type: 'expense',
          category: 'Insumos',
          description: 'Reposicao de gel base',
          amount: 85,
          transactionDate: '2026-12-08',
        },
        {
          id: 'tx-2',
          type: 'income',
          category: 'Produtos',
          description: 'Oleo de cuticula',
          amount: 40,
          transactionDate: '2026-12-09',
        },
      ],
    },
    'monthly',
    anchor,
  );

  assert.equal(report.totalPaymentsRevenue, 360);
  assert.equal(report.totalCashIncome, 40);
  assert.equal(report.totalRevenue, 400);
  assert.equal(report.totalExpense, 85);
  assert.equal(report.netBalance, 315);
  assert.equal(report.totalAppointments, 3);
  assert.equal(report.completedAppointments, 2);
  assert.equal(report.cancelledAppointments, 1);
  assert.equal(report.averageTicket, 180);
  assert.equal(report.topServices[0]?.serviceName, 'Alongamento em Fibra de Vidro');
  assert.equal(report.paymentMethods.find((m) => m.method === 'pix')?.total, 220);
});

test('escapeCsvCell neutralizes spreadsheet formula injection and buildConsolidatedReportCsv includes UTF-8 BOM', () => {
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('+123'), "'+123");
  assert.equal(escapeCsvCell('Texto; com; ponto'), '"Texto; com; ponto"');

  const anchor = new Date(2026, 11, 9);
  const report = aggregateConsolidatedReport(
    {
      appointments: [
        {
          id: 'apt-1',
          scheduledDate: '2026-12-09',
          startTime: '10:00',
          serviceName: 'Manutenção Fibra',
          clientName: '=CMD()',
          status: 'completed',
          price: 165.5,
          bookingCode: 'MQ-201',
        },
      ],
      payments: [],
      cashTransactions: [],
    },
    'monthly',
    anchor,
  );

  const csv = buildConsolidatedReportCsv(report);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes("'=CMD()"));
  assert.ok(csv.includes('165,50'));
  assert.ok(csv.includes('TOTAL'));
});
