import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArchiveItem } from '../services/archivesService.ts';
import type { CatalogServiceItem } from './catalog.ts';
import {
  computeDailyCashSummary,
  type CashTransactionRecord,
  type ConsolidatedCashSummary,
  type CrmClientSummary,
  type PaymentRecord,
} from './crmFinance.ts';
import type {
  InventoryItemRecord,
  InventoryMovementRecord,
} from './inventoryLogic.ts';
import {
  computeAdminReviewsSummary,
  computeMonthlyGoalProgress,
  type AdminClientLoyaltyMetrics,
  type AdminReviewItem,
  type BusinessGoalRecord,
  type LoyaltyProgramConfig,
  type LoyaltyRedemptionRecord,
  type PromotionalCampaignRecord,
} from './loyaltyCampaigns.ts';
import {
  buildAgendaModuleCsv,
  buildArchivesModuleCsv,
  buildCashFlowModuleCsv,
  buildClientsModuleCsv,
  buildFullSystemExecutivePdfSpec,
  buildGoalsModuleCsv,
  buildGoalsPdfSpec,
  buildInventoryModuleCsv,
  buildLoyaltyModuleCsv,
  buildLoyaltyPromotionsPdfSpec,
  buildReviewsModuleCsv,
  buildReviewsPdfSpec,
  buildServicesCatalogPdfSpec,
  buildServicesModuleCsv,
  REPORT_MODULES,
} from './moduleReportsEngine.ts';
import {
  buildAgendaSchedulePdfSpec,
  buildArchivesListPdfSpec,
  buildCashFlowLedgerPdfSpec,
  buildConsolidatedReportPdfSpec,
  buildCrmDirectoryPdfSpec,
  buildInventoryPdfSpec,
  type StudioPdfDocumentSpec,
} from './pdfDocumentSpecs.ts';
import { renderStudioPdfBlob } from './pdfStudioEngine.ts';
import { aggregateConsolidatedReport } from './reportsAnalytics.ts';
import type {
  AppointmentRecord,
  PreRegisteredClientRecord,
} from './scheduling.ts';

async function assertValidVectorChartPdf(
  spec: StudioPdfDocumentSpec,
  label: string,
): Promise<void> {
  const hasChart = spec.sections.some(
    (section) => section.kind === 'chart' || section.kind === 'chartRow',
  );
  assert.equal(
    hasChart,
    true,
    `${label}: deve incluir seção de gráfico vetorial nativo (chart ou chartRow)`,
  );

  const blob = renderStudioPdfBlob(spec);
  assert.ok(
    blob.size > 2000,
    `${label}: PDF gerado muito pequeno (${blob.size} bytes)`,
  );
  const head = await blob.slice(0, 5).text();
  assert.equal(head, '%PDF-', `${label}: cabeçalho PDF inválido (${head})`);
}

