import type { ArchiveItem } from '../services/archivesService.ts';
import {
  formatManausDateTimeBR,
  getArchiveCategoryMeta,
} from './archivesNotifications.ts';
import {
  formatPriceBRL,
  type CatalogServiceItem,
} from './catalog.ts';
import {
  CASH_TYPE_LABELS,
  formatPaymentMethodLabel,
  PAYMENT_STATUS_LABELS,
  PAYMENT_TYPE_LABELS,
  roundMoney,
  type CashTransactionRecord,
  type ConsolidatedCashSummary,
  type CrmClientSummary,
  type DailyCashSummary,
  type ForecastRevenueSummary,
  type PaymentRecord,
} from './crmFinance.ts';
import {
  computeInventorySummary,
  getStockStatus,
  STOCK_STATUS_LABELS,
  type InventoryItemRecord,
} from './inventoryLogic.ts';
import {
  AUDIENCE_MODE_LABELS,
  formatMonthKeyLabelPT,
  type AdminClientLoyaltyMetrics,
  type AdminReviewItem,
  type AdminReviewsSummary,
  type BusinessGoalRecord,
  type LoyaltyProgramConfig,
  type LoyaltyRedemptionRecord,
  type MonthlyGoalProgressSummary,
  type PromotionalCampaignRecord,
} from './loyaltyCampaigns.ts';
import type {
  PdfDonutSlice,
  PdfHorizontalBarItem,
} from './pdfChartTypes.ts';
import type {
  PdfSectionSpec,
  StudioPdfDocumentSpec,
} from './pdfDocumentSpecs.ts';
import {
  escapeCsvCell,
  type ConsolidatedReportSummary,
} from './reportsAnalytics.ts';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatStudioTimestampBR,
  formatTimeShort,
  getLocalIsoDate,
  toStudioIsoDate,
  type AppointmentRecord,
  type PreRegisteredClientRecord,
} from './scheduling.ts';

export type ReportModuleId =
  | 'consolidated'
  | 'cash'
  | 'clients'
  | 'agenda'
  | 'services'
  | 'inventory'
  | 'loyalty'
  | 'reviews'
  | 'goals'
  | 'archives';

export interface ReportModuleMeta {
  readonly id: ReportModuleId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const REPORT_MODULES: readonly ReportModuleMeta[] = [
  {
    id: 'consolidated',
    label: 'Visão Geral',
    shortLabel: 'Geral',
    description: 'Consolidado financeiro, faturamento, despesas e serviços líderes',
  },
  {
    id: 'cash',
    label: 'Caixa e Pagamentos',
    shortLabel: 'Caixa',
    description: 'Fluxo de caixa, recebimentos, meios de pagamento, pendências e previsão',
  },
  {
    id: 'clients',
    label: 'Clientes (CRM)',
    shortLabel: 'Clientes',
    description: 'Carteira de clientes ativas, inativas, pré-cadastros e LTV acumulado',
  },
  {
    id: 'agenda',
    label: 'Agendamentos',
    shortLabel: 'Agenda',
    description: 'Volume de agendamentos por status, conclusão e demanda por serviço',
  },
  {
    id: 'services',
    label: 'Serviços (Catálogo)',
    shortLabel: 'Serviços',
    description: 'Catálogo de serviços, preços, duração e participação por categoria',
  },
  {
    id: 'inventory',
    label: 'Estoque',
    shortLabel: 'Estoque',
    description: 'Saúde do estoque, itens críticos, valor imobilizado e movimentações',
  },
  {
    id: 'loyalty',
    label: 'Fidelização e Promoções',
    shortLabel: 'Fidelização',
    description: 'Programa de fidelidade, faixas internas, campanhas e resgates',
  },
  {
    id: 'reviews',
    label: 'Avaliações',
    shortLabel: 'Avaliações',
    description: 'Nota média, distribuição de estrelas, moderação e ranking por serviço',
  },
  {
    id: 'goals',
    label: 'Metas Mensais',
    shortLabel: 'Metas',
    description: 'Progresso de faturamento e atendimentos frente às metas do mês',
  },
  {
    id: 'archives',
    label: 'Arquivos do Sistema',
    shortLabel: 'Arquivos',
    description: 'Histórico auditável de registros arquivados por categoria',
  },
];

function buildModuleProtocol(prefix: string, now: Date): string {
  const iso = getLocalIsoDate(now).replace(/-/g, '');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const sec = String(now.getSeconds()).padStart(2, '0');
  return `MQ-${prefix.toUpperCase()}-${iso}-${hh}${mm}${sec}`;
}

function safeStr(value: unknown, fallback = '—'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function buildCsvDocument(
  headers: readonly string[],
  rows: readonly (readonly (string | number | null | undefined)[])[],
): string {
  const lines = [
    headers.map((h) => escapeCsvCell(h)).join(';'),
    ...rows.map((r) => r.map((cell) => escapeCsvCell(cell)).join(';')),
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}

// ============================================================================
// 1. SERVIÇOS (CATÁLOGO) — PDF COM GRÁFICOS + CSV
// ============================================================================

export function buildServicesCatalogPdfSpec(
  services: readonly CatalogServiceItem[],
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const published = services.filter((s) => s.isPublished);
  const hidden = services.length - published.length;
  const featured = services.filter((s) => s.isFeatured).length;
  const avgPrice =
    services.length > 0
      ? roundMoney(
          services.reduce((acc, s) => acc + (Number(s.price) || 0), 0) /
            services.length,
        )
      : 0;
  const avgDuration =
    services.length > 0
      ? Math.round(
          services.reduce((acc, s) => acc + (Number(s.durationMinutes) || 0), 0) /
            services.length,
        )
      : 0;

  const catMap = new Map<string, { count: number; totalPrice: number }>();
  for (const s of services) {
    const cat = safeStr(s.categoryName, 'Geral');
    const prev = catMap.get(cat) ?? { count: 0, totalPrice: 0 };
    prev.count += 1;
    prev.totalPrice = roundMoney(prev.totalPrice + (Number(s.price) || 0));
    catMap.set(cat, prev);
  }
  const totalBase = Math.max(1, services.length);
  const catSlices: PdfDonutSlice[] = Array.from(catMap.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 6)
    .map(([label, info], idx) => ({
      label,
      value: info.count,
      formattedValue: `${info.count} serv.`,
      sharePct: Math.round((info.count / totalBase) * 100),
      tone:
        idx === 0
          ? 'gold'
          : idx === 1
            ? 'charcoal'
            : idx === 2
              ? 'emerald'
              : 'amber',
    }));

  const priceBars: PdfHorizontalBarItem[] = [...services]
    .sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0))
    .slice(0, 6)
    .map((s) => ({
      label: s.name,
      value: Number(s.price) || 0,
      formattedValue: formatPriceBRL(s.price),
      helper: `${s.durationMinutes} min`,
      tone: s.isPublished ? 'gold' : 'slate',
    }));

  return {
    filename: `catalogo-servicos-${todayIso}.pdf`,
    categoryBadge: 'CATÁLOGO DE SERVIÇOS',
    title: 'Relatório do Catálogo de Serviços e Tabela de Preços',
    subtitle: `Posição consolidada em ${formatDateBR(todayIso)} · ${services.length} procedimentos cadastrados`,
    protocol: buildModuleProtocol('SRV', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Serviços Totais',
        value: String(services.length),
        helper: `${published.length} publicados · ${hidden} ocultos`,
        tone: 'dark',
      },
      {
        label: 'Em Destaque',
        value: String(featured),
        helper: 'Vitrine principal',
        tone: 'gold',
      },
      {
        label: 'Preço Médio',
        value: formatPriceBRL(avgPrice),
        helper: 'Média do catálogo',
        tone: 'emerald',
      },
      {
        label: 'Duração Média',
        value: `${avgDuration} min`,
        helper: 'Tempo médio de execução',
        tone: 'dark',
      },
    ],
    sections: [
      {
        kind: 'chartRow',
        heightMm: 56,
        charts: [
          {
            chartType: 'donut',
            title: 'Serviços por Categoria',
            subtitle: 'Distribuição do catálogo ativo por especialidade',
            centerLabel: 'Catálogo',
            centerValue: `${services.length} itens`,
            slices: catSlices,
          },
          {
            chartType: 'horizontalBar',
            title: 'Serviços de Maior Valor Unitário',
            subtitle: 'Comparativo de precificação e tempo de atendimento',
            items: priceBars,
          },
        ],
      },
      {
        kind: 'table',
        title: 'Relação Completa de Serviços',
        columns: [
          'Serviço',
          'Categoria',
          'Preço',
          'Duração',
          'Intervalo',
          'Status',
          'Destaque',
        ],
        rightAlignedColumns: [2, 3, 4],
        emptyMessage: 'Nenhum serviço cadastrado no catálogo.',
        rows: services.map((s) => [
          s.name,
          safeStr(s.categoryName, 'Geral'),
          formatPriceBRL(s.price),
          `${s.durationMinutes} min`,
          `${s.bufferMinutes} min`,
          s.isPublished ? 'Publicado' : 'Oculto',
          s.isFeatured ? 'Sim' : 'Não',
        ]),
      },
    ],
  };
}

