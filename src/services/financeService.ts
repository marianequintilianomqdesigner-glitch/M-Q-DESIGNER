import { apiFetch } from '../lib/apiFetch';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import { notifyAdminSessionExpired } from '../lib/safeSupabaseCall';
import {
  buildAuthenticatedHeaders,
  resolveActiveBearerToken,
} from '../utils/adminAuthHeaders';
import type {
  CashTransactionType,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
} from '../types/database';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import { resolveArchivedClientName } from '../utils/clientModeration';
import {
  computeAppointmentPaymentStateFromPayments,
  computeDailyCashSummary,
  computeForecastRevenueSummary,
  computePaymentAmounts,
  filterActiveTodayQueue,
  filterNonMirroredCashTransactions,
  findMirroredCashTransactionIdsForPayment,
  getCurrentWeekRangeIso,
  isClientActiveLast30Days,
  roundMoney,
  type CashTransactionRecord,
  type ClientNoteRecord,
  type CrmClientSummary,
  type DailyCashSummary,
  type ForecastRevenueSummary,
  type PaymentRecord,
} from '../utils/crmFinance';
import {
  fetchWithCache,
  invalidateQueryCache,
  peekCachedValue,
} from '../utils/queryCache';
import { invalidateSmartCache } from '../store/smartDataCache';
import { CASH_DELETE_INVALIDATION_KEYS } from '../utils/historyFinancialSync';
import { emitNotificationsSync } from './notificationsService';
import {
  getLocalIsoDate,
  getManausDateParts,
  toStudioIsoDate,
  type AppointmentRecord,
  type NotificationEventRecord,
  type PreRegisteredClientRecord,
} from '../utils/scheduling';
import {
  getPreviewAppointmentsSnapshot,
  markPreviewAppointmentCompleted,
} from './appointmentsService';
import { recordPreviewCompletedAppointmentArchive } from './archivesService';
import {
  emitPendenciesUpdated,
  markPreviewPendencyResolvedByAppointment,
} from './pendenciesService';
import { triggerFinancialRefresh } from '../hooks/useFinancialSync';

const CACHE_DASHBOARD = 'finance:dashboard';
const CACHE_CRM = 'finance:crm';
const CACHE_CASH_PREFIX = 'finance:cash:';
const CACHE_CLIENT_RECEIPTS = 'finance:client-receipts';

const CACHE_CLIENT_OVERVIEW = 'finance:client-payments-overview';

export interface DashboardQueueItem extends AppointmentRecord {
  readonly serviceCategory?: string | null;
  readonly paidTotal: number;
  readonly pendingTotal: number;
}

export interface AdminDashboardMetrics {
  readonly todayAppointmentsCount: number;
  readonly todayCompletedCount: number;
  readonly todayRevenue: number;
  readonly todayPaymentsRevenue: number;
  readonly todayPaymentsCount: number;
  readonly todayPending: number;
  readonly todayCashIncome: number;
  readonly todayCashExpense: number;
  readonly todayCashBalance: number;
  readonly weekEntriesTotal: number;
  readonly weekPaymentsRevenue: number;
  readonly weekCashIncome: number;
  readonly weekCashExpense: number;
  readonly weekPending: number;
  readonly pendingAlertsCount: number;
  readonly unreadNotificationsCount: number;
  readonly pendingRenewalsCount: number;
}

export interface AdminDashboardPayload {
  readonly todayDate: string;
  readonly weekRange: { readonly startIso: string; readonly endIso: string };
  readonly metrics: AdminDashboardMetrics;
  readonly todayQueue: DashboardQueueItem[];
  readonly recentNotifications: NotificationEventRecord[];
}

export interface AdminCrmPayload {
  readonly clients: CrmClientSummary[];
  readonly preRegisteredClients: PreRegisteredClientRecord[];
}

export interface AdminClientDetailPayload {
  readonly client: {
    readonly id: string;
    readonly fullName: string;
    readonly cpf: string;
    readonly phone: string;
    readonly email: string;
    readonly isActiveAccount: boolean;
    readonly accountStatus?:
      | 'active'
      | 'blocked'
      | 'blocked_temporary'
      | 'blocked_indefinite'
      | 'banned';
    readonly blockedUntil?: string | null;
    readonly blockedClauseCode?: string | null;
    readonly blockedReasonNote?: string | null;
    readonly blockedAt?: string | null;
    readonly whatsappVerified?: boolean;
    readonly whatsappVerifiedAt?: string | null;
    readonly whatsappVerifiedPhone?: string | null;
    readonly createdAt: string;
  };
  readonly appointments: AppointmentRecord[];
  readonly payments: PaymentRecord[];
  readonly notes: ClientNoteRecord[];
}

export interface AdminCashFlowPayload {
  readonly date: string;
  readonly dailySummary: DailyCashSummary;
  readonly forecastSummary: ForecastRevenueSummary;
  readonly transactions: CashTransactionRecord[];
  readonly payments: PaymentRecord[];
  readonly appointments: AppointmentRecord[];
}

export interface ClientPaidReceipt {
  readonly id: string;
  readonly appointmentId: string | null;
  readonly method: PaymentMethod | null;
  readonly paymentType: PaymentType;
  readonly status: 'paid';
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly paidAt: string;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly bookingCode: string;
}

export interface ClientPendingPayment {
  readonly id: string;
  readonly appointmentId: string | null;
  readonly method: PaymentMethod | null;
  readonly paymentType: PaymentType;
  readonly status: 'pending';
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly dueDate: string | null;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly bookingCode: string;
}

export interface ClientPaymentsOverview {
  readonly receipts: ClientPaidReceipt[];
  readonly pendingPayments: ClientPendingPayment[];
}

export function invalidateFinanceCaches(): void {
  invalidateQueryCache('finance:');
  invalidateQueryCache('reports:');
  invalidateQueryCache('appointments:');
  invalidateQueryCache('goals:');
  invalidateQueryCache('pendencies:');
  invalidateSmartCache([...CASH_DELETE_INVALIDATION_KEYS], {
    backgroundRefresh: true,
  });
  emitNotificationsSync();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mq:finance-updated'));
    window.dispatchEvent(new CustomEvent('mq:refresh-pendencies'));
  }
}

export function peekCachedAdminDashboard(): AdminDashboardPayload | undefined {
  const cached = peekCachedValue<AdminDashboardPayload>(CACHE_DASHBOARD);
  if (!cached) return undefined;
  const currentTodayIso = getLocalIsoDate(new Date());
  if (cached.todayDate !== currentTodayIso) {
    invalidateQueryCache(CACHE_DASHBOARD);
    return undefined;
  }
  return cached;
}

export function peekCachedAdminCrm(): AdminCrmPayload | undefined {
  return peekCachedValue<AdminCrmPayload>(CACHE_CRM);
}

export function peekCachedAdminCashFlow(
  dateIso: string,
): AdminCashFlowPayload | undefined {
  return peekCachedValue<AdminCashFlowPayload>(
    `${CACHE_CASH_PREFIX}${dateIso}`,
  );
}

export function peekCachedClientPaidReceipts():
  | ClientPaidReceipt[]
  | undefined {
  return peekCachedValue<ClientPaidReceipt[]>(CACHE_CLIENT_RECEIPTS);
}

export function peekCachedClientPaymentsOverview():
  | ClientPaymentsOverview
  | undefined {
  return peekCachedValue<ClientPaymentsOverview>(CACHE_CLIENT_OVERVIEW);
}

async function buildAdminHeaders(
  sessionToken?: string | null,
  json = false,
): Promise<Record<string, string>> {
  return buildAuthenticatedHeaders(sessionToken, json);
}

