import type {
  AdminClientDetailPayload,
  AdminDashboardPayload,
} from '../services/financeService.ts';
import type { ArchiveItem } from '../services/archivesService.ts';
import type { OwnerBackupPayload } from '../services/loyaltyPrivacyService.ts';
import {
  extractLgpdAccountDossier,
  formatManausDateTimeBR,
  formatPayloadEntries,
  getArchiveCategoryMeta,
  translateStatusLabel,
} from './archivesNotifications.ts';
import { formatPriceBRL, SERVICE_PERIOD_LABELS } from './catalog.ts';
import {
  CASH_TYPE_LABELS,
  filterNonMirroredCashTransactions,
  formatPaymentMethodLabel,
  PAYMENT_METHOD_LABELS,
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
  type InventoryMovementRecord,
  type InventoryMovementType,
} from './inventoryLogic.ts';
import {
  type ClientPrivacyExportPayload,
} from './loyaltyPrivacy.ts';
import type { PaymentReceiptData } from './receiptFormatting.ts';
import type { ConsolidatedReportSummary } from './reportsAnalytics.ts';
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

import type {
  PdfChartRowSection,
  PdfChartSection,
  PdfDonutSlice,
  PdfHorizontalBarItem,
} from './pdfChartTypes.ts';

export type {
  PdfChartRowSection,
  PdfChartSection,
  PdfChartSpec,
  PdfChartTone,
  PdfDonutChartSpec,
  PdfDonutSlice,
  PdfGroupedBarLineChartSpec,
  PdfGroupedBarLinePoint,
  PdfHorizontalBarChartSpec,
  PdfHorizontalBarItem,
  PdfProgressCompareChartSpec,
  PdfProgressCompareItem,
} from './pdfChartTypes.ts';

export type PdfTone = 'gold' | 'dark' | 'emerald' | 'amber' | 'red';

export interface PdfKpiItem {
  readonly label: string;
  readonly value: string;
  readonly helper?: string;
  readonly tone?: PdfTone;
}

export interface PdfKeyValueItem {
  readonly label: string;
  readonly value: string;
}

export interface PdfTableSection {
  readonly kind: 'table';
  readonly title: string;
  readonly subtitle?: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly rightAlignedColumns?: readonly number[];
  readonly emptyMessage?: string;
  readonly summaryRow?: readonly string[];
}

export interface PdfKeyValueSection {
  readonly kind: 'keyValue';
  readonly title: string;
  readonly subtitle?: string;
  readonly items: readonly PdfKeyValueItem[];
}

export interface PdfInsightsSection {
  readonly kind: 'insights';
  readonly title: string;
  readonly bullets: readonly string[];
  readonly tone?: 'gold' | 'amber' | 'neutral';
}

export type PdfSectionSpec =
  | PdfTableSection
  | PdfKeyValueSection
  | PdfInsightsSection
  | PdfChartSection
  | PdfChartRowSection;

export interface StudioPdfDocumentSpec {
  readonly filename: string;
  readonly categoryBadge: string;
  readonly title: string;
  readonly subtitle: string;
  readonly protocol: string;
  readonly issuedAtLabel: string;
  readonly orientation?: 'portrait' | 'landscape';
  readonly kpis?: readonly PdfKpiItem[];
  readonly sections: readonly PdfSectionSpec[];
  readonly footerNote?: string;
}

function buildProtocol(prefix: string, now: Date = new Date()): string {
  const iso = getLocalIsoDate(now).replace(/-/g, '');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const sec = String(now.getSeconds()).padStart(2, '0');
  return `MQ-${prefix.toUpperCase()}-${iso}-${hh}${mm}${sec}`;
}

function sanitizeFileSlug(value: string): string {
  return (
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'documento'
  );
}

function safeText(value: unknown, fallback = '—'): string {
  if (value === null || value === undefined) return fallback;
  const str = String(value).trim();
  return str.length > 0 ? str : fallback;
}

// ============================================================================
// 1. DASHBOARD EXECUTIVO & FILA DE HOJE
// ============================================================================

export function buildDashboardExecutivePdfSpec(
  payload: AdminDashboardPayload,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = payload.todayDate || getLocalIsoDate(now);
  const { metrics, todayQueue, recentNotifications } = payload;

  const insights: string[] = [
    `Operação sincronizada com o calendário oficial de Manaus (${formatDateBR(todayIso)}).`,
    `Atendimentos previstos hoje: ${metrics.todayAppointmentsCount} no total (${metrics.todayCompletedCount} concluídos e ${todayQueue.length} na fila ativa).`,
    `Faturamento consolidado do dia: ${formatPriceBRL(metrics.todayRevenue)} (Pagamentos: ${formatPriceBRL(metrics.todayPaymentsRevenue)} · Caixa manual: ${formatPriceBRL(metrics.todayCashIncome)}).`,
    `Entradas acumuladas da semana (${formatDateBR(payload.weekRange.startIso)} a ${formatDateBR(payload.weekRange.endIso)}): ${formatPriceBRL(metrics.weekEntriesTotal)}.`,
  ];

  if (metrics.todayPending > 0) {
    insights.push(
      `Saldo a receber em aberto hoje: ${formatPriceBRL(metrics.todayPending)}.`,
    );
  }

  return {
    filename: `dashboard-executivo-${todayIso}.pdf`,
    categoryBadge: 'DASHBOARD EXECUTIVO',
    title: 'Resumo Operacional e Fila de Hoje',
    subtitle: `Referência: ${formatDateBR(todayIso)} · Semana ${formatDateBR(payload.weekRange.startIso)} a ${formatDateBR(payload.weekRange.endIso)}`,
    protocol: buildProtocol('DSH', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'portrait',
    kpis: [
      {
        label: 'Atendimentos Hoje',
        value: String(metrics.todayAppointmentsCount),
        helper: `${metrics.todayCompletedCount} concluídos · ${todayQueue.length} na fila`,
        tone: 'dark',
      },
      {
        label: 'Faturamento do Dia',
        value: formatPriceBRL(metrics.todayRevenue),
        helper:
          metrics.todayPending > 0
            ? `+${formatPriceBRL(metrics.todayPending)} pendente`
            : `${metrics.todayPaymentsCount} pagamentos`,
        tone: 'gold',
      },
      {
        label: 'Entradas da Semana',
        value: formatPriceBRL(metrics.weekEntriesTotal),
        helper: `Saídas: ${formatPriceBRL(metrics.weekCashExpense)}`,
        tone: 'emerald',
      },
      {
        label: 'Avisos Pendentes',
        value: String(metrics.pendingAlertsCount),
        helper: `${metrics.unreadNotificationsCount} não lidos`,
        tone: metrics.pendingAlertsCount > 0 ? 'amber' : 'dark',
      },
    ],
    sections: [
      {
        kind: 'insights',
        title: 'Síntese Inteligente do Dia',
        bullets: insights,
        tone: 'gold',
      },
      {
        kind: 'table',
        title: `Fila Ativa de Hoje (${formatDateBR(todayIso)})`,
        subtitle:
          'Exibe somente agendamentos pendentes ou confirmados do dia atual. Atendimentos concluídos seguem para Relatórios e Arquivos.',
        columns: ['Horário', 'Turno', 'Cliente', 'Serviço', 'Status', 'Valor', 'Pago'],
        rightAlignedColumns: [5, 6],
        emptyMessage:
          'Nenhum atendimento pendente na fila de hoje no momento da emissão.',
        rows: todayQueue.map((item) => [
          formatTimeShort(item.startTime),
          item.period ? SERVICE_PERIOD_LABELS[item.period] : 'Turno',
          safeText(item.clientName, 'Cliente'),
          safeText(item.serviceName),
          APPOINTMENT_STATUS_LABELS[item.status] ?? item.status,
          formatPriceBRL(item.price),
          formatPriceBRL(item.paidTotal),
        ]),
      },
      {
        kind: 'table',
        title: 'Notificações e Alertas Recentes',
        columns: ['Data/Hora', 'Título', 'Mensagem', 'Situação'],
        emptyMessage: 'Nenhuma notificação recente registrada.',
        rows: recentNotifications.slice(0, 12).map((n) => [
          formatManausDateTimeBR(n.createdAt),
          safeText(n.title),
          safeText(n.message),
          n.isRead ? 'Lida' : 'Não lida',
        ]),
      },
    ],
  };
}

// ============================================================================
// 2. AGENDA DE ATENDIMENTOS
// ============================================================================

export function buildAgendaSchedulePdfSpec(
  appointments: readonly AppointmentRecord[],
  filterSummary: string,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const confirmed = appointments.filter((a) => a.status === 'confirmed').length;
  const pending = appointments.filter((a) => a.status === 'pending').length;
  const completed = appointments.filter((a) => a.status === 'completed').length;
  const totalValue = roundMoney(
    appointments.reduce((acc, a) => acc + (Number(a.price) || 0), 0),
  );

  const sorted = [...appointments].sort((a, b) => {
    const cmp = a.scheduledDate.localeCompare(b.scheduledDate);
    return cmp !== 0 ? cmp : a.startTime.localeCompare(b.startTime);
  });

  const statusTotal = Math.max(1, appointments.length);
  const cancelled = appointments.filter(
    (a) => a.status === 'cancelled' || a.status === 'no_show',
  ).length;
  const otherStatus = Math.max(
    0,
    appointments.length - confirmed - pending - completed - cancelled,
  );
  const agendaStatusSlices: PdfDonutSlice[] = [
    {
      label: 'Confirmados',
      value: confirmed,
      formattedValue: String(confirmed),
      sharePct: Math.round((confirmed / statusTotal) * 100),
      tone: 'emerald',
    },
    {
      label: 'Concluídos',
      value: completed,
      formattedValue: String(completed),
      sharePct: Math.round((completed / statusTotal) * 100),
      tone: 'gold',
    },
    {
      label: 'Pendentes',
      value: pending,
      formattedValue: String(pending),
      sharePct: Math.round((pending / statusTotal) * 100),
      tone: 'amber',
    },
    {
      label: 'Cancelados / Faltas',
      value: cancelled,
      formattedValue: String(cancelled),
      sharePct: Math.round((cancelled / statusTotal) * 100),
      tone: 'red',
    },
    ...(otherStatus > 0
      ? [
          {
            label: 'Outros',
            value: otherStatus,
            formattedValue: String(otherStatus),
            sharePct: Math.round((otherStatus / statusTotal) * 100),
            tone: 'slate' as const,
          },
        ]
      : []),
  ];

  const serviceCountMap = new Map<string, { count: number; total: number }>();
  for (const apt of appointments) {
    const key = safeText(apt.serviceName, 'Serviço');
    const prev = serviceCountMap.get(key) ?? { count: 0, total: 0 };
    prev.count += 1;
    prev.total = roundMoney(prev.total + (Number(apt.price) || 0));
    serviceCountMap.set(key, prev);
  }
  const topAgendaServices: PdfHorizontalBarItem[] = Array.from(serviceCountMap.entries())
    .sort((a, b) => b[1].count - a[1].count || b[1].total - a[1].total)
    .slice(0, 6)
    .map(([name, info]) => ({
      label: name,
      value: info.count,
      formattedValue: `${info.count}x`,
      helper: formatPriceBRL(info.total),
      tone: 'gold',
    }));

  return {
    filename: `agenda-atendimentos-${todayIso}.pdf`,
    categoryBadge: 'GESTÃO DE AGENDA',
    title: 'Relatório da Agenda de Atendimentos',
    subtitle: filterSummary || `Agenda consolidada emitida em ${formatDateBR(todayIso)}`,
    protocol: buildProtocol('AGD', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Total Listado',
        value: String(appointments.length),
        helper: 'Atendimentos no filtro atual',
        tone: 'dark',
      },
      {
        label: 'Confirmados',
        value: String(confirmed),
        helper: `${pending} pendentes`,
        tone: 'emerald',
      },
      {
        label: 'Concluídos',
        value: String(completed),
        helper: 'Finalizados na seleção',
        tone: 'gold',
      },
      {
        label: 'Valor Previsto',
        value: formatPriceBRL(totalValue),
        helper: 'Soma dos serviços listados',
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
            title: 'Distribuição por Status',
            subtitle: 'Proporção operacional dos agendamentos listados',
            centerLabel: 'Agenda',
            centerValue: `${appointments.length} itens`,
            slices: agendaStatusSlices,
          },
          {
            chartType: 'horizontalBar',
            title: 'Serviços Mais Agendados',
            subtitle: 'Volume de reservas e faturamento previsto por serviço',
            items: topAgendaServices,
          },
        ],
      },
      {
        kind: 'table',
        title: 'Grade Detalhada de Atendimentos',
        columns: [
          'Data',
          'Horário',
          'Turno',
          'Código',
          'Cliente',
          'Serviço',
          'Status',
          'Valor',
        ],
        rightAlignedColumns: [7],
        emptyMessage: 'Nenhum agendamento encontrado para os filtros aplicados.',
        rows: sorted.map((a) => [
          formatDateBR(a.scheduledDate),
          `${formatTimeShort(a.startTime)}–${formatTimeShort(a.endTime)}`,
          a.period ? SERVICE_PERIOD_LABELS[a.period] : '—',
          a.bookingCode ? `#${a.bookingCode}` : '—',
          `${safeText(a.clientName, 'Cliente')}${a.isPreRegistered ? ' (Pré-cad.)' : ''}`,
          safeText(a.serviceName),
          APPOINTMENT_STATUS_LABELS[a.status] ?? a.status,
          formatPriceBRL(a.price),
        ]),
        summaryRow: [
          'TOTAL',
          '',
          '',
          '',
          `${sorted.length} registros`,
          '',
          '',
          formatPriceBRL(totalValue),
        ],
      },
    ],
  };
}

