import {
  ensureAuthenticatedSupabaseSession,
  normalizePayload,
  safeSupabaseRpc,
  translateSupabaseError,
} from '../lib/safeSupabaseCall';
import { getSupabaseClient } from '../lib/supabase';
import {
  buildAuthenticatedHeaders,
  notifyIfAdminUnauthorized,
  resolveActiveBearerToken,
} from '../utils/adminAuthHeaders';
import type {
  CashTransactionType,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
} from '../types/database';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  computeConsolidatedCashSummary,
  computeDailyCashSummary,
  computeForecastRevenueSummary,
  computePaymentAmounts,
  filterActiveTodayQueue,
  filterNonMirroredCashTransactions,
  getCurrentWeekRangeIso,
  isClientActiveLast30Days,
  roundMoney,
  type AdminPendenciesSummary,
  type AdminPendencyItem,
  type CashTransactionRecord,
  type ClientNoteRecord,
  type ConsolidatedCashSummary,
  type CrmClientSummary,
  type DailyCashSummary,
  type ForecastRevenueSummary,
  type PaymentRecord,
  type UpcomingDeferredPaymentItem,
} from '../utils/crmFinance';
import {
  fetchWithCache,
  invalidateQueryCache,
  peekCachedValue,
} from '../utils/queryCache';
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

const CACHE_DASHBOARD = 'finance:dashboard';
const CACHE_CRM = 'finance:crm';
const CACHE_CASH_PREFIX = 'finance:cash:';
const CACHE_CLIENT_RECEIPTS = 'finance:client-receipts';

export interface DashboardQueueItem extends AppointmentRecord {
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
    readonly createdAt: string;
  };
  readonly appointments: AppointmentRecord[];
  readonly payments: PaymentRecord[];
  readonly notes: ClientNoteRecord[];
}