describe('Motor de Relatórios Multi-Módulo e Gráficos Vetoriais em PDF', () => {
  const fixedNow = new Date('2026-12-12T15:00:00.000Z');

  const sampleApt: AppointmentRecord = {
    id: 'apt-101',
    clientId: 'cli-1',
    preRegisteredClientId: null,
    isPreRegistered: false,
    clientName: 'Camila Ferreira',
    clientPhone: '(69) 99362-6777',
    serviceId: 'srv-1',
    serviceName: 'Alongamento em Fibra de Vidro',
    scheduledDate: '2026-12-12',
    startTime: '10:00',
    endTime: '12:00',
    period: 'morning',
    price: 220,
    durationMinutes: 120,
    status: 'completed',
    notes: 'Formato bailarina',
    cancellationReason: '',
    bookingCode: 'MQ-3021',
  };

  const samplePayment: PaymentRecord = {
    id: 'pay-101',
    appointmentId: 'apt-101',
    clientId: 'cli-1',
    clientName: 'Camila Ferreira',
    serviceName: 'Alongamento em Fibra de Vidro',
    bookingCode: 'MQ-3021',
    amountPaid: 220,
    amountPending: 0,
    paymentType: 'full',
    method: 'pix',
    status: 'paid',
    notes: 'Quitado',
    paidAt: '2026-12-12T14:15:00.000Z',
  };

  const sampleTx: CashTransactionRecord = {
    id: 'tx-101',
    type: 'expense',
    category: 'Insumos',
    description: 'Gel construtor e primer',
    amount: 85,
    transactionDate: '2026-12-12',
    createdBy: 'owner-1',
    createdAt: '2026-12-12T12:00:00.000Z',
  };

  const sampleClient: CrmClientSummary = {
    id: 'cli-1',
    fullName: 'Camila Ferreira',
    phone: '(69) 99362-6777',
    email: 'camila@example.com',
    cpf: '123.456.789-00',
    isActiveAccount: true,
    createdAt: '2026-01-10T12:00:00.000Z',
    totalAppointments: 8,
    completedAppointments: 7,
    cancelledAppointments: 0,
    totalSpent: 1540,
    totalPending: 0,
    lastVisitDate: '2026-12-12',
    activityStatus: 'active',
    notesCount: 1,
  };

  const samplePre: PreRegisteredClientRecord = {
    id: 'pre-1',
    firstName: 'Juliana',
    phone: '(69) 99200-1111',
    contactChannel: 'whatsapp',
    claimedUserId: null,
    claimedAt: null,
    createdAt: '2026-12-11T14:00:00.000Z',
  };

  const sampleService: CatalogServiceItem = {
    id: 'srv-1',
    categoryId: 'cat-1',
    categorySlug: 'alongamentos',
    categoryName: 'Alongamentos',
    name: 'Alongamento em Fibra de Vidro',
    description: 'Aplicação premium com acabamento natural',
    price: 220,
    durationMinutes: 120,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon'],
    isPublished: true,
    isFeatured: true,
    media: [],
  };

  const sampleInvItem: InventoryItemRecord = {
    id: 'inv-1',
    name: 'Gel Hard Nude 25g',
    category: 'Géis',
    sku: 'GEL-001',
    supplier: 'Vòlia',
    quantity: 2,
    minQuantity: 4,
    unit: 'un',
    unitCost: 48.5,
    updatedAt: '2026-12-12T10:00:00.000Z',
  };

  const sampleInvMovement: InventoryMovementRecord = {
    id: 'mov-1',
    itemId: 'inv-1',
    itemName: 'Gel Hard Nude 25g',
    type: 'out',
    delta: -1,
    previousQuantity: 3,
    newQuantity: 2,
    reason: 'Uso em atendimento',
    actorName: 'Mariane Quintiliano',
    createdAt: '2026-12-12T11:00:00.000Z',
  };

  const sampleLoyaltyConfig: LoyaltyProgramConfig = {
    isEnabled: true,
    title: 'Cartão Fidelidade Digital',
    stampsRequired: 5,
    rewardDescription: 'Ganhe 1 manutenção gratuita ao completar 5 selos.',
    audienceMode: 'all',
    vipMinCompletedAppointments: 6,
    vipMinTotalSpent: 900,
    allowedClientIds: [],
    updatedAt: '2026-12-12T10:00:00.000Z',
  };

  const sampleCampaign: PromotionalCampaignRecord = {
    id: 'camp-1',
    title: 'Semana VIP Blindagem',
    description: '15% de desconto em blindagem',
    couponCode: 'VIP15',
    discountType: 'percent',
    discountValue: 15,
    benefitLabel: '15% OFF',
    isActive: true,
    startsAt: '2026-12-01',
    endsAt: '2026-12-31',
    usageLimit: 50,
    usedCount: 4,
    audienceMode: 'vip_frequent',
    vipMinCompletedAppointments: 3,
    vipMinTotalSpent: 300,
    allowedClientIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };

  const sampleRedemption: LoyaltyRedemptionRecord = {
    id: 'red-1',
    clientId: 'cli-1',
    clientName: 'Camila Ferreira',
    voucherCode: 'MQ-FID-001',
    rewardDescription: 'Manutenção Gratuita',
    stampsConsumed: 5,
    notes: 'Resgate no estúdio',
    redeemedAt: '2026-12-10T15:00:00.000Z',
  };

  const sampleLoyaltyClient: AdminClientLoyaltyMetrics = {
    clientId: 'cli-1',
    fullName: 'Camila Ferreira',
    phone: '(69) 99362-6777',
    completedAppointments: 7,
    totalSpent: 1540,
    lastVisitDate: '2026-12-12',
    redeemedCount: 1,
    tier: 'vip',
  };

  const sampleReviews: readonly AdminReviewItem[] = [
    {
      id: 'rev-1',
      appointmentId: 'apt-101',
      clientId: 'cli-1',
      clientName: 'Camila Ferreira',
      serviceName: 'Alongamento em Fibra de Vidro',
      scheduledDate: '2026-12-12',
      rating: 5,
      testimonial: 'Acabamento impecável e durabilidade incrível!',
      isPublished: true,
      createdAt: '2026-12-12T16:00:00.000Z',
    },
    {
      id: 'rev-2',
      appointmentId: 'apt-102',
      clientId: 'cli-2',
      clientName: 'Beatriz Lima',
      serviceName: 'Banho de Gel',
      scheduledDate: '2026-12-11',
      rating: 4,
      testimonial: 'Muito bom atendimento.',
      isPublished: true,
      createdAt: '2026-12-11T16:00:00.000Z',
    },
  ];

  const sampleGoals: readonly BusinessGoalRecord[] = [
    {
      monthKey: '2026-12',
      revenueGoal: 8000,
      appointmentsGoal: 40,
      notes: 'Meta de fim de ano',
      updatedAt: '2026-12-01T10:00:00.000Z',
    },
  ];

  const sampleArchive: ArchiveItem = {
    id: 'arc-1',
    category: 'completed_appointment',
    sourceTable: 'appointments',
    sourceRecordId: 'apt-101',
    clientLabel: 'Camila Ferreira',
    title: 'Alongamento em Fibra de Vidro',
    subtitle: 'Atendimento concluído',
    archiveReason: 'Finalizado',
    referenceDate: '2026-12-12',
    amount: 220,
    archivedAt: '2026-12-12T15:00:00.000Z',
    isAnonymized: false,
    originalStatus: 'completed',
    payload: {},
  };

  it('cobre todos os 10 módulos oficiais no registro REPORT_MODULES', () => {
    assert.equal(REPORT_MODULES.length, 10);
    const ids = REPORT_MODULES.map((m) => m.id);
    assert.deepEqual(ids, [
      'consolidated',
      'cash',
      'clients',
      'agenda',
      'services',
      'inventory',
      'loyalty',
      'reviews',
      'goals',
      'archives',
    ]);
  });

  it('renderiza PDF vetorial real (%PDF-) com gráficos em TODOS os 10 módulos + Executivo Completo', async () => {
    const consolidated = aggregateConsolidatedReport(
      {
        appointments: [
          {
            id: sampleApt.id,
            scheduledDate: sampleApt.scheduledDate,
            startTime: sampleApt.startTime,
            serviceName: sampleApt.serviceName,
            clientName: sampleApt.clientName ?? 'Camila',
            status: 'completed',
            price: sampleApt.price,
            bookingCode: sampleApt.bookingCode,
          },
        ],
        payments: [
          {
            id: samplePayment.id,
            appointmentId: samplePayment.appointmentId,
            clientName: samplePayment.clientName ?? 'Camila Ferreira',
            serviceName: samplePayment.serviceName ?? 'Alongamento',
            paymentType: samplePayment.paymentType,
            amountPaid: samplePayment.amountPaid,
            amountPending: 0,
            method: 'pix',
            status: 'paid',
            paidAt: samplePayment.paidAt,
          },
        ],
        cashTransactions: [
          {
            id: sampleTx.id,
            type: 'expense',
            amount: sampleTx.amount,
            transactionDate: sampleTx.transactionDate,
            category: sampleTx.category,
            description: sampleTx.description,
          },
        ],
      },
      'monthly',
      fixedNow,
    );

    const dailySummary = computeDailyCashSummary([sampleTx], [samplePayment], '2026-12-12');
    const overallSummary: ConsolidatedCashSummary = {
      paymentsIncome: 220,
      manualIncome: 0,
      totalIncome: 220,
      totalExpense: 85,
      balance: 135,
      pendingTotal: 0,
      receivedPaymentsCount: 1,
    };
    const reviewsSummary = computeAdminReviewsSummary(sampleReviews);
    const goalsProgress = computeMonthlyGoalProgress({
      monthKey: '2026-12',
      goal: sampleGoals[0] ?? null,
      appointments: [
        { scheduledDate: '2026-12-12', status: 'completed', price: 220 },
        { scheduledDate: '2026-12-18', status: 'confirmed', price: 180 },
      ],
      payments: [{ paidAt: '2026-12-12T14:15:00.000Z', status: 'paid', amountPaid: 220 }],
      cashTransactions: [],
    });

    await assertValidVectorChartPdf(
      buildConsolidatedReportPdfSpec(consolidated, fixedNow),
      'Consolidado',
    );
    await assertValidVectorChartPdf(
      buildCashFlowLedgerPdfSpec(
        {
          selectedDate: '2026-12-12',
          dailySummary,
          overallSummary,
          forecastSummary: {
            forecastRevenue: 180,
            lastAppointmentDate: '2026-12-18',
            appointmentsCount: 1,
          },
          paymentBreakdown: { pix: 220, cash: 0, card: 0 },
          payments: [samplePayment],
          transactions: [sampleTx],
          scope: 'all',
        },
        fixedNow,
      ),
      'Caixa',
    );
    await assertValidVectorChartPdf(
      buildCrmDirectoryPdfSpec([sampleClient], [samplePre], 'Base completa', fixedNow),
      'Clientes CRM',
    );
    await assertValidVectorChartPdf(
      buildAgendaSchedulePdfSpec([sampleApt], 'Agenda completa', fixedNow),
      'Agenda',
    );
    await assertValidVectorChartPdf(
      buildServicesCatalogPdfSpec([sampleService], fixedNow),
      'Serviços',
    );
    await assertValidVectorChartPdf(
      buildInventoryPdfSpec([sampleInvItem], [sampleInvMovement], fixedNow),
      'Estoque',
    );
    await assertValidVectorChartPdf(
      buildLoyaltyPromotionsPdfSpec(
        {
          config: sampleLoyaltyConfig,
          campaigns: [sampleCampaign],
          redemptions: [sampleRedemption],
          clients: [sampleLoyaltyClient],
        },
        fixedNow,
      ),
      'Fidelização',
    );
    await assertValidVectorChartPdf(
      buildReviewsPdfSpec(sampleReviews, reviewsSummary, fixedNow),
      'Avaliações',
    );
    await assertValidVectorChartPdf(
      buildGoalsPdfSpec(
        { monthKey: '2026-12', progress: goalsProgress, goals: sampleGoals },
        fixedNow,
      ),
      'Metas',
    );
    await assertValidVectorChartPdf(
      buildArchivesListPdfSpec([sampleArchive], 'Todos os arquivos', fixedNow),
      'Arquivos',
    );
    await assertValidVectorChartPdf(
      buildFullSystemExecutivePdfSpec(
        {
          consolidated,
          cash: {
            overallSummary,
            paymentBreakdown: { pix: 220, cash: 0, card: 0 },
          },
          clients: { clients: [sampleClient], preRegistered: [samplePre] },
          services: [sampleService],
          inventory: [sampleInvItem],
          loyalty: {
            config: sampleLoyaltyConfig,
            campaigns: [sampleCampaign],
            redemptions: [sampleRedemption],
            clients: [sampleLoyaltyClient],
          },
          reviews: reviewsSummary,
          goals: goalsProgress,
          archivesCount: 1,
        },
        fixedNow,
      ),
      'Relatório Executivo Completo',
    );
  });

  it('exporta CSV UTF-8 BOM válido e seguro contra formula injection para todos os módulos', () => {
    const goalsProgress = computeMonthlyGoalProgress({
      monthKey: '2026-12',
      goal: sampleGoals[0] ?? null,
      appointments: [{ scheduledDate: '2026-12-12', status: 'completed', price: 220 }],
      payments: [{ paidAt: '2026-12-12T14:15:00.000Z', status: 'paid', amountPaid: 220 }],
      cashTransactions: [],
    });

    const csvs = [
      buildCashFlowModuleCsv({ payments: [samplePayment], transactions: [sampleTx] }),
      buildClientsModuleCsv([sampleClient], [samplePre]),
      buildAgendaModuleCsv([sampleApt]),
      buildServicesModuleCsv([sampleService]),
      buildInventoryModuleCsv([sampleInvItem]),
      buildLoyaltyModuleCsv({
        clients: [sampleLoyaltyClient],
        campaigns: [sampleCampaign],
        redemptions: [sampleRedemption],
      }),
      buildReviewsModuleCsv(sampleReviews),
      buildGoalsModuleCsv({ progress: goalsProgress, goals: sampleGoals }),
      buildArchivesModuleCsv([sampleArchive]),
    ];

    for (const csv of csvs) {
      assert.ok(csv.startsWith('\uFEFF'), 'CSV deve iniciar com BOM UTF-8');
      assert.ok(csv.includes(';'), 'CSV deve usar separador ponto-e-vírgula pt-BR');
      assert.ok(csv.split('\r\n').length >= 2, 'CSV deve conter cabeçalho e linhas');
    }

    // Testa proteção contra CSV formula injection (=, +, -, @)
    const maliciousReview: AdminReviewItem = {
      ...sampleReviews[0]!,
      testimonial: '=CMD("calc")',
    };
    const safeCsv = buildReviewsModuleCsv([maliciousReview]);
    assert.ok(safeCsv.includes("'=CMD"), 'Fórmula perigosa deve ser neutralizada');
  });
});