// ============================================================================
// 2. FIDELIZAÇÃO E PROMOÇÕES — PDF COM GRÁFICOS + CSV
// ============================================================================

export function buildLoyaltyPromotionsPdfSpec(
  params: {
    readonly config: LoyaltyProgramConfig;
    readonly campaigns: readonly PromotionalCampaignRecord[];
    readonly redemptions: readonly LoyaltyRedemptionRecord[];
    readonly clients: readonly AdminClientLoyaltyMetrics[];
  },
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const vipCount = params.clients.filter((c) => c.tier === 'vip').length;
  const freqCount = params.clients.filter((c) => c.tier === 'frequent').length;
  const regCount = params.clients.filter((c) => c.tier === 'regular').length;
  const activeCampaigns = params.campaigns.filter((c) => c.isActive).length;
  const stampsRequired = Math.max(1, params.config.stampsRequired || 5);
  const readyForReward = params.clients.filter(
    (c) =>
      Math.max(0, c.completedAppointments - c.redeemedCount * stampsRequired) >=
      stampsRequired,
  ).length;
  const totalClients = Math.max(1, params.clients.length);

  const tierSlices: PdfDonutSlice[] = [
    {
      label: 'Clientes VIP',
      value: vipCount,
      formattedValue: String(vipCount),
      sharePct: Math.round((vipCount / totalClients) * 100),
      tone: 'gold',
    },
    {
      label: 'Frequentes',
      value: freqCount,
      formattedValue: String(freqCount),
      sharePct: Math.round((freqCount / totalClients) * 100),
      tone: 'emerald',
    },
    {
      label: 'Regulares',
      value: regCount,
      formattedValue: String(regCount),
      sharePct: Math.round((regCount / totalClients) * 100),
      tone: 'charcoal',
    },
  ];

  const topLoyaltyBars: PdfHorizontalBarItem[] = [...params.clients]
    .sort(
      (a, b) =>
        b.completedAppointments - a.completedAppointments ||
        b.totalSpent - a.totalSpent,
    )
    .slice(0, 6)
    .map((c) => {
      const availableStamps = Math.max(
        0,
        c.completedAppointments - c.redeemedCount * stampsRequired,
      );
      return {
        label: c.fullName,
        value: c.completedAppointments,
        formattedValue: `${c.completedAppointments} visitas`,
        helper: `${Math.min(availableStamps, stampsRequired)}/${stampsRequired} selos`,
        tone:
          c.tier === 'vip'
            ? 'gold'
            : c.tier === 'frequent'
              ? 'emerald'
              : 'slate',
      };
    });

  return {
    filename: `fidelizacao-promocoes-${todayIso}.pdf`,
    categoryBadge: 'FIDELIZAÇÃO & PROMOÇÕES · USO INTERNO ADMIN',
    title: 'Relatório de Fidelização, Faixas e Campanhas Promocionais',
    subtitle: `Programa ${params.config.isEnabled ? 'Ativo' : 'Desativado'} · ${stampsRequired} selos por prêmio · Emitido em ${formatDateBR(todayIso)}`,
    protocol: buildModuleProtocol('FID', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Status do Cartão',
        value: params.config.isEnabled ? 'Ativo' : 'Pausado',
        helper:
          AUDIENCE_MODE_LABELS[params.config.audienceMode] ??
          params.config.audienceMode,
        tone: params.config.isEnabled ? 'emerald' : 'amber',
      },
      {
        label: 'Clientes VIP',
        value: String(vipCount),
        helper: `${freqCount} frequentes · ${regCount} regulares`,
        tone: 'gold',
      },
      {
        label: 'Campanhas Ativas',
        value: String(activeCampaigns),
        helper: `${params.campaigns.length} cadastradas`,
        tone: 'dark',
      },
      {
        label: 'Resgates & Prêmios',
        value: String(params.redemptions.length),
        helper: `${readyForReward} apta(s) para resgate`,
        tone: 'gold',
      },
    ],
    sections: [
      {
        kind: 'chartRow',
        heightMm: 56,
        charts: [
          {
            chartType: 'donut',
            title: 'Classificação Interna das Clientes',
            subtitle: 'Distribuição administrativa (VIP, Frequentes e Regulares)',
            centerLabel: 'Carteira',
            centerValue: `${params.clients.length} perfis`,
            slices: tierSlices,
          },
          {
            chartType: 'horizontalBar',
            title: 'Clientes Mais Frequentes no Programa',
            subtitle: 'Ranking por visitas concluídas e progresso do cartão',
            items: topLoyaltyBars,
          },
        ],
      },
      {
        kind: 'table',
        title: 'Campanhas Promocionais Cadastradas',
        columns: [
          'Campanha',
          'Benefício',
          'Público-Alvo',
          'Status',
          'Validade',
          'Cupom',
        ],
        emptyMessage: 'Nenhuma campanha promocional cadastrada.',
        rows: params.campaigns.map((c) => [
          c.title,
          c.benefitLabel,
          AUDIENCE_MODE_LABELS[c.audienceMode] ?? c.audienceMode,
          c.isActive ? 'Ativa' : 'Pausada',
          c.endsAt ? `Até ${formatDateBR(c.endsAt)}` : 'Contínua',
          safeStr(c.couponCode),
        ]),
      },
      {
        kind: 'table',
        title: `Histórico de Resgates de Fidelidade (${params.redemptions.length})`,
        columns: ['Data', 'Cliente', 'Recompensa', 'Selos', 'Observação'],
        rightAlignedColumns: [3],
        emptyMessage: 'Nenhum resgate de fidelidade registrado até o momento.',
        rows: params.redemptions.slice(0, 50).map((r) => [
          formatDateBR(toStudioIsoDate(r.redeemedAt)),
          r.clientName,
          r.rewardDescription,
          String(r.stampsConsumed),
          safeStr(r.notes),
        ]),
      },
    ],
    footerNote:
      'Documento interno administrativo — classificação VIP é restrita à gestão do estúdio Mariane Quintiliano.',
  };
}