export interface AdminCashFlowPayload {
  readonly date: string;
  readonly dailySummary: DailyCashSummary;
  readonly overallSummary: ConsolidatedCashSummary;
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
  readonly notes: string;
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

export interface PendencyResolutionResult {
  readonly ok: boolean;
  readonly appointmentId: string;
  readonly status: 'completed' | 'no_show' | 'cancelled_by_admin';
  readonly paymentStatus: 'paid' | 'partial' | 'deferred' | 'not_applicable';
  readonly paymentId: string | null;
  readonly receipt: Record<string, unknown> | null;
  readonly clientType: 'registered' | 'pre_registered' | 'unknown';
  readonly contactChannel: 'whatsapp' | 'instagram';
  readonly clientName: string;
  readonly clientPhone: string | null;
  readonly serviceName: string;
  readonly serviceCategory: string | null;
  readonly appointmentDate: string | null;
  readonly startTime: string | null;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly dueDate: string | null;
  readonly studioWhatsapp: string | null;
}

export interface DeferredPaymentSettleResult {
  readonly ok: boolean;
  readonly action: 'pay' | 'reschedule_date';
  readonly paymentId: string;
  readonly appointmentId: string | null;
  readonly status: PaymentStatus;
  readonly paymentType: PaymentType;
  readonly method: PaymentMethod | null;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly dueDate: string | null;
  readonly paidAt: string | null;
  readonly receipt: Record<string, unknown> | null;
  readonly clientType: 'registered' | 'pre_registered' | 'unknown';
  readonly contactChannel: 'whatsapp' | 'instagram';
  readonly clientName: string;
  readonly clientPhone: string | null;
  readonly serviceName: string;
  readonly serviceCategory: string | null;
  readonly appointmentDate: string | null;
  readonly startTime: string | null;
  readonly studioWhatsapp: string | null;
}

export function invalidateFinanceCaches(): void {
  invalidateQueryCache('finance:');
  invalidateQueryCache('reports:');
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mq:finance-updated'));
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
  return peekCachedValue<ClientPaymentsOverview>(
    `${CACHE_CLIENT_RECEIPTS}:overview`,
  );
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
    createdAt: string;
  }[];
  appointments: AppointmentRecord[];
  payments: PaymentRecord[];
  transactions: CashTransactionRecord[];
  notes: ClientNoteRecord[];
  notifications: NotificationEventRecord[];
  snoozedPendencyUntilById: Record<string, string>;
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
  snoozedPendencyUntilById: {},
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
      createdAt: `${oldDateIso}T10:00:00.000Z`,
    },
    {
      id: 'preview-client-2',
      fullName: 'Beatriz Oliveira',
      cpf: '390.533.447-05',
      phone: '(69) 99222-3344',
      email: 'beatriz.o@email.com',
      isActiveAccount: true,
      createdAt: `${oldDateIso}T14:20:00.000Z`,
    },
    {
      id: 'preview-client-3',
      fullName: 'Larissa Mendonça',
      cpf: '714.287.938-60',
      phone: '(69) 99333-4455',
      email: 'larissa.m@email.com',
      isActiveAccount: true,
      createdAt: `${oldDateIso}T16:10:00.000Z`,
    },
    {
      id: 'preview-client-4',
      fullName: 'Fernanda Costa',
      cpf: '529.982.247-25',
      phone: '(69) 99444-5566',
      email: 'fernanda.costa@email.com',
      isActiveAccount: true,
      createdAt: `${oldDateIso}T11:30:00.000Z`,
    },
    {
      id: 'preview-client-5',
      fullName: 'Juliana Ribeiro',
      cpf: '111.444.777-35',
      phone: '(69) 99555-6677',
      email: 'juliana.r@email.com',
      isActiveAccount: true,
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
      id: 'notif-preview-1',
      recipientRole: 'owner',
      eventType: 'appointment_created',
      title: 'Novo agendamento confirmado',
      message: `Larissa Mendonça reservou Manutenção de Fibra + Nail Art para hoje às 19:00 (#MQ-8419).`,
      metadata: { booking_code: 'MQ-8419' },
      isRead: false,
      createdAt: `${todayIso}T08:15:00.000Z`,
    },
    {
      id: 'notif-preview-2',
      recipientRole: 'owner',
      eventType: 'appointment_created',
      title: 'Sinal de reserva registrado',
      message:
        'Beatriz Oliveira enviou sinal de R$ 50,00 via Pix para Blindagem em Gel às 14:00.',
      metadata: { booking_code: 'MQ-8415' },
      isRead: false,
      createdAt: `${todayIso}T09:12:00.000Z`,
    },
    {
      id: 'notif-preview-3',
      recipientRole: 'owner',
      eventType: 'appointment_rescheduled',
      title: 'Reagendamento no prazo',
      message:
        'Camila Ferreira confirmou retorno para Manutenção de Blindagem Premium amanhã às 15:00.',
      metadata: { booking_code: 'MQ-8428' },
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

  const dedupedPreviewTx = filterNonMirroredCashTransactions(
    st.transactions,
    st.payments,
  );

  let todayCashIn = 0;
  let todayCashOut = 0;
  let weekCashIn = 0;
  let weekCashOut = 0;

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

  const clients: CrmClientSummary[] = st.clients.map((c) => {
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
  const mergedAppointmentsById = new Map<string, AppointmentRecord>();
  for (const apt of st.appointments) {
    mergedAppointmentsById.set(apt.id, apt);
  }
  for (const apt of getPreviewAppointmentsSnapshot()) {
    mergedAppointmentsById.set(apt.id, apt);
  }
  const mergedAppointments = Array.from(mergedAppointmentsById.values());

  return {
    date: dateIso,
    dailySummary: computeDailyCashSummary(
      st.transactions,
      st.payments,
      dateIso,
    ),
    overallSummary: computeConsolidatedCashSummary(
      st.transactions,
      st.payments,
    ),
    forecastSummary: computeForecastRevenueSummary(mergedAppointments),
    transactions: [...st.transactions],
    payments: [...st.payments],
    appointments: mergedAppointments,
  };
}

// ---------- Normalizadores de resposta da API ----------

interface RawApiAppointment {
  readonly id: string;
  readonly client_id: string | null;
  readonly pre_registered_client_id?: string | null;
  readonly client_name?: string;
  readonly client_phone?: string;
  readonly client_contact_channel?: string | null;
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
  readonly payment_status?: AppointmentRecord['paymentStatus'];
  readonly payment_due_date?: string | null;
  readonly booking_origin?: AppointmentRecord['bookingOrigin'];
  readonly rescheduled_from_id?: string | null;
  readonly booking_code?: string | null;
  readonly notes?: string | null;
  readonly cancellation_reason?: string | null;
  readonly created_at: string;
  readonly paid_total?: number;
  readonly pending_total?: number;
}

function mapRawAppointment(raw: RawApiAppointment): DashboardQueueItem {
  return {
    id: raw.id,
    clientId: raw.client_id,
    preRegisteredClientId: raw.pre_registered_client_id ?? null,
    clientName: raw.client_name ?? 'Cliente',
    clientPhone: raw.client_phone ?? '',
    clientContactChannel:
      raw.client_contact_channel === 'instagram'
        ? 'instagram'
        : raw.client_contact_channel === 'whatsapp'
          ? 'whatsapp'
          : null,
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
    paymentStatus: raw.payment_status ?? undefined,
    paymentDueDate: raw.payment_due_date ?? null,
    bookingOrigin: raw.booking_origin ?? 'standard',
    rescheduledFromId: raw.rescheduled_from_id ?? null,
    bookingCode: raw.booking_code ?? undefined,
    notes: raw.notes ?? '',
    cancellationReason: raw.cancellation_reason ?? '',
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
      const response = await fetch('/api/admin/finance?resource=dashboard', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
      });
      notifyIfAdminUnauthorized(response);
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
          translateSupabaseError(
            extractApiErrorMessage(
              data,
              'Não foi possível carregar o Dashboard Executivo.',
            ),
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
      const response = await fetch('/api/admin/finance?resource=crm', {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      });
      notifyIfAdminUnauthorized(response);
      const data = await readApiJsonSafe<{
        ok?: boolean;
        clients?: CrmClientSummary[];
        preRegisteredClients?: {
          id: string;
          first_name: string;
          phone?: string | null;
          contact_channel?: string | null;
          notes?: string | null;
          claimed_user_id?: string | null;
          claimed_at?: string | null;
          created_at: string;
        }[];
        error?: unknown;
      }>(response);
      if (!response.ok || !data.ok) {
        throw new Error(
          translateSupabaseError(
            extractApiErrorMessage(data, 'Falha ao carregar clientes do CRM.'),
          ),
        );
      }
      return {
        clients: data.clients ?? [],
        preRegisteredClients: (data.preRegisteredClients ?? [])
          .filter((p) => !p.claimed_user_id)
          .map((p) => ({
            id: p.id,
            firstName: p.first_name,
            phone: p.phone ?? null,
            contactChannel:
              p.contact_channel === 'instagram' ? 'instagram' : 'whatsapp',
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
  const response = await fetch(
    `/api/admin/finance?resource=client-detail&clientId=${encodeURIComponent(clientId)}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
  );
  notifyIfAdminUnauthorized(response);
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
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível carregar a ficha da cliente.'),
      ),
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

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'create-note',
        clientId: input.clientId,
        noteText: input.noteText,
        isPinned: Boolean(input.isPinned),
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<{
    ok?: boolean;
    note?: ClientNoteRecord;
    error?: unknown;
  }>(response);
  if (!response.ok || !data.ok || !data.note) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível salvar a anotação.'),
      ),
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

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'toggle-pin-note',
      noteId,
      isPinned,
    }),
  });
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(response);
  if (!response.ok || !data.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          data,
          'Não foi possível atualizar o destaque da nota.',
        ),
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

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await fetch(
    `/api/admin/finance?noteId=${encodeURIComponent(noteId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
    },
  );
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(response);
  if (!response.ok || !data.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível excluir a anotação.'),
      ),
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
      const response = await fetch(
        `/api/admin/finance?resource=cash&date=${encodeURIComponent(dateIso)}`,
        {
          method: 'GET',
          credentials: 'same-origin',
          headers,
        },
      );
      notifyIfAdminUnauthorized(response);
      const data = await readApiJsonSafe<{
        ok?: boolean;
        date?: string;
        dailySummary?: DailyCashSummary;
        overallSummary?: ConsolidatedCashSummary;
        forecastSummary?: ForecastRevenueSummary;
        transactions?: CashTransactionRecord[];
        payments?: PaymentRecord[];
        appointments?: RawApiAppointment[];
        error?: unknown;
      }>(response);
      if (!response.ok || !data.ok || !data.dailySummary) {
        throw new Error(
          translateSupabaseError(
            extractApiErrorMessage(data, 'Falha ao carregar fluxo de caixa.'),
          ),
        );
      }
      const transactions = data.transactions ?? [];
      const payments = data.payments ?? [];
      const appointments = (data.appointments ?? []).map(mapRawAppointment);
      return {
        date: data.date ?? dateIso,
        dailySummary: data.dailySummary,
        overallSummary:
          data.overallSummary ??
          computeConsolidatedCashSummary(transactions, payments),
        forecastSummary:
          data.forecastSummary ?? computeForecastRevenueSummary(appointments),
        transactions,
        payments,
        appointments,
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
    const created: PaymentRecord = {
      id: `pay-${Date.now()}`,
      appointmentId: input.appointmentId ?? null,
      clientId: input.clientId ?? null,
      preClientId: input.preClientId ?? null,
      clientName: input.clientName ?? 'Cliente',
      serviceName: input.serviceName ?? 'Atendimento',
      bookingCode: input.bookingCode ?? null,
      method: input.paymentType === 'deferred' ? null : input.method,
      paymentType: input.paymentType,
      status: calc.status as PaymentStatus,
      amountPaid: calc.amountPaid,
      amountPending: calc.amountPending,
      notes: input.notes?.trim() ?? '',
      paidAt: calc.amountPaid > 0 ? new Date().toISOString() : null,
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
          paymentStatus:
            input.paymentType === 'deferred'
              ? 'deferred'
              : calc.amountPending === 0
                ? 'paid'
                : 'partial',
          paymentDueDate: calc.amountPending > 0 ? input.dueDate ?? null : null,
        };
        return matchedApt;
      });
      const syncedFromAgenda = markPreviewAppointmentCompleted(input.appointmentId);
      const aptMeta = syncedFromAgenda ?? matchedApt;

      if (calc.amountPaid > 0 && input.method) {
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
    }

    invalidateFinanceCaches();
    invalidateQueryCache('appointments:');
    return created;
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'create-payment',
        appointmentId: input.appointmentId ?? null,
        clientId: input.clientId ?? null,
        preClientId: input.preClientId ?? null,
        serviceName: input.serviceName ?? 'Atendimento',
        method: input.paymentType === 'deferred' ? null : input.method,
        paymentType: input.paymentType,
        totalPrice: input.totalPrice,
        amountPaid: input.amountPaid,
        dueDate: input.dueDate ?? null,
        notes: input.notes ?? '',
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<{
    ok?: boolean;
    payment?: PaymentRecord;
    error?: unknown;
  }>(response);
  if (!response.ok || !data.ok || !data.payment) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível registrar o pagamento.'),
      ),
    );
  }
  invalidateFinanceCaches();
  invalidateQueryCache('appointments:');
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
    st.payments = st.payments.filter((p) => p.id !== paymentId);
    invalidateFinanceCaches();
    return;
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await fetch(
    `/api/admin/finance?paymentId=${encodeURIComponent(paymentId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
    },
  );
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(response);
  if (!response.ok || !data.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível excluir o pagamento.'),
      ),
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

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'create-cash',
        type: input.type,
        category: input.category,
        description: input.description,
        amount: input.amount,
        transactionDate: input.transactionDate,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<{
    ok?: boolean;
    transaction?: CashTransactionRecord;
    error?: unknown;
  }>(response);
  if (!response.ok || !data.ok || !data.transaction) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível registrar no caixa.'),
      ),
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

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await fetch(
    `/api/admin/finance?transactionId=${encodeURIComponent(transactionId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
    },
  );
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(response);
  if (!response.ok || !data.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível excluir o lançamento.'),
      ),
    );
  }
  invalidateFinanceCaches();
}

// ---------- Monitor de Pendências e Pagamentos em Outra Data (Módulo 3) ----------

function mapPendencyItem(raw: Record<string, unknown>): AdminPendencyItem {
  return {
    id: String(raw.id ?? ''),
    pendencyType:
      raw.pendency_type === 'deferred_payment_due' ||
      raw.pendency_type === 'partial_payment_due'
        ? raw.pendency_type
        : 'service_closure',
    title: String(raw.title ?? 'Pendência'),
    description: String(raw.description ?? ''),
    amountDue: Number(raw.amount_due) || 0,
    dueDate: typeof raw.due_date === 'string' && raw.due_date ? raw.due_date : null,
    snoozedUntil:
      typeof raw.snoozed_until === 'string' && raw.snoozed_until
        ? raw.snoozed_until
        : null,
    snoozeCount: Number(raw.snooze_count) || 0,
    appointmentId:
      typeof raw.appointment_id === 'string' && raw.appointment_id
        ? raw.appointment_id
        : null,
    paymentId:
      typeof raw.payment_id === 'string' && raw.payment_id ? raw.payment_id : null,
    clientName: String(raw.client_name ?? 'Cliente'),
    clientType:
      raw.client_type === 'registered' || raw.client_type === 'pre_registered'
        ? raw.client_type
        : 'unknown',
    contactChannel: raw.contact_channel === 'instagram' ? 'instagram' : 'whatsapp',
    clientPhone:
      typeof raw.client_phone === 'string' && raw.client_phone
        ? raw.client_phone
        : null,
    serviceName: String(raw.service_name ?? 'Serviço'),
    serviceCategory:
      typeof raw.service_category === 'string' && raw.service_category
        ? raw.service_category
        : null,
    appointmentDate:
      typeof raw.appointment_date === 'string' && raw.appointment_date
        ? raw.appointment_date
        : null,
    startTime:
      typeof raw.start_time === 'string' && raw.start_time
        ? String(raw.start_time).slice(0, 5)
        : null,
  };
}

function mapUpcomingDeferredItem(
  raw: Record<string, unknown>,
): UpcomingDeferredPaymentItem {
  return {
    paymentId: String(raw.payment_id ?? ''),
    appointmentId:
      typeof raw.appointment_id === 'string' && raw.appointment_id
        ? raw.appointment_id
        : null,
    clientName: String(raw.client_name ?? 'Cliente'),
    clientType:
      raw.client_type === 'registered' || raw.client_type === 'pre_registered'
        ? raw.client_type
        : 'unknown',
    contactChannel: raw.contact_channel === 'instagram' ? 'instagram' : 'whatsapp',
    clientPhone:
      typeof raw.client_phone === 'string' && raw.client_phone
        ? raw.client_phone
        : null,
    serviceName: String(raw.service_name ?? 'Serviço'),
    serviceCategory:
      typeof raw.service_category === 'string' && raw.service_category
        ? raw.service_category
        : null,
    amountPending: Number(raw.amount_pending) || 0,
    dueDate: typeof raw.due_date === 'string' && raw.due_date ? raw.due_date : null,
    paymentType:
      raw.payment_type === 'partial' ||
      raw.payment_type === 'deposit' ||
      raw.payment_type === 'full'
        ? raw.payment_type
        : 'deferred',
  };
}

function mapPendenciesPayload(raw: Record<string, unknown>): AdminPendenciesSummary {
  const dueRaw = Array.isArray(raw.due_alerts)
    ? (raw.due_alerts as Record<string, unknown>[])
    : [];
  const allRaw = Array.isArray(raw.all_open_pendencies)
    ? (raw.all_open_pendencies as Record<string, unknown>[])
    : [];
  const upcomingRaw = Array.isArray(raw.upcoming_deferred_payments)
    ? (raw.upcoming_deferred_payments as Record<string, unknown>[])
    : [];
  const totalsRaw =
    raw.totals && typeof raw.totals === 'object'
      ? (raw.totals as Record<string, unknown>)
      : {};

  const dueAlerts = dueRaw.map(mapPendencyItem);
  const allOpenPendencies = allRaw.map(mapPendencyItem);
  const upcomingDeferredPayments = upcomingRaw.map(mapUpcomingDeferredItem);

  return {
    timezone: String(raw.timezone ?? 'America/Manaus'),
    generatedAt: String(raw.generated_at ?? new Date().toISOString()),
    dueAlerts,
    allOpenPendencies,
    upcomingDeferredPayments,
    totals: {
      dueAlertsCount: Number(totalsRaw.due_alerts_count ?? dueAlerts.length) || 0,
      totalOpenCount:
        Number(totalsRaw.total_open_count ?? allOpenPendencies.length) || 0,
      totalPendingAmount: roundMoney(Number(totalsRaw.total_pending_amount) || 0),
    },
  };
}

function buildPreviewPendencies(): AdminPendenciesSummary {
  const st = ensurePreviewState();
  const todayIso = getLocalIsoDate(new Date());
  const nowIso = new Date().toISOString();

  const allOpen: AdminPendencyItem[] = [];
  const upcoming: UpcomingDeferredPaymentItem[] = [];

  for (const apt of st.appointments) {
    if (!['confirmed', 'in_progress', 'suspended'].includes(apt.status)) continue;
    if (apt.scheduledDate >= todayIso) continue;
    const pid = `pend-srv-${apt.id}`;
    const snoozedUntil = st.snoozedPendencyUntilById[pid] ?? null;
    allOpen.push({
      id: pid,
      pendencyType: 'service_closure',
      title: `Fechar atendimento — ${apt.serviceName}`,
      description: `${apt.clientName} • ${apt.scheduledDate}`,
      amountDue: apt.price,
      dueDate: apt.scheduledDate,
      snoozedUntil,
      snoozeCount: snoozedUntil ? 1 : 0,
      appointmentId: apt.id,
      paymentId: null,
      clientName: apt.clientName ?? 'Cliente',
      clientType: apt.isPreRegistered ? 'pre_registered' : 'registered',
      contactChannel: 'whatsapp',
      clientPhone: apt.clientPhone || null,
      serviceName: apt.serviceName,
      serviceCategory: apt.serviceCategory ?? null,
      appointmentDate: apt.scheduledDate,
      startTime: apt.startTime,
    });
  }

  for (const pay of st.payments) {
    if (pay.status !== 'pending' || pay.amountPending <= 0) continue;
    if (pay.dueDate && pay.dueDate < todayIso) {
      const pid = `pend-pay-${pay.id}`;
      const snoozedUntil = st.snoozedPendencyUntilById[pid] ?? null;
      allOpen.push({
        id: pid,
        pendencyType:
          pay.paymentType === 'partial'
            ? 'partial_payment_due'
            : 'deferred_payment_due',
        title:
          pay.paymentType === 'partial'
            ? 'Receber saldo restante'
            : 'Receber pagamento em outra data',
        description: `${pay.clientName ?? 'Cliente'} • venceu em ${pay.dueDate}`,
        amountDue: pay.amountPending,
        dueDate: pay.dueDate,
        snoozedUntil,
        snoozeCount: snoozedUntil ? 1 : 0,
        appointmentId: pay.appointmentId,
        paymentId: pay.id,
        clientName: pay.clientName ?? 'Cliente',
        clientType: pay.preClientId ? 'pre_registered' : 'registered',
        contactChannel: pay.contactChannel ?? 'whatsapp',
        clientPhone: pay.clientPhone ?? null,
        serviceName: pay.serviceName ?? 'Serviço',
        serviceCategory: pay.serviceCategory ?? null,
        appointmentDate: null,
        startTime: null,
      });
    } else {
      upcoming.push({
        paymentId: pay.id,
        appointmentId: pay.appointmentId,
        clientName: pay.clientName ?? 'Cliente',
        clientType: pay.preClientId ? 'pre_registered' : 'registered',
        contactChannel: pay.contactChannel ?? 'whatsapp',
        clientPhone: pay.clientPhone ?? null,
        serviceName: pay.serviceName ?? 'Serviço',
        serviceCategory: pay.serviceCategory ?? null,
        amountPending: pay.amountPending,
        dueDate: pay.dueDate ?? null,
        paymentType: pay.paymentType,
      });
    }
  }

  const dueAlerts = allOpen.filter(
    (item) => !item.snoozedUntil || item.snoozedUntil <= nowIso,
  );
  const totalPendingAmount = roundMoney(
    allOpen.reduce((acc, i) => acc + i.amountDue, 0) +
      upcoming.reduce((acc, i) => acc + i.amountPending, 0),
  );

  return {
    timezone: 'America/Manaus',
    generatedAt: nowIso,
    dueAlerts,
    allOpenPendencies: allOpen,
    upcomingDeferredPayments: upcoming,
    totals: {
      dueAlertsCount: dueAlerts.length,
      totalOpenCount: allOpen.length,
      totalPendingAmount,
    },
  };
}

export async function fetchAdminPendencies(
  sessionToken?: string | null,
): Promise<AdminPendenciesSummary> {
  if (isPreviewMode(sessionToken)) {
    return buildPreviewPendencies();
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  // Se houver JWT Supabase Auth ativo, tenta RPC direta; se falhar por perfil/2FA sem JWT, usa /api/admin/finance.
  if (sessionCheck.accessToken) {
    const rpc = await safeSupabaseRpc<Record<string, unknown>>(
      'sync_and_get_admin_pendencies',
      undefined,
      {
        requireSession: false,
        requireAdminSession: true,
        adminSessionToken: sessionToken,
      },
    );
    if (rpc.ok && rpc.data) {
      return mapPendenciesPayload(rpc.data);
    }
  }

  const headers = await buildAdminHeaders(sessionToken);
  const response = await fetch('/api/admin/finance?resource=pendencies', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
  });
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<Record<string, unknown>>(response);
  if (!response.ok || data.ok !== true) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível verificar pendências do estúdio.'),
      ),
    );
  }
  return mapPendenciesPayload(data);
}

