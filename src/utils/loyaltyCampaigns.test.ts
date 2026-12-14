import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPublicClientLoyaltyAndPromotions,
  classifyAdminClientTier,
  computeAdminReviewsSummary,
  computeMonthlyGoalProgress,
  DEFAULT_LOYALTY_PROGRAM_CONFIG,
  isClientEligibleForAudience,
  type LoyaltyProgramConfig,
  type PromotionalCampaignRecord,
} from './loyaltyCampaigns.ts';

const SAMPLE_COMPLETED = [
  { id: 'a1', scheduledDate: '2026-10-01', serviceName: 'Fibra de Vidro', status: 'completed' as const },
  { id: 'a2', scheduledDate: '2026-10-15', serviceName: 'Manutenção', status: 'completed' as const },
  { id: 'a3', scheduledDate: '2026-11-01', serviceName: 'Banho de Gel', status: 'completed' as const },
  { id: 'a4', scheduledDate: '2026-11-18', serviceName: 'Blindagem', status: 'completed' as const },
];

test('Cartão Fidelidade nasce desativado e oculto para clientes sem autorização do admin', () => {
  const result = buildPublicClientLoyaltyAndPromotions({
    config: DEFAULT_LOYALTY_PROGRAM_CONFIG,
    campaigns: [],
    clientId: 'client-1',
    completedAppointments: SAMPLE_COMPLETED,
    totalSpent: 750,
    todayIso: '2026-12-12',
  });

  assert.equal(result.loyaltyAuthorized, false);
  assert.equal(result.progress, null);
  assert.equal(result.programTitle, null);
  assert.deepEqual(result.promotions, []);
});

test('Público-alvo VIP/Frequente e Personalizado libera apenas clientes elegíveis sem vazar metadados', () => {
  const vipConfig: LoyaltyProgramConfig = {
    ...DEFAULT_LOYALTY_PROGRAM_CONFIG,
    isEnabled: true,
    title: 'Clube de Benefícios',
    stampsRequired: 5,
    rewardDescription: '15% OFF na próxima manutenção',
    audienceMode: 'vip_frequent',
    vipMinCompletedAppointments: 4,
    vipMinTotalSpent: 600,
    allowedClientIds: ['client-vip'],
  };

  const campaignForCustom: PromotionalCampaignRecord = {
    id: 'camp-1',
    title: 'Semana Especial das Unhas',
    description: 'Aproveite desconto exclusivo em blindagem nesta semana.',
    couponCode: 'SEMANA15',
    discountType: 'percent',
    discountValue: 15,
    benefitLabel: '15% de desconto',
    isActive: true,
    startsAt: '2026-12-01',
    endsAt: '2026-12-31',
    usageLimit: 50,
    usedCount: 3,
    audienceMode: 'custom',
    vipMinCompletedAppointments: 3,
    vipMinTotalSpent: 300,
    allowedClientIds: ['client-vip'],
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
  };

  const expiredCampaign: PromotionalCampaignRecord = {
    ...campaignForCustom,
    id: 'camp-expired',
    endsAt: '2026-11-30',
    audienceMode: 'all',
  };

  const regularClientView = buildPublicClientLoyaltyAndPromotions({
    config: vipConfig,
    campaigns: [campaignForCustom, expiredCampaign],
    clientId: 'client-regular',
    completedAppointments: SAMPLE_COMPLETED.slice(0, 1),
    totalSpent: 120,
    todayIso: '2026-12-12',
  });
  assert.equal(regularClientView.loyaltyAuthorized, false);
  assert.equal(regularClientView.progress, null);
  assert.equal(regularClientView.promotions.length, 0);

  const vipClientView = buildPublicClientLoyaltyAndPromotions({
    config: vipConfig,
    campaigns: [campaignForCustom, expiredCampaign],
    clientId: 'client-vip',
    completedAppointments: SAMPLE_COMPLETED,
    totalSpent: 720,
    todayIso: '2026-12-12',
  });
  assert.equal(vipClientView.loyaltyAuthorized, true);
  assert.equal(vipClientView.progress?.currentStamps, 4);
  assert.equal(vipClientView.promotions.length, 1);
  assert.equal(vipClientView.promotions[0]?.couponCode, 'SEMANA15');

  // Garantia absoluta de privacidade: nenhum termo de VIP/tier/público-alvo vaza no payload do cliente
  const serialized = JSON.stringify(vipClientView).toLowerCase();
  assert.equal(serialized.includes('vip'), false);
  assert.equal(serialized.includes('audiencemode'), false);
  assert.equal(serialized.includes('allowedclientids'), false);
  assert.equal(serialized.includes('vipmin'), false);
  assert.equal(serialized.includes('"tier"'), false);
});