// ============================================================================
// 3. CRM DE CLIENTES (DIRETÓRIO & FICHA INDIVIDUAL)
// ============================================================================

export function buildCrmDirectoryPdfSpec(
  clients: readonly CrmClientSummary[],
  preRegistered: readonly PreRegisteredClientRecord[],
  filterDescription = 'Base completa de clientes',
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const activeCount = clients.filter((c) => c.activityStatus === 'active').length;
  const totalSpent = roundMoney(
    clients.reduce((acc, c) => acc + (Number(c.totalSpent) || 0), 0),
  );
  const totalPending = roundMoney(
    clients.reduce((acc, c) => acc + (Number(c.totalPending) || 0), 0),
  );

  const inactiveCount = Math.max(0, clients.length - activeCount);
  const crmBaseTotal = Math.max(1, clients.length + preRegistered.length);
  const crmBaseSlices: PdfDonutSlice[] = [
    {
      label: 'Clientes Ativas',
      value: activeCount,
      formattedValue: String(activeCount),
      sharePct: Math.round((activeCount / crmBaseTotal) * 100),
      tone: 'emerald',
    },
    {
      label: 'Clientes Inativas',
      value: inactiveCount,
      formattedValue: String(inactiveCount),
      sharePct: Math.round((inactiveCount / crmBaseTotal) * 100),
      tone: 'slate',
    },
    {
      label: 'Pré-Cadastros',
      value: preRegistered.length,
      formattedValue: String(preRegistered.length),
      sharePct: Math.round((preRegistered.length / crmBaseTotal) * 100),
      tone: 'amber',
    },
  ];
  const topClientsBars: PdfHorizontalBarItem[] = [...clients]
    .sort((a, b) => (Number(b.totalSpent) || 0) - (Number(a.totalSpent) || 0))
    .slice(0, 6)
    .map((c) => ({
      label: safeText(c.fullName),
      value: Number(c.totalSpent) || 0,
      formattedValue: formatPriceBRL(c.totalSpent),
      helper: `${c.completedAppointments} atend.`,
      tone: 'gold',
    }));

  return {
    filename: `crm-clientes-${todayIso}.pdf`,
    categoryBadge: 'CRM DE CLIENTES',
    title: 'Relatório Consolidado da Carteira de Clientes',
    subtitle: `${filterDescription} · Emitido em ${formatDateBR(todayIso)}`,
    protocol: buildProtocol('CRM', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Clientes Cadastradas',
        value: String(clients.length),
        helper: `${activeCount} ativas · ${inactiveCount} inativas`,
        tone: 'dark',
      },
      {
        label: 'Pré-Cadastros Pendentes',
        value: String(preRegistered.length),
        helper: 'Aguardando ativação',
        tone: 'amber',
      },
      {
        label: 'Total Acumulado (LTV)',
        value: formatPriceBRL(totalSpent),
        helper: 'Receita gerada pela base',
        tone: 'gold',
      },
      {
        label: 'Pendências em Aberto',
        value: formatPriceBRL(totalPending),
        helper: 'Saldos a receber',
        tone: totalPending > 0 ? 'red' : 'emerald',
      },
    ],
    sections: [
      {
        kind: 'chartRow',
        heightMm: 56,
        charts: [
          {
            chartType: 'donut',
            title: 'Composição da Carteira',
            subtitle: 'Relação entre clientes ativas, inativas e pré-cadastros',
            centerLabel: 'Base',
            centerValue: `${clients.length + preRegistered.length} perfis`,
            slices: crmBaseSlices,
          },
          {
            chartType: 'horizontalBar',
            title: 'Maiores Clientes por Investimento (LTV)',
            subtitle: 'Ranking das clientes com maior faturamento acumulado',
            items: topClientsBars,
          },
        ],
      },
      {
        kind: 'table',
        title: 'Clientes com Cadastro Completo',
        columns: [
          'Nome Completo',
          'Telefone',
          'Status',
          'Atend.',
          'Última Visita',
          'Total Gasto',
          'Pendente',
        ],
        rightAlignedColumns: [3, 5, 6],
        emptyMessage: 'Nenhuma cliente listada no filtro atual.',
        rows: clients.map((c) => [
          safeText(c.fullName),
          safeText(c.phone),
          c.activityStatus === 'active' ? 'Ativa' : 'Inativa',
          `${c.completedAppointments}/${c.totalAppointments}`,
          c.lastVisitDate ? formatDateBR(c.lastVisitDate) : 'Sem visitas',
          formatPriceBRL(c.totalSpent),
          formatPriceBRL(c.totalPending),
        ]),
        summaryRow: [
          'TOTAIS',
          `${clients.length} clientes`,
          '',
          '',
          '',
          formatPriceBRL(totalSpent),
          formatPriceBRL(totalPending),
        ],
      },
      ...(preRegistered.length > 0
        ? [
            {
              kind: 'table' as const,
              title: 'Pré-Cadastros Pendentes de Ativação',
              columns: ['Primeiro Nome', 'Canal', 'Telefone / Contato', 'Criado em'],
              rows: preRegistered.map((p) => [
                safeText(p.firstName),
                p.contactChannel === 'instagram' ? 'Instagram Direct' : 'WhatsApp',
                safeText(p.phone, 'Via Direct do Instagram'),
                formatManausDateTimeBR(p.createdAt),
              ]),
            },
          ]
        : []),
    ],
  };
}