export async function snoozeAdminPendency(
  pendencyId: string,
  hours = 24,
  sessionToken?: string | null,
): Promise<{ ok: boolean; snoozedUntil: string }> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    const until = new Date(Date.now() + hours * 3600_000).toISOString();
    st.snoozedPendencyUntilById[pendencyId] = until;
    return { ok: true, snoozedUntil: until };
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  if (sessionCheck.accessToken) {
    const rpc = await safeSupabaseRpc<Record<string, unknown>>(
      'admin_snooze_pendency',
      { p_pendency_id: pendencyId, p_hours: hours },
      {
        requireSession: false,
        requireAdminSession: true,
        adminSessionToken: sessionToken,
      },
    );
    if (rpc.ok && rpc.data) {
      return {
        ok: true,
        snoozedUntil: String(rpc.data.snoozed_until ?? ''),
      };
    }
  }

  const headers = await buildAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'snooze-pendency',
      pendencyId,
      hours,
    }),
  });
  notifyIfAdminUnauthorized(response);
  const data = await readApiJsonSafe<Record<string, unknown>>(response);
  if (!response.ok || data.ok !== true) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(data, 'Não foi possível adiar a pendência.'),
      ),
    );
  }
  return {
    ok: true,
    snoozedUntil: String(data.snoozed_until ?? ''),
  };
}