test('Classificação VIP/Frequente funciona apenas para o Admin e respeita critérios', () => {
  assert.equal(classifyAdminClientTier(5, 800, { vipMinCompletedAppointments: 3, vipMinTotalSpent: 400 }), 'vip');
  assert.equal(classifyAdminClientTier(1, 500, { vipMinCompletedAppointments: 5, vipMinTotalSpent: 400 }), 'vip');
  assert.equal(classifyAdminClientTier(2, 180, { vipMinCompletedAppointments: 4, vipMinTotalSpent: 500 }), 'frequent');
  assert.equal(classifyAdminClientTier(1, 90, { vipMinCompletedAppointments: 4, vipMinTotalSpent: 500 }), 'regular');

  assert.equal(
    isClientEligibleForAudience(
      {
        isActive: true,
        audienceMode: 'all',
        vipMinCompletedAppointments: 5,
        vipMinTotalSpent: 1000,
        allowedClientIds: [],
      },
      { clientId: 'any', completedAppointments: 0, totalSpent: 0 },
    ),
    true,
  );
});

test('Resumo de avaliações calcula média, distribuição e serviços mais bem avaliados', () => {
  const summary = computeAdminReviewsSummary([
    {
      id: 'r1',
      appointmentId: 'a1',
      clientId: 'c1',
      clientName: 'Ana',
      serviceName: 'Fibra de Vidro',
      scheduledDate: '2026-12-10',
      rating: 5,
      testimonial: 'Perfeito!',
      isPublished: true,
      createdAt: '2026-12-10T15:00:00Z',
    },
    {
      id: 'r2',
      appointmentId: 'a2',
      clientId: 'c2',
      clientName: 'Carla',
      serviceName: 'Fibra de Vidro',
      scheduledDate: '2026-12-11',
      rating: 4,
      testimonial: 'Muito bom',
      isPublished: false,
      createdAt: '2026-12-11T15:00:00Z',
    },
  ]);

  assert.equal(summary.totalReviews, 2);
  assert.equal(summary.publishedCount, 1);
  assert.equal(summary.hiddenCount, 1);
  assert.equal(summary.averageRating, 4.5);
  assert.equal(summary.distribution[0]?.stars, 5);
  assert.equal(summary.distribution[0]?.count, 1);
  assert.equal(summary.topRatedServices[0]?.serviceName, 'Fibra de Vidro');
});

test('Metas mensais calculam progresso realizado, previsão com agendamentos confirmados e comparativo mensal', () => {
  const progress = computeMonthlyGoalProgress({
    monthKey: '2026-12',
    goal: {
      monthKey: '2026-12',
      revenueGoal: 5000,
      appointmentsGoal: 40,
      notes: 'Meta de dezembro',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    appointments: [
      { scheduledDate: '2026-12-02', status: 'completed', price: 200 },
      { scheduledDate: '2026-12-05', status: 'completed', price: 150 },
      { scheduledDate: '2026-12-20', status: 'confirmed', price: 300 },
      { scheduledDate: '2026-11-10', status: 'completed', price: 200 },
    ],
    payments: [
      { paidAt: '2026-12-02T14:00:00Z', status: 'paid', amountPaid: 200 },
      { paidAt: '2026-12-05T14:00:00Z', status: 'paid', amountPaid: 150 },
      { paidAt: '2026-11-10T14:00:00Z', status: 'paid', amountPaid: 200 },
    ],
    cashTransactions: [
      { transactionDate: '2026-12-06', type: 'income', amount: 150 },
    ],
  });

  assert.equal(progress.realizedRevenue, 500);
  assert.equal(progress.forecastedUpcomingRevenue, 300);
  assert.equal(progress.projectedTotalRevenue, 800);
  assert.equal(progress.revenueProgressPct, 10);
  assert.equal(progress.projectedRevenuePct, 16);
  assert.equal(progress.completedAppointments, 2);
  assert.equal(progress.upcomingConfirmedAppointments, 1);
  assert.equal(progress.previousMonthRevenue, 200);
  assert.equal(progress.revenueDeltaVsPreviousPct, 150);
});