export function buildCrmClientDossierPdfSpec(
  client: CrmClientSummary,
  detail: AdminClientDetailPayload | null,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const appointments = detail?.appointments ?? [];
  const payments = detail?.payments ?? [];
  const notes = detail?.notes ?? [];

  return {
    filename: `ficha-cliente-${sanitizeFileSlug(client.fullName)}-${todayIso}.pdf`,
    categoryBadge: 'FICHA DE CLIENTE · CRM',
    title: client.fullName,
    subtitle: `Dossiê completo de relacionamento · Emitido em ${formatDateBR(todayIso)}`,
    protocol: buildProtocol('CLI', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'portrait',
    kpis: [
      {
        label: 'Status da Conta',
        value: client.activityStatus === 'active' ? 'Ativa' : 'Inativa',
        helper: client.lastVisitDate
          ? `Última visita: ${formatDateBR(client.lastVisitDate)}`
          : 'Sem visita recente',
        tone: client.activityStatus === 'active' ? 'emerald' : 'amber',
      },
      {
        label: 'Atendimentos',
        value: String(client.totalAppointments),
        helper: `${client.completedAppointments} concluídos`,
        tone: 'dark',
      },
      {
        label: 'Total Investido',
        value: formatPriceBRL(client.totalSpent),
        helper: 'Histórico confirmado',
        tone: 'gold',
      },
      {
        label: 'Saldo Pendente',
        value: formatPriceBRL(client.totalPending),
        helper: 'Em aberto',
        tone: client.totalPending > 0 ? 'red' : 'emerald',
      },
    ],
    sections: [
      {
        kind: 'keyValue',
        title: 'Dados Cadastrais',
        items: [
          { label: 'Nome Completo', value: safeText(client.fullName) },
          { label: 'Telefone / WhatsApp', value: safeText(client.phone) },
          { label: 'E-mail', value: safeText(client.email) },
          { label: 'CPF', value: safeText(client.cpf) },
          {
            label: 'Cliente desde',
            value: formatDateBR(toStudioIsoDate(client.createdAt)),
          },
          {
            label: 'Anotações Privadas',
            value: String(notes.length),
          },
        ],
      },
      {
        kind: 'table',
        title: 'Histórico de Atendimentos',
        columns: ['Data', 'Horário', 'Serviço', 'Status', 'Valor'],
        rightAlignedColumns: [4],
        emptyMessage: 'Nenhum atendimento registrado para esta cliente.',
        rows: appointments.map((a) => [
          formatDateBR(a.scheduledDate),
          formatTimeShort(a.startTime),
          safeText(a.serviceName),
          APPOINTMENT_STATUS_LABELS[a.status] ?? a.status,
          formatPriceBRL(a.price),
        ]),
      },
      {
        kind: 'table',
        title: 'Pagamentos e Recibos',
        columns: ['Data', 'Serviço', 'Forma', 'Tipo', 'Pago', 'Pendente'],
        rightAlignedColumns: [4, 5],
        emptyMessage: 'Nenhum pagamento lançado para esta cliente.',
        rows: payments.map((p) => [
          p.paidAt
            ? formatDateBR(toStudioIsoDate(p.paidAt))
            : p.dueDate
              ? `Comb. ${formatDateBR(toStudioIsoDate(p.dueDate))}`
              : '—',
          safeText(p.serviceName, 'Atendimento'),
          formatPaymentMethodLabel(p.method),
          PAYMENT_TYPE_LABELS[p.paymentType] ?? p.paymentType,
          formatPriceBRL(p.amountPaid),
          formatPriceBRL(p.amountPending),
        ]),
      },
      ...(notes.length > 0
        ? [
            {
              kind: 'table' as const,
              title: 'Anotações Privadas do Estúdio',
              columns: ['Data', 'Destaque', 'Observação'],
              rows: notes.map((n) => [
                formatDateBR(toStudioIsoDate(n.createdAt)),
                n.isPinned ? 'Fixada' : 'Normal',
                safeText(n.noteText),
              ]),
            },
          ]
        : []),
    ],
  };
}

// ============================================================================
// 4. LIVRO CAIXA CONTÁBIL (SUBSTITUI CSV COMPLETAMENTE)
// ============================================================================

export function buildCashFlowLedgerPdfSpec(
  params: {
    readonly selectedDate: string;
    readonly dailySummary: DailyCashSummary;
    readonly overallSummary?: ConsolidatedCashSummary;
    readonly forecastSummary?: ForecastRevenueSummary;
    readonly paymentBreakdown: { readonly pix: number; readonly cash: number; readonly card: number };
    readonly payments: readonly PaymentRecord[];
    readonly transactions: readonly CashTransactionRecord[];
    readonly scope: 'day' | 'all';
  },
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  interface LedgerEntry {
    readonly dateIso: string;
    readonly sortKey: string;
    readonly protocol: string;
    readonly nature: 'Receita' | 'Despesa';
    readonly category: string;
    readonly history: string;
    readonly methodLabel: string;
    readonly credit: number;
    readonly debit: number;
    readonly receivable: number;
  }

  const filterDate = params.scope === 'day' ? params.selectedDate : undefined;
  const dedupedTransactions = filterNonMirroredCashTransactions(
    params.transactions,
    params.payments,
  );
  const entries: LedgerEntry[] = [];

  for (const p of params.payments) {
    if (p.status === 'refunded') continue;
    const dateIso = p.paidAt
      ? toStudioIsoDate(p.paidAt)
      : p.dueDate
        ? toStudioIsoDate(p.dueDate)
        : '';
    if (filterDate && dateIso !== filterDate) continue;
    const hasSettledValue =
      p.amountPaid > 0 && (Boolean(p.paidAt) || p.status === 'paid' || p.paymentType !== 'deferred');
    entries.push({
      dateIso,
      sortKey: p.paidAt ?? `${dateIso}T00:00:00.000Z`,
      protocol: p.bookingCode
        ? `#${p.bookingCode}`
        : `PG-${p.id.slice(0, 8).toUpperCase()}`,
      nature: 'Receita',
      category: `Serviços (${PAYMENT_TYPE_LABELS[p.paymentType]})`,
      history: `${p.clientName ?? 'Cliente'} — ${p.serviceName ?? 'Atendimento'}`,
      methodLabel: formatPaymentMethodLabel(p.method),
      credit: hasSettledValue ? roundMoney(p.amountPaid) : 0,
      debit: 0,
      receivable: p.status === 'pending' ? roundMoney(p.amountPending) : 0,
    });
  }

  for (const tx of dedupedTransactions) {
    if (filterDate && tx.transactionDate !== filterDate) continue;
    const isIncome = tx.type === 'income';
    entries.push({
      dateIso: tx.transactionDate,
      sortKey: tx.createdAt || `${tx.transactionDate}T00:00:00.000Z`,
      protocol: `CX-${tx.id.slice(0, 8).toUpperCase()}`,
      nature: isIncome ? 'Receita' : 'Despesa',
      category: tx.category,
      history: tx.description,
      methodLabel: 'Caixa Manual',
      credit: isIncome ? roundMoney(tx.amount) : 0,
      debit: isIncome ? 0 : roundMoney(tx.amount),
      receivable: 0,
    });
  }

  entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  let runningBalance = 0;
  let totalCredit = 0;
  let totalDebit = 0;
  let totalReceivable = 0;

  const rows = entries.map((e) => {
    runningBalance = roundMoney(runningBalance + e.credit - e.debit);
    totalCredit = roundMoney(totalCredit + e.credit);
    totalDebit = roundMoney(totalDebit + e.debit);
    totalReceivable = roundMoney(totalReceivable + e.receivable);
    return [
      formatDateBR(e.dateIso),
      e.protocol,
      e.nature,
      e.category,
      e.history,
      e.methodLabel,
      e.credit > 0 ? formatPriceBRL(e.credit) : '—',
      e.debit > 0 ? formatPriceBRL(e.debit) : '—',
      formatPriceBRL(runningBalance),
    ];
  });

  const activeSummary =
    params.scope === 'all' && params.overallSummary
      ? params.overallSummary
      : params.dailySummary;

  const methodsTotal = roundMoney(
    params.paymentBreakdown.pix +
      params.paymentBreakdown.cash +
      params.paymentBreakdown.card,
  );
  const methodsBase = methodsTotal > 0 ? methodsTotal : 1;
  const cashMethodSlices: PdfDonutSlice[] = [
    {
      label: 'Pix',
      value: params.paymentBreakdown.pix,
      formattedValue: formatPriceBRL(params.paymentBreakdown.pix),
      sharePct: Math.round((params.paymentBreakdown.pix / methodsBase) * 100),
      tone: 'gold',
    },
    {
      label: 'Cartão',
      value: params.paymentBreakdown.card,
      formattedValue: formatPriceBRL(params.paymentBreakdown.card),
      sharePct: Math.round((params.paymentBreakdown.card / methodsBase) * 100),
      tone: 'charcoal',
    },
    {
      label: 'Dinheiro',
      value: params.paymentBreakdown.cash,
      formattedValue: formatPriceBRL(params.paymentBreakdown.cash),
      sharePct: Math.round((params.paymentBreakdown.cash / methodsBase) * 100),
      tone: 'emerald',
    },
  ];
  const cashOverviewBars: PdfHorizontalBarItem[] = [
    {
      label: 'Entradas Totais',
      value: activeSummary.totalIncome,
      formattedValue: formatPriceBRL(activeSummary.totalIncome),
      tone: 'emerald',
    },
    {
      label: 'Saídas / Despesas',
      value: activeSummary.totalExpense,
      formattedValue: formatPriceBRL(activeSummary.totalExpense),
      tone: 'red',
    },
    {
      label: 'Saldo em Caixa',
      value: Math.max(0, activeSummary.balance),
      formattedValue: formatPriceBRL(activeSummary.balance),
      tone: 'gold',
    },
    {
      label: 'A Receber (Pendente)',
      value: activeSummary.pendingTotal,
      formattedValue: formatPriceBRL(activeSummary.pendingTotal),
      tone: 'amber',
    },
    ...(params.forecastSummary
      ? [
          {
            label: 'Receita Prevista (Agenda)',
            value: params.forecastSummary.forecastRevenue,
            formattedValue: formatPriceBRL(params.forecastSummary.forecastRevenue),
            helper: params.forecastSummary.lastAppointmentDate
              ? `Até ${formatDateBR(params.forecastSummary.lastAppointmentDate)}`
              : undefined,
            tone: 'slate' as const,
          },
        ]
      : []),
  ];

  return {
    filename: `livro-caixa-${params.selectedDate}.pdf`,
    categoryBadge: 'LIVRO CAIXA CONTÁBIL',
    title: 'Demonstrativo Oficial de Fluxo de Caixa',
    subtitle:
      params.scope === 'day'
        ? `Movimentação contábil do dia ${formatDateBR(params.selectedDate)}`
        : `Extrato consolidado completo de caixa · Base ${formatDateBR(params.selectedDate)}`,
    protocol: buildProtocol('CXA', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Entradas Totais',
        value: formatPriceBRL(activeSummary.totalIncome),
        helper: `Pagamentos: ${formatPriceBRL(activeSummary.paymentsIncome)}`,
        tone: 'emerald',
      },
      {
        label: 'Saídas / Despesas',
        value: formatPriceBRL(activeSummary.totalExpense),
        helper: 'Lançamentos de saída',
        tone: 'red',
      },
      {
        label: params.scope === 'all' ? 'Saldo em Caixa' : 'Saldo Líquido do Dia',
        value: formatPriceBRL(activeSummary.balance),
        helper: 'Entradas menos saídas',
        tone: 'gold',
      },
      {
        label: 'A Receber (Pendente)',
        value: formatPriceBRL(activeSummary.pendingTotal),
        helper: 'Saldos em aberto',
        tone: activeSummary.pendingTotal > 0 ? 'amber' : 'dark',
      },
    ],
    sections: [
      {
        kind: 'chartRow',
        heightMm: 56,
        charts: [
          {
            chartType: 'donut',
            title: 'Recebimentos por Meio de Pagamento',
            subtitle: 'Participação de Pix, Cartão e Dinheiro',
            centerLabel: 'Recebido',
            centerValue: formatPriceBRL(methodsTotal),
            slices: cashMethodSlices,
          },
          {
            chartType: 'horizontalBar',
            title: 'Comparativo Financeiro do Caixa',
            subtitle: 'Entradas, saídas, saldo líquido, pendências e previsão',
            items: cashOverviewBars,
          },
        ],
      },
      {
        kind: 'keyValue',
        title: `Conciliação por Forma de Pagamento (${
          params.scope === 'all' ? 'Caixa Completo' : formatDateBR(params.selectedDate)
        })`,
        items: [
          { label: 'Pix Recebido', value: formatPriceBRL(params.paymentBreakdown.pix) },
          { label: 'Dinheiro Recebido', value: formatPriceBRL(params.paymentBreakdown.cash) },
          { label: 'Cartão Recebido', value: formatPriceBRL(params.paymentBreakdown.card) },
          {
            label: 'Entradas Manuais de Caixa',
            value: formatPriceBRL(activeSummary.manualIncome),
          },
        ],
      },
      ...(params.forecastSummary
        ? [
            {
              kind: 'keyValue' as const,
              title: 'Receita Prevista da Agenda (informativo — não somado ao caixa)',
              items: [
                {
                  label: 'Receita Prevista',
                  value: formatPriceBRL(params.forecastSummary.forecastRevenue),
                },
                {
                  label: 'Horizonte da Agenda',
                  value: params.forecastSummary.lastAppointmentDate
                    ? `Até ${formatDateBR(params.forecastSummary.lastAppointmentDate)}`
                    : 'Sem agendamentos ativos',
                },
                {
                  label: 'Atendimentos Considerados',
                  value: `${params.forecastSummary.appointmentsCount}`,
                },
              ],
            },
          ]
        : []),
      {
        kind: 'table',
        title: 'Partidas Contábeis e Saldo Acumulado',
        columns: [
          'Data',
          'Protocolo',
          'Natureza',
          'Categoria',
          'Histórico',
          'Forma',
          'Entrada',
          'Saída',
          'Saldo Acum.',
        ],
        rightAlignedColumns: [6, 7, 8],
        emptyMessage:
          'Nenhuma movimentação financeira registrada para o filtro selecionado.',
        rows,
        summaryRow: [
          'TOTAIS',
          `${entries.length} lanç.`,
          '',
          '',
          totalReceivable > 0
            ? `A receber: ${formatPriceBRL(totalReceivable)}`
            : 'Fechamento conciliado',
          '',
          formatPriceBRL(totalCredit),
          formatPriceBRL(totalDebit),
          formatPriceBRL(runningBalance),
        ],
      },
    ],
  };
}