async function getClientBearerToken(): Promise<string | null> {
  return resolveActiveBearerToken(null);
}

function isPreviewMode(sessionToken?: string | null): boolean {
  return Boolean(import.meta.env.DEV) && !getSupabaseClient() && !sessionToken;
}

// ---------- Estado em memória para Preview Local (sem credenciais Supabase) ----------

interface PreviewFinanceState {
  initialized: boolean;
  builtForDate: string;
  clients: {
    id: string;
    fullName: string;
    cpf: string;
    phone: string;
    email: string;
    isActiveAccount: boolean;
    whatsappVerified: boolean;
    whatsappVerifiedAt: string | null;
    whatsappVerifiedPhone: string | null;
    createdAt: string;
  }[];
  appointments: AppointmentRecord[];
  payments: PaymentRecord[];
  transactions: CashTransactionRecord[];
  notes: ClientNoteRecord[];
  notifications: NotificationEventRecord[];
}

const previewState: PreviewFinanceState = {
  initialized: false,
  builtForDate: '',
  clients: [],
  appointments: [],
  payments: [],
  transactions: [],
  notes: [],
  notifications: [],
};

function offsetIsoDate(baseDate: Date, deltaDays: number): string {
  const parts = getManausDateParts(baseDate);
  const shifted = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays, 12, 0, 0),
  );
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

