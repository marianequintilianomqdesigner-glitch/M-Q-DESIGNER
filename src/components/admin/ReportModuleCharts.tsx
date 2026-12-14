import { formatPriceBRL } from '../../utils/catalog';
import { formatDateBR, formatTimeShort, APPOINTMENT_STATUS_LABELS, toStudioIsoDate } from '../../utils/scheduling';
import {
  CASH_TYPE_LABELS,
  formatPaymentMethodLabel,
  PAYMENT_TYPE_LABELS,
  roundMoney,
  type CashTransactionRecord,
  type ConsolidatedCashSummary,
  type CrmClientSummary,
  type DailyCashSummary,
  type ForecastRevenueSummary,
  type PaymentRecord,
} from '../../utils/crmFinance';
import {
  computeInventorySummary,
  getStockStatus,
  STOCK_STATUS_LABELS,
  type InventoryItemRecord,
  type InventoryMovementRecord,
} from '../../utils/inventoryLogic';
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
} from '../../utils/loyaltyCampaigns';
import {
  formatManausDateTimeBR,
  getArchiveCategoryMeta,
} from '../../utils/archivesNotifications';
import type { ArchiveItem } from '../../services/archivesService';
import type { CatalogServiceItem } from '../../utils/catalog';
import type { AppointmentRecord, PreRegisteredClientRecord } from '../../utils/scheduling';
import type { ReportModuleId } from '../../utils/moduleReportsEngine';

export type VisualTone = 'gold' | 'emerald' | 'amber' | 'red' | 'slate' | 'neutral';

const TONE_HEX: Record<VisualTone, string> = {
  gold: '#D4AF55',
  emerald: '#34D399',
  amber: '#F59E0B',
  red: '#F87171',
  slate: '#A8A29E',
  neutral: '#E7D192',
};

const TONE_TEXT_CLASS: Record<VisualTone, string> = {
  gold: 'text-mq-gold',
  emerald: 'text-emerald-400',
  amber: 'text-amber-300',
  red: 'text-red-300',
  slate: 'text-mq-white',
  neutral: 'text-mq-white',
};

export interface KpiCardItem {
  readonly label: string;
  readonly value: string;
  readonly helper: string;
  readonly tone?: VisualTone;
}

export interface DonutSliceItem {
  readonly label: string;
  readonly value: number;
  readonly formattedValue: string;
  readonly sharePct: number;
  readonly tone: VisualTone;
}

export interface BarRowItem {
  readonly label: string;
  readonly value: number;
  readonly formattedValue: string;
  readonly helper?: string;
  readonly tone?: VisualTone;
}

export function ReportKpiStrip({ items }: { readonly items: readonly KpiCardItem[] }) {
  return (
    <section
      aria-label="Indicadores do módulo"
      className="grid shrink-0 grid-cols-2 gap-2.5 lg:grid-cols-4"
    >
      {items.map((kpi) => (
        <div
          key={kpi.label}
          className={`rounded-xl border bg-mq-charcoal p-3.5 ${
            kpi.tone === 'gold' ? 'border-mq-gold/45' : 'border-mq-border'
          }`}
        >
          <p className="truncate text-[11px] font-medium text-mq-muted">{kpi.label}</p>
          <p
            className={`mt-1.5 truncate font-mono text-base font-bold tabular-nums sm:text-lg lg:text-xl ${
              TONE_TEXT_CLASS[kpi.tone ?? 'neutral']
            }`}
          >
            {kpi.value}
          </p>
          <p className="mt-0.5 truncate text-[11px] leading-snug text-mq-muted">
            {kpi.helper}
          </p>
        </div>
      ))}
    </section>
  );
}