// ============================================================================
// 3. AVALIAÇÕES DE CLIENTES — PDF COM GRÁFICOS + CSV
// ============================================================================

export function buildReviewsPdfSpec(
  reviews: readonly AdminReviewItem[],
  summary: AdminReviewsSummary,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const fiveStar = summary.distribution.find((d) => d.stars === 5);
  const starBars: PdfHorizontalBarItem[] = [5, 4, 3, 2, 1].map((star) => {
    const entry = summary.distribution.find((d) => d.stars === star);
    const count = entry?.count ?? 0;
    const pct = entry?.pct ?? 0;
    return {
      label: `${star} ${star === 1 ? 'Estrela' : 'Estrelas'}`,
      value: count,
      formattedValue: `${count} aval.`,
      sharePct: pct,
      tone: star >= 4 ? 'gold' : star === 3 ? 'amber' : 'red',
    };
  });

  const serviceRatingBars: PdfHorizontalBarItem[] = summary.topRatedServices
    .slice(0, 6)
    .map((s) => ({
      label: s.serviceName,
      value: s.averageRating,
      formattedValue: `${s.averageRating.toFixed(1).replace('.', ',')} / 5`,
      helper: `${s.count} aval.`,
      tone: 'emerald',
    }));

  return {
    filename: `avaliacoes-clientes-${todayIso}.pdf`,
    categoryBadge: 'AVALIAÇÕES & SATISFAÇÃO',
    title: 'Relatório de Avaliações e Experiência das Clientes',
    subtitle: `Consolidado de satisfação em ${formatDateBR(todayIso)} · Média geral ${summary.averageRating.toFixed(1).replace('.', ',')} / 5,0`,
    protocol: buildModuleProtocol('AVL', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Nota Média Geral',
        value: `${summary.averageRating.toFixed(1).replace('.', ',')} / 5,0`,
        helper: `${summary.totalReviews} avaliações registradas`,
        tone: 'gold',
      },
      {
        label: 'Publicadas',
        value: String(summary.publishedCount),
        helper: 'Visíveis na vitrine',
        tone: 'emerald',
      },
      {
        label: 'Ocultas',
        value: String(summary.hiddenCount),
        helper: 'Moderadas pela gestão',
        tone: summary.hiddenCount > 0 ? 'amber' : 'dark',
      },
      {
        label: 'Nota Máxima (5 estrelas)',
        value: String(fiveStar?.count ?? 0),
        helper: `${fiveStar?.pct ?? 0}% do total`,
        tone: 'gold',
      },
    ],
    sections: [
      {
        kind: 'chartRow',
        heightMm: 52,
        charts: [
          {
            chartType: 'horizontalBar',
            title: 'Distribuição por Nota (5 a 1 Estrela)',
            subtitle: 'Volume e participação de cada nota recebida',
            items: starBars,
          },
          {
            chartType: 'horizontalBar',
            title: 'Serviços Melhor Avaliados',
            subtitle: 'Média de satisfação por procedimento',
            items: serviceRatingBars,
          },
        ],
      },
      {
        kind: 'table',
        title: `Depoimentos e Avaliações (${reviews.length})`,
        columns: ['Data', 'Cliente', 'Serviço', 'Nota', 'Status', 'Depoimento'],
        rightAlignedColumns: [3],
        emptyMessage: 'Nenhuma avaliação registrada até o momento.',
        rows: reviews.map((r) => [
          formatDateBR(toStudioIsoDate(r.createdAt)),
          r.clientName,
          r.serviceName,
          `${r.rating},0 / 5`,
          r.isPublished ? 'Publicada' : 'Oculta',
          safeStr(r.testimonial, 'Sem comentário escrito'),
        ]),
      },
    ],
  };
}