function ensurePreviewState(): PreviewFinanceState {
  const today = new Date();
  const todayIso = getLocalIsoDate(today);
  if (previewState.initialized && previewState.builtForDate === todayIso) {
    return previewState;
  }

  previewState.builtForDate = todayIso;
  const yesterdayIso = offsetIsoDate(today, -1);
  const twoDaysAgoIso = offsetIsoDate(today, -2);
  const tomorrowIso = offsetIsoDate(today, 1);
  const oldDateIso = offsetIsoDate(today, -47);

  previewState.clients = [
    {
      id: 'preview-client-id',
      fullName: 'Camila Ferreira',
      cpf: '123.456.789-09',
      phone: '(69) 99111-2222',
      email: 'camila@cliente.com',
      isActiveAccount: true,
      whatsappVerified: true,
      whatsappVerifiedAt: `${twoDaysAgoIso}T11:20:00.000Z`,
      whatsappVerifiedPhone: '5569991112222',
      createdAt: `${oldDateIso}T10:00:00.000Z`,
    },
    {
      id: 'preview-client-2',
      fullName: 'Beatriz Oliveira',
      cpf: '390.533.447-05',
      phone: '(69) 99222-3344',
      email: 'beatriz.o@email.com',
      isActiveAccount: true,
      whatsappVerified: true,
      whatsappVerifiedAt: `${yesterdayIso}T14:05:00.000Z`,
      whatsappVerifiedPhone: '5569992223344',
      createdAt: `${oldDateIso}T14:20:00.000Z`,
    },
    {
      id: 'preview-client-3',
      fullName: 'Larissa Mendonça',
      cpf: '714.287.938-60',
      phone: '(69) 99333-4455',
      email: 'larissa.m@email.com',
      isActiveAccount: true,
      whatsappVerified: false,
      whatsappVerifiedAt: null,
      whatsappVerifiedPhone: null,
      createdAt: `${todayIso}T09:10:00.000Z`,
    },
    {
      id: 'preview-client-4',
      fullName: 'Fernanda Costa',
      cpf: '529.982.247-25',
      phone: '(69) 99444-5566',
      email: 'fernanda.costa@email.com',
      isActiveAccount: true,
      whatsappVerified: false,
      whatsappVerifiedAt: null,
      whatsappVerifiedPhone: null,
      createdAt: `${todayIso}T08:45:00.000Z`,
    },
    {
      id: 'preview-client-5',
      fullName: 'Juliana Ribeiro',
      cpf: '111.444.777-35',
      phone: '(69) 99555-6677',
      email: 'juliana.r@email.com',
      isActiveAccount: true,
      whatsappVerified: true,
      whatsappVerifiedAt: `${oldDateIso}T09:30:00.000Z`,
      whatsappVerifiedPhone: '5569995556677',
      createdAt: `${oldDateIso}T09:15:00.000Z`,
    },
  ];

  previewState.appointments = [
    {
      id: 'apt-preview-1',
      clientId: 'preview-client-id',
      preRegisteredClientId: null,
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      isPreRegistered: false,
      serviceId: 'preview-srv-1',
      serviceName: 'Alongamento em Fibra de Vidro',
      scheduledDate: todayIso,
      startTime: '09:30',
      endTime: '11:30',
      period: 'morning',
      durationMinutes: 120,
      price: 220,
      status: 'completed',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
      bookingCode: 'MQ-8412',
      notes: 'Formato amendoado natural.',
      cancellationReason: '',
      createdAt: `${twoDaysAgoIso}T12:00:00.000Z`,
    },
    {
      id: 'apt-preview-2',
      clientId: 'preview-client-2',
      preRegisteredClientId: null,
      clientName: 'Beatriz Oliveira',
      clientPhone: '(69) 99222-3344',
      isPreRegistered: false,
      serviceId: 'preview-srv-2',
      serviceName: 'Blindagem em Gel + Esmaltação',
      scheduledDate: todayIso,
      startTime: '14:00',
      endTime: '15:30',
      period: 'afternoon',
      durationMinutes: 90,
      price: 150,
      status: 'confirmed',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
      bookingCode: 'MQ-8415',
      notes: '',
      cancellationReason: '',
      createdAt: `${yesterdayIso}T15:00:00.000Z`,
    },
    {
      id: 'apt-preview-3',
      clientId: 'preview-client-3',
      preRegisteredClientId: null,
      clientName: 'Larissa Mendonça',
      clientPhone: '(69) 99333-4455',
      isPreRegistered: false,
      serviceId: 'preview-srv-3',
      serviceName: 'Manutenção de Fibra + Nail Art',
      scheduledDate: todayIso,
      startTime: '19:00',
      endTime: '20:30',
      period: 'night',
      durationMinutes: 90,
      price: 165,
      status: 'confirmed',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
      bookingCode: 'MQ-8419',
      notes: 'Turno noturno.',
      cancellationReason: '',
      createdAt: `${yesterdayIso}T18:10:00.000Z`,
    },
    {
      id: 'apt-preview-next-client',
      clientId: 'preview-client-id',
      preRegisteredClientId: null,
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      isPreRegistered: false,
      serviceId: 'preview-srv-2',
      serviceName: 'Manutenção de Blindagem Premium',
      scheduledDate: tomorrowIso,
      startTime: '15:00',
      endTime: '16:30',
      period: 'afternoon',
      durationMinutes: 90,
      price: 160,
      status: 'confirmed',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
      bookingCode: 'MQ-8428',
      notes: '',
      cancellationReason: '',
      createdAt: `${todayIso}T08:00:00.000Z`,
    },
    {
      id: 'apt-preview-old-4',
      clientId: 'preview-client-4',
      preRegisteredClientId: null,
      clientName: 'Fernanda Costa',
      clientPhone: '(69) 99444-5566',
      isPreRegistered: false,
      serviceId: 'preview-srv-1',
      serviceName: 'Banho de Gel',
      scheduledDate: oldDateIso,
      startTime: '10:00',
      endTime: '11:30',
      period: 'morning',
      durationMinutes: 90,
      price: 140,
      status: 'completed',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
      bookingCode: 'MQ-7104',
      notes: '',
      cancellationReason: '',
      createdAt: `${oldDateIso}T08:00:00.000Z`,
    },
    {
      id: 'apt-preview-old-5',
      clientId: 'preview-client-5',
      preRegisteredClientId: null,
      clientName: 'Juliana Ribeiro',
      clientPhone: '(69) 99555-6677',
      isPreRegistered: false,
      serviceId: 'preview-srv-4',
      serviceName: 'Pedicure Spa',
      scheduledDate: oldDateIso,
      startTime: '16:00',
      endTime: '17:00',
      period: 'afternoon',
      durationMinutes: 60,
      price: 95,
      status: 'cancelled_in_time',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
      bookingCode: 'MQ-7109',
      notes: '',
      cancellationReason: 'Viagem a trabalho',
      createdAt: `${oldDateIso}T09:00:00.000Z`,
    },
  ];

  previewState.payments = [
    {
      id: 'pay-preview-1',
      appointmentId: 'apt-preview-1',
      clientId: 'preview-client-id',
      clientName: 'Camila Ferreira',
      serviceName: 'Alongamento em Fibra de Vidro',
      bookingCode: 'MQ-8412',
      method: 'pix',
      paymentType: 'full',
      status: 'paid',
      amountPaid: 220,
      amountPending: 0,
      notes: 'Pix confirmado no balcão',
      paidAt: `${todayIso}T11:35:00.000Z`,
    },
    {
      id: 'pay-preview-2',
      appointmentId: 'apt-preview-2',
      clientId: 'preview-client-2',
      clientName: 'Beatriz Oliveira',
      serviceName: 'Blindagem em Gel + Esmaltação',
      bookingCode: 'MQ-8415',
      method: 'pix',
      paymentType: 'deposit',
      status: 'paid',
      amountPaid: 50,
      amountPending: 100,
      notes: 'Sinal de reserva — restante no local',
      paidAt: `${todayIso}T09:10:00.000Z`,
    },
    {
      id: 'pay-preview-3',
      appointmentId: 'apt-preview-old-4',
      clientId: 'preview-client-4',
      clientName: 'Fernanda Costa',
      serviceName: 'Banho de Gel',
      bookingCode: 'MQ-7104',
      method: 'card',
      paymentType: 'full',
      status: 'paid',
      amountPaid: 140,
      amountPending: 0,
      notes: 'Crédito 1x',
      paidAt: `${oldDateIso}T11:40:00.000Z`,
    },
  ];

  previewState.transactions = [
    {
      id: 'tx-preview-mirror-1',
      type: 'income',
      category: 'Atendimento',
      description: 'Alongamento em Fibra de Vidro — Camila Ferreira',
      amount: 220,
      transactionDate: todayIso,
      createdBy: 'preview-owner-id',
      createdAt: `${todayIso}T11:35:00.000Z`,
    },
    {
      id: 'tx-preview-1',
      type: 'expense',
      category: 'Insumos e géis',
      description: 'Reposição urgente de top coat e lixas descartáveis',
      amount: 68.5,
      transactionDate: todayIso,
      createdBy: 'preview-owner-id',
      createdAt: `${todayIso}T08:40:00.000Z`,
    },
    {
      id: 'tx-preview-2',
      type: 'expense',
      category: 'Café e copa',
      description: 'Cápsulas de café e água mineral para atendimento',
      amount: 32,
      transactionDate: todayIso,
      createdBy: 'preview-owner-id',
      createdAt: `${todayIso}T10:15:00.000Z`,
    },
    {
      id: 'tx-preview-3',
      type: 'income',
      category: 'Venda de produto',
      description: 'Óleo hidratante de cutículas (venda balcão)',
      amount: 45,
      transactionDate: todayIso,
      createdBy: 'preview-owner-id',
      createdAt: `${todayIso}T11:45:00.000Z`,
    },
  ];

  previewState.notes = [
    {
      id: 'note-preview-1',
      clientId: 'preview-client-id',
      authorId: 'preview-owner-id',
      authorName: 'Mariane Quintiliano',
      noteText:
        'Prefere blindagem com camada fina em tom nude rosado. Sensível a primer ácido — usar sempre primer sem ácido.',
      isPinned: true,
      createdAt: `${twoDaysAgoIso}T15:30:00.000Z`,
    },
    {
      id: 'note-preview-2',
      clientId: 'preview-client-2',
      authorId: 'preview-owner-id',
      authorName: 'Mariane Quintiliano',
      noteText: 'Gosta de formato bailarina curto e café sem açúcar.',
      isPinned: false,
      createdAt: `${yesterdayIso}T16:00:00.000Z`,
    },
  ];

  previewState.notifications = [
    {
      id: 'notif-admin-1',
      recipientRole: 'owner',
      eventType: 'new_booking',
      title: 'Novo agendamento confirmado',
      message:
        'Larissa Mendonça reservou Manutenção de Fibra e Nail Art para hoje às 19:00 (#MQ-8419).',
      metadata: {
        booking_code: 'MQ-8419',
        client_name: 'Larissa Mendonça',
        service_name: 'Manutenção de Fibra e Nail Art',
        scheduled_date: todayIso,
        start_time: '19:00',
        end_time: '20:30',
        period: 'night',
        price: 165,
        status: 'confirmed',
      },
      isRead: false,
      createdAt: `${todayIso}T08:15:00.000Z`,
    },
    {
      id: 'notif-admin-2',
      recipientRole: 'owner',
      eventType: 'payment_recorded',
      title: 'Pagamento registrado e recibo emitido',
      message:
        'Beatriz Oliveira enviou sinal de R$ 50,00 via Pix para Blindagem em Gel (saldo pendente R$ 100,00).',
      metadata: {
        client_name: 'Beatriz Oliveira',
        service_name: 'Blindagem em Gel',
        method: 'pix',
        payment_type: 'deposit',
        amount_paid: 50,
        amount_pending: 100,
        receipt_code: 'REC-20261209-002',
      },
      isRead: false,
      createdAt: `${todayIso}T09:12:00.000Z`,
    },
    {
      id: 'notif-admin-3',
      recipientRole: 'owner',
      eventType: 'rescheduled_booking',
      title: 'Reagendamento confirmado no prazo',
      message:
        'Camila Ferreira alterou o atendimento de Manutenção de Blindagem Premium de 09/12 às 15:00 para 12/12 às 10:00.',
      metadata: {
        client_name: 'Camila Ferreira',
        service_name: 'Manutenção de Blindagem Premium',
        old_date: '2026-12-09',
        old_start_time: '15:00',
        new_date: '2026-12-12',
        new_start_time: '10:00',
        new_booking_code: 'MQ-261212-CF03',
      },
      isRead: true,
      createdAt: `${todayIso}T08:02:00.000Z`,
    },
  ];

  previewState.initialized = true;
  return previewState;
}