// ============================================================================
// 5. RELATÓRIOS GERENCIAIS CONSOLIDADOS (SUBSTITUI CSV COMPLETAMENTE)
// ============================================================================

export function buildConsolidatedReportPdfSpec(
  report: ConsolidatedReportSummary,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const marginPct =
    report.totalRevenue > 0
      ? Math.round((report.netBalance / report.totalRevenue) * 100)
      : 0;
  const topService = report.topServices[0];
  const topMethod = report.paymentMethods[0];

  const insights: string[] = [
    `Receita bruta consolidada de ${formatPriceBRL(report.totalRevenue)} com despesas de ${formatPriceBRL(report.totalExpense)}, resultando em saldo líquido de ${formatPriceBRL(report.netBalance)} (margem aproximada de ${marginPct}%).`,
    `Volume operacional: ${report.totalAppointments} atendimentos registrados no período, sendo ${report.completedAppointments} concluídos e ticket médio de ${formatPriceBRL(report.averageTicket)}.`,
  ];

  if (topService) {
    insights.push(
      `Serviço líder do período: ${topService.serviceName} (${topService.count} atendimentos · ${formatPriceBRL(topService.revenue)} · ${topService.sharePct}% da receita).`,
    );
  }
  if (topMethod && topMethod.total > 0) {
    insights.push(
      `Meio de pagamento predominante: ${topMethod.label} representando ${topMethod.sharePct}% dos recebimentos (${formatPriceBRL(topMethod.total)}).`,
    );
  }

  return {
    filename: `relatorio-${report.period}-${report.endDate}.pdf`,
    categoryBadge: `RELATÓRIO ${report.periodLabel.toUpperCase()}`,
    title: `Relatório Gerencial Consolidado — ${report.periodLabel}`,
    subtitle: `Período analisado: ${formatDateBR(report.startDate)} a ${formatDateBR(report.endDate)}`,
    protocol: buildProtocol('REL', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Receita Bruta',
        value: formatPriceBRL(report.totalRevenue),
        helper: `${report.totalAppointments} atendimentos`,
        tone: 'gold',
      },
      {
        label: 'Despesas do Período',
        value: formatPriceBRL(report.totalExpense),
        helper: 'Saídas de caixa',
        tone: 'red',
      },
      {
        label: 'Resultado Líquido',
        value: formatPriceBRL(report.netBalance),
        helper: `Margem: ${marginPct}%`,
        tone: report.netBalance >= 0 ? 'emerald' : 'red',
      },
      {
        label: 'Ticket Médio',
        value: formatPriceBRL(report.averageTicket),
        helper: `${report.completedAppointments} concluídos`,
        tone: 'dark',
      },
    ],
    sections: [
      {
        kind: 'insights',
        title: 'Análise Executiva Inteligente',
        bullets: insights,
        tone: 'gold',
      },
      {
        kind: 'chart',
        heightMm: 62,
        chart: {
          chartType: 'groupedBarLine',
          title: `Evolução Financeira — ${report.periodLabel}`,
          subtitle: 'Comparativo de Receita Bruta, Despesas e tendência do Saldo Líquido por faixa',
          seriesALabel: 'Receita',
          seriesATone: 'gold',
          seriesBLabel: 'Despesa',
          seriesBTone: 'red',
          lineLabel: 'Saldo Líquido',
          lineTone: 'emerald',
          valueFormat: 'currency',
          points: report.buckets.map((b) => ({
            label: b.label,
            valueA: b.revenue,
            valueB: b.expense,
            lineValue: Math.max(0, b.net),
          })),
        },
      },
      {
        kind: 'chartRow',
        heightMm: 56,
        charts: [
          {
            chartType: 'donut',
            title: 'Recebimentos por Meio de Pagamento',
            subtitle: 'Participação percentual de cada forma de pagamento',
            centerLabel: 'Recebido',
            centerValue: formatPriceBRL(report.totalPaymentsRevenue),
            slices: report.paymentMethods.map((m, idx) => ({
              label: m.label,
              value: m.total,
              formattedValue: formatPriceBRL(m.total),
              sharePct: m.sharePct,
              tone: idx === 0 ? 'gold' : idx === 1 ? 'charcoal' : 'emerald',
            })),
          },
          {
            chartType: 'horizontalBar',
            title: 'Serviços de Maior Faturamento',
            subtitle: 'Ranking dos procedimentos líderes em receita no período',
            items: report.topServices.slice(0, 6).map((s) => ({
              label: s.serviceName,
              value: s.revenue,
              formattedValue: formatPriceBRL(s.revenue),
              helper: `${s.count}x · ${s.sharePct}%`,
              tone: 'gold',
            })),
          },
        ],
      },
      {
        kind: 'table',
        title: 'Evolução Financeira por Faixa do Período',
        columns: ['Faixa', 'Intervalo', 'Atendimentos', 'Receita', 'Despesa', 'Saldo Líquido'],
        rightAlignedColumns: [2, 3, 4, 5],
        rows: report.buckets.map((b) => [
          b.label,
          b.fullLabel,
          String(b.appointmentsCount),
          formatPriceBRL(b.revenue),
          formatPriceBRL(b.expense),
          formatPriceBRL(b.net),
        ]),
        summaryRow: [
          'TOTAL',
          `${formatDateBR(report.startDate)} a ${formatDateBR(report.endDate)}`,
          String(report.totalAppointments),
          formatPriceBRL(report.totalRevenue),
          formatPriceBRL(report.totalExpense),
          formatPriceBRL(report.netBalance),
        ],
      },
      {
        kind: 'table',
        title: 'Ranking de Serviços Mais Rentáveis',
        columns: ['Serviço', 'Qtd.', 'Receita Consolidada', 'Participação'],
        rightAlignedColumns: [1, 2, 3],
        emptyMessage: 'Nenhum serviço contabilizado no período.',
        rows: report.topServices.slice(0, 12).map((s) => [
          s.serviceName,
          String(s.count),
          formatPriceBRL(s.revenue),
          `${s.sharePct}%`,
        ]),
      },
      {
        kind: 'table',
        title: 'Distribuição por Forma de Pagamento',
        columns: ['Forma de Pagamento', 'Lançamentos', 'Total Recebido', 'Participação'],
        rightAlignedColumns: [1, 2, 3],
        rows: report.paymentMethods.map((m) => [
          m.label,
          String(m.count),
          formatPriceBRL(m.total),
          `${m.sharePct}%`,
        ]),
      },
      {
        kind: 'table',
        title: 'Detalhamento Consolidado de Atendimentos',
        columns: [
          'Data',
          'Hora',
          'Código',
          'Cliente',
          'Serviço',
          'Status',
          'Forma',
          'Valor',
          'Recebido',
          'Pendente',
        ],
        rightAlignedColumns: [7, 8, 9],
        emptyMessage: 'Nenhum atendimento registrado neste intervalo.',
        rows: report.rows.map((r) => [
          formatDateBR(r.date),
          r.startTime ? formatTimeShort(r.startTime) : '—',
          r.bookingCode ? `#${r.bookingCode}` : '—',
          safeText(r.clientName, 'Cliente'),
          safeText(r.serviceName),
          safeText(r.statusLabel),
          safeText(r.paymentMethodLabel),
          formatPriceBRL(r.servicePrice),
          formatPriceBRL(r.amountPaid),
          formatPriceBRL(r.amountPending),
        ]),
      },
    ],
  };
}

