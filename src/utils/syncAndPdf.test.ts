import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArchiveItem } from '../services/archivesService.ts';
import type {
  AdminClientDetailPayload,
  AdminDashboardPayload,
} from '../services/financeService.ts';
import type { OwnerBackupPayload } from '../services/loyaltyPrivacyService.ts';
import {
  computeDailyCashSummary,
  filterActiveTodayQueue,
  getCurrentWeekRangeIso,
  type CashTransactionRecord,
  type CrmClientSummary,
  type PaymentRecord,
} from './crmFinance.ts';
import type {
  InventoryItemRecord,
  InventoryMovementRecord,
} from './inventoryLogic.ts';
import type { ClientPrivacyExportPayload } from './loyaltyPrivacy.ts';
import {
  buildAgendaSchedulePdfSpec,
  buildArchiveDossierPdfSpec,
  buildArchivesListPdfSpec,
  buildCashFlowLedgerPdfSpec,
  buildClientLgpdPdfSpec,
  buildConsolidatedReportPdfSpec,
  buildCrmClientDossierPdfSpec,
  buildCrmDirectoryPdfSpec,
  buildDashboardExecutivePdfSpec,
  buildInventoryPdfSpec,
  buildOwnerBackupPdfSpec,
  buildPaymentReceiptPdfSpec,
} from './pdfDocumentSpecs.ts';
import type { PaymentReceiptData } from './receiptFormatting.ts';
import { aggregateConsolidatedReport } from './reportsAnalytics.ts';
import {
  getLocalIsoDate,
  toStudioIsoDate,
  type AppointmentRecord,
} from './scheduling.ts';

describe('Sincronização de Relógio, Calendário (America/Manaus) e Fila de Hoje', () => {
  it('não sofre double-shift em servidores UTC: 2026-12-10 às 06:40 em Manaus é 2026-12-10 (nunca 2026-12-09)', () => {
    const manausMorning = new Date('2026-12-10T10:40:00.000Z');
    assert.equal(getLocalIsoDate(manausMorning), '2026-12-10');
    assert.equal(toStudioIsoDate(manausMorning), '2026-12-10');

    const manausLateNight = new Date('2026-12-11T02:30:00.000Z');
    assert.equal(getLocalIsoDate(manausLateNight), '2026-12-10');
    assert.equal(toStudioIsoDate('2026-12-11T02:30:00.000Z'), '2026-12-10');

    assert.equal(toStudioIsoDate('2026-12-10'), '2026-12-10');
    assert.equal(toStudioIsoDate('2026-12-09'), '2026-12-09');
  });

  it('calcula intervalo semanal correto sem atrasar um dia no início do dia', () => {
    const ref = new Date('2026-12-10T04:15:00.000Z');
    const week = getCurrentWeekRangeIso(ref);
    assert.equal(week.startIso, '2026-12-07');
    assert.equal(week.endIso, '2026-12-10');
  });

  it('filterActiveTodayQueue remove concluídos, cancelados, reagendados, faltas e itens de ontem (dia 09)', () => {
    const base: Omit<
      AppointmentRecord,
      'id' | 'scheduledDate' | 'startTime' | 'endTime' | 'status'
    > = {
      serviceId: 'srv-1',
      serviceName: 'Alongamento em Fibra de Vidro',
      period: 'morning',
      price: 180,
      durationMinutes: 90,
      notes: '',
      cancellationReason: '',
      clientName: 'Cliente Teste',
      clientPhone: '92999990000',
      clientId: 'cli-1',
      preRegisteredClientId: null,
      isPreRegistered: false,
      bookingCode: 'MQ-1001',
    };

    const appointments: AppointmentRecord[] = [
      { ...base, id: 'a1', scheduledDate: '2026-12-09', startTime: '09:00', endTime: '10:30', status: 'completed' },
      { ...base, id: 'a2', scheduledDate: '2026-12-09', startTime: '14:00', endTime: '15:30', status: 'confirmed' },
      { ...base, id: 'a3', scheduledDate: '2026-12-10', startTime: '08:00', endTime: '09:30', status: 'completed' },
      { ...base, id: 'a4', scheduledDate: '2026-12-10', startTime: '10:00', endTime: '11:30', status: 'cancelled' },
      { ...base, id: 'a5', scheduledDate: '2026-12-10', startTime: '11:00', endTime: '12:30', status: 'rescheduled' },
      { ...base, id: 'a6', scheduledDate: '2026-12-10', startTime: '13:00', endTime: '14:30', status: 'no_show' },
      { ...base, id: 'a7', scheduledDate: '2026-12-10', startTime: '15:00', endTime: '16:30', status: 'pending' },
      { ...base, id: 'a8', scheduledDate: '2026-12-10', startTime: '09:30', endTime: '11:00', status: 'confirmed' },
      { ...base, id: 'a9', scheduledDate: '2026-12-10', startTime: '17:00', endTime: '18:30', status: 'suspended' },
    ];

    const queue = filterActiveTodayQueue(appointments, '2026-12-10');
    assert.deepEqual(
      queue.map((item) => item.id),
      ['a8', 'a7', 'a9'],
    );
  });
});