function buildPreviewDashboard(): AdminDashboardPayload {
  const st = ensurePreviewState();
  const today = new Date();
  const todayIso = getLocalIsoDate(today);
  const weekRange = getCurrentWeekRangeIso(today);

  const payByApt = new Map<string, { paid: number; pending: number }>();
  for (const p of st.payments) {
    if (!p.appointmentId || p.status === 'refunded') continue;
    const curr = payByApt.get(p.appointmentId) ?? { paid: 0, pending: 0 };
    if (p.amountPaid > 0) curr.paid = roundMoney(curr.paid + p.amountPaid);
    if (p.status === 'pending') {
      curr.pending = roundMoney(curr.pending + p.amountPending);
    }
    payByApt.set(p.appointmentId, curr);
  }

  const allTodayAppointments = st.appointments.filter(
    (a) => a.scheduledDate === todayIso,
  );

  const todayQueue: DashboardQueueItem[] = filterActiveTodayQueue(
    allTodayAppointments,
    todayIso,
  ).map((a) => {
    const totals = payByApt.get(a.id) ?? { paid: 0, pending: 0 };
    return { ...a, paidTotal: totals.paid, pendingTotal: totals.pending };
  });

  const activeSet = new Set(['pending', 'confirmed', 'completed', 'suspended']);
  const todayAppointmentsCount = allTodayAppointments.filter((a) =>
    activeSet.has(a.status),
  ).length;
  const todayCompletedCount = allTodayAppointments.filter(
    (a) => a.status === 'completed',
  ).length;

  let todayPayRev = 0;
  let todayPayCount = 0;
  let todayPending = 0;
  let weekPayRev = 0;
  let weekPending = 0;

  for (const p of st.payments) {
    if (p.status === 'refunded') continue;
    const pIso = p.paidAt ? toStudioIsoDate(p.paidAt) : '';
    const inWeek = pIso >= weekRange.startIso && pIso <= weekRange.endIso;
    if (pIso && p.amountPaid > 0) {
      if (inWeek) weekPayRev += p.amountPaid;
      if (pIso === todayIso) {
        todayPayRev += p.amountPaid;
        todayPayCount += 1;
      }
    }
    if (p.status === 'pending') {
      const dueIso = p.dueDate ? toStudioIsoDate(p.dueDate) : '';
      if (dueIso && dueIso >= weekRange.startIso && dueIso <= weekRange.endIso) {
        weekPending += p.amountPending;
      }
      if (dueIso && dueIso === todayIso) todayPending += p.amountPending;
    }
  }

  let todayCashIn = 0;
  let todayCashOut = 0;
  let weekCashIn = 0;
  let weekCashOut = 0;

  const dedupedPreviewTx = filterNonMirroredCashTransactions(
    st.transactions,
    st.payments,
  );
  for (const tx of dedupedPreviewTx) {
    const inWeek =
      tx.transactionDate >= weekRange.startIso &&
      tx.transactionDate <= weekRange.endIso;
    if (tx.type === 'income') {
      if (inWeek) weekCashIn += tx.amount;
      if (tx.transactionDate === todayIso) todayCashIn += tx.amount;
    } else {
      if (inWeek) weekCashOut += tx.amount;
      if (tx.transactionDate === todayIso) todayCashOut += tx.amount;
    }
  }

  const unread = st.notifications.filter((n) => !n.isRead).length;

  return {
    todayDate: todayIso,
    weekRange,
    metrics: {
      todayAppointmentsCount,
      todayCompletedCount,
      todayRevenue: roundMoney(todayPayRev + todayCashIn),
      todayPaymentsRevenue: roundMoney(todayPayRev),
      todayPaymentsCount: todayPayCount,
      todayPending: roundMoney(todayPending),
      todayCashIncome: roundMoney(todayCashIn),
      todayCashExpense: roundMoney(todayCashOut),
      todayCashBalance: roundMoney(todayCashIn - todayCashOut),
      weekEntriesTotal: roundMoney(weekPayRev + weekCashIn),
      weekPaymentsRevenue: roundMoney(weekPayRev),
      weekCashIncome: roundMoney(weekCashIn),
      weekCashExpense: roundMoney(weekCashOut),
      weekPending: roundMoney(weekPending),
      pendingAlertsCount: unread,
      unreadNotificationsCount: unread,
      pendingRenewalsCount: 0,
    },
    todayQueue,
    recentNotifications: [...st.notifications],
  };
}

function buildPreviewCrm(): AdminCrmPayload {
  const st = ensurePreviewState();
  const today = new Date();
  const cancelledSet = new Set([
    'cancelled',
    'cancelled_in_time',
    'cancelled_after_suspension',
    'missed_deadline',
    'no_show',
  ]);

  const nowMs = Date.now();
  const previewVisitFixtures: Array<{
    readonly lastPortalVisitAt: string | null;
    readonly portalVisitsCount: number;
    readonly lastVisitDevice: string | null;
    readonly daysSinceLastVisit: number | null;
    readonly inactivityStatus: 'active' | 'attention' | 'inactive' | 'never_accessed';
  }> = [
    {
      lastPortalVisitAt: new Date(nowMs - 2 * 60 * 60 * 1000).toISOString(),
      portalVisitsCount: 14,
      lastVisitDevice: 'mobile',
      daysSinceLastVisit: 0,
      inactivityStatus: 'active',
    },
    {
      lastPortalVisitAt: new Date(nowMs - 21 * 24 * 60 * 60 * 1000).toISOString(),
      portalVisitsCount: 5,
      lastVisitDevice: 'desktop',
      daysSinceLastVisit: 21,
      inactivityStatus: 'attention',
    },
    {
      lastPortalVisitAt: new Date(nowMs - 42 * 24 * 60 * 60 * 1000).toISOString(),
      portalVisitsCount: 2,
      lastVisitDevice: 'mobile',
      daysSinceLastVisit: 42,
      inactivityStatus: 'inactive',
    },
    {
      lastPortalVisitAt: null,
      portalVisitsCount: 0,
      lastVisitDevice: null,
      daysSinceLastVisit: null,
      inactivityStatus: 'never_accessed',
    },
  ];

  const clients: CrmClientSummary[] = st.clients.map((c, index) => {
    const apts = st.appointments.filter((a) => a.clientId === c.id);
    const pays = st.payments.filter((p) => p.clientId === c.id);
    const notesCount = st.notes.filter((n) => n.clientId === c.id).length;
    const totalSpent = roundMoney(
      pays
        .filter((p) => p.status !== 'refunded')
        .reduce((acc, p) => acc + p.amountPaid, 0),
    );
    const totalPending = roundMoney(
      pays
        .filter((p) => p.status === 'pending')
        .reduce((acc, p) => acc + p.amountPending, 0),
    );
    const completedDates = apts
      .filter((a) => a.status === 'completed' || a.status === 'confirmed')
      .map((a) => a.scheduledDate)
      .sort()
      .reverse();
    const visitFixture =
      previewVisitFixtures[index % previewVisitFixtures.length];

    return {
      ...c,
      totalAppointments: apts.length,
      completedAppointments: apts.filter((a) => a.status === 'completed').length,
      cancelledAppointments: apts.filter((a) => cancelledSet.has(a.status)).length,
      totalSpent,
      totalPending,
      lastVisitDate: completedDates[0] ?? null,
      activityStatus: isClientActiveLast30Days(apts, today)
        ? 'active'
        : 'inactive',
      notesCount,
      lastPortalVisitAt: visitFixture.lastPortalVisitAt,
      portalVisitsCount: visitFixture.portalVisitsCount,
      lastVisitDevice: visitFixture.lastVisitDevice,
      daysSinceLastVisit: visitFixture.daysSinceLastVisit,
      inactivityStatus: visitFixture.inactivityStatus,
    };
  });

  return { clients, preRegisteredClients: [] };
}

function buildPreviewClientDetail(clientId: string): AdminClientDetailPayload {
  const st = ensurePreviewState();
  const client =
    st.clients.find((c) => c.id === clientId) ?? st.clients[0];

  return {
    client,
    appointments: st.appointments
      .filter((a) => a.clientId === client.id)
      .sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate)),
    payments: st.payments
      .filter((p) => p.clientId === client.id)
      .sort((a, b) => (b.paidAt ?? '').localeCompare(a.paidAt ?? '')),
    notes: st.notes
      .filter((n) => n.clientId === client.id)
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        return b.createdAt.localeCompare(a.createdAt);
      }),
  };
}