export async function resolveAdminServicePendency(
  input: {
    readonly appointmentId: string;
    readonly finalStatus: 'completed' | 'no_show' | 'cancelled_by_admin';
    readonly paymentMode: 'pay_now' | 'pay_later' | 'none';
    readonly paymentMethod?: PaymentMethod | null;
    readonly paymentType?: PaymentType;
    readonly amountPaid?: number | null;
    readonly dueDate?: string | null;
    readonly notes?: string | null;
  },
  sessionToken?: string | null,
): Promise<PendencyResolutionResult> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    const apt = st.appointments.find((a) => a.id === input.appointmentId);
    if (!apt) {
      throw new Error('Atendimento não encontrado.');
    }
    const nowIso = new Date().toISOString();
    let paid = 0;
    let pending = 0;
    let paymentStatus: PendencyResolutionResult['paymentStatus'] = 'not_applicable';

    if (input.finalStatus === 'completed') {
      if (input.paymentMode === 'pay_now') {
        paid =
          input.amountPaid !== undefined && input.amountPaid !== null
            ? roundMoney(input.amountPaid)
            : apt.price;
        pending = Math.max(0, roundMoney(apt.price - paid));
        paymentStatus = pending === 0 ? 'paid' : 'partial';
        st.payments = [
          {
            id: `pay-${Date.now()}`,
            appointmentId: apt.id,
            clientId: apt.clientId,
            preClientId: apt.preRegisteredClientId,
            clientName: apt.clientName,
            serviceName: apt.serviceName,
            serviceCategory: apt.serviceCategory ?? null,
            bookingCode: apt.bookingCode ?? null,
            method: input.paymentMethod ?? 'pix',
            paymentType: pending === 0 ? 'full' : 'partial',
            status: pending === 0 ? 'paid' : 'pending',
            amountPaid: paid,
            amountPending: pending,
            notes: input.notes ?? '',
            paidAt: paid > 0 ? nowIso : null,
            dueDate: pending > 0 ? input.dueDate ?? null : null,
          },
          ...st.payments,
        ];
      } else if (input.paymentMode === 'pay_later') {
        pending = apt.price;
        paymentStatus = 'deferred';
        st.payments = [
          {
            id: `pay-${Date.now()}`,
            appointmentId: apt.id,
            clientId: apt.clientId,
            preClientId: apt.preRegisteredClientId,
            clientName: apt.clientName,
            serviceName: apt.serviceName,
            serviceCategory: apt.serviceCategory ?? null,
            bookingCode: apt.bookingCode ?? null,
            method: null,
            paymentType: 'deferred',
            status: 'pending',
            amountPaid: 0,
            amountPending: pending,
            notes: input.notes ?? '',
            paidAt: null,
            dueDate: input.dueDate ?? null,
          },
          ...st.payments,
        ];
      }
    }

    st.appointments = st.appointments.map((item) =>
      item.id === apt.id
        ? {
            ...item,
            status: input.finalStatus,
            paymentStatus,
            paymentDueDate: paymentStatus === 'deferred' ? input.dueDate ?? null : null,
          }
        : item,
    );
    invalidateFinanceCaches();
    invalidateQueryCache('appointments:');
    return {
      ok: true,
      appointmentId: apt.id,
      status: input.finalStatus,
      paymentStatus,
      paymentId: st.payments[0]?.id ?? null,
      receipt: null,
      clientType: apt.isPreRegistered ? 'pre_registered' : 'registered',
      contactChannel: 'whatsapp',
      clientName: apt.clientName ?? 'Cliente',
      clientPhone: apt.clientPhone || null,
      serviceName: apt.serviceName,
      serviceCategory: apt.serviceCategory ?? null,
      appointmentDate: apt.scheduledDate,
      startTime: apt.startTime,
      amountPaid: paid,
      amountPending: pending,
      dueDate: input.dueDate ?? null,
      studioWhatsapp: null,
    };
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  let rawResult: Record<string, unknown> | null = null;
  if (sessionCheck.accessToken) {
    const rpc = await safeSupabaseRpc<Record<string, unknown>>(
      'admin_resolve_service_pendency',
      {
        p_appointment_id: input.appointmentId,
        p_final_status: input.finalStatus,
        p_payment_mode: input.paymentMode,
        p_payment_method: input.paymentMethod ?? null,
        p_payment_type: input.paymentType ?? 'full',
        p_amount_paid: input.amountPaid ?? null,
        p_due_date: input.dueDate ?? null,
        p_notes: input.notes ?? null,
      },
      {
        requireSession: false,
        requireAdminSession: true,
        adminSessionToken: sessionToken,
      },
    );
    if (rpc.ok && rpc.data) {
      rawResult = rpc.data;
    }
  }

  if (!rawResult) {
    const headers = await buildAdminHeaders(sessionToken, true);
    const response = await fetch('/api/admin/finance', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(
        normalizePayload({
          action: 'resolve-service-pendency',
          appointmentId: input.appointmentId,
          finalStatus: input.finalStatus,
          paymentMode: input.paymentMode,
          paymentMethod: input.paymentMethod ?? null,
          paymentType: input.paymentType ?? 'full',
          amountPaid: input.amountPaid ?? null,
          dueDate: input.dueDate ?? null,
          notes: input.notes ?? null,
        }),
      ),
    });
    notifyIfAdminUnauthorized(response);
    const data = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok || data.ok !== true) {
      throw new Error(
        translateSupabaseError(
          extractApiErrorMessage(data, 'Não foi possível encerrar o atendimento.'),
        ),
      );
    }
    rawResult = data;
  }

  invalidateFinanceCaches();
  invalidateQueryCache('appointments:');

  return {
    ok: true,
    appointmentId: String(rawResult.appointment_id ?? input.appointmentId),
    status: (rawResult.status as PendencyResolutionResult['status']) ?? input.finalStatus,
    paymentStatus:
      (rawResult.payment_status as PendencyResolutionResult['paymentStatus']) ??
      'not_applicable',
    paymentId:
      typeof rawResult.payment_id === 'string' ? rawResult.payment_id : null,
    receipt:
      rawResult.receipt && typeof rawResult.receipt === 'object'
        ? (rawResult.receipt as Record<string, unknown>)
        : null,
    clientType:
      rawResult.client_type === 'pre_registered'
        ? 'pre_registered'
        : rawResult.client_type === 'registered'
          ? 'registered'
          : 'unknown',
    contactChannel:
      rawResult.contact_channel === 'instagram' ? 'instagram' : 'whatsapp',
    clientName: String(rawResult.client_name ?? 'Cliente'),
    clientPhone:
      typeof rawResult.client_phone === 'string' && rawResult.client_phone
        ? rawResult.client_phone
        : null,
    serviceName: String(rawResult.service_name ?? 'Atendimento'),
    serviceCategory:
      typeof rawResult.service_category === 'string' && rawResult.service_category
        ? rawResult.service_category
        : null,
    appointmentDate:
      typeof rawResult.appointment_date === 'string'
        ? rawResult.appointment_date
        : null,
    startTime:
      typeof rawResult.start_time === 'string'
        ? String(rawResult.start_time).slice(0, 5)
        : null,
    amountPaid: Number(rawResult.amount_paid) || 0,
    amountPending: Number(rawResult.amount_pending) || 0,
    dueDate:
      typeof rawResult.due_date === 'string' && rawResult.due_date
        ? rawResult.due_date
        : null,
    studioWhatsapp:
      typeof rawResult.studio_whatsapp === 'string' && rawResult.studio_whatsapp
        ? rawResult.studio_whatsapp
        : null,
  };
}