// ============================================================================
// 4. METAS MENSAIS — PDF COM GRÁFICOS + CSV
// ============================================================================

export function buildGoalsPdfSpec(
  params: {
    readonly monthKey: string;
    readonly progress: MonthlyGoalProgressSummary;
    readonly goals: readonly BusinessGoalRecord[];
  },
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const { progress } = params;
  const monthLabel = formatMonthKeyLabelPT(params.monthKey);
  const prevMonthLabel = formatMonthKeyLabelPT(progress.previousMonthKey);
  const deltaPct = progress.revenueDeltaVsPreviousPct;

  return {
    filename: `metas-mensais-${params.monthKey}.pdf`,
    categoryBadge: 'METAS MENSAIS & DESEMPENHO',
    title: `Relatório de Metas e Desempenho — ${monthLabel}`,
    subtitle: `Comparativo Realizado × Previsto × Meta · Emitido em ${formatDateBR(todayIso)}`,
    protocol: buildModuleProtocol('MET', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Faturamento Realizado',
        value: formatPriceBRL(progress.realizedRevenue),
        helper: `Meta: ${formatPriceBRL(progress.revenueGoal)} (${progress.revenueProgressPct}%)`,
        tone: progress.revenueProgressPct >= 100 ? 'emerald' : 'gold',
      },
      {
        label: 'Faturamento Previsto',
        value: formatPriceBRL(progress.projectedTotalRevenue),
        helper: `Projeção: ${progress.projectedRevenuePct}% da meta`,
        tone: 'gold',
      },
      {
        label: 'Atendimentos Concluídos',
        value: `${progress.completedAppointments}/${progress.appointmentsGoal}`,
        helper: `${progress.appointmentsProgressPct}% da meta`,
        tone: progress.appointmentsProgressPct >= 100 ? 'emerald' : 'dark',
      },
      {
        label: 'vs. Mês Anterior',
        value:
          deltaPct === null
            ? 'Sem base'
            : `${deltaPct >= 0 ? '+' : ''}${deltaPct}%`,
        helper: `Anterior: ${formatPriceBRL(progress.previousMonthRevenue)}`,
        tone: deltaPct === null ? 'dark' : deltaPct >= 0 ? 'emerald' : 'red',
      },
    ],
    sections: [
      {
        kind: 'chartRow',
        heightMm: 58,
        charts: [
          {
            chartType: 'progressCompare',
            title: `Progresso das Metas — ${monthLabel}`,
            subtitle: 'Comparativo visual entre Realizado, Previsto e Meta definida',
            items: [
              {
                label: 'Faturamento Mensal',
                realized: progress.realizedRevenue,
                projected: progress.projectedTotalRevenue,
                target: progress.revenueGoal,
                realizedLabel: formatPriceBRL(progress.realizedRevenue),
                projectedLabel: formatPriceBRL(progress.projectedTotalRevenue),
                targetLabel: formatPriceBRL(progress.revenueGoal),
                pct: progress.revenueProgressPct,
                tone: 'gold',
              },
              {
                label: 'Volume de Atendimentos',
                realized: progress.completedAppointments,
                projected: progress.projectedTotalAppointments,
                target: progress.appointmentsGoal,
                realizedLabel: `${progress.completedAppointments} concl.`,
                projectedLabel: `${progress.projectedTotalAppointments} prev.`,
                targetLabel: `${progress.appointmentsGoal} atend.`,
                pct: progress.appointmentsProgressPct,
                tone: 'emerald',
              },
            ],
          },
          {
            chartType: 'groupedBarLine',
            title: 'Comparativo com Mês Anterior',
            subtitle: 'Evolução direta de faturamento realizado entre meses',
            seriesALabel: 'Faturamento',
            seriesATone: 'gold',
            valueFormat: 'currency',
            points: [
              {
                label: prevMonthLabel,
                valueA: progress.previousMonthRevenue,
              },
              {
                label: `${monthLabel} (Real.)`,
                valueA: progress.realizedRevenue,
              },
              {
                label: `${monthLabel} (Prev.)`,
                valueA: progress.projectedTotalRevenue,
              },
              {
                label: 'Meta Definida',
                valueA: progress.revenueGoal,
              },
            ],
          },
        ],
      },
      {
        kind: 'table',
        title: 'Histórico de Metas Configuradas',
        columns: [
          'Mês Referência',
          'Meta Faturamento',
          'Meta Atendimentos',
          'Observações',
        ],
        rightAlignedColumns: [1, 2],
        emptyMessage: 'Nenhuma meta mensal salva no histórico.',
        rows: params.goals.map((g) => [
          formatMonthKeyLabelPT(g.monthKey),
          formatPriceBRL(g.revenueGoal),
          `${g.appointmentsGoal} atend.`,
          safeStr(g.notes),
        ]),
      },
    ],
  };
}