// ============================================================================
// 6. CONTROLE DE ESTOQUE & REPOSIÇÃO INTELIGENTE
// ============================================================================

const MOVEMENT_TYPE_LABELS: Record<InventoryMovementType, string> = {
  in: 'Entrada',
  out: 'Saída',
  adjustment: 'Ajuste',
};

export function buildInventoryPdfSpec(
  items: readonly InventoryItemRecord[],
  movements: readonly InventoryMovementRecord[],
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const summary = computeInventorySummary(items);
  const criticalItems = items.filter((item) => {
    const st = getStockStatus(item.quantity, item.minQuantity);
    return st === 'critical' || st === 'low';
  });

  const insights: string[] = [
    `Inventário composto por ${summary.totalItems} produtos ativos (${summary.totalUnits} unidades no total), avaliado em ${formatPriceBRL(summary.totalStockValue)}.`,
  ];
  if (summary.criticalCount > 0 || summary.lowCount > 0) {
    insights.push(
      `Atenção: ${summary.criticalCount} item(ns) em nível crítico e ${summary.lowCount} em atenção precisam de acompanhamento ou reposição.`,
    );
  } else {
    insights.push(
      'Todos os insumos encontram-se em nível saudável acima do mínimo configurado.',
    );
  }

  const stockTotalItems = Math.max(1, summary.totalItems);
  const inventoryHealthSlices: PdfDonutSlice[] = [
    {
      label: 'Saudável',
      value: summary.okCount,
      formattedValue: `${summary.okCount} itens`,
      sharePct: Math.round((summary.okCount / stockTotalItems) * 100),
      tone: 'emerald',
    },
    {
      label: 'Atenção',
      value: summary.lowCount,
      formattedValue: `${summary.lowCount} itens`,
      sharePct: Math.round((summary.lowCount / stockTotalItems) * 100),
      tone: 'amber',
    },
    {
      label: 'Crítico',
      value: summary.criticalCount,
      formattedValue: `${summary.criticalCount} itens`,
      sharePct: Math.round((summary.criticalCount / stockTotalItems) * 100),
      tone: 'red',
    },
  ];
  const categoryValueMap = new Map<string, { value: number; units: number }>();
  for (const item of items) {
    const cat = safeText(item.category, 'Geral');
    const prev = categoryValueMap.get(cat) ?? { value: 0, units: 0 };
    prev.value = roundMoney(prev.value + (Number(item.quantity) || 0) * (Number(item.unitCost) || 0));
    prev.units += Number(item.quantity) || 0;
    categoryValueMap.set(cat, prev);
  }
  const inventoryCategoryBars: PdfHorizontalBarItem[] = Array.from(categoryValueMap.entries())
    .sort((a, b) => b[1].value - a[1].value)
    .slice(0, 6)
    .map(([cat, info]) => ({
      label: cat,
      value: info.value,
      formattedValue: formatPriceBRL(info.value),
      helper: `${info.units} un.`,
      tone: 'gold',
    }));

  return {
    filename: `estoque-estudio-${todayIso}.pdf`,
    categoryBadge: 'CONTROLE DE ESTOQUE',
    title: 'Relatório de Inventário e Reposição de Insumos',
    subtitle: `Posição atualizada do estoque em ${formatDateBR(todayIso)}`,
    protocol: buildProtocol('EST', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Produtos Cadastrados',
        value: String(summary.totalItems),
        helper: `${summary.totalUnits} unidades totais`,
        tone: 'dark',
      },
      {
        label: 'Em Alerta / Crítico',
        value: String(summary.criticalCount),
        helper: `${summary.lowCount} em atenção`,
        tone: summary.criticalCount > 0 ? 'amber' : 'emerald',
      },
      {
        label: 'Estoque Saudável',
        value: String(summary.okCount),
        helper: 'Acima do mínimo',
        tone: 'emerald',
      },
      {
        label: 'Valor Total em Estoque',
        value: formatPriceBRL(summary.totalStockValue),
        helper: 'Custo unitário × saldo',
        tone: 'gold',
      },
    ],
    sections: [
      {
        kind: 'insights',
        title: 'Diagnóstico de Reposição',
        bullets: insights,
        tone: summary.criticalCount > 0 ? 'amber' : 'gold',
      },
      {
        kind: 'chartRow',
        heightMm: 56,
        charts: [
          {
            chartType: 'donut',
            title: 'Saúde do Inventário',
            subtitle: 'Distribuição dos produtos por faixa de reposição',
            centerLabel: 'Itens',
            centerValue: String(summary.totalItems),
            slices: inventoryHealthSlices,
          },
          {
            chartType: 'horizontalBar',
            title: 'Capital Alocado por Categoria',
            subtitle: 'Valor financeiro em estoque por grupo de insumos',
            items: inventoryCategoryBars,
          },
        ],
      },
      ...(criticalItems.length > 0
        ? [
            {
              kind: 'table' as const,
              title: 'Lista Prioritária de Compras / Reposição',
              columns: [
                'Produto',
                'Categoria',
                'Fornecedor',
                'Atual',
                'Mínimo',
                'Sugestão Compra',
                'Custo Est.',
              ],
              rightAlignedColumns: [3, 4, 5, 6],
              rows: criticalItems.map((item) => {
                const targetQty = Math.max(item.minQuantity * 2, item.minQuantity + 2);
                const buyQty = Math.max(1, targetQty - item.quantity);
                const estCost = roundMoney(buyQty * item.unitCost);
                return [
                  item.name,
                  item.category,
                  safeText(item.supplier, 'Não informado'),
                  `${item.quantity} ${item.unit}`,
                  `${item.minQuantity} ${item.unit}`,
                  `+${buyQty} ${item.unit}`,
                  formatPriceBRL(estCost),
                ];
              }),
            },
          ]
        : []),
      {
        kind: 'table',
        title: 'Posição Completa do Estoque',
        columns: [
          'Produto',
          'Categoria',
          'SKU',
          'Saldo',
          'Mínimo',
          'Situação',
          'Custo Unit.',
          'Total',
        ],
        rightAlignedColumns: [3, 4, 6, 7],
        emptyMessage: 'Nenhum item cadastrado no estoque.',
        rows: items.map((item) => {
          const st = getStockStatus(item.quantity, item.minQuantity);
          return [
            item.name,
            item.category,
            safeText(item.sku),
            `${item.quantity} ${item.unit}`,
            `${item.minQuantity} ${item.unit}`,
            STOCK_STATUS_LABELS[st],
            formatPriceBRL(item.unitCost),
            formatPriceBRL(roundMoney(item.quantity * item.unitCost)),
          ];
        }),
        summaryRow: [
          'TOTAL GERAL',
          `${items.length} itens`,
          '',
          `${summary.totalUnits} un.`,
          '',
          '',
          '',
          formatPriceBRL(summary.totalStockValue),
        ],
      },
      ...(movements.length > 0
        ? [
            {
              kind: 'table' as const,
              title: 'Últimas Movimentações Registradas',
              columns: ['Data/Hora', 'Produto', 'Operação', 'Variação', 'Saldo Final', 'Motivo'],
              rightAlignedColumns: [3, 4],
              rows: movements.slice(0, 25).map((m) => [
                formatManausDateTimeBR(m.createdAt),
                m.itemName,
                MOVEMENT_TYPE_LABELS[m.type] ?? m.type,
                m.delta > 0 ? `+${m.delta}` : String(m.delta),
                String(m.newQuantity),
                safeText(m.reason),
              ]),
            },
          ]
        : []),
    ],
  };
}

