import { translateSupabaseError } from '../lib/safeSupabaseCall';
import { getSupabaseClient } from '../lib/supabase';
import {
  buildAuthenticatedHeaders,
  notifyIfAdminUnauthorized,
} from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  fetchWithCache,
  invalidateQueryCache,
  peekCachedValue,
} from '../utils/queryCache';
import {
  type ReportAppointmentInput,
  type ReportCashInput,
  type ReportPaymentInput,
} from '../utils/reportsAnalytics';
import { getLocalIsoDate } from '../utils/scheduling';

const CACHE_REPORTS = 'reports:consolidated-raw';

export interface ReportsRawPayload {
  readonly todayDate: string;
  readonly appointments: readonly ReportAppointmentInput[];
  readonly payments: readonly ReportPaymentInput[];
  readonly cashTransactions: readonly ReportCashInput[];
}

export function invalidateReportsCache(): void {
  invalidateQueryCache('reports:');
}

export function peekCachedReportsData(): ReportsRawPayload | undefined {
  return peekCachedValue<ReportsRawPayload>(CACHE_REPORTS);
}

async function buildAdminHeaders(
  sessionToken?: string | null,
): Promise<Record<string, string>> {
  return buildAuthenticatedHeaders(sessionToken, false);
}

function isoDaysAgo(baseIso: string, daysAgo: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) - daysAgo);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function buildPreviewReportsPayload(): ReportsRawPayload {
  const today = getLocalIsoDate(new Date());

  const services = [
    { name: 'Alongamento em Fibra de Vidro', price: 220 },
    { name: 'Manutenção de Fibra de Vidro', price: 150 },
    { name: 'Banho de Gel Natural', price: 140 },
    { name: 'Esmaltação em Gel Premium', price: 95 },
    { name: 'Blindagem Diamante', price: 120 },
  ] as const;

  const clients = [
    'Ana Paula Mendes',
    'Beatriz Nogueira',
    'Camila Rocha',
    'Daniela Ferreira',
    'Fernanda Lima',
    'Gabriela Souza',
    'Juliana Costa',
    'Larissa Oliveira',
    'Mariana Albuquerque',
    'Patrícia Cardoso',
  ] as const;

  const methods = ['pix', 'card', 'cash'] as const;

  const appointments: ReportAppointmentInput[] = [];
  const payments: ReportPaymentInput[] = [];
  const cashTransactions: ReportCashInput[] = [];

  // Gera histórico rico de 12 meses para Mensal, Trimestral e Anual
  const dayOffsets = [
    0, 1, 2, 3, 4, 6, 8, 10, 12, 15, 18, 21, 24, 26,
    35, 42, 48, 55, 63, 72, 81,
    100, 118, 138, 162, 190, 220, 250, 285, 315, 340,
  ];

  dayOffsets.forEach((offset, idx) => {
    const dateIso = isoDaysAgo(today, offset);
    const svc = services[idx % services.length];
    const client = clients[idx % clients.length];
    const method = methods[idx % methods.length];
    const isCancelled = idx % 11 === 9;
    const status = isCancelled ? 'cancelled_by_admin' : 'completed';
    const aptId = `preview-rep-apt-${idx + 1}`;
    const hour = 9 + ((idx * 2) % 9);
    const startTime = `${String(hour).padStart(2, '0')}:00`;

    appointments.push({
      id: aptId,
      scheduledDate: dateIso,
      startTime,
      serviceName: svc.name,
      clientName: client,
      status,
      price: svc.price,
      bookingCode: `MQ-${String(400 + idx).padStart(4, '0')}`,
    });

    if (!isCancelled) {
      payments.push({
        id: `preview-rep-pay-${idx + 1}`,
        appointmentId: aptId,
        clientName: client,
        serviceName: svc.name,
        method,
        paymentType: 'full',
        status: 'paid',
        amountPaid: svc.price,
        amountPending: 0,
        paidAt: `${dateIso}T16:30:00.000Z`,
      });
    }
  });

  // Despesas operacionais e vendas de home-care ao longo do ano
  const expenseOffsets = [2, 9, 17, 25, 44, 74, 110, 155, 200, 260, 310];
  expenseOffsets.forEach((offset, idx) => {
    const dateIso = isoDaysAgo(today, offset);
    cashTransactions.push({
      id: `preview-rep-exp-${idx + 1}`,
      type: 'expense',
      category: idx % 2 === 0 ? 'Insumos e Géis' : 'Descartáveis e Esterilização',
      description:
        idx % 2 === 0
          ? 'Reposição de gel construtor, top coat e fibra'
          : 'Lixas descartáveis, luvas nitrílicas e álcool 70%',
      amount: idx % 2 === 0 ? 185 : 92,
      transactionDate: dateIso,
    });
  });

  const extraIncomeOffsets = [3, 14, 38, 84, 145];
  extraIncomeOffsets.forEach((offset, idx) => {
    const dateIso = isoDaysAgo(today, offset);
    cashTransactions.push({
      id: `preview-rep-inc-${idx + 1}`,
      type: 'income',
      category: 'Produtos Home Care',
      description: 'Kit óleo hidratante de cutículas e creme reparador',
      amount: 65,
      transactionDate: dateIso,
    });
  });

  return {
    todayDate: today,
    appointments,
    payments,
    cashTransactions,
  };
}

export async function fetchAdminReportsData(
  sessionToken?: string | null,
  options: { readonly forceRefresh?: boolean } = {},
): Promise<ReportsRawPayload> {
  return fetchWithCache(
    CACHE_REPORTS,
    async () => {
      const client = getSupabaseClient();
      if (import.meta.env.DEV && !client && !sessionToken) {
        return buildPreviewReportsPayload();
      }

      const headers = await buildAdminHeaders(sessionToken);
      const response = await fetch('/api/admin/finance?resource=reports', {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      });

      notifyIfAdminUnauthorized(response);

      const payload = await readApiJsonSafe<{
        readonly ok?: boolean;
        readonly error?: unknown;
        readonly todayDate?: string;
        readonly appointments?: readonly ReportAppointmentInput[];
        readonly payments?: readonly ReportPaymentInput[];
        readonly cashTransactions?: readonly ReportCashInput[];
      }>(response);

      if (!response.ok || !payload?.ok) {
        if (import.meta.env.DEV && !client && response.status !== 401) {
          return buildPreviewReportsPayload();
        }
        throw new Error(
          translateSupabaseError(
            extractApiErrorMessage(
              payload,
              'Não foi possível carregar os dados consolidados de relatórios.',
            ),
          ),
        );
      }

      return {
        todayDate: payload.todayDate || getLocalIsoDate(new Date()),
        appointments: payload.appointments ?? [],
        payments: payload.payments ?? [],
        cashTransactions: payload.cashTransactions ?? [],
      };
    },
    { forceRefresh: options.forceRefresh, ttlMs: 30_000 },
  );
}