export async function settleAdminDeferredPayment(
  input: {
    readonly paymentId: string;
    readonly action: 'pay' | 'reschedule_date';
    readonly paymentMethod?: PaymentMethod | null;
    readonly amountPaid?: number | null;
    readonly newDueDate?: string | null;
    readonly notes?: string | null;
  },
  sessionToken?: string | null,
): Promise<DeferredPaymentSettleResult> {
  if (isPreviewMode(sessionToken)) {
    const st = ensurePreviewState();
    const target = st.payments.find((p) => p.id === input.paymentId);
    if (!target) throw new Error('Pagamento não encontrado.');

    const nowIso = new Date().toISOString();
    let updated: PaymentRecord = target;
    if (input.action === 'pay') {
      const paidNow = roundMoney(
        input.amountPaid !== undefined && input.amountPaid !== null
          ? input.amountPaid
          : target.amountPending,
      );
      const remaining = Math.max(0, roundMoney(target.amountPending - paidNow));
      updated = {
        ...target,
        amountPaid: roundMoney(target.amountPaid + paidNow),
        amountPending: remaining,
        status: remaining === 0 ? 'paid' : 'pending',
        method: input.paymentMethod ?? 'pix',
        paidAt: paidNow > 0 ? nowIso : target.paidAt,
        dueDate: remaining === 0 ? target.dueDate : input.newDueDate ?? target.dueDate,
      };
    } else {
      updated = {
        ...target,
        dueDate: input.newDueDate ?? target.dueDate,
      };
    }

    st.payments = st.payments.map((p) => (p.id === updated.id ? updated : p));
    invalidateFinanceCaches();
    invalidateQueryCache('appointments:');
    return {
      ok: true,
      action: input.action,
      paymentId: updated.id,
      appointmentId: updated.appointmentId,
      status: updated.status,
      paymentType: updated.paymentType,
      method: updated.method,
      amountPaid: updated.amountPaid,
      amountPending: updated.amountPending,
      dueDate: updated.dueDate ?? null,
      paidAt: updated.paidAt,
      receipt: null,
      clientType: updated.preClientId ? 'pre_registered' : 'registered',
      contactChannel: updated.contactChannel ?? 'whatsapp',
      clientName: updated.clientName ?? 'Cliente',
      clientPhone: updated.clientPhone ?? null,
      serviceName: updated.serviceName ?? 'Serviço',
      serviceCategory: updated.serviceCategory ?? null,
      appointmentDate: null,
      startTime: null,
      studioWhatsapp: null,
    };
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  let rawResult: Record<string, unknown> | null = null;
  if (sessionCheck.accessToken) {
    const rpc = await safeSupabaseRpc<Record<string, unknown>>(
      'admin_settle_deferred_payment',
      {
        p_payment_id: input.paymentId,
        p_action: input.action,
        p_payment_method: input.paymentMethod ?? null,
        p_amount_paid: input.amountPaid ?? null,
        p_new_due_date: input.newDueDate ?? null,
        p_notes: input.notes ?? null,
      },
      {
        requireSession: false,
        requireAdminSession: true,
        adminSessionToken: sessionToken,
      },
    );
    if (rpc.ok && rpc.data) {
      rawResult = rpc.data;
    }
  }

  if (!rawResult) {
    const headers = await buildAdminHeaders(sessionToken, true);
    const response = await fetch('/api/admin/finance', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(
        normalizePayload({
          action: 'settle-deferred-payment',
          paymentId: input.paymentId,
          settleAction: input.action,
          paymentMethod: input.paymentMethod ?? null,
          amountPaid: input.amountPaid ?? null,
          newDueDate: input.newDueDate ?? null,
          notes: input.notes ?? null,
        }),
      ),
    });
    notifyIfAdminUnauthorized(response);
    const data = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok || data.ok !== true) {
      throw new Error(
        translateSupabaseError(
          extractApiErrorMessage(data, 'Não foi possível liquidar o pagamento.'),
        ),
      );
    }
    rawResult = data;
  }

  invalidateFinanceCaches();
  invalidateQueryCache('appointments:');

  return {
    ok: true,
    action: input.action,
    paymentId: String(rawResult.payment_id ?? input.paymentId),
    appointmentId:
      typeof rawResult.appointment_id === 'string' ? rawResult.appointment_id : null,
    status: (rawResult.status as PaymentStatus) ?? 'pending',
    paymentType: (rawResult.payment_type as PaymentType) ?? 'deferred',
    method:
      typeof rawResult.method === 'string'
        ? (rawResult.method as PaymentMethod)
        : null,
    amountPaid: Number(rawResult.amount_paid) || 0,
    amountPending: Number(rawResult.amount_pending) || 0,
    dueDate:
      typeof rawResult.due_date === 'string' && rawResult.due_date
        ? rawResult.due_date
        : null,
    paidAt:
      typeof rawResult.paid_at === 'string' && rawResult.paid_at
        ? rawResult.paid_at
        : null,
    receipt:
      rawResult.receipt && typeof rawResult.receipt === 'object'
        ? (rawResult.receipt as Record<string, unknown>)
        : null,
    clientType:
      rawResult.client_type === 'pre_registered'
        ? 'pre_registered'
        : rawResult.client_type === 'registered'
          ? 'registered'
          : 'unknown',
    contactChannel:
      rawResult.contact_channel === 'instagram' ? 'instagram' : 'whatsapp',
    clientName: String(rawResult.client_name ?? 'Cliente'),
    clientPhone:
      typeof rawResult.client_phone === 'string' && rawResult.client_phone
        ? rawResult.client_phone
        : null,
    serviceName: String(rawResult.service_name ?? 'Serviço'),
    serviceCategory:
      typeof rawResult.service_category === 'string' && rawResult.service_category
        ? rawResult.service_category
        : null,
    appointmentDate:
      typeof rawResult.appointment_date === 'string'
        ? rawResult.appointment_date
        : null,
    startTime:
      typeof rawResult.start_time === 'string'
        ? String(rawResult.start_time).slice(0, 5)
        : null,
    studioWhatsapp:
      typeof rawResult.studio_whatsapp === 'string' && rawResult.studio_whatsapp
        ? rawResult.studio_whatsapp
        : null,
  };
}