// ============================================================================
// 7. ARQUIVOS DO SISTEMA & DOSSIÊ INDIVIDUAL
// ============================================================================

export function buildArchivesListPdfSpec(
  items: readonly ArchiveItem[],
  filterDescription: string,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const totalAmount = roundMoney(
    items.reduce((acc, item) => acc + (Number(item.amount) || 0), 0),
  );

  const archiveCatMap = new Map<string, { count: number; amount: number }>();
  for (const item of items) {
    const meta = getArchiveCategoryMeta(item.category);
    const prev = archiveCatMap.get(meta.shortLabel) ?? { count: 0, amount: 0 };
    prev.count += 1;
    prev.amount = roundMoney(prev.amount + (Number(item.amount) || 0));
    archiveCatMap.set(meta.shortLabel, prev);
  }
  const archiveBars: PdfHorizontalBarItem[] = Array.from(archiveCatMap.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 7)
    .map(([label, info]) => ({
      label,
      value: info.count,
      formattedValue: `${info.count} reg.`,
      helper: info.amount > 0 ? formatPriceBRL(info.amount) : undefined,
      tone: 'gold',
    }));

  return {
    filename: `arquivos-sistema-${todayIso}.pdf`,
    categoryBadge: 'ARQUIVOS & AUDITORIA',
    title: 'Relatório de Registros Arquivados',
    subtitle: filterDescription || `Histórico arquivado emitido em ${formatDateBR(todayIso)}`,
    protocol: buildProtocol('ARQ', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Registros Listados',
        value: String(items.length),
        helper: 'Filtro atual de arquivos',
        tone: 'dark',
      },
      {
        label: 'Valor Acumulado',
        value: formatPriceBRL(totalAmount),
        helper: 'Soma dos registros com valor',
        tone: 'gold',
      },
    ],
    sections: [
      {
        kind: 'chart',
        heightMm: 54,
        chart: {
          chartType: 'horizontalBar',
          title: 'Distribuição dos Arquivos por Categoria',
          subtitle: 'Volume de registros históricos e valores associados',
          items: archiveBars,
        },
      },
      {
        kind: 'table',
        title: 'Histórico Consolidado de Arquivos',
        columns: [
          'Categoria',
          'Título',
          'Cliente / Referência',
          'Data Ref.',
          'Arquivado em',
          'Valor',
          'Motivo',
        ],
        rightAlignedColumns: [5],
        emptyMessage: 'Nenhum registro arquivado encontrado neste filtro.',
        rows: items.map((item) => {
          const meta = getArchiveCategoryMeta(item.category);
          return [
            meta.shortLabel,
            safeText(item.title),
            safeText(item.clientLabel),
            item.referenceDate ? formatDateBR(toStudioIsoDate(item.referenceDate)) : '—',
            formatManausDateTimeBR(item.archivedAt),
            item.amount !== null ? formatPriceBRL(item.amount) : '—',
            safeText(item.archiveReason),
          ];
        }),
      },
    ],
  };
}