function buildPreviewCashFlow(dateIso: string): AdminCashFlowPayload {
  const st = ensurePreviewState();
  const liveAppointments = getPreviewAppointmentsSnapshot();
  const appointments = liveAppointments.length > 0 ? liveAppointments : [...st.appointments];
  return {
    date: dateIso,
    dailySummary: computeDailyCashSummary(
      st.transactions,
      st.payments,
      dateIso,
    ),
    forecastSummary: computeForecastRevenueSummary(appointments),
    transactions: [...st.transactions],
    payments: [...st.payments],
    appointments,
  };
}

// ---------- Normalizadores de resposta da API ----------

interface RawApiAppointment {
  readonly id: string;
  readonly client_id: string | null;
  readonly pre_registered_client_id?: string | null;
  readonly client_name?: string;
  readonly client_phone?: string;
  readonly is_pre_registered?: boolean;
  readonly service_id: string | null;
  readonly service_name: string;
  readonly service_category?: string | null;
  readonly scheduled_date: string;
  readonly start_time: string;
  readonly end_time: string;
  readonly period: 'morning' | 'afternoon' | 'night';
  readonly duration_minutes: number;
  readonly price: number;
  readonly status: AppointmentRecord['status'];
  readonly booking_origin?: AppointmentRecord['bookingOrigin'];
  readonly rescheduled_from_id?: string | null;
  readonly booking_code?: string | null;
  readonly notes?: string | null;
  readonly cancellation_reason?: string | null;
  readonly payment_status?: AppointmentRecord['paymentStatus'];
  readonly payment_due_date?: string | null;
  readonly created_at: string;
  readonly paid_total?: number;
  readonly pending_total?: number;
}

function mapRawAppointment(raw: RawApiAppointment): DashboardQueueItem {
  return {
    id: raw.id,
    clientId: raw.client_id,
    preRegisteredClientId: raw.pre_registered_client_id ?? null,
    clientName: resolveArchivedClientName(
      raw,
      !raw.client_id && !raw.pre_registered_client_id
        ? 'Cliente arquivado'
        : 'Cliente',
    ),
    clientPhone: raw.client_phone ?? '',
    isPreRegistered: Boolean(raw.is_pre_registered),
    serviceId: raw.service_id,
    serviceName: raw.service_name,
    serviceCategory: raw.service_category ?? null,
    scheduledDate: raw.scheduled_date,
    startTime: String(raw.start_time ?? '').slice(0, 5),
    endTime: String(raw.end_time ?? '').slice(0, 5),
    period: raw.period,
    durationMinutes: Number(raw.duration_minutes) || 60,
    price: Number(raw.price) || 0,
    status: raw.status,
    bookingOrigin: raw.booking_origin ?? 'standard',
    rescheduledFromId: raw.rescheduled_from_id ?? null,
    bookingCode: raw.booking_code ?? undefined,
    notes: raw.notes ?? '',
    cancellationReason: raw.cancellation_reason ?? '',
    paymentStatus: raw.payment_status ?? undefined,
    paymentDueDate: raw.payment_due_date ?? null,
    createdAt: raw.created_at,
    paidTotal: Number(raw.paid_total) || 0,
    pendingTotal: Number(raw.pending_total) || 0,
  };
}

interface RawNotification {
  readonly id: string;
  readonly recipient_role: string;
  readonly event_type: string;
  readonly title: string;
  readonly message: string;
  readonly metadata?: Record<string, unknown> | null;
  readonly is_read: boolean;
  readonly created_at: string;
}

function mapRawNotification(raw: RawNotification): NotificationEventRecord {
  return {
    id: raw.id,
    recipientRole: raw.recipient_role,
    eventType: raw.event_type,
    title: raw.title,
    message: raw.message,
    metadata: raw.metadata ?? {},
    isRead: Boolean(raw.is_read),
    createdAt: raw.created_at,
  };
}

// ---------- Operações Públicas do Serviço Financeiro & CRM ----------

export async function fetchAdminDashboard(
  sessionToken?: string | null,
  options?: { readonly force?: boolean },
): Promise<AdminDashboardPayload> {
  if (isPreviewMode(sessionToken)) {
    return buildPreviewDashboard();
  }

  const currentTodayIso = getLocalIsoDate(new Date());
  const cached = peekCachedValue<AdminDashboardPayload>(CACHE_DASHBOARD);
  const isStaleDay = Boolean(cached && cached.todayDate !== currentTodayIso);

  return fetchWithCache(
    CACHE_DASHBOARD,
    async () => {
      const headers = await buildAdminHeaders(sessionToken);
      const response = await apiFetch('/api/admin/finance?resource=dashboard', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
      });
      if (response.status === 401) {
        notifyAdminSessionExpired(
          'Sessão administrativa expirada. Faça login novamente.',
        );
      }
      const data = await readApiJsonSafe<{
        ok?: boolean;
        todayDate?: string;
        weekRange?: { startIso: string; endIso: string };
        metrics?: AdminDashboardMetrics;
        todayQueue?: RawApiAppointment[];
        recentNotifications?: RawNotification[];
        error?: unknown;
      }>(response);
      if (!response.ok || !data.ok || !data.metrics) {
        throw new Error(
          extractApiErrorMessage(
            data,
            'Não foi possível carregar o Dashboard Executivo.',
          ),
        );
      }
      const resolvedTodayIso = data.todayDate ?? currentTodayIso;
      const mappedQueue = (data.todayQueue ?? []).map(mapRawAppointment);
      const activeQueue = filterActiveTodayQueue(mappedQueue, resolvedTodayIso);
      return {
        todayDate: resolvedTodayIso,
        weekRange: data.weekRange ?? getCurrentWeekRangeIso(new Date()),
        metrics: data.metrics,
        todayQueue: activeQueue,
        recentNotifications: (data.recentNotifications ?? []).map(
          mapRawNotification,
        ),
      };
    },
    { ttlMs: 15_000, forceRefresh: Boolean(options?.force || isStaleDay) },
  );
}

export interface AdminClientVisitTelemetryRow {
  readonly id: string;
  readonly fullName: string;
  readonly lastPortalVisitAt: string | null;
  readonly portalVisitsCount: number;
  readonly lastVisitDevice: string | null;
  readonly daysSinceLastVisit: number | null;
  readonly inactivityStatus:
    | 'active'
    | 'attention'
    | 'inactive'
    | 'never_accessed';
}

function normalizeVisitInactivityStatus(
  raw: unknown,
): 'active' | 'attention' | 'inactive' | 'never_accessed' {
  if (
    raw === 'active' ||
    raw === 'attention' ||
    raw === 'inactive' ||
    raw === 'never_accessed'
  ) {
    return raw;
  }
  return 'never_accessed';
}

export async function fetchAdminClientsWithVisitsFast(): Promise<
  AdminClientVisitTelemetryRow[]
> {
  const client =
    getSupabaseClient() ?? (await bootstrapSupabaseClient().catch(() => null));
  if (!client) {
    return buildPreviewCrm().clients.map((c) => ({
      id: c.id,
      fullName: c.fullName,
      lastPortalVisitAt: c.lastPortalVisitAt ?? null,
      portalVisitsCount: c.portalVisitsCount ?? 0,
      lastVisitDevice: c.lastVisitDevice ?? null,
      daysSinceLastVisit: c.daysSinceLastVisit ?? null,
      inactivityStatus: normalizeVisitInactivityStatus(c.inactivityStatus),
    }));
  }

  try {
    const { data, error } = await client.rpc(
      'admin_list_clients_with_visits_fast',
    );
    if (error || !data || typeof data !== 'object') {
      return [];
    }
    const raw = data as { items?: unknown };
    if (!Array.isArray(raw.items)) return [];
    return raw.items
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((row) => ({
        id: String(row.id ?? ''),
        fullName: String(row.full_name ?? ''),
        lastPortalVisitAt:
          typeof row.last_portal_visit_at === 'string'
            ? row.last_portal_visit_at
            : null,
        portalVisitsCount:
          typeof row.portal_visits_count === 'number'
            ? row.portal_visits_count
            : Number(row.portal_visits_count ?? 0) || 0,
        lastVisitDevice:
          typeof row.last_visit_device === 'string'
            ? row.last_visit_device
            : null,
        daysSinceLastVisit:
          typeof row.days_since_last_visit === 'number'
            ? row.days_since_last_visit
            : row.days_since_last_visit != null &&
                Number.isFinite(Number(row.days_since_last_visit))
              ? Number(row.days_since_last_visit)
              : null,
        inactivityStatus: normalizeVisitInactivityStatus(row.inactivity_status),
      }))
      .filter((row) => row.id.length > 0);
  } catch {
    return [];
  }
}