/**
 * Consulta recibos pagos e pagamentos em aberto/outra data da cliente autenticada.
 * Jamais acessa `client_notes` ou `cash_transactions`.
 */
export async function fetchClientPaymentsOverview(options?: {
  readonly force?: boolean;
}): Promise<ClientPaymentsOverview> {
  if (!getSupabaseClient()) {
    const st = ensurePreviewState();
    const aptMap = new Map(st.appointments.map((a) => [a.id, a]));
    const mine = st.payments.filter((p) => p.clientId === 'preview-client-id');
    return {
      receipts: mine
        .filter((p) => p.status === 'paid')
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
            serviceCategory: apt?.serviceCategory ?? p.serviceCategory ?? null,
            scheduledDate: apt?.scheduledDate ?? '',
            startTime: apt?.startTime ?? '',
            bookingCode: apt?.bookingCode ?? p.bookingCode ?? '',
          };
        }),
      pendingPayments: mine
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
            dueDate: p.dueDate ?? null,
            notes: p.notes ?? '',
            serviceName: apt?.serviceName ?? p.serviceName ?? 'Atendimento',
            serviceCategory: apt?.serviceCategory ?? p.serviceCategory ?? null,
            scheduledDate: apt?.scheduledDate ?? '',
            startTime: apt?.startTime ?? '',
            bookingCode: apt?.bookingCode ?? p.bookingCode ?? '',
          };
        }),
    };
  }

  return fetchWithCache(
    `${CACHE_CLIENT_RECEIPTS}:overview`,
    async () => {
      const token = await getClientBearerToken();
      if (!token) return { receipts: [], pendingPayments: [] };
      const response = await fetch('/api/client/payments', {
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