// ============================================================================
// 5. RELATÓRIO EXECUTIVO GERAL COMPLETO (TODOS OS MÓDULOS EM UM ÚNICO PDF)
// ============================================================================

export interface FullSystemReportBundle {
  readonly consolidated: ConsolidatedReportSummary;
  readonly cash?: {
    readonly overallSummary: ConsolidatedCashSummary;
    readonly forecastSummary?: ForecastRevenueSummary;
    readonly paymentBreakdown: { readonly pix: number; readonly cash: number; readonly card: number };
  };
  readonly clients?: {
    readonly clients: readonly CrmClientSummary[];
    readonly preRegistered: readonly PreRegisteredClientRecord[];
  };
  readonly services?: readonly CatalogServiceItem[];
  readonly inventory?: readonly InventoryItemRecord[];
  readonly loyalty?: {
    readonly config: LoyaltyProgramConfig;
    readonly campaigns: readonly PromotionalCampaignRecord[];
    readonly redemptions: readonly LoyaltyRedemptionRecord[];
    readonly clients: readonly AdminClientLoyaltyMetrics[];
  };
  readonly reviews?: AdminReviewsSummary;
  readonly goals?: MonthlyGoalProgressSummary;
  readonly archivesCount?: number;
}

export function buildFullSystemExecutivePdfSpec(
  bundle: FullSystemReportBundle,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const { consolidated } = bundle;
  const invSummary = bundle.inventory
    ? computeInventorySummary(bundle.inventory)
    : null;

  const sections: PdfSectionSpec[] = [
    {
      kind: 'chart',
      heightMm: 55,
      chart: {
        chartType: 'groupedBarLine',
        title: `Evolução Financeira Consolidada (${consolidated.periodLabel})`,
        subtitle: 'Receita Bruta x Despesas x Tendência do Saldo Líquido',
        seriesALabel: 'Receita',
        seriesATone: 'gold',
        seriesBLabel: 'Despesa',
        seriesBTone: 'red',
        lineLabel: 'Saldo Líquido',
        lineTone: 'emerald',
        valueFormat: 'currency',
        points: consolidated.buckets.map((b) => ({
          label: b.label,
          valueA: b.revenue,
          valueB: b.expense,
          lineValue: Math.max(0, b.net),
        })),
      },
    },
    {
      kind: 'chartRow',
      heightMm: 52,
      charts: [
        {
          chartType: 'donut',
          title: 'Recebimentos por Meio de Pagamento',
          subtitle: 'Distribuição de Pix, Cartão e Dinheiro',
          centerLabel: 'Recebido',
          centerValue: formatPriceBRL(consolidated.totalPaymentsRevenue),
          slices: consolidated.paymentMethods.map((m, idx) => ({
            label: m.label,
            value: m.total,
            formattedValue: formatPriceBRL(m.total),
            sharePct: m.sharePct,
            tone: idx === 0 ? 'gold' : idx === 1 ? 'charcoal' : 'emerald',
          })),
        },
        {
          chartType: 'horizontalBar',
          title: 'Top Serviços por Faturamento',
          subtitle: 'Procedimentos líderes do período',
          items: consolidated.topServices.slice(0, 6).map((s) => ({
            label: s.serviceName,
            value: s.revenue,
            formattedValue: formatPriceBRL(s.revenue),
            helper: `${s.count}x`,
            tone: 'gold',
          })),
        },
      ],
    },
  ];

  if (bundle.goals || bundle.reviews) {
    const leftChart = bundle.goals
      ? {
          chartType: 'progressCompare' as const,
          title: `Metas do Mês (${formatMonthKeyLabelPT(bundle.goals.monthKey)})`,
          subtitle: 'Realizado x Previsto x Meta definida',
          items: [
            {
              label: 'Faturamento',
              realized: bundle.goals.realizedRevenue,
              projected: bundle.goals.projectedTotalRevenue,
              target: bundle.goals.revenueGoal,
              realizedLabel: formatPriceBRL(bundle.goals.realizedRevenue),
              projectedLabel: formatPriceBRL(bundle.goals.projectedTotalRevenue),
              targetLabel: formatPriceBRL(bundle.goals.revenueGoal),
              pct: bundle.goals.revenueProgressPct,
              tone: 'gold' as const,
            },
            {
              label: 'Atendimentos',
              realized: bundle.goals.completedAppointments,
              projected: bundle.goals.projectedTotalAppointments,
              target: bundle.goals.appointmentsGoal,
              realizedLabel: `${bundle.goals.completedAppointments}`,
              projectedLabel: `${bundle.goals.projectedTotalAppointments}`,
              targetLabel: `${bundle.goals.appointmentsGoal}`,
              pct: bundle.goals.appointmentsProgressPct,
              tone: 'emerald' as const,
            },
          ],
        }
      : {
          chartType: 'horizontalBar' as const,
          title: 'Resumo de Estoque',
          subtitle: 'Distribuição por situação',
          items: [],
        };

    const rightChart = bundle.reviews
      ? {
          chartType: 'horizontalBar' as const,
          title: `Satisfação das Clientes (${bundle.reviews.averageRating.toFixed(1).replace('.', ',')} / 5,0)`,
          subtitle: 'Distribuição de avaliações de 5 a 1 estrela',
          items: [5, 4, 3, 2, 1].map((star) => {
            const count =
              bundle.reviews?.distribution.find((d) => d.stars === star)
                ?.count ?? 0;
            return {
              label: `${star} ${star === 1 ? 'Estrela' : 'Estrelas'}`,
              value: count,
              formattedValue: `${count} aval.`,
              tone: (star >= 4 ? 'gold' : star === 3 ? 'amber' : 'red') as
                | 'gold'
                | 'amber'
                | 'red',
            };
          }),
        }
      : {
          chartType: 'horizontalBar' as const,
          title: 'Top Serviços',
          subtitle: 'Ranking por volume',
          items: consolidated.topServices.slice(0, 5).map((s) => ({
            label: s.serviceName,
            value: s.count,
            formattedValue: `${s.count}x`,
            tone: 'gold' as const,
          })),
        };

    sections.push({
      kind: 'chartRow',
      heightMm: 50,
      charts: [leftChart, rightChart],
    });
  }

  // Tabela executiva panorâmica de todos os módulos
  const overviewRows: (readonly string[])[] = [
    [
      'Financeiro Consolidado',
      `Receita ${formatPriceBRL(consolidated.totalRevenue)} · Despesa ${formatPriceBRL(consolidated.totalExpense)}`,
      `Saldo ${formatPriceBRL(consolidated.netBalance)}`,
    ],
    [
      'Agenda & Atendimentos',
      `${consolidated.totalAppointments} agendados · ${consolidated.completedAppointments} concluídos`,
      `Conclusão ${consolidated.completionRatePct}%`,
    ],
  ];
  if (bundle.cash) {
    overviewRows.push([
      'Caixa e Previsão',
      `Saldo em caixa ${formatPriceBRL(bundle.cash.overallSummary.balance)} · A receber ${formatPriceBRL(bundle.cash.overallSummary.pendingTotal)}`,
      bundle.cash.forecastSummary
        ? `Previsto ${formatPriceBRL(bundle.cash.forecastSummary.forecastRevenue)}`
        : '-',
    ]);
  }
  if (bundle.clients) {
    const active = bundle.clients.clients.filter((c) => c.activityStatus === 'active').length;
    overviewRows.push([
      'Clientes (CRM)',
      `${bundle.clients.clients.length} cadastradas (${active} ativas) · ${bundle.clients.preRegistered.length} pré-cadastros`,
      `LTV ${formatPriceBRL(roundMoney(bundle.clients.clients.reduce((a, c) => a + c.totalSpent, 0)))}`,
    ]);
  }
  if (bundle.services) {
    overviewRows.push([
      'Catálogo de Serviços',
      `${bundle.services.length} cadastrados · ${bundle.services.filter((s) => s.isPublished).length} publicados`,
      `${bundle.services.filter((s) => s.isFeatured).length} em destaque`,
    ]);
  }
  if (invSummary) {
    overviewRows.push([
      'Estoque de Insumos',
      `${invSummary.totalItems} produtos (${invSummary.totalUnits} un.) · ${invSummary.criticalCount} críticos`,
      formatPriceBRL(invSummary.totalStockValue),
    ]);
  }
  if (bundle.loyalty) {
    overviewRows.push([
      'Fidelização e Promoções',
      `Cartão ${bundle.loyalty.config.isEnabled ? 'Ativo' : 'Pausado'} · ${bundle.loyalty.campaigns.filter((c) => c.isActive).length} campanhas ativas`,
      `${bundle.loyalty.redemptions.length} resgates`,
    ]);
  }
  if (bundle.reviews) {
    overviewRows.push([
      'Avaliações',
      `${bundle.reviews.totalReviews} avaliações · ${bundle.reviews.publishedCount} publicadas`,
      `Média ${bundle.reviews.averageRating.toFixed(1).replace('.', ',')} / 5,0`,
    ]);
  }
  if (bundle.goals) {
    const delta = bundle.goals.revenueDeltaVsPreviousPct;
    overviewRows.push([
      'Metas Mensais',
      `Faturamento ${bundle.goals.revenueProgressPct}% · Atendimentos ${bundle.goals.appointmentsProgressPct}%`,
      delta === null ? 'Sem base anterior' : `vs. anterior ${delta >= 0 ? '+' : ''}${delta}%`,
    ]);
  }
  if (typeof bundle.archivesCount === 'number') {
    overviewRows.push([
      'Arquivos & Auditoria',
      `${bundle.archivesCount} registros preservados em histórico`,
      'Conformidade ativa',
    ]);
  }

  sections.push({
    kind: 'table',
    title: 'Panorama Executivo de Todos os Módulos',
    columns: ['Módulo do Sistema', 'Indicadores Operacionais', 'Destaque / Resultado'],
    rows: overviewRows,
  });

  return {
    filename: `relatorio-executivo-completo-${todayIso}.pdf`,
    categoryBadge: 'RELATÓRIO EXECUTIVO INTEGRAL',
    title: 'Relatório Gerencial Completo - Todos os Módulos',
    subtitle: `Visão 360 da plataforma Mariane Quintiliano · Período ${consolidated.periodLabel} (${formatDateBR(consolidated.startDate)} a ${formatDateBR(consolidated.endDate)})`,
    protocol: buildModuleProtocol('ALL', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Faturamento Bruto',
        value: formatPriceBRL(consolidated.totalRevenue),
        helper: `Saldo líquido: ${formatPriceBRL(consolidated.netBalance)}`,
        tone: 'gold',
      },
      {
        label: 'Clientes & Agenda',
        value: `${bundle.clients?.clients.length ?? 0} / ${consolidated.totalAppointments}`,
        helper: 'Carteira ativa / atendimentos',
        tone: 'dark',
      },
      {
        label: 'Satisfação Média',
        value: bundle.reviews
          ? `${bundle.reviews.averageRating.toFixed(1).replace('.', ',')} / 5,0`
          : '-',
        helper: `${bundle.reviews?.totalReviews ?? 0} avaliações`,
        tone: 'emerald',
      },
      {
        label: 'Valor em Estoque',
        value: invSummary ? formatPriceBRL(invSummary.totalStockValue) : '-',
        helper: invSummary ? `${invSummary.criticalCount} crítico(s)` : 'Inventário',
        tone: invSummary && invSummary.criticalCount > 0 ? 'amber' : 'gold',
      },
    ],
    sections,
  };
}