describe('Motor de Especificação PDF Profissional (Todos os Compartimentos)', () => {
  const fixedNow = new Date('2026-12-10T14:30:00.000Z');

  const sampleApt: AppointmentRecord = {
    id: 'apt-1',
    clientId: 'cli-1',
    preRegisteredClientId: null,
    isPreRegistered: false,
    clientName: 'Ana Clara Silva',
    clientPhone: '(92) 99123-4567',
    serviceId: 'srv-1',
    serviceName: 'Alongamento em Fibra de Vidro',
    scheduledDate: '2026-12-10',
    startTime: '10:00',
    endTime: '12:00',
    period: 'morning',
    price: 220,
    durationMinutes: 120,
    status: 'confirmed',
    notes: 'Preferência por formato amendoado',
    cancellationReason: '',
    bookingCode: 'MQ-2026',
  };

  const samplePayment: PaymentRecord = {
    id: 'pay-1',
    appointmentId: 'apt-1',
    clientId: 'cli-1',
    clientName: 'Ana Clara Silva',
    serviceName: 'Alongamento em Fibra de Vidro',
    bookingCode: 'MQ-2026',
    amountPaid: 220,
    amountPending: 0,
    paymentType: 'full',
    method: 'pix',
    status: 'paid',
    notes: 'Quitado via Pix',
    paidAt: '2026-12-10T14:00:00.000Z',
  };

  const sampleTx: CashTransactionRecord = {
    id: 'tx-1',
    type: 'expense',
    category: 'Insumos',
    description: 'Compra de fibras e géis',
    amount: 75,
    transactionDate: '2026-12-10',
    createdBy: 'owner-1',
    createdAt: '2026-12-10T13:00:00.000Z',
  };

  const sampleClient: CrmClientSummary = {
    id: 'cli-1',
    fullName: 'Ana Clara Silva',
    phone: '(92) 99123-4567',
    email: 'ana@example.com',
    cpf: '123.456.789-00',
    isActiveAccount: true,
    createdAt: '2026-01-15T14:00:00.000Z',
    totalAppointments: 6,
    completedAppointments: 5,
    cancelledAppointments: 0,
    totalSpent: 1100,
    totalPending: 0,
    lastVisitDate: '2026-12-10',
    activityStatus: 'active',
    notesCount: 1,
  };

  it('gera especificação PDF para Dashboard, Agenda, CRM, Ficha Individual, Caixa e Relatórios', () => {
    const dashboardPayload: AdminDashboardPayload = {
      todayDate: '2026-12-10',
      weekRange: { startIso: '2026-12-07', endIso: '2026-12-10' },
      metrics: {
        todayAppointmentsCount: 3,
        todayCompletedCount: 1,
        todayRevenue: 220,
        todayPaymentsRevenue: 220,
        todayPaymentsCount: 1,
        todayPending: 0,
        todayCashIncome: 0,
        todayCashExpense: 75,
        todayCashBalance: 145,
        weekEntriesTotal: 840,
        weekPaymentsRevenue: 840,
        weekCashIncome: 0,
        weekCashExpense: 75,
        weekPending: 0,
        pendingAlertsCount: 1,
        unreadNotificationsCount: 1,
        pendingRenewalsCount: 0,
      },
      todayQueue: [{ ...sampleApt, paidTotal: 0, pendingTotal: 220 }],
      recentNotifications: [],
    };

    const dashSpec = buildDashboardExecutivePdfSpec(dashboardPayload, fixedNow);
    assert.equal(dashSpec.filename, 'dashboard-executivo-2026-12-10.pdf');
    assert.ok(dashSpec.protocol.startsWith('MQ-DSH-'));
    assert.ok((dashSpec.kpis?.length ?? 0) >= 4);

    const agendaSpec = buildAgendaSchedulePdfSpec([sampleApt], 'Hoje', fixedNow);
    assert.equal(agendaSpec.filename, 'agenda-atendimentos-2026-12-10.pdf');
    assert.ok(agendaSpec.sections.length >= 1);

    const crmSpec = buildCrmDirectoryPdfSpec([sampleClient], [], 'Todas', fixedNow);
    assert.equal(crmSpec.filename, 'crm-clientes-2026-12-10.pdf');

    const detail: AdminClientDetailPayload = {
      client: sampleClient,
      appointments: [sampleApt],
      payments: [samplePayment],
      notes: [],
    };
    const dossierSpec = buildCrmClientDossierPdfSpec(sampleClient, detail, fixedNow);
    assert.match(dossierSpec.filename, /^ficha-cliente-ana-clara-silva-2026-12-10\.pdf$/);

    const dailySummary = computeDailyCashSummary([sampleTx], [samplePayment], '2026-12-10');
    const cashSpec = buildCashFlowLedgerPdfSpec(
      {
        selectedDate: '2026-12-10',
        dailySummary,
        paymentBreakdown: { pix: 220, cash: 0, card: 0 },
        payments: [samplePayment],
        transactions: [sampleTx],
        scope: 'day',
      },
      fixedNow,
    );
    assert.equal(cashSpec.filename, 'livro-caixa-2026-12-10.pdf');

    const report = aggregateConsolidatedReport(
      {
        appointments: [
          {
            id: sampleApt.id,
            scheduledDate: sampleApt.scheduledDate,
            startTime: sampleApt.startTime,
            serviceName: sampleApt.serviceName,
            clientName: sampleApt.clientName ?? 'Ana Clara Silva',
            status: 'completed',
            price: sampleApt.price,
            bookingCode: sampleApt.bookingCode,
          },
        ],
        payments: [
          {
            id: samplePayment.id,
            appointmentId: samplePayment.appointmentId,
            clientName: samplePayment.clientName ?? 'Ana Clara Silva',
            serviceName: samplePayment.serviceName ?? sampleApt.serviceName,
            method: samplePayment.method,
            paymentType: samplePayment.paymentType,
            status: samplePayment.status,
            amountPaid: samplePayment.amountPaid,
            amountPending: samplePayment.amountPending,
            paidAt: samplePayment.paidAt ?? '',
          },
        ],
        cashTransactions: [
          {
            id: sampleTx.id,
            type: sampleTx.type,
            category: sampleTx.category,
            description: sampleTx.description,
            amount: sampleTx.amount,
            transactionDate: sampleTx.transactionDate,
          },
        ],
      },
      'monthly',
      fixedNow,
    );
    const reportSpec = buildConsolidatedReportPdfSpec(report, fixedNow);
    assert.match(reportSpec.filename, /^relatorio-monthly-\d{4}-\d{2}-\d{2}\.pdf$/);
    assert.ok(reportSpec.sections.some((s) => s.kind === 'insights'));
  });

  it('gera especificação PDF para Estoque, Arquivos, Dossiê de Arquivo, Recibo, LGPD e Salvaguarda', () => {
    const invItem: InventoryItemRecord = {
      id: 'inv-1',
      name: 'Gel Hard Clear',
      category: 'Géis',
      sku: 'GEL-01',
      unit: 'pote',
      quantity: 1,
      minQuantity: 3,
      unitCost: 48,
      supplier: 'Distribuidora Nails',
      updatedAt: fixedNow.toISOString(),
    };
    const invMove: InventoryMovementRecord = {
      id: 'mov-1',
      itemId: 'inv-1',
      itemName: 'Gel Hard Clear',
      type: 'out',
      delta: -1,
      previousQuantity: 2,
      newQuantity: 1,
      reason: 'Uso em mesa',
      actorName: 'Mariane Quintiliano',
      createdAt: fixedNow.toISOString(),
    };
    const invSpec = buildInventoryPdfSpec([invItem], [invMove], fixedNow);
    assert.equal(invSpec.filename, 'estoque-estudio-2026-12-10.pdf');
    assert.ok(
      invSpec.sections.some(
        (s) => s.kind === 'table' && s.title.includes('Prioritária'),
      ),
    );

    const archiveItem: ArchiveItem = {
      id: 'arq-1',
      category: 'completed_appointment',
      sourceTable: 'appointments',
      sourceRecordId: 'apt-1',
      title: 'Alongamento em Fibra de Vidro',
      subtitle: 'Ana Clara Silva · #MQ-2026',
      clientLabel: 'Ana Clara Silva',
      referenceDate: '2026-12-10',
      amount: 220,
      archiveReason: 'Atendimento concluído',
      archivedAt: fixedNow.toISOString(),
      isAnonymized: false,
      originalStatus: 'completed',
      payload: { service_name: 'Alongamento em Fibra de Vidro', price: 220 },
    };
    const arqListSpec = buildArchivesListPdfSpec([archiveItem], 'Todos', fixedNow);
    assert.equal(arqListSpec.filename, 'arquivos-sistema-2026-12-10.pdf');

    const arqDetailSpec = buildArchiveDossierPdfSpec(archiveItem, fixedNow);
    assert.match(arqDetailSpec.filename, /\.pdf$/);

    const receipt: PaymentReceiptData = {
      receiptId: 'rec-1',
      receiptNumber: 1,
      receiptCode: 'MQ-REC-2026-0001',
      paymentId: 'pay-1',
      appointmentId: 'apt-1',
      clientId: 'cli-1',
      preClientId: null,
      issuedAt: fixedNow.toISOString(),
      studioName: 'Mariane Quintiliano',
      studioWhatsapp: '(92) 99999-0000',
      clientName: 'Ana Clara Silva',
      clientCpfMasked: '***.456.789-**',
      clientPhone: '(92) 99123-4567',
      contactChannel: 'whatsapp',
      serviceName: 'Alongamento em Fibra de Vidro',
      appointmentDate: '2026-12-10',
      appointmentTime: '10:00',
      bookingCode: 'MQ-2026',
      amountPaid: 220,
      amountPending: 0,
      totalServiceValue: 220,
      paymentMethod: 'pix',
      paymentType: 'full',
      paymentStatus: 'paid',
      notes: 'Pix confirmado',
      paidAt: fixedNow.toISOString(),
    };
    const receiptSpec = buildPaymentReceiptPdfSpec(receipt, fixedNow);
    assert.equal(receiptSpec.filename, 'recibo-mq-rec-2026-0001.pdf');

    const lgpdPayload: ClientPrivacyExportPayload = {
      exportedAt: fixedNow.toISOString(),
      platform: 'Mariane Quintiliano — Nail Designer',
      profile: {
        id: 'cli-1',
        fullName: 'Ana Clara Silva',
        email: 'ana@example.com',
        phone: '(92) 99123-4567',
        cpf: '123.456.789-00',
        role: 'client',
        createdAt: '2026-01-15T14:00:00.000Z',
      },
      consents: [],
      loyaltySummary: {
        completedAppointments: 5,
        currentStamps: 5,
        stampsRequired: 5,
        rewardsUnlocked: 1,
      },
      appointments: [
        {
          id: sampleApt.id,
          scheduledDate: sampleApt.scheduledDate,
          startTime: sampleApt.startTime,
          serviceName: sampleApt.serviceName,
          status: sampleApt.status,
          price: sampleApt.price,
          bookingCode: sampleApt.bookingCode ?? 'MQ-2026',
        },
      ],
      receipts: [],
      reviews: [],
    };
    const lgpdSpec = buildClientLgpdPdfSpec(lgpdPayload, fixedNow);
    assert.equal(lgpdSpec.filename, 'meus-dados-lgpd-2026-12-10.pdf');

    const backupPayload: OwnerBackupPayload = {
      exportedAt: fixedNow.toISOString(),
      exportedBy: {
        id: 'owner-1',
        fullName: 'Mariane Quintiliano',
        role: 'owner',
      },
      platform: 'Mariane Quintiliano — Nail Designer',
      schemaVersion: '2026.1',
      tableCounts: { profiles: 1, appointments: 1 },
      tables: {
        profiles: [
          {
            full_name: 'Ana Clara Silva',
            role: 'client',
            phone: '(92) 99123-4567',
            email: 'ana@example.com',
          },
        ],
        appointments: [
          {
            scheduled_date: '2026-12-10',
            start_time: '10:00',
            service_name: 'Alongamento',
            status: 'confirmed',
            price: 220,
          },
        ],
      },
    };
    const backupSpec = buildOwnerBackupPdfSpec(backupPayload, fixedNow);
    assert.equal(backupSpec.filename, 'salvaguarda-estudio-mariane-2026-12-10.pdf');
    assert.ok(backupSpec.sections.length >= 3);
  });
});