export async function fetchAdminCrm(
  sessionToken?: string | null,
  options?: { readonly force?: boolean },
): Promise<AdminCrmPayload> {
  if (isPreviewMode(sessionToken)) {
    return buildPreviewCrm();
  }

  return fetchWithCache(
    CACHE_CRM,
    async () => {
      const headers = await buildAdminHeaders(sessionToken);
      const [response, visitRows] = await Promise.all([
        apiFetch('/api/admin/finance?resource=crm', {
          method: 'GET',
          credentials: 'same-origin',
          headers,
        }),
        fetchAdminClientsWithVisitsFast(),
      ]);
      if (response.status === 401) {
        notifyAdminSessionExpired(
          'Sessão administrativa expirada. Faça login novamente.',
        );
      }
      const data = await readApiJsonSafe<{
        ok?: boolean;
        clients?: CrmClientSummary[];
        preRegisteredClients?: {
          id: string;
          first_name: string;
          phone?: string | null;
          contact_channel?: string | null;
          status?: 'pending' | 'converted' | 'cancelled' | null;
          notes?: string | null;
          claimed_user_id?: string | null;
          claimed_at?: string | null;
          created_at: string;
        }[];
        error?: unknown;
      }>(response);
      if (!response.ok || !data.ok) {
        throw new Error(
          extractApiErrorMessage(data, 'Falha ao carregar clientes do CRM.'),
        );
      }
      const visitsById = new Map(visitRows.map((row) => [row.id, row]));
      const mergedClients: CrmClientSummary[] = (data.clients ?? []).map(
        (clientItem) => {
          const visit = visitsById.get(clientItem.id);
          if (!visit) return clientItem;
          return {
            ...clientItem,
            lastPortalVisitAt:
              visit.lastPortalVisitAt ?? clientItem.lastPortalVisitAt ?? null,
            portalVisitsCount:
              visit.portalVisitsCount ?? clientItem.portalVisitsCount ?? 0,
            lastVisitDevice:
              visit.lastVisitDevice ?? clientItem.lastVisitDevice ?? null,
            daysSinceLastVisit:
              visit.daysSinceLastVisit ?? clientItem.daysSinceLastVisit ?? null,
            inactivityStatus:
              visit.inactivityStatus ?? clientItem.inactivityStatus,
          };
        },
      );
      return {
        clients: mergedClients,
        preRegisteredClients: (data.preRegisteredClients ?? []).map((p) => ({
          id: p.id,
          firstName: p.first_name,
          phone: p.phone ?? null,
          contactChannel:
            p.contact_channel === 'instagram' ? 'instagram' : 'whatsapp',
          status: p.status ?? 'pending',
          notes: p.notes ?? '',
          claimedUserId: p.claimed_user_id ?? null,
          claimedAt: p.claimed_at ?? null,
          createdAt: p.created_at,
        })),
      };
    },
    { ttlMs: 20_000, forceRefresh: options?.force },
  );
}

export async function fetchAdminClientDetail(
  clientId: string,
  sessionToken?: string | null,
): Promise<AdminClientDetailPayload> {
  if (isPreviewMode(sessionToken)) {
    return buildPreviewClientDetail(clientId);
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await apiFetch(
    `/api/admin/finance?resource=client-detail&clientId=${encodeURIComponent(clientId)}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
  );
  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }
  const data = await readApiJsonSafe<{
    ok?: boolean;
    client?: AdminClientDetailPayload['client'];
    appointments?: RawApiAppointment[];
    payments?: PaymentRecord[];
    notes?: ClientNoteRecord[];
    error?: unknown;
  }>(response);
  if (!response.ok || !data.ok || !data.client) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível carregar a ficha da cliente.'),
    );
  }
  return {
    client: data.client,
    appointments: (data.appointments ?? []).map(mapRawAppointment),
    payments: data.payments ?? [],
    notes: data.notes ?? [],
  };
}

export async function createAdminClientNote(
  input: {
    readonly clientId: string;
    readonly noteText: string;
    readonly isPinned?: boolean;
  },
  sessionToken?: string | null,
): Promise<ClientNoteRecord> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    const created: ClientNoteRecord = {
      id: `note-${Date.now()}`,
      clientId: input.clientId,
      authorId: 'preview-owner-id',
      authorName: 'Mariane Quintiliano',
      noteText: input.noteText.trim(),
      isPinned: Boolean(input.isPinned),
      createdAt: new Date().toISOString(),
    };
    st.notes = [created, ...st.notes];
    invalidateFinanceCaches();
    return created;
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await apiFetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'create-note',
      clientId: input.clientId,
      noteText: input.noteText,
      isPinned: Boolean(input.isPinned),
    }),
  });
  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }
  const data = await readApiJsonSafe<{
    ok?: boolean;
    note?: ClientNoteRecord;
    error?: unknown;
  }>(response);
  if (!response.ok || !data.ok || !data.note) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível salvar a anotação.'),
    );
  }
  invalidateFinanceCaches();
  return data.note;
}

export async function toggleAdminClientNotePin(
  noteId: string,
  isPinned: boolean,
  sessionToken?: string | null,
): Promise<void> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    st.notes = st.notes.map((n) => (n.id === noteId ? { ...n, isPinned } : n));
    invalidateFinanceCaches();
    return;
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await apiFetch('/api/admin/finance', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'toggle-pin-note',
      noteId,
      isPinned,
    }),
  });
  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }
  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(response);
  if (!response.ok || !data.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível atualizar o destaque da nota.',
      ),
    );
  }
  invalidateFinanceCaches();
}

export async function deleteAdminClientNote(
  noteId: string,
  sessionToken?: string | null,
): Promise<void> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    st.notes = st.notes.filter((n) => n.id !== noteId);
    invalidateFinanceCaches();
    return;
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await apiFetch(
    `/api/admin/finance?noteId=${encodeURIComponent(noteId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
    },
  );
  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }
  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(response);
  if (!response.ok || !data.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível excluir a anotação.'),
    );
  }
  invalidateFinanceCaches();
}