// ============================================================================
// 6. EXPORTAÇÃO CSV PADRONIZADA (UTF-8 BOM, PT-BR ;) PARA TODOS OS MÓDULOS
// ============================================================================

export function buildCashFlowModuleCsv(params: {
  readonly payments: readonly PaymentRecord[];
  readonly transactions: readonly CashTransactionRecord[];
  readonly summary?: DailyCashSummary | ConsolidatedCashSummary;
}): string {
  const rows: (readonly (string | number)[])[] = [];
  for (const p of params.payments) {
    rows.push([
      p.paidAt ? formatDateBR(toStudioIsoDate(p.paidAt)) : p.dueDate ? formatDateBR(toStudioIsoDate(p.dueDate)) : '—',
      'Recebimento',
      p.bookingCode ? `#${p.bookingCode}` : p.id.slice(0, 8),
      p.clientName ?? 'Cliente',
      p.serviceName ?? 'Atendimento',
      formatPaymentMethodLabel(p.method),
      PAYMENT_TYPE_LABELS[p.paymentType] ?? p.paymentType,
      PAYMENT_STATUS_LABELS[p.status] ?? p.status,
      p.amountPaid.toFixed(2).replace('.', ','),
      p.amountPending.toFixed(2).replace('.', ','),
    ]);
  }
  for (const tx of params.transactions) {
    rows.push([
      formatDateBR(tx.transactionDate),
      CASH_TYPE_LABELS[tx.type] ?? tx.type,
      tx.id.slice(0, 8),
      tx.category,
      tx.description,
      'Caixa Manual',
      tx.type === 'income' ? 'Entrada' : 'Saída',
      'Registrado',
      tx.type === 'income' ? tx.amount.toFixed(2).replace('.', ',') : '0,00',
      tx.type === 'expense' ? tx.amount.toFixed(2).replace('.', ',') : '0,00',
    ]);
  }
  return buildCsvDocument(
    [
      'Data',
      'Origem',
      'Código',
      'Cliente / Categoria',
      'Descrição / Serviço',
      'Forma',
      'Tipo',
      'Status',
      'Entrada (R$)',
      'Saída / Pendente (R$)',
    ],
    rows,
  );
}