export function ReportDonutCard({
  title,
  subtitle,
  centerLabel,
  centerValue,
  slices,
  testId,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly centerLabel: string;
  readonly centerValue: string;
  readonly slices: readonly DonutSliceItem[];
  readonly testId?: string;
}) {
  const radius = 46;
  const circumference = 2 * Math.PI * radius;
  const total = slices.reduce((acc, s) => acc + Math.max(0, s.value), 0);
  let offset = 0;

  const segments = slices.map((s) => {
    const ratio = total > 0 ? Math.max(0, s.value) / total : 0;
    const dash = ratio * circumference;
    const seg = {
      ...s,
      color: TONE_HEX[s.tone],
      dasharray: `${dash.toFixed(2)} ${(circumference - dash).toFixed(2)}`,
      dashoffset: -offset,
    };
    offset += dash;
    return seg;
  });

  return (
    <div className="flex flex-col justify-between rounded-xl border border-mq-border bg-mq-charcoal p-4">
      <div>
        <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
          {title}
        </h2>
        <p className="mt-0.5 text-[11px] text-mq-muted">{subtitle}</p>
      </div>

      <div className="my-3 flex flex-col items-center gap-4 sm:flex-row sm:items-center">
        <svg
          data-testid={testId}
          viewBox="0 0 120 120"
          className="h-32 w-32 shrink-0"
          role="img"
          aria-label={title}
        >
          <circle
            cx="60"
            cy="60"
            r={radius}
            fill="none"
            stroke="#1C1C1C"
            strokeWidth="12"
          />
          {segments.map((seg) => (
            <circle
              key={seg.label}
              cx="60"
              cy="60"
              r={radius}
              fill="none"
              stroke={seg.color}
              strokeWidth="12"
              strokeDasharray={seg.dasharray}
              strokeDashoffset={seg.dashoffset}
              transform="rotate(-90 60 60)"
            />
          ))}
          <text
            x="60"
            y="55"
            textAnchor="middle"
            fill="#A8A29E"
            fontSize="7"
            letterSpacing="0.06em"
          >
            {centerLabel.toUpperCase()}
          </text>
          <text
            x="60"
            y="68"
            textAnchor="middle"
            fill="#F7F7F5"
            fontSize="9"
            fontWeight="700"
            fontFamily="ui-monospace, SFMono-Regular, monospace"
          >
            {centerValue}
          </text>
        </svg>

        <div className="w-full min-w-0 flex-1 space-y-1.5">
          {segments.map((seg) => (
            <div
              key={seg.label}
              className="flex items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs"
            >
              <span className="flex min-w-0 items-center gap-2 text-mq-white">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: seg.color }}
                />
                <span className="truncate">{seg.label}</span>
              </span>
              <span className="shrink-0 font-mono text-mq-gold tabular-nums">
                {seg.formattedValue}{' '}
                <span className="text-[10px] text-mq-muted">({seg.sharePct}%)</span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ReportHorizontalBarsCard({
  title,
  subtitle,
  items,
  emptyMessage = 'Nenhum registro disponível para exibir o comparativo.',
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly items: readonly BarRowItem[];
  readonly emptyMessage?: string;
}) {
  const maxVal = Math.max(1, ...items.map((i) => Math.max(0, i.value)));

  return (
    <div className="flex flex-col rounded-xl border border-mq-border bg-mq-charcoal p-4">
      <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
        {title}
      </h2>
      <p className="mt-0.5 text-[11px] text-mq-muted">{subtitle}</p>

      <div className="mt-3 space-y-2.5">
        {items.length === 0 ? (
          <p className="py-4 text-xs text-mq-muted">{emptyMessage}</p>
        ) : (
          items.slice(0, 6).map((item) => {
            const pct = Math.max(
              item.value > 0 ? 4 : 0,
              Math.round((Math.max(0, item.value) / maxVal) * 100),
            );
            const barColor = TONE_HEX[item.tone ?? 'gold'];
            return (
              <div key={item.label} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium text-mq-white">{item.label}</span>
                  <span className="shrink-0 font-mono text-mq-gold tabular-nums">
                    {item.formattedValue}
                    {item.helper ? (
                      <span className="text-[11px] text-mq-muted"> · {item.helper}</span>
                    ) : null}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-mq-black">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${pct}%`, backgroundColor: barColor }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export interface ModuleReportDatasets {
  readonly cash?: {
    readonly date: string;
    readonly dailySummary: DailyCashSummary;
    readonly overallSummary: ConsolidatedCashSummary;
    readonly forecastSummary?: ForecastRevenueSummary;
    readonly paymentBreakdown: { readonly pix: number; readonly cash: number; readonly card: number };
    readonly payments: readonly PaymentRecord[];
    readonly transactions: readonly CashTransactionRecord[];
  };
  readonly clients?: {
    readonly clients: readonly CrmClientSummary[];
    readonly preRegistered: readonly PreRegisteredClientRecord[];
  };
  readonly agenda?: {
    readonly appointments: readonly AppointmentRecord[];
  };
  readonly services?: {
    readonly services: readonly CatalogServiceItem[];
  };
  readonly inventory?: {
    readonly items: readonly InventoryItemRecord[];
    readonly movements: readonly InventoryMovementRecord[];
  };
  readonly loyalty?: {
    readonly config: LoyaltyProgramConfig;
    readonly campaigns: readonly PromotionalCampaignRecord[];
    readonly redemptions: readonly LoyaltyRedemptionRecord[];
    readonly clients: readonly AdminClientLoyaltyMetrics[];
  };
  readonly reviews?: {
    readonly reviews: readonly AdminReviewItem[];
    readonly summary: AdminReviewsSummary;
  };
  readonly goals?: {
    readonly monthKey: string;
    readonly progress: MonthlyGoalProgressSummary;
    readonly goals: readonly BusinessGoalRecord[];
  };
  readonly archives?: {
    readonly items: readonly ArchiveItem[];
  };
}

interface ReportModulePanelProps {
  readonly moduleId: Exclude<ReportModuleId, 'consolidated'>;
  readonly datasets: ModuleReportDatasets;
  readonly isDesktop: boolean;
}

function ResponsiveRecordsSection({
  title,
  count,
  columns,
  rows,
  emptyMessage,
  isDesktop,
}: {
  readonly title: string;
  readonly count: number;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly emptyMessage: string;
  readonly isDesktop: boolean;
}) {
  return (
    <section className="flex shrink-0 flex-col rounded-xl border border-mq-border bg-mq-charcoal p-4 pb-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
          {title} ({count})
        </h2>
        <span className="text-[11px] text-mq-muted">
          Tabela completa + gráficos vetoriais incluídos no PDF
        </span>
      </div>

      <div className="mt-3">
        {rows.length === 0 ? (
          <p className="py-5 text-center text-xs text-mq-muted">{emptyMessage}</p>
        ) : isDesktop ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-xs">
              <thead>
                <tr className="border-b border-mq-border text-[10px] tracking-wider text-mq-muted uppercase">
                  {columns.map((col, idx) => (
                    <th
                      key={col}
                      className={`py-1.5 font-semibold ${
                        idx === columns.length - 1 ? 'text-right' : 'pr-3'
                      }`}
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-mq-border/60">
                {rows.slice(0, 15).map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className={`py-2 ${
                          cIdx === row.length - 1
                            ? 'text-right font-mono font-semibold text-mq-gold tabular-nums whitespace-nowrap'
                            : cIdx === 0
                              ? 'max-w-[180px] truncate pr-3 font-medium text-mq-white'
                              : 'max-w-[180px] truncate pr-3 text-mq-muted'
                        }`}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="space-y-2">
            {rows.slice(0, 12).map((row, rIdx) => (
              <article
                key={rIdx}
                className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 truncate text-xs font-semibold text-mq-white">
                    {row[0]}
                  </p>
                  <span className="shrink-0 font-mono text-xs font-bold text-mq-gold tabular-nums">
                    {row[row.length - 1]}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-mq-muted">
                  {row.slice(1, -1).map((cell, idx) => (
                    <span key={idx} className="truncate">
                      {cell}
                    </span>
                  ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function ReportModulePanel({
  moduleId,
  datasets,
  isDesktop,
}: ReportModulePanelProps) {
  if (moduleId === 'cash' && datasets.cash) {
    const { overallSummary, forecastSummary, paymentBreakdown, payments, transactions } =
      datasets.cash;
    const totalMethods = Math.max(
      1,
      paymentBreakdown.pix + paymentBreakdown.card + paymentBreakdown.cash,
    );
    const slices: DonutSliceItem[] = [
      {
        label: 'Pix',
        value: paymentBreakdown.pix,
        formattedValue: formatPriceBRL(paymentBreakdown.pix),
        sharePct: Math.round((paymentBreakdown.pix / totalMethods) * 100),
        tone: 'gold',
      },
      {
        label: 'Cartão',
        value: paymentBreakdown.card,
        formattedValue: formatPriceBRL(paymentBreakdown.card),
        sharePct: Math.round((paymentBreakdown.card / totalMethods) * 100),
        tone: 'neutral',
      },
      {
        label: 'Dinheiro',
        value: paymentBreakdown.cash,
        formattedValue: formatPriceBRL(paymentBreakdown.cash),
        sharePct: Math.round((paymentBreakdown.cash / totalMethods) * 100),
        tone: 'emerald',
      },
    ];
    const bars: BarRowItem[] = [
      {
        label: 'Entradas Totais',
        value: overallSummary.totalIncome,
        formattedValue: formatPriceBRL(overallSummary.totalIncome),
        tone: 'emerald',
      },
      {
        label: 'Saídas / Despesas',
        value: overallSummary.totalExpense,
        formattedValue: formatPriceBRL(overallSummary.totalExpense),
        tone: 'red',
      },
      {
        label: 'Saldo em Caixa',
        value: Math.max(0, overallSummary.balance),
        formattedValue: formatPriceBRL(overallSummary.balance),
        tone: 'gold',
      },
      {
        label: 'A Receber (Pendente)',
        value: overallSummary.pendingTotal,
        formattedValue: formatPriceBRL(overallSummary.pendingTotal),
        tone: 'amber',
      },
      ...(forecastSummary
        ? [
            {
              label: 'Receita Prevista (Agenda)',
              value: forecastSummary.forecastRevenue,
              formattedValue: formatPriceBRL(forecastSummary.forecastRevenue),
              helper: forecastSummary.lastAppointmentDate
                ? `Até ${formatDateBR(forecastSummary.lastAppointmentDate)}`
                : undefined,
              tone: 'slate' as const,
            },
          ]
        : []),
    ];

    const rows: (readonly string[])[] = [
      ...payments.map((p) => [
        `${p.clientName ?? 'Cliente'} — ${p.serviceName ?? 'Atendimento'}`,
        p.paidAt ? formatDateBR(toStudioIsoDate(p.paidAt)) : 'A receber',
        formatPaymentMethodLabel(p.method),
        PAYMENT_TYPE_LABELS[p.paymentType] ?? p.paymentType,
        formatPriceBRL(p.amountPaid > 0 ? p.amountPaid : p.amountPending),
      ]),
      ...transactions.map((tx) => [
        `${tx.category} — ${tx.description}`,
        formatDateBR(tx.transactionDate),
        'Caixa Manual',
        CASH_TYPE_LABELS[tx.type] ?? tx.type,
        formatPriceBRL(tx.amount),
      ]),
    ];

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Entradas Totais',
              value: formatPriceBRL(overallSummary.totalIncome),
              helper: `Pagamentos ${formatPriceBRL(overallSummary.paymentsIncome)}`,
              tone: 'emerald',
            },
            {
              label: 'Saídas / Despesas',
              value: formatPriceBRL(overallSummary.totalExpense),
              helper: 'Lançamentos de saída',
              tone: 'red',
            },
            {
              label: 'Saldo em Caixa',
              value: formatPriceBRL(overallSummary.balance),
              helper: `A receber: ${formatPriceBRL(overallSummary.pendingTotal)}`,
              tone: 'gold',
            },
            {
              label: 'Receita Prevista (Agenda)',
              value: formatPriceBRL(forecastSummary?.forecastRevenue ?? 0),
              helper: forecastSummary?.lastAppointmentDate
                ? `Até ${formatDateBR(forecastSummary.lastAppointmentDate)}`
                : 'Informativo não somado ao caixa',
              tone: 'slate',
            },
          ]}
        />
        <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <ReportDonutCard
            title="Recebimentos por Meio de Pagamento"
            subtitle="Participação de Pix, Cartão e Dinheiro no caixa"
            centerLabel="Recebido"
            centerValue={formatPriceBRL(
              paymentBreakdown.pix + paymentBreakdown.card + paymentBreakdown.cash,
            )}
            slices={slices}
            testId="report-cash-donut"
          />
          <ReportHorizontalBarsCard
            title="Comparativo Financeiro do Caixa"
            subtitle="Entradas, saídas, saldo líquido, pendências e previsão"
            items={bars}
          />
        </section>
        <ResponsiveRecordsSection
          title="Movimentações de Caixa e Recebimentos"
          count={rows.length}
          columns={['Histórico', 'Data', 'Forma', 'Tipo', 'Valor']}
          rows={rows}
          emptyMessage="Nenhuma movimentação financeira encontrada."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  if (moduleId === 'clients' && datasets.clients) {
    const { clients, preRegistered } = datasets.clients;
    const active = clients.filter((c) => c.activityStatus === 'active').length;
    const inactive = Math.max(0, clients.length - active);
    const totalSpent = roundMoney(clients.reduce((a, c) => a + c.totalSpent, 0));
    const totalPending = roundMoney(clients.reduce((a, c) => a + c.totalPending, 0));
    const baseTotal = Math.max(1, clients.length + preRegistered.length);

    const slices: DonutSliceItem[] = [
      {
        label: 'Clientes Ativas',
        value: active,
        formattedValue: String(active),
        sharePct: Math.round((active / baseTotal) * 100),
        tone: 'emerald',
      },
      {
        label: 'Clientes Inativas',
        value: inactive,
        formattedValue: String(inactive),
        sharePct: Math.round((inactive / baseTotal) * 100),
        tone: 'slate',
      },
      {
        label: 'Pré-Cadastros',
        value: preRegistered.length,
        formattedValue: String(preRegistered.length),
        sharePct: Math.round((preRegistered.length / baseTotal) * 100),
        tone: 'amber',
      },
    ];
    const bars: BarRowItem[] = [...clients]
      .sort((a, b) => b.totalSpent - a.totalSpent)
      .slice(0, 6)
      .map((c) => ({
        label: c.fullName,
        value: c.totalSpent,
        formattedValue: formatPriceBRL(c.totalSpent),
        helper: `${c.completedAppointments} atend.`,
        tone: 'gold',
      }));

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Clientes Cadastradas',
              value: String(clients.length),
              helper: `${active} ativas · ${inactive} inativas`,
              tone: 'neutral',
            },
            {
              label: 'Pré-Cadastros',
              value: String(preRegistered.length),
              helper: 'Aguardando ativação',
              tone: 'amber',
            },
            {
              label: 'Total Acumulado (LTV)',
              value: formatPriceBRL(totalSpent),
              helper: 'Receita gerada pela carteira',
              tone: 'gold',
            },
            {
              label: 'Saldos Pendentes',
              value: formatPriceBRL(totalPending),
              helper: 'Pagamentos em aberto',
              tone: totalPending > 0 ? 'red' : 'emerald',
            },
          ]}
        />
        <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <ReportDonutCard
            title="Composição da Carteira"
            subtitle="Distribuição entre contas ativas, inativas e pré-cadastros"
            centerLabel="Perfis"
            centerValue={String(clients.length + preRegistered.length)}
            slices={slices}
            testId="report-clients-donut"
          />
          <ReportHorizontalBarsCard
            title="Maiores Clientes por Investimento (LTV)"
            subtitle="Ranking de receita acumulada por cliente"
            items={bars}
          />
        </section>
        <ResponsiveRecordsSection
          title="Carteira de Clientes"
          count={clients.length}
          columns={['Cliente', 'Telefone', 'Status', 'Atendimentos', 'Total Gasto']}
          rows={clients.map((c) => [
            c.fullName,
            c.phone,
            c.activityStatus === 'active' ? 'Ativa' : 'Inativa',
            `${c.completedAppointments}/${c.totalAppointments}`,
            formatPriceBRL(c.totalSpent),
          ])}
          emptyMessage="Nenhuma cliente cadastrada."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  if (moduleId === 'agenda' && datasets.agenda) {
    const { appointments } = datasets.agenda;
    const confirmed = appointments.filter((a) => a.status === 'confirmed').length;
    const completed = appointments.filter((a) => a.status === 'completed').length;
    const pending = appointments.filter((a) => a.status === 'pending').length;
    const cancelled = appointments.filter(
      (a) => a.status === 'cancelled' || a.status === 'no_show',
    ).length;
    const totalVal = roundMoney(appointments.reduce((acc, a) => acc + (Number(a.price) || 0), 0));
    const base = Math.max(1, appointments.length);

    const slices: DonutSliceItem[] = [
      {
        label: 'Confirmados',
        value: confirmed,
        formattedValue: String(confirmed),
        sharePct: Math.round((confirmed / base) * 100),
        tone: 'emerald',
      },
      {
        label: 'Concluídos',
        value: completed,
        formattedValue: String(completed),
        sharePct: Math.round((completed / base) * 100),
        tone: 'gold',
      },
      {
        label: 'Pendentes',
        value: pending,
        formattedValue: String(pending),
        sharePct: Math.round((pending / base) * 100),
        tone: 'amber',
      },
      {
        label: 'Cancelados / Faltas',
        value: cancelled,
        formattedValue: String(cancelled),
        sharePct: Math.round((cancelled / base) * 100),
        tone: 'red',
      },
    ];

    const srvMap = new Map<string, { count: number; total: number }>();
    for (const apt of appointments) {
      const prev = srvMap.get(apt.serviceName) ?? { count: 0, total: 0 };
      prev.count += 1;
      prev.total = roundMoney(prev.total + (Number(apt.price) || 0));
      srvMap.set(apt.serviceName, prev);
    }
    const bars: BarRowItem[] = Array.from(srvMap.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 6)
      .map(([name, info]) => ({
        label: name,
        value: info.count,
        formattedValue: `${info.count}x`,
        helper: formatPriceBRL(info.total),
        tone: 'gold',
      }));

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Total de Agendamentos',
              value: String(appointments.length),
              helper: 'Base completa da agenda',
              tone: 'neutral',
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
              helper: `${cancelled} cancelados / faltas`,
              tone: 'gold',
            },
            {
              label: 'Valor Total Agendado',
              value: formatPriceBRL(totalVal),
              helper: 'Soma de serviços na agenda',
              tone: 'gold',
            },
          ]}
        />
        <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <ReportDonutCard
            title="Distribuição por Status"
            subtitle="Proporção operacional dos agendamentos"
            centerLabel="Agenda"
            centerValue={String(appointments.length)}
            slices={slices}
            testId="report-agenda-donut"
          />
          <ReportHorizontalBarsCard
            title="Serviços Mais Agendados"
            subtitle="Volume de reservas e faturamento previsto"
            items={bars}
          />
        </section>
        <ResponsiveRecordsSection
          title="Agendamentos Registrados"
          count={appointments.length}
          columns={['Cliente', 'Data / Hora', 'Serviço', 'Status', 'Valor']}
          rows={appointments.map((a) => [
            a.clientName ?? 'Cliente',
            `${formatDateBR(a.scheduledDate)} · ${formatTimeShort(a.startTime)}`,
            a.serviceName,
            APPOINTMENT_STATUS_LABELS[a.status] ?? a.status,
            formatPriceBRL(a.price),
          ])}
          emptyMessage="Nenhum agendamento encontrado."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  if (moduleId === 'services' && datasets.services) {
    const { services } = datasets.services;
    const published = services.filter((s) => s.isPublished).length;
    const featured = services.filter((s) => s.isFeatured).length;
    const avgPrice =
      services.length > 0
        ? roundMoney(services.reduce((a, s) => a + s.price, 0) / services.length)
        : 0;
    const avgDur =
      services.length > 0
        ? Math.round(
            services.reduce((a, s) => a + s.durationMinutes, 0) / services.length,
          )
        : 0;

    const catMap = new Map<string, number>();
    for (const s of services) {
      const cat = s.categoryName || 'Geral';
      catMap.set(cat, (catMap.get(cat) ?? 0) + 1);
    }
    const base = Math.max(1, services.length);
    const tones: readonly VisualTone[] = ['gold', 'emerald', 'amber', 'slate', 'neutral'];
    const slices: DonutSliceItem[] = Array.from(catMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([cat, count], idx) => ({
        label: cat,
        value: count,
        formattedValue: `${count} serv.`,
        sharePct: Math.round((count / base) * 100),
        tone: tones[idx % tones.length] ?? 'gold',
      }));
    const bars: BarRowItem[] = [...services]
      .sort((a, b) => b.price - a.price)
      .slice(0, 6)
      .map((s) => ({
        label: s.name,
        value: s.price,
        formattedValue: formatPriceBRL(s.price),
        helper: `${s.durationMinutes} min`,
        tone: s.isPublished ? 'gold' : 'slate',
      }));

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Serviços Cadastrados',
              value: String(services.length),
              helper: `${published} publicados · ${services.length - published} ocultos`,
              tone: 'neutral',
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
              value: `${avgDur} min`,
              helper: 'Tempo de execução',
              tone: 'slate',
            },
          ]}
        />
        <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <ReportDonutCard
            title="Serviços por Categoria"
            subtitle="Distribuição do catálogo por especialidade"
            centerLabel="Serviços"
            centerValue={String(services.length)}
            slices={slices}
            testId="report-services-donut"
          />
          <ReportHorizontalBarsCard
            title="Tabela de Preços — Maiores Valores"
            subtitle="Comparativo de precificação e tempo de atendimento"
            items={bars}
          />
        </section>
        <ResponsiveRecordsSection
          title="Catálogo Completo de Serviços"
          count={services.length}
          columns={['Serviço', 'Categoria', 'Duração', 'Status', 'Preço']}
          rows={services.map((s) => [
            s.name,
            s.categoryName || 'Geral',
            `${s.durationMinutes} min`,
            s.isPublished ? 'Publicado' : 'Oculto',
            formatPriceBRL(s.price),
          ])}
          emptyMessage="Nenhum serviço cadastrado."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  if (moduleId === 'inventory' && datasets.inventory) {
    const { items } = datasets.inventory;
    const summary = computeInventorySummary(items);
    const totalBase = Math.max(1, summary.totalItems);
    const slices: DonutSliceItem[] = [
      {
        label: 'Saudável',
        value: summary.okCount,
        formattedValue: `${summary.okCount} itens`,
        sharePct: Math.round((summary.okCount / totalBase) * 100),
        tone: 'emerald',
      },
      {
        label: 'Atenção',
        value: summary.lowCount,
        formattedValue: `${summary.lowCount} itens`,
        sharePct: Math.round((summary.lowCount / totalBase) * 100),
        tone: 'amber',
      },
      {
        label: 'Crítico',
        value: summary.criticalCount,
        formattedValue: `${summary.criticalCount} itens`,
        sharePct: Math.round((summary.criticalCount / totalBase) * 100),
        tone: 'red',
      },
    ];
    const catMap = new Map<string, { val: number; units: number }>();
    for (const item of items) {
      const prev = catMap.get(item.category) ?? { val: 0, units: 0 };
      prev.val = roundMoney(prev.val + item.quantity * item.unitCost);
      prev.units += item.quantity;
      catMap.set(item.category, prev);
    }
    const bars: BarRowItem[] = Array.from(catMap.entries())
      .sort((a, b) => b[1].val - a[1].val)
      .slice(0, 6)
      .map(([cat, info]) => ({
        label: cat,
        value: info.val,
        formattedValue: formatPriceBRL(info.val),
        helper: `${info.units} un.`,
        tone: 'gold',
      }));

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Produtos Ativos',
              value: String(summary.totalItems),
              helper: `${summary.totalUnits} unidades totais`,
              tone: 'neutral',
            },
            {
              label: 'Críticos / Reposição',
              value: String(summary.criticalCount),
              helper: `${summary.lowCount} em atenção`,
              tone: summary.criticalCount > 0 ? 'red' : 'emerald',
            },
            {
              label: 'Estoque Saudável',
              value: String(summary.okCount),
              helper: 'Acima do mínimo',
              tone: 'emerald',
            },
            {
              label: 'Valor em Estoque',
              value: formatPriceBRL(summary.totalStockValue),
              helper: 'Custo unitário × saldo',
              tone: 'gold',
            },
          ]}
        />
        <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <ReportDonutCard
            title="Saúde do Inventário"
            subtitle="Distribuição dos insumos por nível de reposição"
            centerLabel="Itens"
            centerValue={String(summary.totalItems)}
            slices={slices}
            testId="report-inventory-donut"
          />
          <ReportHorizontalBarsCard
            title="Capital Alocado por Categoria"
            subtitle="Valor financeiro em estoque por grupo de insumos"
            items={bars}
          />
        </section>
        <ResponsiveRecordsSection
          title="Posição do Estoque"
          count={items.length}
          columns={['Produto', 'Categoria', 'Saldo / Mín.', 'Situação', 'Valor Total']}
          rows={items.map((item) => {
            const st = getStockStatus(item.quantity, item.minQuantity);
            return [
              item.name,
              item.category,
              `${item.quantity}/${item.minQuantity} ${item.unit}`,
              STOCK_STATUS_LABELS[st],
              formatPriceBRL(roundMoney(item.quantity * item.unitCost)),
            ];
          })}
          emptyMessage="Nenhum item cadastrado no estoque."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  if (moduleId === 'loyalty' && datasets.loyalty) {
    const { config, campaigns, redemptions, clients } = datasets.loyalty;
    const vip = clients.filter((c) => c.tier === 'vip').length;
    const freq = clients.filter((c) => c.tier === 'frequent').length;
    const reg = clients.filter((c) => c.tier === 'regular').length;
    const totalBase = Math.max(1, clients.length);
    const stampsReq = Math.max(1, config.stampsRequired || 5);
    const readyCount = clients.filter(
      (c) =>
        Math.max(0, c.completedAppointments - c.redeemedCount * stampsReq) >=
        stampsReq,
    ).length;

    const slices: DonutSliceItem[] = [
      {
        label: 'Clientes VIP',
        value: vip,
        formattedValue: String(vip),
        sharePct: Math.round((vip / totalBase) * 100),
        tone: 'gold',
      },
      {
        label: 'Frequentes',
        value: freq,
        formattedValue: String(freq),
        sharePct: Math.round((freq / totalBase) * 100),
        tone: 'emerald',
      },
      {
        label: 'Regulares',
        value: reg,
        formattedValue: String(reg),
        sharePct: Math.round((reg / totalBase) * 100),
        tone: 'slate',
      },
    ];
    const bars: BarRowItem[] = [...clients]
      .sort((a, b) => b.completedAppointments - a.completedAppointments)
      .slice(0, 6)
      .map((c) => {
        const availableStamps = Math.max(
          0,
          c.completedAppointments - c.redeemedCount * stampsReq,
        );
        return {
          label: c.fullName,
          value: c.completedAppointments,
          formattedValue: `${c.completedAppointments} visitas`,
          helper: `${Math.min(availableStamps, stampsReq)}/${stampsReq} selos`,
          tone:
            c.tier === 'vip'
              ? 'gold'
              : c.tier === 'frequent'
                ? 'emerald'
                : 'slate',
        };
      });

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Cartão Fidelidade',
              value: config.isEnabled ? 'Ativo' : 'Pausado',
              helper: `${stampsReq} selos por prêmio`,
              tone: config.isEnabled ? 'emerald' : 'amber',
            },
            {
              label: 'Clientes VIP (Interno)',
              value: String(vip),
              helper: `${freq} frequentes · ${reg} regulares`,
              tone: 'gold',
            },
            {
              label: 'Campanhas Ativas',
              value: String(campaigns.filter((c) => c.isActive).length),
              helper: `${campaigns.length} cadastradas`,
              tone: 'neutral',
            },
            {
              label: 'Resgates Realizados',
              value: String(redemptions.length),
              helper: `${readyCount} apta(s) ao prêmio`,
              tone: 'gold',
            },
          ]}
        />
        <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <ReportDonutCard
            title="Classificação Interna (Somente Admin)"
            subtitle="Faixas VIP, Frequente e Regular para segmentação"
            centerLabel="Clientes"
            centerValue={String(clients.length)}
            slices={slices}
            testId="report-loyalty-donut"
          />
          <ReportHorizontalBarsCard
            title="Clientes Mais Frequentes no Programa"
            subtitle="Ranking de visitas concluídas e progresso no cartão"
            items={bars}
          />
        </section>
        <ResponsiveRecordsSection
          title="Campanhas Promocionais"
          count={campaigns.length}
          columns={['Campanha', 'Benefício', 'Público', 'Status', 'Validade']}
          rows={campaigns.map((c) => [
            c.title,
            c.benefitLabel,
            AUDIENCE_MODE_LABELS[c.audienceMode] ?? c.audienceMode,
            c.isActive ? 'Ativa' : 'Pausada',
            c.endsAt ? formatDateBR(c.endsAt) : 'Contínua',
          ])}
          emptyMessage="Nenhuma campanha promocional cadastrada."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  if (moduleId === 'reviews' && datasets.reviews) {
    const { reviews, summary } = datasets.reviews;
    const fiveStar = summary.distribution.find((d) => d.stars === 5);
    const starBars: BarRowItem[] = [5, 4, 3, 2, 1].map((star) => {
      const entry = summary.distribution.find((d) => d.stars === star);
      return {
        label: `${star} ${star === 1 ? 'Estrela' : 'Estrelas'}`,
        value: entry?.count ?? 0,
        formattedValue: `${entry?.count ?? 0} aval.`,
        helper: `${entry?.pct ?? 0}%`,
        tone: star >= 4 ? 'gold' : star === 3 ? 'amber' : 'red',
      };
    });
    const serviceBars: BarRowItem[] = summary.topRatedServices
      .slice(0, 6)
      .map((s) => ({
        label: s.serviceName,
        value: s.averageRating,
        formattedValue: `${s.averageRating.toFixed(1).replace('.', ',')} ★`,
        helper: `${s.count} aval.`,
        tone: 'emerald',
      }));

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Nota Média Geral',
              value: `${summary.averageRating.toFixed(1).replace('.', ',')} / 5,0`,
              helper: `${summary.totalReviews} avaliações`,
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
              tone: summary.hiddenCount > 0 ? 'amber' : 'neutral',
            },
            {
              label: 'Avaliações 5★',
              value: String(fiveStar?.count ?? 0),
              helper: `${fiveStar?.pct ?? 0}% nota máxima`,
              tone: 'gold',
            },
          ]}
        />
        <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <ReportHorizontalBarsCard
            title="Distribuição por Estrelas (5★ a 1★)"
            subtitle="Volume e percentual de cada nota recebida"
            items={starBars}
          />
          <ReportHorizontalBarsCard
            title="Serviços Melhor Avaliados"
            subtitle="Média de satisfação por procedimento"
            items={serviceBars}
          />
        </section>
        <ResponsiveRecordsSection
          title="Avaliações e Depoimentos"
          count={reviews.length}
          columns={['Cliente', 'Serviço', 'Data', 'Status', 'Nota']}
          rows={reviews.map((r) => [
            r.clientName,
            r.serviceName,
            formatDateBR(toStudioIsoDate(r.createdAt)),
            r.isPublished ? 'Publicada' : 'Oculta',
            `${r.rating},0 ★`,
          ])}
          emptyMessage="Nenhuma avaliação registrada."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  if (moduleId === 'goals' && datasets.goals) {
    const { progress, goals } = datasets.goals;
    const monthLabel = formatMonthKeyLabelPT(progress.monthKey);
    const prevMonthLabel = formatMonthKeyLabelPT(progress.previousMonthKey);
    const deltaPct = progress.revenueDeltaVsPreviousPct;
    const compareBars: BarRowItem[] = [
      {
        label: prevMonthLabel,
        value: progress.previousMonthRevenue,
        formattedValue: formatPriceBRL(progress.previousMonthRevenue),
        tone: 'slate',
      },
      {
        label: `${monthLabel} (Realizado)`,
        value: progress.realizedRevenue,
        formattedValue: formatPriceBRL(progress.realizedRevenue),
        helper: `${progress.revenueProgressPct}%`,
        tone: 'gold',
      },
      {
        label: `${monthLabel} (Previsto)`,
        value: progress.projectedTotalRevenue,
        formattedValue: formatPriceBRL(progress.projectedTotalRevenue),
        helper: `${progress.projectedRevenuePct}%`,
        tone: 'emerald',
      },
      {
        label: 'Meta Definida',
        value: progress.revenueGoal,
        formattedValue: formatPriceBRL(progress.revenueGoal),
        tone: 'neutral',
      },
    ];

    const goalMetrics = [
      {
        label: 'Faturamento Mensal',
        realized: progress.realizedRevenue,
        projected: progress.projectedTotalRevenue,
        target: progress.revenueGoal,
        realizedText: formatPriceBRL(progress.realizedRevenue),
        projectedText: formatPriceBRL(progress.projectedTotalRevenue),
        targetText: formatPriceBRL(progress.revenueGoal),
        pct: progress.revenueProgressPct,
        projPct: progress.projectedRevenuePct,
      },
      {
        label: 'Volume de Atendimentos',
        realized: progress.completedAppointments,
        projected: progress.projectedTotalAppointments,
        target: progress.appointmentsGoal,
        realizedText: `${progress.completedAppointments} concluídos`,
        projectedText: `${progress.projectedTotalAppointments} previstos`,
        targetText: `${progress.appointmentsGoal} atend.`,
        pct: progress.appointmentsProgressPct,
        projPct: progress.projectedAppointmentsPct,
      },
    ];

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Faturamento Realizado',
              value: formatPriceBRL(progress.realizedRevenue),
              helper: `${progress.revenueProgressPct}% da meta (${formatPriceBRL(progress.revenueGoal)})`,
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
              helper: `${progress.appointmentsProgressPct}% da meta mensal`,
              tone: progress.appointmentsProgressPct >= 100 ? 'emerald' : 'neutral',
            },
            {
              label: 'vs. Mês Anterior',
              value:
                deltaPct === null
                  ? 'Sem base'
                  : `${deltaPct >= 0 ? '+' : ''}${deltaPct}%`,
              helper: `Anterior: ${formatPriceBRL(progress.previousMonthRevenue)}`,
              tone:
                deltaPct === null
                  ? 'slate'
                  : deltaPct >= 0
                    ? 'emerald'
                    : 'red',
            },
          ]}
        />
        <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="flex flex-col rounded-xl border border-mq-border bg-mq-charcoal p-4">
            <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
              Progresso das Metas — {monthLabel}
            </h2>
            <p className="mt-0.5 text-[11px] text-mq-muted">
              Realizado (dourado) e projeção (suave) frente à meta definida.
            </p>
            <div className="mt-4 space-y-4">
              {goalMetrics.map((m) => (
                <div key={m.label} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-mq-white">{m.label}</span>
                    <span className="font-mono font-bold text-mq-gold tabular-nums">
                      {m.pct}% da meta
                    </span>
                  </div>
                  <div className="relative h-3 w-full overflow-hidden rounded-full bg-mq-black">
                    <div
                      className="absolute inset-y-0 left-0 rounded-full bg-mq-gold/30 transition-all"
                      style={{ width: `${Math.min(100, m.projPct)}%` }}
                    />
                    <div
                      className={`absolute inset-y-0 left-0 rounded-full transition-all ${
                        m.pct >= 100 ? 'bg-emerald-400' : 'bg-mq-gold'
                      }`}
                      style={{ width: `${Math.min(100, m.pct)}%` }}
                    />
                  </div>
                  <p className="font-mono text-[11px] text-mq-muted tabular-nums">
                    Realizado: {m.realizedText} · Previsto: {m.projectedText} · Meta: {m.targetText}
                  </p>
                </div>
              ))}
            </div>
          </div>
          <ReportHorizontalBarsCard
            title="Comparativo Mensal de Faturamento"
            subtitle="Mês anterior × realizado × previsão × meta"
            items={compareBars}
          />
        </section>
        <ResponsiveRecordsSection
          title="Histórico de Metas Configuradas"
          count={goals.length}
          columns={['Mês', 'Meta Atendimentos', 'Observações', 'Meta Faturamento']}
          rows={goals.map((g) => [
            formatMonthKeyLabelPT(g.monthKey),
            `${g.appointmentsGoal} atend.`,
            g.notes || '—',
            formatPriceBRL(g.revenueGoal),
          ])}
          emptyMessage="Nenhuma meta mensal registrada."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  if (moduleId === 'archives' && datasets.archives) {
    const { items } = datasets.archives;
    const totalAmount = roundMoney(items.reduce((a, i) => a + (Number(i.amount) || 0), 0));
    const catMap = new Map<string, { count: number; amount: number }>();
    for (const item of items) {
      const label = getArchiveCategoryMeta(item.category).shortLabel;
      const prev = catMap.get(label) ?? { count: 0, amount: 0 };
      prev.count += 1;
      prev.amount = roundMoney(prev.amount + (Number(item.amount) || 0));
      catMap.set(label, prev);
    }
    const bars: BarRowItem[] = Array.from(catMap.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 6)
      .map(([label, info]) => ({
        label,
        value: info.count,
        formattedValue: `${info.count} reg.`,
        helper: info.amount > 0 ? formatPriceBRL(info.amount) : undefined,
        tone: 'gold',
      }));

    return (
      <>
        <ReportKpiStrip
          items={[
            {
              label: 'Registros Arquivados',
              value: String(items.length),
              helper: 'Histórico auditável preservado',
              tone: 'neutral',
            },
            {
              label: 'Categorias Ativas',
              value: String(catMap.size),
              helper: 'Tipos de registro arquivado',
              tone: 'emerald',
            },
            {
              label: 'Valor Associado',
              value: formatPriceBRL(totalAmount),
              helper: 'Soma de registros financeiros',
              tone: 'gold',
            },
            {
              label: 'Último Arquivamento',
              value: items[0] ? formatDateBR(toStudioIsoDate(items[0].archivedAt)) : '—',
              helper: items[0] ? getArchiveCategoryMeta(items[0].category).shortLabel : 'Sem registros',
              tone: 'slate',
            },
          ]}
        />
        <ReportHorizontalBarsCard
          title="Distribuição dos Arquivos por Categoria"
          subtitle="Volume de registros preservados e valores associados"
          items={bars}
        />
        <ResponsiveRecordsSection
          title="Registros Arquivados"
          count={items.length}
          columns={['Título', 'Categoria', 'Cliente / Ref.', 'Arquivado em', 'Valor']}
          rows={items.map((item) => [
            item.title,
            getArchiveCategoryMeta(item.category).shortLabel,
            item.clientLabel || '—',
            formatManausDateTimeBR(item.archivedAt),
            item.amount !== null ? formatPriceBRL(item.amount) : '—',
          ])}
          emptyMessage="Nenhum registro arquivado."
          isDesktop={isDesktop}
        />
      </>
    );
  }

  return (
    <div className="flex flex-1 items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal p-8 text-xs text-mq-muted">
      Carregando indicadores e gráficos do módulo selecionado...
    </div>
  );
}