export async function fetchAdminCashFlow(
  dateIso: string,
  sessionToken?: string | null,
  options?: { readonly force?: boolean },
): Promise<AdminCashFlowPayload> {
  if (isPreviewMode(sessionToken)) {
    return buildPreviewCashFlow(dateIso);
  }

  return fetchWithCache(
    `${CACHE_CASH_PREFIX}${dateIso}`,
    async () => {
      const headers = await buildAdminHeaders(sessionToken);
      const response = await apiFetch(
        `/api/admin/finance?resource=cash&date=${encodeURIComponent(dateIso)}`,
        {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers,
        },
      );
      if (response.status === 401) {
        notifyAdminSessionExpired(
          'Sessão administrativa expirada. Faça login novamente.',
        );
      }
      const data = await readApiJsonSafe<{
        ok?: boolean;
        date?: string;
        dailySummary?: DailyCashSummary;
        forecastSummary?: ForecastRevenueSummary;
        transactions?: CashTransactionRecord[];
        payments?: PaymentRecord[];
        appointments?: RawApiAppointment[];
        error?: unknown;
      }>(response);
      if (!response.ok || !data.ok || !data.dailySummary) {
        throw new Error(
          extractApiErrorMessage(data, 'Falha ao carregar fluxo de caixa.'),
        );
      }
      const mappedAppointments = (data.appointments ?? []).map(mapRawAppointment);
      return {
        date: data.date ?? dateIso,
        dailySummary: data.dailySummary,
        forecastSummary:
          data.forecastSummary ?? computeForecastRevenueSummary(mappedAppointments),
        transactions: data.transactions ?? [],
        payments: data.payments ?? [],
        appointments: mappedAppointments,
      };
    },
    { ttlMs: 15_000, forceRefresh: options?.force },
  );
}

export async function createAdminPayment(
  input: {
    readonly appointmentId?: string | null;
    readonly clientId?: string | null;
    readonly preClientId?: string | null;
    readonly clientName?: string;
    readonly serviceName?: string;
    readonly bookingCode?: string | null;
    readonly method: PaymentMethod | null;
    readonly paymentType: PaymentType;
    readonly totalPrice: number;
    readonly amountPaid: number;
    readonly dueDate?: string | null;
    readonly notes?: string;
  },
  sessionToken?: string | null,
): Promise<PaymentRecord> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    const calc = computePaymentAmounts({
      totalPrice: input.totalPrice,
      paymentType: input.paymentType,
      amountPaidInput: input.amountPaid,
    });
    if (!calc.ok) {
      throw new Error(calc.error ?? 'Valores inválidos para pagamento.');
    }
    const isDeferred = input.paymentType === 'deferred';
    const created: PaymentRecord = {
      id: `pay-${Date.now()}`,
      appointmentId: input.appointmentId ?? null,
      clientId: input.clientId ?? null,
      preClientId: input.preClientId ?? null,
      clientName: input.clientName ?? 'Cliente',
      serviceName: input.serviceName ?? 'Atendimento',
      bookingCode: input.bookingCode ?? null,
      method: isDeferred ? null : input.method,
      paymentType: input.paymentType,
      status: calc.status as PaymentStatus,
      amountPaid: calc.amountPaid,
      amountPending: calc.amountPending,
      notes: input.notes?.trim() ?? '',
      paidAt: isDeferred ? null : new Date().toISOString(),
      dueDate: calc.amountPending > 0 ? input.dueDate ?? null : null,
    };
    st.payments = [created, ...st.payments];

    if (input.appointmentId) {
      let matchedApt: AppointmentRecord | null = null;
      st.appointments = st.appointments.map((apt) => {
        if (apt.id !== input.appointmentId) return apt;
        matchedApt = {
          ...apt,
          status: 'completed',
          paymentStatus: isDeferred
            ? 'deferred'
            : calc.amountPending > 0
              ? 'partial'
              : 'paid',
          paymentDueDate: calc.amountPending > 0 ? input.dueDate ?? null : null,
        };
        return matchedApt;
      });
      const syncedFromAgenda = markPreviewAppointmentCompleted(input.appointmentId);
      const aptMeta = syncedFromAgenda ?? matchedApt;

      if (!isDeferred && calc.amountPaid > 0 && input.method) {
        recordPreviewCompletedAppointmentArchive({
          appointmentId: input.appointmentId,
          clientName: input.clientName ?? aptMeta?.clientName ?? 'Cliente',
          serviceName: input.serviceName ?? aptMeta?.serviceName ?? 'Atendimento',
          scheduledDate: aptMeta?.scheduledDate ?? null,
          startTime: aptMeta?.startTime ?? null,
          bookingCode: input.bookingCode ?? aptMeta?.bookingCode ?? null,
          amountPaid: calc.amountPaid,
          method: input.method,
          notes: input.notes?.trim() ?? '',
        });
      }
      markPreviewPendencyResolvedByAppointment(input.appointmentId, {
        resolvePastPendencies: true,
        resolvePaymentPendencies: !isDeferred && calc.amountPending === 0,
      });
    }

    invalidateFinanceCaches();
    invalidateQueryCache('appointments:');
    triggerFinancialRefresh();
    emitPendenciesUpdated();
    return created;
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await apiFetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'create-payment',
      appointmentId: input.appointmentId ?? null,
      clientId: input.clientId ?? null,
      preClientId: input.preClientId ?? null,
      serviceName: input.serviceName ?? 'Atendimento',
      method: input.paymentType === 'deferred' ? null : input.method,
      paymentType: input.paymentType,
      totalPrice: input.totalPrice,
      amountPaid: input.amountPaid,
      dueDate: input.dueDate && input.dueDate.trim() ? input.dueDate.trim() : null,
      notes: input.notes ?? '',
    }),
  });
  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }
  const data = await readApiJsonSafe<{
    ok?: boolean;
    payment?: PaymentRecord;
    error?: unknown;
  }>(response);
  if (!response.ok || !data.ok || !data.payment) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível registrar o pagamento.'),
    );
  }
  invalidateFinanceCaches();
  invalidateQueryCache('appointments:');
  triggerFinancialRefresh();
  emitPendenciesUpdated();
  return {
    ...data.payment,
    clientName: input.clientName ?? data.payment.clientName ?? 'Cliente',
  };
}

export async function deleteAdminPayment(
  paymentId: string,
  sessionToken?: string | null,
): Promise<void> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    const target = st.payments.find((p) => p.id === paymentId);
    if (target) {
      const mirroredIds = findMirroredCashTransactionIdsForPayment(
        target,
        st.transactions,
        {
          serviceName: target.serviceName,
          clientName: target.clientName,
        },
      );
      if (mirroredIds.length > 0) {
        st.transactions = st.transactions.filter(
          (tx) => !mirroredIds.includes(tx.id),
        );
      }
      st.payments = st.payments.filter((p) => p.id !== paymentId);
      if (target.appointmentId) {
        const remainingForApt = st.payments.filter(
          (p) => p.appointmentId === target.appointmentId,
        );
        const nextState = computeAppointmentPaymentStateFromPayments(remainingForApt);
        st.appointments = st.appointments.map((apt) =>
          apt.id === target.appointmentId
            ? {
                ...apt,
                paymentStatus: nextState.paymentStatus,
                paymentDueDate: nextState.paymentDueDate,
              }
            : apt,
        );
      }
    } else {
      st.payments = st.payments.filter((p) => p.id !== paymentId);
    }
    invalidateFinanceCaches();
    return;
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await apiFetch(
    `/api/admin/finance?paymentId=${encodeURIComponent(paymentId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
    },
  );
  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }
  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(response);
  if (!response.ok || !data.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível excluir o pagamento.'),
    );
  }
  invalidateFinanceCaches();
}

export async function createAdminCashTransaction(
  input: {
    readonly type: CashTransactionType;
    readonly category: string;
    readonly description: string;
    readonly amount: number;
    readonly transactionDate: string;
  },
  sessionToken?: string | null,
): Promise<CashTransactionRecord> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    const created: CashTransactionRecord = {
      id: `tx-${Date.now()}`,
      type: input.type,
      category: input.category.trim(),
      description: input.description.trim(),
      amount: roundMoney(input.amount),
      transactionDate: input.transactionDate,
      createdBy: 'preview-owner-id',
      createdAt: new Date().toISOString(),
    };
    st.transactions = [created, ...st.transactions];
    invalidateFinanceCaches();
    return created;
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await apiFetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'create-cash',
      type: input.type,
      category: input.category,
      description: input.description,
      amount: input.amount,
      transactionDate: input.transactionDate,
    }),
  });
  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }
  const data = await readApiJsonSafe<{
    ok?: boolean;
    transaction?: CashTransactionRecord;
    error?: unknown;
  }>(response);
  if (!response.ok || !data.ok || !data.transaction) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível registrar no caixa.'),
    );
  }
  invalidateFinanceCaches();
  return data.transaction;
}

export async function deleteAdminCashTransaction(
  transactionId: string,
  sessionToken?: string | null,
): Promise<void> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    st.transactions = st.transactions.filter((t) => t.id !== transactionId);
    invalidateFinanceCaches();
    return;
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await apiFetch(
    `/api/admin/finance?transactionId=${encodeURIComponent(transactionId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
    },
  );
  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }
  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(response);
  if (!response.ok || !data.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível excluir o lançamento.'),
    );
  }
  invalidateFinanceCaches();
}