export function buildClientsModuleCsv(
  clients: readonly CrmClientSummary[],
  preRegistered: readonly PreRegisteredClientRecord[],
): string {
  const rows: (readonly (string | number)[])[] = [
    ...clients.map((c) => [
      'Cadastrada',
      c.fullName,
      c.phone,
      c.email ?? '',
      c.activityStatus === 'active' ? 'Ativa' : 'Inativa',
      c.totalAppointments,
      c.completedAppointments,
      c.lastVisitDate ? formatDateBR(c.lastVisitDate) : 'Sem visitas',
      c.totalSpent.toFixed(2).replace('.', ','),
      c.totalPending.toFixed(2).replace('.', ','),
    ]),
    ...preRegistered.map((p) => [
      'Pré-cadastro',
      p.firstName,
      p.phone ?? 'Instagram Direct',
      '',
      'Aguardando ativação',
      0,
      0,
      formatManausDateTimeBR(p.createdAt),
      '0,00',
      '0,00',
    ]),
  ];
  return buildCsvDocument(
    [
      'Tipo Conta',
      'Nome',
      'Telefone / Contato',
      'E-mail',
      'Status',
      'Agendamentos',
      'Concluídos',
      'Última Visita / Criado em',
      'Total Investido (R$)',
      'Pendente (R$)',
    ],
    rows,
  );
}

export function buildAgendaModuleCsv(
  appointments: readonly AppointmentRecord[],
): string {
  return buildCsvDocument(
    [
      'Data',
      'Início',
      'Fim',
      'Código',
      'Cliente',
      'Telefone',
      'Serviço',
      'Status',
      'Valor (R$)',
      'Observações',
    ],
    appointments.map((a) => [
      formatDateBR(a.scheduledDate),
      formatTimeShort(a.startTime),
      formatTimeShort(a.endTime),
      a.bookingCode ? `#${a.bookingCode}` : '',
      a.clientName ?? 'Cliente',
      a.clientPhone ?? '',
      a.serviceName,
      APPOINTMENT_STATUS_LABELS[a.status] ?? a.status,
      (Number(a.price) || 0).toFixed(2).replace('.', ','),
      a.notes ?? '',
    ]),
  );
}

export function buildServicesModuleCsv(
  services: readonly CatalogServiceItem[],
): string {
  return buildCsvDocument(
    [
      'Serviço',
      'Categoria',
      'Preço (R$)',
      'Duração (min)',
      'Intervalo (min)',
      'Publicado',
      'Destaque',
      'Descrição',
    ],
    services.map((s) => [
      s.name,
      s.categoryName || 'Geral',
      (Number(s.price) || 0).toFixed(2).replace('.', ','),
      s.durationMinutes,
      s.bufferMinutes,
      s.isPublished ? 'Sim' : 'Não',
      s.isFeatured ? 'Sim' : 'Não',
      s.description ?? '',
    ]),
  );
}