export function buildArchiveDossierPdfSpec(
  item: ArchiveItem,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const meta = getArchiveCategoryMeta(item.category);
  const lgpd = extractLgpdAccountDossier(
    item.payload,
    item.clientLabel || item.title,
    item.archiveReason,
  );
  const entries = formatPayloadEntries(item.payload);

  const sections: PdfSectionSpec[] = [
    {
      kind: 'keyValue',
      title: 'Metadados do Registro Arquivado',
      items: [
        { label: 'Categoria', value: meta.label },
        { label: 'Título', value: safeText(item.title) },
        { label: 'Cliente / Referência', value: safeText(item.clientLabel) },
        {
          label: 'Data de Referência',
          value: item.referenceDate
            ? formatDateBR(toStudioIsoDate(item.referenceDate))
            : '—',
        },
        { label: 'Arquivado em', value: formatManausDateTimeBR(item.archivedAt) },
        {
          label: 'Valor Associado',
          value: item.amount !== null ? formatPriceBRL(item.amount) : 'Não aplicável',
        },
        { label: 'Motivo', value: safeText(item.archiveReason) },
        { label: 'ID de Origem', value: safeText(item.sourceRecordId) },
      ],
    },
  ];

  if (item.category === 'client_account_deleted' && lgpd) {
    sections.push({
      kind: 'keyValue',
      title: 'Dossiê Anonimizado LGPD',
      items: [
        { label: 'Código Anonimizado', value: lgpd.anonymizedLabel },
        { label: 'Atendimentos Históricos', value: String(lgpd.totalAppointments) },
        { label: 'Atendimentos Concluídos', value: String(lgpd.completedCount) },
        { label: 'Total Movimentado', value: formatPriceBRL(lgpd.totalFinancial) },
      ],
    });
  }

  if (entries.length > 0) {
    sections.push({
      kind: 'table',
      title: 'Campos Registrados no Snapshot',
      columns: ['Campo', 'Valor'],
      rows: entries.map((e) => [e.label, e.value]),
    });
  }

  return {
    filename: `arquivo-${sanitizeFileSlug(item.title)}-${todayIso}.pdf`,
    categoryBadge: `ARQUIVO · ${meta.shortLabel.toUpperCase()}`,
    title: item.title,
    subtitle: `Dossiê individual de auditoria · Arquivado em ${formatManausDateTimeBR(item.archivedAt)}`,
    protocol: buildProtocol('DOC', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'portrait',
    sections,
  };
}

// ============================================================================
// 8. RECIBO OFICIAL DE PAGAMENTO (PDF VETORIAL AUTÊNTICO)
// ============================================================================

export function buildPaymentReceiptPdfSpec(
  receipt: PaymentReceiptData,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const paidDateIso = toStudioIsoDate(receipt.paidAt || receipt.issuedAt);
  const methodLabel =
    PAYMENT_METHOD_LABELS[receipt.paymentMethod] ?? receipt.paymentMethod;
  const typeLabel =
    PAYMENT_TYPE_LABELS[receipt.paymentType] ?? receipt.paymentType;
  const statusLabel =
    PAYMENT_STATUS_LABELS[receipt.paymentStatus] ?? receipt.paymentStatus;

  const appointmentWhen = receipt.appointmentDate
    ? `${formatDateBR(receipt.appointmentDate)}${receipt.appointmentTime ? ` às ${formatTimeShort(receipt.appointmentTime)}` : ''}`
    : 'Atendimento no estúdio';

  return {
    filename: `recibo-${sanitizeFileSlug(receipt.receiptCode)}.pdf`,
    categoryBadge: 'RECIBO OFICIAL DE PAGAMENTO',
    title: `Comprovante ${receipt.receiptCode}`,
    subtitle: `${receipt.studioName} · Nail Designer`,
    protocol: receipt.receiptCode,
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'portrait',
    kpis: [
      {
        label: 'Valor Pago',
        value: formatPriceBRL(receipt.amountPaid),
        helper: `${methodLabel} · ${typeLabel}`,
        tone: 'gold',
      },
      {
        label: 'Valor do Serviço',
        value: formatPriceBRL(receipt.totalServiceValue),
        helper: statusLabel,
        tone: 'dark',
      },
      {
        label: 'Saldo Restante',
        value: formatPriceBRL(receipt.amountPending),
        helper: receipt.amountPending <= 0 ? 'Totalmente quitado' : 'Pendente',
        tone: receipt.amountPending <= 0 ? 'emerald' : 'amber',
      },
    ],
    sections: [
      {
        kind: 'keyValue',
        title: 'Identificação do Comprovante',
        items: [
          { label: 'Código do Recibo', value: receipt.receiptCode },
          {
            label: 'Data do Pagamento',
            value: paidDateIso ? formatDateBR(paidDateIso) : formatStudioTimestampBR(now),
          },
          { label: 'Cliente', value: safeText(receipt.clientName) },
          { label: 'Telefone', value: safeText(receipt.clientPhone, 'Não informado') },
          { label: 'Serviço Realizado', value: safeText(receipt.serviceName) },
          { label: 'Data / Horário do Atendimento', value: appointmentWhen },
          {
            label: 'Código da Reserva',
            value: receipt.bookingCode ? `#${receipt.bookingCode}` : '—',
          },
          { label: 'Forma de Pagamento', value: `${methodLabel} (${typeLabel})` },
          { label: 'Situação', value: statusLabel },
          {
            label: 'Observações',
            value: safeText(receipt.notes, 'Sem observações adicionais.'),
          },
        ],
      },
      {
        kind: 'insights',
        title: 'Declaração de Quitação e Autenticidade',
        bullets: [
          `Recebemos de ${receipt.clientName} a importância de ${formatPriceBRL(receipt.amountPaid)} referente ao serviço "${receipt.serviceName}".`,
          receipt.amountPending > 0
            ? `Permanece saldo pendente de ${formatPriceBRL(receipt.amountPending)} para quitação posterior.`
            : 'Pagamento quitado integralmente, dando plena e geral quitação referente ao serviço descrito.',
          `Emitido eletronicamente por ${receipt.studioName}${receipt.studioWhatsapp ? ` · WhatsApp ${receipt.studioWhatsapp}` : ''}.`,
        ],
        tone: 'gold',
      },
    ],
    footerNote:
      'Documento digital com validade de comprovante de pagamento emitido pelo estúdio Mariane Quintiliano — Nail Designer.',
  };
}

// ============================================================================
// 9. CENTRAL DE PRIVACIDADE LGPD — PORTABILIDADE DA CLIENTE (SUBSTITUI JSON/CSV)
// ============================================================================

export function buildClientLgpdPdfSpec(
  payload: ClientPrivacyExportPayload,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);

  return {
    filename: `meus-dados-lgpd-${todayIso}.pdf`,
    categoryBadge: 'PORTABILIDADE LGPD · LEI 13.709/2018',
    title: 'Dossiê Completo de Dados Pessoais',
    subtitle: `Titular: ${payload.profile.fullName} · Relatório oficial de portabilidade`,
    protocol: buildProtocol('LGPD', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'portrait',
    kpis: [
      {
        label: 'Agendamentos',
        value: String(payload.appointments.length),
        helper: 'Histórico registrado',
        tone: 'dark',
      },
      {
        label: 'Recibos Pagos',
        value: String(payload.receipts.length),
        helper: 'Comprovantes financeiros',
        tone: 'gold',
      },
      {
        label: 'Cartão Fidelidade',
        value: `${payload.loyaltySummary.currentStamps}/${payload.loyaltySummary.stampsRequired}`,
        helper: `${payload.loyaltySummary.rewardsUnlocked} benefício(s) conquistado(s)`,
        tone: 'emerald',
      },
      {
        label: 'Avaliações',
        value: String(payload.reviews.length),
        helper: `${payload.consents.length} consentimento(s)`,
        tone: 'dark',
      },
    ],
    sections: [
      {
        kind: 'keyValue',
        title: 'Dados Pessoais da Titular',
        items: [
          { label: 'Nome Completo', value: safeText(payload.profile.fullName) },
          { label: 'E-mail', value: safeText(payload.profile.email) },
          { label: 'Telefone / WhatsApp', value: safeText(payload.profile.phone) },
          { label: 'CPF', value: safeText(payload.profile.cpf) },
          {
            label: 'Conta Criada em',
            value: payload.profile.createdAt
              ? formatManausDateTimeBR(payload.profile.createdAt)
              : '—',
          },
          {
            label: 'Total de Atendimentos Concluídos',
            value: String(payload.loyaltySummary.completedAppointments),
          },
        ],
      },
      {
        kind: 'table',
        title: 'Consentimentos LGPD Aceitos',
        columns: ['Documento / Termo', 'Versão', 'Data do Aceite', 'Status'],
        emptyMessage: 'Consentimento vinculado ao cadastro inicial.',
        rows: payload.consents.map((c) => [
          safeText(c.termsTitle),
          safeText(c.termsVersion),
          formatManausDateTimeBR(c.consentedAt),
          c.consentGiven ? 'Ativo' : 'Revogado',
        ]),
      },
      {
        kind: 'table',
        title: 'Histórico de Agendamentos',
        columns: ['Data', 'Horário', 'Serviço', 'Status', 'Valor', 'Código'],
        rightAlignedColumns: [4],
        emptyMessage: 'Nenhum agendamento encontrado em sua conta.',
        rows: payload.appointments.map((a) => [
          formatDateBR(a.scheduledDate),
          formatTimeShort(a.startTime),
          safeText(a.serviceName),
          translateStatusLabel(a.status),
          formatPriceBRL(a.price),
          a.bookingCode ? `#${a.bookingCode}` : '—',
        ]),
      },
      {
        kind: 'table',
        title: 'Recibos de Pagamento',
        columns: ['Data', 'Serviço', 'Forma', 'Valor Pago', 'Saldo Restante'],
        rightAlignedColumns: [3, 4],
        emptyMessage: 'Nenhum recibo pago registrado.',
        rows: payload.receipts.map((r) => [
          r.paidAt ? formatDateBR(toStudioIsoDate(r.paidAt)) : '—',
          safeText(r.serviceName),
          r.method
            ? (PAYMENT_METHOD_LABELS[r.method as keyof typeof PAYMENT_METHOD_LABELS] ?? r.method)
            : 'A definir',
          formatPriceBRL(r.amountPaid),
          formatPriceBRL(r.amountPending),
        ]),
      },
      {
        kind: 'table',
        title: 'Avaliações Enviadas',
        columns: ['Data', 'Serviço', 'Nota', 'Depoimento'],
        emptyMessage: 'Nenhuma avaliação enviada até o momento.',
        rows: payload.reviews.map((rev) => [
          formatDateBR(toStudioIsoDate(rev.createdAt)),
          safeText(rev.serviceName),
          `${rev.rating}/5 estrelas`,
          safeText(rev.testimonial, 'Sem comentário'),
        ]),
      },
    ],
    footerNote:
      'Relatório emitido em cumprimento ao Art. 18 da LGPD (Lei nº 13.709/2018) — Portabilidade e acesso aos dados pessoais.',
  };
}

// ============================================================================
// 10. SALVAGUARDA OPERACIONAL EXCLUSIVA DA PROPRIETÁRIA (SUBSTITUI JSON)
// ============================================================================

export function buildOwnerBackupPdfSpec(
  backup: OwnerBackupPayload,
  now: Date = new Date(),
): StudioPdfDocumentSpec {
  const todayIso = getLocalIsoDate(now);
  const totalRecords = Object.values(backup.tableCounts).reduce(
    (acc, n) => acc + (Number(n) || 0),
    0,
  );

  const TABLE_LABELS: Record<string, string> = {
    profiles: 'Clientes e Perfis',
    pre_registered_clients: 'Pré-Cadastros',
    services: 'Serviços do Catálogo',
    appointments: 'Agendamentos',
    payments: 'Pagamentos e Recibos',
    cash_transactions: 'Livro Caixa Manual',
    inventory_items: 'Itens de Estoque',
    inventory_movements: 'Movimentações de Estoque',
    client_reviews: 'Avaliações de Clientes',
    system_archives: 'Arquivos do Sistema',
  };

  const countRows = Object.entries(backup.tableCounts).map(([table, count]) => [
    TABLE_LABELS[table] ?? table,
    String(count),
  ]);

  const readArray = (key: string): Record<string, unknown>[] => {
    const val = backup.tables[key];
    return Array.isArray(val) ? (val as Record<string, unknown>[]) : [];
  };

  const clients = readArray('profiles');
  const services = readArray('services');
  const appointments = readArray('appointments');
  const payments = readArray('payments');
  const cashTx = readArray('cash_transactions');
  const inventory = readArray('inventory_items');

  const sections: PdfSectionSpec[] = [
    {
      kind: 'insights',
      title: 'Certificado de Salvaguarda Segura',
      bullets: [
        `Exportado por ${backup.exportedBy.fullName} em ${formatManausDateTimeBR(backup.exportedAt)}.`,
        `Total consolidado de ${totalRecords} registros operacionais sanitizados em ${countRows.length} módulos do estúdio.`,
        'Segurança: senhas, tokens, hashes de sessão e chaves privadas são removidos automaticamente antes da geração do documento.',
      ],
      tone: 'gold',
    },
    {
      kind: 'table',
      title: 'Inventário Geral das Tabelas Operacionais',
      columns: ['Módulo / Tabela Operacional', 'Registros'],
      rightAlignedColumns: [1],
      rows: countRows,
      summaryRow: ['TOTAL DE REGISTROS', String(totalRecords)],
    },
  ];

  if (clients.length > 0) {
    sections.push({
      kind: 'table',
      title: `Base de Perfis e Clientes (${clients.length})`,
      columns: ['Nome', 'Perfil', 'Telefone', 'E-mail'],
      rows: clients.slice(0, 150).map((c) => [
        safeText(c.full_name ?? c.fullName),
        safeText(c.role, 'client'),
        safeText(c.phone),
        safeText(c.email),
      ]),
    });
  }

  if (services.length > 0) {
    sections.push({
      kind: 'table',
      title: `Catálogo de Serviços (${services.length})`,
      columns: ['Serviço', 'Categoria', 'Duração', 'Preço', 'Ativo'],
      rightAlignedColumns: [2, 3],
      rows: services.slice(0, 120).map((s) => [
        safeText(s.name),
        safeText(s.category),
        `${Number(s.duration_minutes ?? s.durationMinutes ?? 0)} min`,
        formatPriceBRL(Number(s.price) || 0),
        s.is_active === false ? 'Não' : 'Sim',
      ]),
    });
  }

  if (appointments.length > 0) {
    sections.push({
      kind: 'table',
      title: `Agendamentos Registrados (${appointments.length})`,
      columns: ['Data', 'Horário', 'Serviço', 'Status', 'Valor', 'Código'],
      rightAlignedColumns: [4],
      rows: appointments.slice(0, 200).map((a) => [
        formatDateBR(toStudioIsoDate(String(a.scheduled_date ?? a.appointment_date ?? a.scheduledDate ?? ''))),
        formatTimeShort(String(a.start_time ?? a.startTime ?? '')),
        safeText(a.service_name ?? a.serviceName),
        translateStatusLabel(a.status),
        formatPriceBRL(Number(a.price ?? a.price_snapshot) || 0),
        safeText(a.booking_code ?? a.bookingCode),
      ]),
    });
  }

  if (payments.length > 0) {
    sections.push({
      kind: 'table',
      title: `Pagamentos Registrados (${payments.length})`,
      columns: ['Data', 'Forma', 'Tipo', 'Status', 'Pago', 'Pendente'],
      rightAlignedColumns: [4, 5],
      rows: payments.slice(0, 200).map((p) => {
        const methodKey = String(p.method ?? 'pix') as keyof typeof PAYMENT_METHOD_LABELS;
        const typeKey = String(p.payment_type ?? p.paymentType ?? 'full') as keyof typeof PAYMENT_TYPE_LABELS;
        const statusKey = String(p.status ?? 'paid') as keyof typeof PAYMENT_STATUS_LABELS;
        return [
          formatDateBR(toStudioIsoDate(String(p.paid_at ?? p.paidAt ?? ''))),
          PAYMENT_METHOD_LABELS[methodKey] ?? String(p.method ?? '—'),
          PAYMENT_TYPE_LABELS[typeKey] ?? String(p.payment_type ?? '—'),
          PAYMENT_STATUS_LABELS[statusKey] ?? String(p.status ?? '—'),
          formatPriceBRL(Number(p.amount_paid ?? p.amountPaid) || 0),
          formatPriceBRL(Number(p.amount_pending ?? p.amountPending) || 0),
        ];
      }),
    });
  }

  if (cashTx.length > 0) {
    sections.push({
      kind: 'table',
      title: `Lançamentos de Livro Caixa (${cashTx.length})`,
      columns: ['Data', 'Tipo', 'Categoria', 'Descrição', 'Valor'],
      rightAlignedColumns: [4],
      rows: cashTx.slice(0, 150).map((tx) => {
        const typeKey = String(tx.type ?? 'income') as keyof typeof CASH_TYPE_LABELS;
        return [
          formatDateBR(toStudioIsoDate(String(tx.transaction_date ?? tx.transactionDate ?? ''))),
          CASH_TYPE_LABELS[typeKey] ?? String(tx.type ?? '—'),
          safeText(tx.category),
          safeText(tx.description),
          formatPriceBRL(Number(tx.amount) || 0),
        ];
      }),
    });
  }

  if (inventory.length > 0) {
    sections.push({
      kind: 'table',
      title: `Inventário de Estoque (${inventory.length})`,
      columns: ['Produto', 'Categoria', 'Saldo', 'Mínimo', 'Custo Unit.'],
      rightAlignedColumns: [2, 3, 4],
      rows: inventory.slice(0, 120).map((i) => [
        safeText(i.name),
        safeText(i.category),
        `${Number(i.quantity) || 0} ${safeText(i.unit, 'un')}`,
        `${Number(i.min_quantity ?? i.minQuantity) || 0}`,
        formatPriceBRL(Number(i.unit_cost ?? i.unitCost) || 0),
      ]),
    });
  }

  return {
    filename: `salvaguarda-estudio-mariane-${todayIso}.pdf`,
    categoryBadge: 'SALVAGUARDA OPERACIONAL · PROPRIETÁRIA',
    title: 'Dossiê Completo de Salvaguarda do Estúdio',
    subtitle: `${backup.platform} · Backup executivo consolidado em PDF (${totalRecords} registros)`,
    protocol: buildProtocol('BKP', now),
    issuedAtLabel: formatStudioTimestampBR(now),
    orientation: 'landscape',
    kpis: [
      {
        label: 'Registros Salvos',
        value: String(totalRecords),
        helper: `${countRows.length} tabelas operacionais`,
        tone: 'gold',
      },
      {
        label: 'Clientes & Perfis',
        value: String(clients.length),
        helper: `${readArray('pre_registered_clients').length} pré-cadastros`,
        tone: 'dark',
      },
      {
        label: 'Agendamentos',
        value: String(appointments.length),
        helper: `${payments.length} pagamentos`,
        tone: 'emerald',
      },
      {
        label: 'Estoque & Arquivos',
        value: `${inventory.length} / ${readArray('system_archives').length}`,
        helper: 'Insumos e auditoria',
        tone: 'dark',
      },
    ],
    sections,
    footerNote:
      'Documento confidencial de salvaguarda operacional da Proprietária — Mariane Quintiliano Nail Designer.',
  };
}