export function isFinancePreviewMode(sessionToken?: string | null): boolean {
  return isPreviewMode(sessionToken);
}

export function getPreviewFinanceSnapshot(): {
  readonly payments: readonly PaymentRecord[];
  readonly transactions: readonly CashTransactionRecord[];
  readonly appointments: readonly AppointmentRecord[];
} {
  const st = ensurePreviewState();
  const liveAppointments = getPreviewAppointmentsSnapshot();
  return {
    payments: st.payments,
    transactions: st.transactions,
    appointments:
      liveAppointments.length > 0 ? liveAppointments : [...st.appointments],
  };
}

export function deletePreviewFinancialEntryState(
  entryType: 'payment' | 'cash_transaction',
  entryId: string,
): {
  readonly removedAmount: number;
  readonly appointmentId: string | null;
  readonly appointmentPaymentStatus: string | null;
} {
  const st = ensurePreviewState();

  if (entryType === 'cash_transaction') {
    const targetTx = st.transactions.find((tx) => tx.id === entryId);
    if (!targetTx) {
      throw new Error('Lançamento do caixa não encontrado.');
    }
    const removedAmount = targetTx.amount;
    st.transactions = st.transactions.filter((tx) => tx.id !== entryId);
    invalidateFinanceCaches();
    return {
      removedAmount,
      appointmentId: null,
      appointmentPaymentStatus: null,
    };
  }

  const targetPay = st.payments.find((p) => p.id === entryId);
  if (!targetPay) {
    throw new Error('Lançamento de pagamento não encontrado.');
  }
  const removedAmount = targetPay.amountPaid;
  const mirroredIds = findMirroredCashTransactionIdsForPayment(
    targetPay,
    st.transactions,
    {
      serviceName: targetPay.serviceName,
      clientName: targetPay.clientName,
    },
  );
  if (mirroredIds.length > 0) {
    st.transactions = st.transactions.filter(
      (tx) => !mirroredIds.includes(tx.id),
    );
  }
  st.payments = st.payments.filter((p) => p.id !== entryId);

  let nextStatus: string | null = null;
  if (targetPay.appointmentId) {
    const remaining = st.payments.filter(
      (p) => p.appointmentId === targetPay.appointmentId,
    );
    const nextState = computeAppointmentPaymentStateFromPayments(remaining);
    nextStatus = nextState.paymentStatus;
    st.appointments = st.appointments.map((apt) =>
      apt.id === targetPay.appointmentId
        ? {
            ...apt,
            paymentStatus: nextState.paymentStatus,
            paymentDueDate: nextState.paymentDueDate,
          }
        : apt,
    );
  }

  invalidateFinanceCaches();
  return {
    removedAmount,
    appointmentId: targetPay.appointmentId,
    appointmentPaymentStatus: nextStatus,
  };
}

/**
 * Consulta o panorama de pagamentos da cliente autenticada:
 * - `receipts`: recibos pagos (`status = 'paid'` ou com valor pago)
 * - `pendingPayments`: pagamentos combinados para outra data / saldos restantes (`status = 'pending'`)
 * Jamais acessa `client_notes` ou `cash_transactions`.
 */
export async function fetchClientPaymentsOverview(options?: {
  readonly force?: boolean;
}): Promise<ClientPaymentsOverview> {
  const activeClient = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!activeClient && import.meta.env.DEV) {
    const st = ensurePreviewState();
    const aptMap = new Map(st.appointments.map((a) => [a.id, a]));
    const clientPays = st.payments.filter(
      (p) => p.clientId === 'preview-client-id' && p.status !== 'refunded',
    );
    const receipts: ClientPaidReceipt[] = clientPays
      .filter((p) => p.status === 'paid' && p.amountPaid > 0)
      .map((p) => {
        const apt = p.appointmentId ? aptMap.get(p.appointmentId) : undefined;
        return {
          id: p.id,
          appointmentId: p.appointmentId,
          method: p.method,
          paymentType: p.paymentType,
          status: 'paid' as const,
          amountPaid: p.amountPaid,
          amountPending: p.amountPending,
          paidAt: p.paidAt ?? '',
          serviceName: apt?.serviceName ?? p.serviceName ?? 'Atendimento',
          serviceCategory: p.serviceCategory ?? null,
          scheduledDate: apt?.scheduledDate ?? '',
          startTime: apt?.startTime ?? '',
          bookingCode: apt?.bookingCode ?? p.bookingCode ?? '',
        };
      });
    const pendingPayments: ClientPendingPayment[] = clientPays
      .filter((p) => p.status === 'pending' && p.amountPending > 0)
      .map((p) => {
        const apt = p.appointmentId ? aptMap.get(p.appointmentId) : undefined;
        return {
          id: p.id,
          appointmentId: p.appointmentId,
          method: p.method,
          paymentType: p.paymentType,
          status: 'pending' as const,
          amountPaid: p.amountPaid,
          amountPending: p.amountPending,
          dueDate: p.dueDate ?? apt?.paymentDueDate ?? null,
          serviceName: apt?.serviceName ?? p.serviceName ?? 'Atendimento',
          serviceCategory: p.serviceCategory ?? null,
          scheduledDate: apt?.scheduledDate ?? '',
          startTime: apt?.startTime ?? '',
          bookingCode: apt?.bookingCode ?? p.bookingCode ?? '',
        };
      });
    return { receipts, pendingPayments };
  }
  if (!activeClient) {
    return { receipts: [], pendingPayments: [] };
  }

  return fetchWithCache(
    CACHE_CLIENT_OVERVIEW,
    async () => {
      const token = await getClientBearerToken();
      if (!token) return { receipts: [], pendingPayments: [] };
      const response = await apiFetch('/api/client/payments', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      if (!response.ok) return { receipts: [], pendingPayments: [] };
      const data = (await response.json()) as {
        ok?: boolean;
        receipts?: ClientPaidReceipt[];
        pendingPayments?: ClientPendingPayment[];
      };
      return {
        receipts: data.receipts ?? [],
        pendingPayments: data.pendingPayments ?? [],
      };
    },
    { ttlMs: 30_000, forceRefresh: options?.force },
  );
}

/**
 * Consulta estritamente os recibos PAGOS (`status = 'paid'`) da cliente autenticada.
 * Jamais acessa `client_notes` ou `cash_transactions`.
 */
export async function fetchClientPaidReceipts(options?: {
  readonly force?: boolean;
}): Promise<ClientPaidReceipt[]> {
  const overview = await fetchClientPaymentsOverview(options);
  return overview.receipts;
}