export function buildInventoryModuleCsv(
  items: readonly InventoryItemRecord[],
): string {
  return buildCsvDocument(
    [
      'Produto',
      'Categoria',
      'SKU',
      'Fornecedor',
      'Saldo Atual',
      'Unidade',
      'Estoque Mínimo',
      'Situação',
      'Custo Unitário (R$)',
      'Valor Total (R$)',
    ],
    items.map((item) => {
      const st = getStockStatus(item.quantity, item.minQuantity);
      return [
        item.name,
        item.category,
        item.sku ?? '',
        item.supplier ?? '',
        item.quantity,
        item.unit,
        item.minQuantity,
        STOCK_STATUS_LABELS[st],
        item.unitCost.toFixed(2).replace('.', ','),
        roundMoney(item.quantity * item.unitCost).toFixed(2).replace('.', ','),
      ];
    }),
  );
}

export function buildLoyaltyModuleCsv(params: {
  readonly clients: readonly AdminClientLoyaltyMetrics[];
  readonly campaigns: readonly PromotionalCampaignRecord[];
  readonly redemptions: readonly LoyaltyRedemptionRecord[];
}): string {
  const rows: (readonly (string | number)[])[] = [
    ...params.clients.map((c) => [
      'Cliente Fidelidade',
      c.fullName,
      c.tier === 'vip' ? 'VIP' : c.tier === 'frequent' ? 'Frequente' : 'Regular',
      `${c.completedAppointments} visitas`,
      `${c.redeemedCount} resgates`,
      c.totalSpent.toFixed(2).replace('.', ','),
      c.lastVisitDate ? `Última visita ${formatDateBR(c.lastVisitDate)}` : 'Sem visita recente',
    ]),
    ...params.campaigns.map((cp) => [
      'Campanha',
      cp.title,
      cp.isActive ? 'Ativa' : 'Pausada',
      cp.benefitLabel,
      AUDIENCE_MODE_LABELS[cp.audienceMode] ?? cp.audienceMode,
      cp.couponCode ?? '',
      cp.endsAt ? `Até ${formatDateBR(cp.endsAt)}` : 'Contínua',
    ]),
    ...params.redemptions.map((r) => [
      'Resgate',
      r.clientName,
      formatDateBR(toStudioIsoDate(r.redeemedAt)),
      r.rewardDescription,
      `${r.stampsConsumed} selos`,
      r.voucherCode,
      r.notes ?? '',
    ]),
  ];
  return buildCsvDocument(
    [
      'Tipo Registro',
      'Nome / Título',
      'Classificação / Status',
      'Detalhe Principal',
      'Selos / Público',
      'Valor / Cupom',
      'Situação / Observação',
    ],
    rows,
  );
}

export function buildReviewsModuleCsv(
  reviews: readonly AdminReviewItem[],
): string {
  return buildCsvDocument(
    ['Data', 'Cliente', 'Serviço', 'Nota', 'Publicada', 'Depoimento'],
    reviews.map((r) => [
      formatDateBR(toStudioIsoDate(r.createdAt)),
      r.clientName,
      r.serviceName,
      r.rating,
      r.isPublished ? 'Sim' : 'Não',
      r.testimonial ?? '',
    ]),
  );
}

export function buildGoalsModuleCsv(params: {
  readonly progress: MonthlyGoalProgressSummary;
  readonly goals: readonly BusinessGoalRecord[];
}): string {
  const rows: (readonly (string | number)[])[] = [
    [
      formatMonthKeyLabelPT(params.progress.monthKey),
      params.progress.revenueGoal.toFixed(2).replace('.', ','),
      params.progress.realizedRevenue.toFixed(2).replace('.', ','),
      params.progress.projectedTotalRevenue.toFixed(2).replace('.', ','),
      `${params.progress.revenueProgressPct}%`,
      params.progress.appointmentsGoal,
      params.progress.completedAppointments,
      `${params.progress.appointmentsProgressPct}%`,
      'Mês Analisado',
    ],
    ...params.goals
      .filter((g) => g.monthKey !== params.progress.monthKey)
      .map((g) => [
        formatMonthKeyLabelPT(g.monthKey),
        g.revenueGoal.toFixed(2).replace('.', ','),
        '',
        '',
        '',
        g.appointmentsGoal,
        '',
        '',
        g.notes ?? 'Meta Salva',
      ]),
  ];
  return buildCsvDocument(
    [
      'Mês Referência',
      'Meta Faturamento (R$)',
      'Realizado (R$)',
      'Previsto (R$)',
      '% Faturamento',
      'Meta Atendimentos',
      'Concluídos',
      '% Atendimentos',
      'Observações',
    ],
    rows,
  );
}

export function buildArchivesModuleCsv(items: readonly ArchiveItem[]): string {
  return buildCsvDocument(
    [
      'Categoria',
      'Título',
      'Cliente / Referência',
      'Data Referência',
      'Arquivado em',
      'Valor (R$)',
      'Motivo',
    ],
    items.map((item) => [
      getArchiveCategoryMeta(item.category).shortLabel,
      item.title,
      item.clientLabel ?? '',
      item.referenceDate ? formatDateBR(toStudioIsoDate(item.referenceDate)) : '',
      formatManausDateTimeBR(item.archivedAt),
      item.amount !== null ? item.amount.toFixed(2).replace('.', ',') : '',
      item.archiveReason ?? '',
    ]),
  );
}
