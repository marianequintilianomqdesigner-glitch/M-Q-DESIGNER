import {
  extractRequestIp,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import {
  normalizeAppointmentDbRow,
  normalizePreRegisteredClientDbRow,
} from '../../server/lib/dbMappers.ts';
import { fetchAllProfilesWithAuthBackfill } from '../../server/lib/clientProfiles.ts';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  readQueryParam,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import type {
  CashTransactionType,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
} from '../../src/types/database.ts';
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
  type PaymentRecord,
} from '../../src/utils/crmFinance.ts';
import {
  applyStockAdjustment,
  validateNewInventoryItem,
} from '../../src/utils/inventoryLogic.ts';
import { sanitizeOwnerBackupPayload } from '../../src/utils/loyaltyPrivacy.ts';
import {
  getLocalIsoDate,
  getManausMinutesNow,
  isValidIsoDate,
  minutesToTimeHHMM,
  toStudioIsoDate,
} from '../../src/utils/scheduling.ts';
import crypto from 'node:crypto';
import {
  normalizePendencyRow,
  summarizeAdminPendencies,
  type AdminPendencyRecord,
} from '../../src/utils/adminPendencies.ts';
import {
  computeSettlementForExistingPendingPayments,
  computeStalePendencyIds,
  isPastAppointmentPendencyType,
  isPaymentPendencyType,
  OPEN_OR_SNOOZED_STATUSES,
  PAST_APPOINTMENT_PENDENCY_TYPES,
  PAYMENT_PENDENCY_TYPES,
  type AppointmentStateSnapshot,
  type PaymentStateSnapshot,
  type PendencyRowSnapshot,
  type RenewalRequestStateSnapshot,
} from '../../src/utils/pendencyReconciliation.ts';
import {
  loadAllAdminReviewsMerged,
  loadBusinessGoals,
  loadLoyaltyConfig,
  loadLoyaltyRedemptions,
  loadPromotionalCampaigns,
  loadReviewVisibilityMap,
  saveBusinessGoals,
  saveLoyaltyConfig,
  saveLoyaltyRedemptions,
  savePromotionalCampaigns,
  saveReviewVisibilityMap,
} from '../../server/lib/studioConfigStore.ts';
import {
  classifyAdminClientTier,
  computeAdminReviewsSummary,
  computeMonthlyGoalProgress,
  sanitizeLoyaltyProgramConfig,
  sanitizePromotionalCampaign,
  type AdminClientLoyaltyMetrics,
  type BusinessGoalRecord,
  type LoyaltyRedemptionRecord,
  type PromotionalCampaignRecord,
} from '../../src/utils/loyaltyCampaigns.ts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_METHODS: readonly PaymentMethod[] = ['cash', 'pix', 'card'];
const ALLOWED_PAYMENT_TYPES: readonly PaymentType[] = [
  'full',
  'partial',
  'deposit',
  'deferred',
];
const ALLOWED_PAYMENT_STATUSES: readonly PaymentStatus[] = ['paid', 'pending', 'refunded'];
const ALLOWED_CASH_TYPES: readonly CashTransactionType[] = ['income', 'expense'];

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value.trim());
}

function toIsoDateOnly(timestampOrDate: string | null | undefined): string {
  return toStudioIsoDate(timestampOrDate);
}

/**
 * Consulta resiliente à tabela `appointments`: usa `select('*')` e tolera tanto
 * `scheduled_date` quanto `appointment_date` sem jamais falhar com erro 42703.
 */
async function fetchAppointmentsResilient(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  options: {
    readonly clientId?: string;
    readonly dateIso?: string;
    readonly limit?: number;
    readonly excludeHistoryDeleted?: boolean;
  } = {},
) {
  const limit = options.limit ?? 500;
  const FINANCE_APT_COLS =
    'id, client_id, pre_registered_client_id, service_id, service_name, price, duration_minutes, scheduled_date, start_time, end_time, status, payment_status, payment_due_date, attendance_status, rescheduled_from_id, previous_appointment_date, previous_start_time, rescheduled_at, rescheduled_by_role, actual_completion_date, completed_early, completion_payment_method, completed_at, notes, created_at, history_deleted_at';
  let q1 = supabaseAdmin.from('appointments').select(FINANCE_APT_COLS);
  if (options.clientId) q1 = q1.eq('client_id', options.clientId);
  if (options.dateIso) q1 = q1.eq('scheduled_date', options.dateIso);
  if (options.excludeHistoryDeleted) q1 = q1.is('history_deleted_at', null);
  const res1 = await q1
    .order('scheduled_date', { ascending: false })
    .order('start_time', { ascending: false })
    .limit(limit);

  if (!res1.error) {
    return (res1.data ?? []).map((row) =>
      normalizeAppointmentDbRow(row as Record<string, unknown>),
    );
  }

  let q3 = supabaseAdmin
    .from('appointments')
    .select(
      'id, client_id, pre_registered_client_id, service_id, service_name, price, duration_minutes, scheduled_date, start_time, end_time, status, payment_status, payment_due_date, notes, created_at',
    );
  if (options.clientId) q3 = q3.eq('client_id', options.clientId);
  const res3 = await q3.limit(limit);
  return (res3.data ?? [])
    .map((row) => normalizeAppointmentDbRow(row as Record<string, unknown>))
    .filter((row) => !options.dateIso || row.scheduled_date === options.dateIso)
    .sort((a, b) => {
      const cmp = b.scheduled_date.localeCompare(a.scheduled_date);
      return cmp !== 0 ? cmp : b.start_time.localeCompare(a.start_time);
    });
}

function safeProfileString(row: Record<string, unknown>, key: string): string {
  const val = row[key];
  return typeof val === 'string' ? val.trim() : '';
}

/**
 * Ao lançar pagamento e/ou emitir recibo oficial, conclui automaticamente o
 * agendamento vinculado (`status = 'completed'`), acionando o gatilho de
 * arquivamento em `system_archives` e retirando o atendimento da agenda ativa.
 */
async function completeAppointmentOnPaymentOrReceipt(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  appointmentId: string,
  actorId: string,
  ipHash: string,
  context: { readonly source: 'payment' | 'receipt'; readonly paymentId: string },
): Promise<boolean> {
  const { data: existing } = await supabaseAdmin
    .from('appointments')
    .select('id, status')
    .eq('id', appointmentId)
    .maybeSingle();

  if (!existing) return false;
  if (existing.status === 'completed') return true;

  const { error: updateErr } = await supabaseAdmin
    .from('appointments')
    .update({ status: 'completed' })
    .eq('id', appointmentId);

  if (updateErr) {
    console.error(
      '[admin/finance] Falha ao concluir agendamento após pagamento/recibo:',
      updateErr.message,
    );
    return false;
  }

  await supabaseAdmin.from('audit_logs').insert({
    user_id: actorId,
    action: 'appointment_completed_by_payment',
    resource: 'appointments',
    details: {
      appointment_id: appointmentId,
      payment_id: context.paymentId,
      source: context.source,
    },
    ip_address: ipHash,
  });

  return true;
}

/**
 * Endpoint consolidado de Dashboard Executivo, CRM de Clientes (com notas privadas),
 * Pagamentos e Caixa Manual (Etapa 4/5).
 *
 * SEGURANÇA E RBAC ESTRITO:
 * - Exige sessão administrativa válida com role 'owner' ou 'admin'.
 * - `client_notes` e `cash_transactions` NUNCA são expostos em rotas de perfil `client`.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  try {
    await handleAdminFinance(req, res);
  } catch (err) {
    const message =
      err instanceof Error && err.message && err.message !== '[object Object]'
        ? err.message
        : 'Erro interno ao processar operação financeira.';
    res.status(500).json({ error: message });
  }
}

async function handleAdminFinance(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  const method = (req.method ?? 'GET').toUpperCase();
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) {
    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (method !== 'GET' && !isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada.' });
    return;
  }

  const auth = await requireAdminRole(req, ['owner', 'admin']);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Serviço financeiro indisponível no servidor.' });
    return;
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));
  const actorId = auth.context.profile.id;
  const resource = readQueryParam(req, 'resource').trim().toLowerCase();

  // ======================== GET ========================
  if (method === 'GET') {
    const now = new Date();
    const todayDate = now;
    const todayIso = getLocalIsoDate(now);
    const weekRange = getCurrentWeekRangeIso(now);

    // 1. Dashboard Executivo Consolidado
    if (resource === 'dashboard' || resource === '') {
      const [
        todayAppointmentsRows,
        paymentsRes,
        cashRes,
        notificationsRes,
        renewalsRes,
        profilesRes,
        preRegRes,
      ] = await Promise.all([
        fetchAppointmentsResilient(supabaseAdmin, {
          dateIso: todayIso,
          limit: 200,
        }),
        supabaseAdmin
          .from('payments')
          .select(
            'id, appointment_id, client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at, due_date',
          )
          // Pagamentos recebidos na semana + pagamentos em outra data ainda abertos
          .or(
            `paid_at.gte.${weekRange.startIso}T00:00:00.000Z,and(paid_at.is.null,status.eq.pending)`,
          )
          .order('paid_at', { ascending: false, nullsFirst: false })
          .limit(250),
        supabaseAdmin
          .from('cash_transactions')
          .select(
            'id, type, category, description, amount, transaction_date, created_by, created_at',
          )
          .gte('transaction_date', weekRange.startIso)
          .order('transaction_date', { ascending: false })
          .limit(250),
        supabaseAdmin
          .from('notification_events')
          .select(
            'id, recipient_role, event_type, title, message, metadata, is_read, created_at',
          )
          .order('created_at', { ascending: false })
          .limit(25),
        supabaseAdmin
          .from('appointment_renewal_requests')
          .select('id, status')
          .eq('status', 'pending')
          .limit(50),
        supabaseAdmin
          .from('profiles')
          .select('id, full_name, phone')
          .limit(500),
        supabaseAdmin
          .from('pre_registered_clients')
          .select('id, first_name, phone, contact_channel, claimed_user_id')
          .is('claimed_user_id', null)
          .limit(200),
      ]);

      const normalizedAppointments = [...todayAppointmentsRows].sort((a, b) => {
        const cmp = a.scheduled_date.localeCompare(b.scheduled_date);
        return cmp !== 0 ? cmp : a.start_time.localeCompare(b.start_time);
      });
      const profiles = (profilesRes.data ?? []) as Record<string, unknown>[];
      const profileMap = new Map(
        profiles.map((p) => [
          safeProfileString(p, 'id'),
          {
            full_name: safeProfileString(p, 'full_name') || 'Cliente',
            phone: safeProfileString(p, 'phone'),
          },
        ]),
      );
      const preClients = (preRegRes.data ?? []).map((row) =>
        normalizePreRegisteredClientDbRow(row as Record<string, unknown>),
      );
      const preClientMap = new Map(preClients.map((p) => [p.id, p]));

      const payments = (paymentsRes.data ?? []).map((p) => ({
        id: p.id,
        appointmentId: p.appointment_id,
        clientId: p.client_id,
        method: p.method as PaymentMethod,
        paymentType: p.payment_type as PaymentType,
        status: p.status as PaymentStatus,
        amountPaid: Number(p.amount_paid) || 0,
        amountPending: Number(p.amount_pending) || 0,
        notes: p.notes ?? '',
        paidAt: p.paid_at ?? null,
        dueDate: p.due_date ?? null,
      }));

      const paymentByAppointment = new Map<
        string,
        { paid: number; pending: number }
      >();
      for (const pay of payments) {
        if (!pay.appointmentId || pay.status === 'refunded') continue;
        const curr = paymentByAppointment.get(pay.appointmentId) ?? {
          paid: 0,
          pending: 0,
        };
        // Caixa: considera dinheiro recebido, não o status do pagamento.
        if (pay.amountPaid > 0) {
          curr.paid = roundMoney(curr.paid + pay.amountPaid);
        }
        if (pay.status === 'pending') {
          curr.pending = roundMoney(curr.pending + pay.amountPending);
        }
        paymentByAppointment.set(pay.appointmentId, curr);
      }

      const allTodayAppointments = normalizedAppointments.filter(
        (a) => a.scheduled_date === todayIso,
      );

      // Fila de Hoje exibe APENAS atendimentos ativos do dia atual (nunca concluídos/cancelados/dias anteriores)
      const todayQueue = filterActiveTodayQueue(allTodayAppointments, todayIso).map(
        (row) => {
          const client = row.client_id ? profileMap.get(row.client_id) : undefined;
          const pre = row.pre_registered_client_id
            ? preClientMap.get(row.pre_registered_client_id)
            : undefined;
          const payTotals = paymentByAppointment.get(row.id) ?? {
            paid: 0,
            pending: 0,
          };
          return {
            ...row,
            client_name: client?.full_name ?? pre?.first_name ?? 'Cliente',
            client_phone: client?.phone ?? pre?.phone ?? '',
            is_pre_registered: Boolean(!row.client_id && row.pre_registered_client_id),
            paid_total: payTotals.paid,
            pending_total: payTotals.pending,
          };
        },
      );

      const activeTodayStatuses = new Set(['pending', 'confirmed', 'completed', 'suspended']);
      const todayAppointmentsCount = allTodayAppointments.filter((a) =>
        activeTodayStatuses.has(a.status),
      ).length;
      const todayCompletedCount = allTodayAppointments.filter(
        (a) => a.status === 'completed',
      ).length;

      let todayRevenue = 0;
      let todayPaymentsCount = 0;
      let todayPending = 0;
      let weekPaymentsRevenue = 0;
      let weekPending = 0;

      for (const pay of payments) {
        if (pay.status === 'refunded') continue;

        // Receita: só dinheiro que realmente entrou (paid_at preenchido).
        const payIso = pay.paidAt ? toIsoDateOnly(pay.paidAt) : '';
        if (payIso && pay.amountPaid > 0) {
          const isToday = payIso === todayIso;
          const inWeek = payIso >= weekRange.startIso && payIso <= weekRange.endIso;
          if (inWeek) weekPaymentsRevenue += pay.amountPaid;
          if (isToday) {
            todayRevenue += pay.amountPaid;
            todayPaymentsCount += 1;
          }
        }

        // Pendência: valor combinado, pela data de vencimento. Nunca por paid_at.
        if (pay.status === 'pending' && pay.amountPending > 0) {
          const dueIso = pay.dueDate ? toIsoDateOnly(pay.dueDate) : '';
          if (dueIso === todayIso) todayPending += pay.amountPending;
          if (
            dueIso &&
            dueIso >= weekRange.startIso &&
            dueIso <= weekRange.endIso
          ) {
            weekPending += pay.amountPending;
          }
        }
      }

      let todayCashIncome = 0;
      let todayCashExpense = 0;
      let weekCashIncome = 0;
      let weekCashExpense = 0;

      const normalizedCashRows = (cashRes.data ?? []).map((tx) => ({
        type: tx.type as CashTransactionType,
        category: String(tx.category ?? ''),
        amount: Number(tx.amount) || 0,
        transactionDate: String(tx.transaction_date ?? ''),
      }));
      const dedupedDashboardCash = filterNonMirroredCashTransactions(
        normalizedCashRows,
        payments,
      );

      for (const tx of dedupedDashboardCash) {
        const amount = tx.amount;
        const isToday = tx.transactionDate === todayIso;
        const inWeek =
          tx.transactionDate >= weekRange.startIso &&
          tx.transactionDate <= weekRange.endIso;
        if (tx.type === 'income') {
          if (inWeek) weekCashIncome += amount;
          if (isToday) todayCashIncome += amount;
        } else if (tx.type === 'expense') {
          if (inWeek) weekCashExpense += amount;
          if (isToday) todayCashExpense += amount;
        }
      }

      const notifications = notificationsRes.data ?? [];
      const unreadNotifications = notifications.filter((n) => !n.is_read).length;
      const pendingRenewals = (renewalsRes.data ?? []).length;

      res.status(200).json({
        ok: true,
        todayDate: todayIso,
        serverTimeIso: now.toISOString(),
        weekRange,
        metrics: {
          todayAppointmentsCount,
          todayCompletedCount,
          todayRevenue: roundMoney(todayRevenue + todayCashIncome),
          todayPaymentsRevenue: roundMoney(todayRevenue),
          todayPaymentsCount,
          todayPending: roundMoney(todayPending),
          todayCashIncome: roundMoney(todayCashIncome),
          todayCashExpense: roundMoney(todayCashExpense),
          todayCashBalance: roundMoney(todayCashIncome - todayCashExpense),
          weekEntriesTotal: roundMoney(weekPaymentsRevenue + weekCashIncome),
          weekPaymentsRevenue: roundMoney(weekPaymentsRevenue),
          weekCashIncome: roundMoney(weekCashIncome),
          weekCashExpense: roundMoney(weekCashExpense),
          weekPending: roundMoney(weekPending),
          pendingAlertsCount: unreadNotifications + pendingRenewals,
          unreadNotificationsCount: unreadNotifications,
          pendingRenewalsCount: pendingRenewals,
        },
        todayQueue,
        recentNotifications: notifications,
      });
      return;
    }

    // 2. Lista de CRM de Clientes (com status 30 dias e total gasto acumulado)
    if (resource === 'crm') {
      const [profilesBundle, allAppointments, paymentsRes, notesRes, preRegRes] =
        await Promise.all([
          fetchAllProfilesWithAuthBackfill(supabaseAdmin),
          fetchAppointmentsResilient(supabaseAdmin, { limit: 2000 }),
          supabaseAdmin
            .from('payments')
            .select('id, client_id, status, amount_paid, amount_pending')
            .not('client_id', 'is', null)
            .limit(2000),
          supabaseAdmin
            .from('client_notes')
            .select('id, client_id')
            .limit(2000),
          supabaseAdmin.rpc('admin_list_pre_registered_clients_fast', {}),
        ]);

      const appointmentsByClient = new Map<
        string,
        { scheduledDate: string; status: string }[]
      >();
      for (const row of allAppointments) {
        const clientId = row.client_id;
        if (!clientId) continue;
        const list = appointmentsByClient.get(clientId) ?? [];
        list.push({
          scheduledDate: row.scheduled_date,
          status: row.status,
        });
        appointmentsByClient.set(clientId, list);
      }

      const spendByClient = new Map<string, { paid: number; pending: number }>();
      for (const pay of paymentsRes.data ?? []) {
        const clientId = pay.client_id;
        if (!clientId) continue;
        const curr = spendByClient.get(clientId) ?? { paid: 0, pending: 0 };
        if (pay.status !== 'refunded' && Number(pay.amount_paid) > 0) {
          curr.paid = roundMoney(curr.paid + (Number(pay.amount_paid) || 0));
        }
        if (pay.status === 'paid' || pay.status === 'pending') {
          curr.pending = roundMoney(curr.pending + (Number(pay.amount_pending) || 0));
        }
        spendByClient.set(clientId, curr);
      }

      const notesCountByClient = new Map<string, number>();
      for (const note of notesRes.data ?? []) {
        notesCountByClient.set(
          note.client_id,
          (notesCountByClient.get(note.client_id) ?? 0) + 1,
        );
      }

      const cancelledStatuses = new Set([
        'cancelled',
        'cancelled_in_time',
        'cancelled_after_suspension',
        'missed_deadline',
        'no_show',
      ]);

      const clientProfiles = profilesBundle.crmClients;

      const clients = clientProfiles.map((p) => {
        const id = p.id;
        const apts = appointmentsByClient.get(id) ?? [];
        const completedDates = apts
          .filter((a) => a.status === 'completed' || a.status === 'confirmed')
          .map((a) => a.scheduledDate)
          .filter(Boolean)
          .sort()
          .reverse();

        const spend = spendByClient.get(id) ?? { paid: 0, pending: 0 };
        const active = isClientActiveLast30Days(apts, todayDate);
        const lastPortalVisitAt = p.last_portal_visit_at ?? null;
        const daysSinceLastVisit = lastPortalVisitAt
          ? Math.floor(
              (Date.now() - new Date(lastPortalVisitAt).getTime()) / 86400000,
            )
          : null;
        const inactivityStatus:
          | 'active'
          | 'attention'
          | 'inactive'
          | 'never_accessed' =
          !lastPortalVisitAt
            ? 'never_accessed'
            : daysSinceLastVisit !== null && daysSinceLastVisit <= 15
              ? 'active'
              : daysSinceLastVisit !== null && daysSinceLastVisit <= 30
                ? 'attention'
                : 'inactive';

        return {
          id,
          fullName: p.full_name || 'Cliente',
          cpf: p.cpf,
          phone: p.phone,
          email: p.email,
          isActiveAccount: p.is_active,
          accountStatus: p.account_status,
          blockedUntil: p.blocked_until,
          blockedClauseCode: p.blocked_clause_code,
          blockedReasonNote: p.blocked_reason_note,
          blockedAt: p.blocked_at,
          whatsappVerified: p.whatsapp_verified,
          whatsappVerifiedAt: p.whatsapp_verified_at,
          whatsappVerifiedPhone: p.whatsapp_verified_phone,
          createdAt: p.created_at,
          totalAppointments: apts.length,
          completedAppointments: apts.filter((a) => a.status === 'completed').length,
          cancelledAppointments: apts.filter((a) => cancelledStatuses.has(a.status)).length,
          totalSpent: spend.paid,
          totalPending: spend.pending,
          lastVisitDate: completedDates[0] ?? null,
          activityStatus: active ? 'active' : 'inactive',
          notesCount: notesCountByClient.get(id) ?? 0,
          lastPortalVisitAt,
          portalVisitsCount: p.portal_visits_count ?? 0,
          lastVisitDevice: p.last_visit_device ?? null,
          daysSinceLastVisit,
          inactivityStatus,
        };
      });

      const preRegPayload = preRegRes.data as
        | { items?: Record<string, unknown>[] }
        | null;
      let rawPreRows =
        !preRegRes.error && Array.isArray(preRegPayload?.items)
          ? preRegPayload.items
          : null;
      if (!rawPreRows) {
        const { data: fallbackPre } = await supabaseAdmin
          .from('pre_registered_clients')
          .select('*')
          .is('claimed_user_id', null)
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(500);
        rawPreRows = (fallbackPre ?? []) as Record<string, unknown>[];
      }

      const preRegisteredClients = rawPreRows.map((row) =>
        normalizePreRegisteredClientDbRow(row),
      );

      res.status(200).json({
        ok: true,
        clients,
        preRegisteredClients,
      });
      return;
    }

    // 3. Ficha Individual do Cliente (com anotações privadas restritas à equipe)
    if (resource === 'client-detail') {
      const clientId = readQueryParam(req, 'clientId').trim();
      if (!isUuid(clientId)) {
        res.status(400).json({ error: 'Identificador de cliente inválido.' });
        return;
      }

      const [profileRes, appointments, paymentsRes, notesRes, staffProfilesRes] =
        await Promise.all([
          supabaseAdmin
            .from('profiles')
            .select('*')
            .eq('id', clientId)
            .maybeSingle(),
          fetchAppointmentsResilient(supabaseAdmin, {
            clientId,
            limit: 150,
            excludeHistoryDeleted: true,
          }),
          supabaseAdmin
            .from('payments')
            .select(
              'id, appointment_id, client_id, pre_client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at, due_date',
            )
            .eq('client_id', clientId)
            .order('paid_at', { ascending: false, nullsFirst: false })
            .limit(150),
          supabaseAdmin
            .from('client_notes')
            .select('id, client_id, author_id, note_text, is_pinned, created_at')
            .eq('client_id', clientId)
            .order('is_pinned', { ascending: false })
            .order('created_at', { ascending: false })
            .limit(100),
          supabaseAdmin
            .from('profiles')
            .select('id, full_name')
            .in('role', ['owner', 'admin'])
            .limit(50),
        ]);

      if (
        !profileRes.data ||
        safeProfileString(profileRes.data as Record<string, unknown>, 'role').toLowerCase() !==
          'client'
      ) {
        res.status(404).json({ error: 'Cliente não encontrada.' });
        return;
      }

      const profileRow = profileRes.data as Record<string, unknown>;
      const profileFullName = safeProfileString(profileRow, 'full_name') || 'Cliente';
      const rawAccountStatus = safeProfileString(profileRow, 'account_status');
      const accountStatus =
        rawAccountStatus === 'blocked' ||
        rawAccountStatus === 'blocked_temporary' ||
        rawAccountStatus === 'blocked_indefinite' ||
        rawAccountStatus === 'banned'
          ? rawAccountStatus
          : 'active';

      const staffMap = new Map(
        (staffProfilesRes.data ?? []).map((s) => [s.id, s.full_name]),
      );

      const aptMap = new Map(appointments.map((a) => [a.id, a]));

      const payments = (paymentsRes.data ?? []).map((p) => {
        const linked = p.appointment_id ? aptMap.get(p.appointment_id) : undefined;
        return {
          id: p.id,
          appointmentId: p.appointment_id,
          clientId: p.client_id,
          preClientId: p.pre_client_id ?? null,
          clientName: profileFullName,
          serviceName: linked?.service_name ?? 'Atendimento',
          bookingCode: linked?.booking_code ?? null,
          method: (p.method as PaymentMethod | null) ?? null,
          paymentType: p.payment_type as PaymentType,
          status: p.status as PaymentStatus,
          amountPaid: Number(p.amount_paid) || 0,
          amountPending: Number(p.amount_pending) || 0,
          notes: p.notes ?? '',
          paidAt: p.paid_at,
          dueDate: p.due_date ?? null,
        };
      });

      const notes = (notesRes.data ?? []).map((n) => ({
        id: n.id,
        clientId: n.client_id,
        authorId: n.author_id,
        authorName: n.author_id ? staffMap.get(n.author_id) ?? 'Equipe' : 'Equipe',
        noteText: n.note_text,
        isPinned: Boolean(n.is_pinned),
        createdAt: n.created_at,
      }));

      res.status(200).json({
        ok: true,
        client: {
          id: safeProfileString(profileRow, 'id'),
          fullName: profileFullName,
          cpf: safeProfileString(profileRow, 'cpf'),
          phone: safeProfileString(profileRow, 'phone'),
          email: safeProfileString(profileRow, 'email'),
          isActiveAccount: profileRow.is_active !== false,
          accountStatus,
          blockedUntil: safeProfileString(profileRow, 'blocked_until') || null,
          blockedClauseCode: safeProfileString(profileRow, 'blocked_clause_code') || null,
          blockedReasonNote: safeProfileString(profileRow, 'blocked_reason_note') || null,
          blockedAt: safeProfileString(profileRow, 'blocked_at') || null,
          whatsappVerified: profileRow.whatsapp_verified === true,
          whatsappVerifiedAt: safeProfileString(profileRow, 'whatsapp_verified_at') || null,
          whatsappVerifiedPhone: safeProfileString(profileRow, 'whatsapp_verified_phone') || null,
          createdAt:
            safeProfileString(profileRow, 'created_at') ||
            new Date().toISOString(),
        },
        appointments,
        payments,
        notes,
      });
      return;
    }

    // 4. Fluxo de Caixa e Controle de Pagamentos
    if (resource === 'cash') {
      const requestedDate = readQueryParam(req, 'date').trim();
      const targetDate = isValidIsoDate(requestedDate) ? requestedDate : todayIso;

      const [cashRes, paymentsRes, normalizedApts, profilesRes, preRegRes] =
        await Promise.all([
          supabaseAdmin
            .from('cash_transactions')
            .select(
              'id, type, category, description, amount, transaction_date, created_by, created_at',
            )
            .order('transaction_date', { ascending: false })
            .order('created_at', { ascending: false })
            .limit(200),
          supabaseAdmin
            .from('payments')
            .select(
              'id, appointment_id, client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at, due_date',
            )
            .order('paid_at', { ascending: false, nullsFirst: false })
            .limit(300),
          fetchAppointmentsResilient(supabaseAdmin, { limit: 500 }),
          supabaseAdmin
            .from('profiles')
            .select('id, full_name, phone')
            .limit(500),
          supabaseAdmin
            .from('pre_registered_clients')
            .select('id, first_name, phone, contact_channel, claimed_user_id')
            .limit(150),
        ]);

      const profileMap = new Map(
        ((profilesRes.data ?? []) as Record<string, unknown>[]).map((p) => [
          safeProfileString(p, 'id'),
          {
            full_name: safeProfileString(p, 'full_name') || 'Cliente',
            phone: safeProfileString(p, 'phone'),
          },
        ]),
      );
      const preClientMap = new Map(
        (preRegRes.data ?? []).map((row) => {
          const norm = normalizePreRegisteredClientDbRow(
            row as Record<string, unknown>,
          );
          return [norm.id, norm] as const;
        }),
      );

      const appointments = normalizedApts.map((norm) => {
        const cli = norm.client_id ? profileMap.get(norm.client_id) : undefined;
        const pre = norm.pre_registered_client_id
          ? preClientMap.get(norm.pre_registered_client_id)
          : undefined;
        return {
          ...norm,
          client_name: cli?.full_name ?? pre?.first_name ?? 'Cliente',
          client_phone: cli?.phone ?? pre?.phone ?? '',
        };
      });
      const aptMap = new Map(appointments.map((a) => [a.id, a]));

      const transactions: CashTransactionRecord[] = (cashRes.data ?? []).map(
        (tx) => ({
          id: tx.id,
          type: tx.type as CashTransactionType,
          category: tx.category,
          description: tx.description,
          amount: Number(tx.amount) || 0,
          transactionDate: tx.transaction_date,
          createdBy: tx.created_by,
          createdAt: tx.created_at,
        }),
      );

      const payments: PaymentRecord[] = (paymentsRes.data ?? []).map((p) => {
        const linked = p.appointment_id ? aptMap.get(p.appointment_id) : undefined;
        const cli = p.client_id ? profileMap.get(p.client_id) : undefined;
        return {
          id: p.id,
          appointmentId: p.appointment_id,
          clientId: p.client_id,
          clientName: cli?.full_name ?? linked?.client_name ?? 'Cliente',
          serviceName: linked?.service_name ?? 'Atendimento',
          bookingCode: linked?.booking_code ?? null,
          method: p.method as PaymentMethod,
          paymentType: p.payment_type as PaymentType,
          status: p.status as PaymentStatus,
          amountPaid: Number(p.amount_paid) || 0,
          amountPending: Number(p.amount_pending) || 0,
          notes: p.notes ?? '',
          paidAt: p.paid_at ?? null,
          dueDate: p.due_date ?? null,
        };
      });

      const dailySummary = computeDailyCashSummary(
        transactions,
        payments,
        targetDate,
      );

      const forecastSummary = computeForecastRevenueSummary(
        appointments.map((apt) => ({
          scheduledDate: apt.scheduled_date,
          status: apt.status,
          price: apt.price,
        })),
      );

      res.status(200).json({
        ok: true,
        date: targetDate,
        dailySummary,
        forecastSummary,
        transactions,
        payments,
        appointments,
      });
      return;
    }

    // 5. Dados consolidados para Relatórios (Mensal, Trimestral, Anual)
    if (resource === 'reports') {
      const [allAppointments, paymentsRes, cashRes, profilesRes, preRegRes] =
        await Promise.all([
          fetchAppointmentsResilient(supabaseAdmin, { limit: 1500 }),
          supabaseAdmin
            .from('payments')
            .select(
              'id, appointment_id, client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at, due_date',
            )
            .order('paid_at', { ascending: false, nullsFirst: false })
            .limit(1500),
          supabaseAdmin
            .from('cash_transactions')
            .select(
              'id, type, category, description, amount, transaction_date, created_by, created_at',
            )
            .order('transaction_date', { ascending: false })
            .limit(1500),
          supabaseAdmin.from('profiles').select('id, full_name').limit(600),
          supabaseAdmin
            .from('pre_registered_clients')
            .select('id, first_name')
            .limit(300),
        ]);

      const profileNameMap = new Map(
        ((profilesRes.data ?? []) as Record<string, unknown>[]).map((p) => [
          safeProfileString(p, 'id'),
          safeProfileString(p, 'full_name') || 'Cliente',
        ]),
      );
      const preNameMap = new Map(
        ((preRegRes.data ?? []) as Record<string, unknown>[]).map((p) => [
          safeProfileString(p, 'id'),
          safeProfileString(p, 'first_name') || 'Pré-cadastro',
        ]),
      );

      const appointments = allAppointments.map((row) => ({
        id: row.id,
        scheduledDate: row.scheduled_date,
        startTime: row.start_time,
        serviceName: row.service_name,
        clientName:
          (row.client_id ? profileNameMap.get(row.client_id) : undefined) ??
          (row.pre_registered_client_id
            ? preNameMap.get(row.pre_registered_client_id)
            : undefined) ??
          'Cliente',
        status: row.status,
        price: Number(row.price) || 0,
        bookingCode: row.booking_code ?? '',
      }));

      const aptById = new Map(appointments.map((a) => [a.id, a]));

      const payments = (paymentsRes.data ?? []).map((p) => {
        const linked = p.appointment_id ? aptById.get(p.appointment_id) : undefined;
        return {
          id: p.id,
          appointmentId: p.appointment_id,
          clientName:
            (p.client_id ? profileNameMap.get(p.client_id) : undefined) ??
            linked?.clientName ??
            'Cliente',
          serviceName: linked?.serviceName ?? 'Atendimento',
          method: p.method as PaymentMethod,
          paymentType: p.payment_type as PaymentType,
          status: p.status as PaymentStatus,
          amountPaid: Number(p.amount_paid) || 0,
          amountPending: Number(p.amount_pending) || 0,
          paidAt: p.paid_at ?? null,
          dueDate: p.due_date ?? null,
        };
      });

      const cashTransactions = (cashRes.data ?? []).map((tx) => ({
        id: tx.id,
        type: tx.type as CashTransactionType,
        category: tx.category,
        description: tx.description,
        amount: Number(tx.amount) || 0,
        transactionDate: tx.transaction_date,
      }));

      res.status(200).json({
        ok: true,
        todayDate: todayIso,
        appointments,
        payments,
        cashTransactions,
      });
      return;
    }

    // 6. Controle de Estoque Simplificado
    if (resource === 'inventory') {
      const [itemsRes, movementsRes] = await Promise.all([
        supabaseAdmin
          .from('inventory_items' as never)
          .select('*')
          .order('name', { ascending: true })
          .limit(300),
        supabaseAdmin
          .from('inventory_movements' as never)
          .select('*')
          .order('created_at', { ascending: false })
          .limit(200),
      ]);

      const errCode = String(
        (itemsRes.error as { code?: unknown } | null)?.code ?? '',
      );
      if (errCode === '42P01' || errCode === 'PGRST205') {
        res.status(200).json({
          ok: true,
          tableReady: false,
          items: [],
          movements: [],
        });
        return;
      }

      if (itemsRes.error) {
        res.status(500).json({
          error: 'Não foi possível carregar os itens de estoque.',
        });
        return;
      }

      const items = ((itemsRes.data ?? []) as Record<string, unknown>[]).map(
        (row) => ({
          id: safeProfileString(row, 'id'),
          name: safeProfileString(row, 'name') || 'Insumo',
          category: safeProfileString(row, 'category') || 'Insumos',
          sku: safeProfileString(row, 'sku'),
          unit: safeProfileString(row, 'unit') || 'un',
          quantity: Math.max(0, Math.floor(Number(row.quantity) || 0)),
          minQuantity: Math.max(0, Math.floor(Number(row.min_quantity) || 0)),
          unitCost: roundMoney(Number(row.unit_cost) || 0),
          supplier: safeProfileString(row, 'supplier'),
          updatedAt:
            safeProfileString(row, 'updated_at') || new Date().toISOString(),
        }),
      );

      const movements = (
        (movementsRes.data ?? []) as Record<string, unknown>[]
      ).map((row) => ({
        id: safeProfileString(row, 'id'),
        itemId: safeProfileString(row, 'item_id'),
        itemName: safeProfileString(row, 'item_name') || 'Insumo',
        type:
          row.movement_type === 'in' || row.movement_type === 'out'
            ? row.movement_type
            : 'adjustment',
        delta: Math.trunc(Number(row.delta) || 0),
        previousQuantity: Math.max(
          0,
          Math.floor(Number(row.previous_quantity) || 0),
        ),
        newQuantity: Math.max(0, Math.floor(Number(row.new_quantity) || 0)),
        reason: safeProfileString(row, 'reason') || 'Ajuste rápido',
        actorName: safeProfileString(row, 'actor_name') || 'Equipe',
        createdAt:
          safeProfileString(row, 'created_at') || new Date().toISOString(),
      }));

      res.status(200).json({
        ok: true,
        tableReady: true,
        items,
        movements,
      });
      return;
    }

    // 7. Backup Operacional Seguro em JSON (EXCLUSIVO PARA PROPRIETÁRIA)
    if (resource === 'backup') {
      if (auth.context.profile.role !== 'owner') {
        res.status(403).json({
          error:
            'Acesso restrito: somente a Proprietária pode exportar o backup completo do estúdio.',
        });
        return;
      }

      const safeTableQuery = async (tableName: string, limit = 1500) => {
        const { data, error } = await supabaseAdmin
          .from(tableName as never)
          .select('*')
          .limit(limit);
        if (error) return [] as Record<string, unknown>[];
        return (data ?? []) as Record<string, unknown>[];
      };

      const [
        profiles,
        preRegisteredClients,
        services,
        appointments,
        payments,
        cashTransactions,
        businessSettings,
        inventoryItems,
        inventoryMovements,
        appointmentReviews,
        systemArchives,
      ] = await Promise.all([
        safeTableQuery('profiles', 1000),
        safeTableQuery('pre_registered_clients', 500),
        safeTableQuery('services', 300),
        safeTableQuery('appointments', 2500),
        safeTableQuery('payments', 2500),
        safeTableQuery('cash_transactions', 2500),
        safeTableQuery('business_settings', 20),
        safeTableQuery('inventory_items', 500),
        safeTableQuery('inventory_movements', 1000),
        safeTableQuery('appointment_reviews', 1000),
        safeTableQuery('system_archives', 1500),
      ]);

      const exportedAt = new Date().toISOString();
      const backupPayload = sanitizeOwnerBackupPayload({
        schemaVersion: '1.0.0',
        platform: 'Mariane Quintiliano — Nail Designer',
        exportedAt,
        exportedBy: {
          id: auth.context.profile.id,
          fullName: auth.context.profile.full_name,
          role: auth.context.profile.role,
        },
        tableCounts: {
          profiles: profiles.length,
          pre_registered_clients: preRegisteredClients.length,
          services: services.length,
          appointments: appointments.length,
          payments: payments.length,
          cash_transactions: cashTransactions.length,
          business_settings: businessSettings.length,
          inventory_items: inventoryItems.length,
          inventory_movements: inventoryMovements.length,
          appointment_reviews: appointmentReviews.length,
          system_archives: systemArchives.length,
        },
        tables: {
          profiles,
          pre_registered_clients: preRegisteredClients,
          services,
          appointments,
          payments,
          cash_transactions: cashTransactions,
          business_settings: businessSettings,
          inventory_items: inventoryItems,
          inventory_movements: inventoryMovements,
          appointment_reviews: appointmentReviews,
          system_archives: systemArchives,
        },
      });

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'owner_backup_downloaded',
        resource: 'system_backup',
        details: {
          exported_at: exportedAt,
          table_counts: backupPayload.tableCounts,
        },
        ip_address: ipHash,
      });

      res.status(200).json({
        ok: true,
        backup: backupPayload,
      });
      return;
    }

    // 8. Pendências Administrativas (Atendimentos pendentes de baixa + Pagamentos em outra data)
    if (resource === 'pendencies') {
      const nowTimeHHMM = minutesToTimeHHMM(getManausMinutesNow(now));

      // Sincroniza pendências de baixa de atendimento vencidos (horário final já passou)
      const activeApts = await fetchAppointmentsResilient(supabaseAdmin, {
        limit: 400,
      });
      const overdueServiceApts = activeApts.filter((a) => {
        if (
          a.status !== 'pending' &&
          a.status !== 'confirmed' &&
          a.status !== 'in_progress'
        ) {
          return false;
        }
        if (!a.scheduled_date) return false;
        if (a.scheduled_date < todayIso) return true;
        if (a.scheduled_date === todayIso) {
          const endHHMM = (a.end_time || a.start_time || '23:59').slice(0, 5);
          return endHHMM <= nowTimeHHMM;
        }
        return false;
      });

      const [existingPendRes, pendingPaymentsRes, renewalsRes, profilesRes, preRegRes, servicesRes, categoriesRes] =
        await Promise.all([
          supabaseAdmin
            .from('admin_pendencies')
            .select('*')
            .in('status', ['open', 'snoozed'])
            .limit(400),
          supabaseAdmin
            .from('payments')
            .select(
              'id, appointment_id, client_id, pre_client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at, due_date',
            )
            .eq('status', 'pending')
            .gt('amount_pending', 0)
            .limit(400),
          supabaseAdmin
            .from('appointment_renewal_requests')
            .select('id, status')
            .limit(300)
            .then(
              (r) => r,
              () => ({ data: null, error: null }),
            ),
          supabaseAdmin
            .from('profiles')
            .select('id, full_name, phone')
            .limit(1000),
          supabaseAdmin
            .from('pre_registered_clients')
            .select('*')
            .limit(500),
          supabaseAdmin
            .from('services')
            .select('id, name, category_id')
            .limit(200),
          supabaseAdmin
            .from('service_categories')
            .select('id, name')
            .limit(50),
        ]);

      const tableMissingCode = String(
        (existingPendRes.error as { code?: unknown } | null)?.code ?? '',
      );
      if (tableMissingCode === '42P01' || tableMissingCode === 'PGRST205') {
        res.status(200).json({
          ok: true,
          dueAlerts: [],
          allPendencies: [],
          upcomingDeferredPayments: [],
          totalPendingAmount: 0,
          overdueCount: 0,
          serviceClosureCount: 0,
          deferredCount: 0,
        });
        return;
      }

      const existingOpen = (existingPendRes.data ?? []) as Record<string, unknown>[];
      const pendingPayments = (pendingPaymentsRes.data ?? []) as Record<string, unknown>[];
      const aptById = new Map(activeApts.map((a) => [a.id, a]));

      // Garante que qualquer agendamento referenciado em pendência aberta esteja no mapa
      // (mesmo além do limite inicial de 400 agendamentos).
      const referencedAptIds = Array.from(
        new Set(
          existingOpen
            .map((p) => (typeof p.appointment_id === 'string' ? p.appointment_id : null))
            .filter((id): id is string => typeof id === 'string' && id.length > 0 && !aptById.has(id)),
        ),
      );
      if (referencedAptIds.length > 0) {
        const { data: extraApts } = await supabaseAdmin
          .from('appointments')
          .select('*')
          .in('id', referencedAptIds);
        for (const rawExtra of (extraApts ?? []) as Record<string, unknown>[]) {
          const normExtra = normalizeAppointmentDbRow(rawExtra);
          aptById.set(normExtra.id, normExtra);
        }
      }

      // Garante que qualquer pagamento referenciado em pendência aberta esteja no mapa
      const paymentStateById = new Map<string, PaymentStateSnapshot>();
      const pendingPaymentsByAptId = new Map<string, PaymentStateSnapshot[]>();
      for (const pay of pendingPayments) {
        const id = String(pay.id ?? '');
        if (!id) continue;
        const snap: PaymentStateSnapshot = {
          id,
          appointment_id:
            typeof pay.appointment_id === 'string' ? pay.appointment_id : null,
          status: String(pay.status ?? 'pending'),
          amount_paid: Number(pay.amount_paid ?? 0),
          amount_pending: Number(pay.amount_pending ?? 0),
          due_date: typeof pay.due_date === 'string' ? pay.due_date.slice(0, 10) : null,
        };
        paymentStateById.set(id, snap);
        if (snap.appointment_id) {
          const list = pendingPaymentsByAptId.get(snap.appointment_id) ?? [];
          list.push(snap);
          pendingPaymentsByAptId.set(snap.appointment_id, list);
        }
      }

      const missingReferencedPayIds = Array.from(
        new Set(
          existingOpen
            .map((p) => (typeof p.payment_id === 'string' ? p.payment_id : null))
            .filter(
              (id): id is string =>
                typeof id === 'string' && id.length > 0 && !paymentStateById.has(id),
            ),
        ),
      );
      if (missingReferencedPayIds.length > 0) {
        const { data: extraPays } = await supabaseAdmin
          .from('payments')
          .select('id, appointment_id, status, amount_paid, amount_pending, due_date')
          .in('id', missingReferencedPayIds);
        for (const pay of (extraPays ?? []) as Record<string, unknown>[]) {
          const id = String(pay.id ?? '');
          if (!id) continue;
          paymentStateById.set(id, {
            id,
            appointment_id:
              typeof pay.appointment_id === 'string' ? pay.appointment_id : null,
            status: String(pay.status ?? 'paid'),
            amount_paid: Number(pay.amount_paid ?? 0),
            amount_pending: Number(pay.amount_pending ?? 0),
            due_date: typeof pay.due_date === 'string' ? pay.due_date.slice(0, 10) : null,
          });
        }
      }

      const appointmentStateById = new Map<string, AppointmentStateSnapshot>();
      for (const [id, apt] of aptById.entries()) {
        appointmentStateById.set(id, {
          id,
          status: apt.status,
          scheduled_date: apt.scheduled_date,
          start_time: apt.start_time,
          end_time: apt.end_time,
          payment_status: apt.payment_status ?? null,
          attendance_status:
            typeof (apt as unknown as Record<string, unknown>).attendance_status === 'string'
              ? String((apt as unknown as Record<string, unknown>).attendance_status)
              : null,
          deleted_at:
            typeof (apt as unknown as Record<string, unknown>).deleted_at === 'string'
              ? String((apt as unknown as Record<string, unknown>).deleted_at)
              : null,
        });
      }

      const renewalsById =
        renewalsRes.data && Array.isArray(renewalsRes.data)
          ? new Map<string, RenewalRequestStateSnapshot>(
              (renewalsRes.data as Record<string, unknown>[]).map((r) => [
                String(r.id ?? ''),
                { id: String(r.id ?? ''), status: String(r.status ?? '') },
              ]),
            )
          : undefined;

      // Auto-encerra pendências `open` E `snoozed` (legadas e modernas) que já foram resolvidas
      const stalePendencyIds = computeStalePendencyIds({
        pendencies: existingOpen.map(
          (p): PendencyRowSnapshot => ({
            id: String(p.id ?? ''),
            pendency_type: String(p.pendency_type ?? ''),
            status: String(p.status ?? 'open'),
            appointment_id:
              typeof p.appointment_id === 'string' ? p.appointment_id : null,
            payment_id: typeof p.payment_id === 'string' ? p.payment_id : null,
            renewal_request_id:
              typeof p.renewal_request_id === 'string' ? p.renewal_request_id : null,
            due_date: typeof p.due_date === 'string' ? p.due_date.slice(0, 10) : null,
          }),
        ),
        appointmentsById: appointmentStateById,
        paymentsById: paymentStateById,
        pendingPaymentsByAppointmentId: pendingPaymentsByAptId,
        renewalsById,
        todayIso,
        nowTimeHHMM,
      });

      const staleSet = new Set(stalePendencyIds);
      if (stalePendencyIds.length > 0) {
        const nowIso = new Date().toISOString();
        await supabaseAdmin
          .from('admin_pendencies')
          .update({
            status: 'resolved',
            resolved_at: nowIso,
            resolved_by: actorId,
            updated_at: nowIso,
          })
          .in('id', stalePendencyIds)
          .in('status', [...OPEN_OR_SNOOZED_STATUSES])
          .then(undefined, () => undefined);
      }

      const activeExistingOpen = existingOpen.filter(
        (p) => !staleSet.has(String(p.id ?? '')),
      );

      // Deduplica considerando TANTO tipos legados quanto modernos
      const existingServiceAptIds = new Set(
        activeExistingOpen
          .filter(
            (p) =>
              isPastAppointmentPendencyType(String(p.pendency_type ?? '')) &&
              typeof p.appointment_id === 'string',
          )
          .map((p) => String(p.appointment_id)),
      );
      const existingPaymentIds = new Set(
        activeExistingOpen
          .filter(
            (p) =>
              isPaymentPendencyType(String(p.pendency_type ?? '')) &&
              typeof p.payment_id === 'string',
          )
          .map((p) => String(p.payment_id)),
      );

      // Cria pendências faltantes de baixa de atendimento (usando tipo canônico moderno)
      const missingServiceInserts = overdueServiceApts
        .filter((a) => !existingServiceAptIds.has(a.id))
        .map((a) => ({
          pendency_type: 'unresolved_past_appointment' as const,
          appointment_id: a.id,
          client_id: a.client_id,
          pre_client_id: a.pre_registered_client_id,
          title: `Confirmar atendimento: ${a.service_name}`,
          description: `Atendimento de ${a.scheduled_date} (${a.start_time}–${a.end_time}) aguardando confirmação.`,
          amount_due: roundMoney(a.price),
          due_date: a.scheduled_date,
          status: 'open' as const,
        }));

      // Cria pendências faltantes de pagamentos vencidos ou vencendo hoje
      const missingPaymentInserts = pendingPayments
        .filter((pay) => {
          const id = String(pay.id ?? '');
          const due = typeof pay.due_date === 'string' ? pay.due_date.slice(0, 10) : '';
          return id && due && due <= todayIso && !existingPaymentIds.has(id);
        })
        .map((pay) => {
          const aptId = typeof pay.appointment_id === 'string' ? pay.appointment_id : null;
          const apt = aptId ? aptById.get(aptId) : undefined;
          const isPartial =
            pay.payment_type === 'partial' || Number(pay.amount_paid ?? 0) > 0;
          return {
            pendency_type: 'overdue_deferred_payment' as const,
            appointment_id: aptId,
            payment_id: String(pay.id),
            client_id: typeof pay.client_id === 'string' ? pay.client_id : apt?.client_id ?? null,
            pre_client_id:
              typeof pay.pre_client_id === 'string'
                ? pay.pre_client_id
                : apt?.pre_registered_client_id ?? null,
            title: isPartial
              ? `Saldo restante: ${apt?.service_name ?? 'Atendimento'}`
              : `Pagamento agendado: ${apt?.service_name ?? 'Atendimento'}`,
            description:
              typeof pay.notes === 'string' && pay.notes.trim()
                ? pay.notes.trim()
                : `Pagamento combinado com vencimento em ${String(pay.due_date ?? '').slice(0, 10)}.`,
            amount_due: roundMoney(Number(pay.amount_pending ?? 0)),
            due_date: String(pay.due_date ?? todayIso).slice(0, 10),
            status: 'open' as const,
          };
        });

      if (missingServiceInserts.length > 0) {
        await supabaseAdmin
          .from('admin_pendencies')
          .insert(missingServiceInserts)
          .then(undefined, () => undefined);
      }
      if (missingPaymentInserts.length > 0) {
        await supabaseAdmin
          .from('admin_pendencies')
          .insert(missingPaymentInserts)
          .then(undefined, () => undefined);
      }

      const freshPendRes =
        missingServiceInserts.length > 0 ||
        missingPaymentInserts.length > 0 ||
        stalePendencyIds.length > 0
          ? await supabaseAdmin
              .from('admin_pendencies')
              .select('*')
              .in('status', ['open', 'snoozed'])
              .order('due_date', { ascending: true })
              .limit(400)
          : { data: activeExistingOpen, error: null };

      const profileMap = new Map(
        ((profilesRes.data ?? []) as Record<string, unknown>[]).map((p) => [
          safeProfileString(p, 'id'),
          {
            full_name: safeProfileString(p, 'full_name') || 'Cliente',
            phone: safeProfileString(p, 'phone'),
          },
        ]),
      );
      const preClientMap = new Map(
        (preRegRes.data ?? []).map((row) => {
          const norm = normalizePreRegisteredClientDbRow(
            row as Record<string, unknown>,
          );
          return [norm.id, norm] as const;
        }),
      );
      const categoryMap = new Map(
        ((categoriesRes.data ?? []) as Record<string, unknown>[]).map((c) => [
          safeProfileString(c, 'id'),
          safeProfileString(c, 'name'),
        ]),
      );
      const serviceCategoryByServiceId = new Map(
        ((servicesRes.data ?? []) as Record<string, unknown>[]).map((s) => [
          safeProfileString(s, 'id'),
          categoryMap.get(safeProfileString(s, 'category_id')) ?? '',
        ]),
      );

      const paymentById = new Map(
        pendingPayments.map((p) => [String(p.id), p]),
      );

      const enrichPendency = (rawRow: Record<string, unknown>): AdminPendencyRecord => {
        const aptId = typeof rawRow.appointment_id === 'string' ? rawRow.appointment_id : null;
        const payId = typeof rawRow.payment_id === 'string' ? rawRow.payment_id : null;
        const apt = aptId ? aptById.get(aptId) : undefined;
        const pay = payId ? paymentById.get(payId) : undefined;
        const clientId =
          (typeof rawRow.client_id === 'string' ? rawRow.client_id : null) ??
          apt?.client_id ??
          (typeof pay?.client_id === 'string' ? pay.client_id : null);
        const preId =
          (typeof rawRow.pre_client_id === 'string' ? rawRow.pre_client_id : null) ??
          apt?.pre_registered_client_id ??
          (typeof pay?.pre_client_id === 'string' ? pay.pre_client_id : null);
        const cli = clientId ? profileMap.get(clientId) : undefined;
        const pre = preId ? preClientMap.get(preId) : undefined;
        const serviceCategory = apt?.service_id
          ? serviceCategoryByServiceId.get(apt.service_id) ?? null
          : null;

        return normalizePendencyRow({
          ...rawRow,
          client_id: clientId,
          pre_client_id: preId,
          client_type: !clientId && preId ? 'pre_registered' : 'registered',
          client_name: cli?.full_name ?? pre?.first_name ?? 'Cliente',
          client_phone: cli?.phone ?? pre?.phone ?? null,
          contact_channel: pre?.contact_channel ?? 'whatsapp',
          service_name: apt?.service_name ?? 'Atendimento',
          service_category: serviceCategory,
          appointment_date: apt?.scheduled_date ?? null,
          start_time: apt?.start_time ?? null,
          end_time: apt?.end_time ?? null,
          booking_code: apt?.booking_code ?? null,
          amount_paid: pay ? Number(pay.amount_paid ?? 0) : 0,
          total_amount: apt?.price ?? Number(rawRow.amount_due ?? 0),
        });
      };

      const openPendencies = ((freshPendRes.data ?? []) as Record<string, unknown>[]).map(
        enrichPendency,
      );
      const openPaymentIds = new Set(
        openPendencies.map((p) => p.paymentId).filter(Boolean),
      );

      // Pagamentos combinados para datas futuras (aparecem na aba Caixa > A Receber)
      const upcomingDeferredPayments: AdminPendencyRecord[] = pendingPayments
        .filter((pay) => {
          const id = String(pay.id ?? '');
          const due = typeof pay.due_date === 'string' ? pay.due_date.slice(0, 10) : '';
          return id && (!due || due > todayIso) && !openPaymentIds.has(id);
        })
        .map((pay) => {
          const aptId = typeof pay.appointment_id === 'string' ? pay.appointment_id : null;
          const apt = aptId ? aptById.get(aptId) : undefined;
          const isPartial =
            pay.payment_type === 'partial' || Number(pay.amount_paid ?? 0) > 0;
          return enrichPendency({
            id: `upcoming-${String(pay.id)}`,
            pendency_type: isPartial ? 'partial_payment_due' : 'deferred_payment_due',
            appointment_id: aptId,
            payment_id: String(pay.id),
            client_id: pay.client_id ?? apt?.client_id ?? null,
            pre_client_id: pay.pre_client_id ?? apt?.pre_registered_client_id ?? null,
            title: isPartial
              ? `Saldo restante: ${apt?.service_name ?? 'Atendimento'}`
              : `Pagamento agendado: ${apt?.service_name ?? 'Atendimento'}`,
            description:
              typeof pay.notes === 'string' && pay.notes.trim()
                ? pay.notes.trim()
                : 'Pagamento combinado para data futura.',
            amount_due: roundMoney(Number(pay.amount_pending ?? 0)),
            due_date: typeof pay.due_date === 'string' ? pay.due_date.slice(0, 10) : null,
            status: 'open',
            snoozed_until: null,
            snooze_count: 0,
            is_upcoming: true,
          });
        });

      const summary = summarizeAdminPendencies(
        [...openPendencies, ...upcomingDeferredPayments],
        { nowMs: now.getTime() },
      );

      res.status(200).json({
        ok: true,
        ...summary,
        upcomingDeferredPayments,
      });
      return;
    }

    // 9. Fidelização e Campanhas Promocionais (Controle Exclusivo do Admin)
    if (resource === 'loyalty-promotions') {
      const [config, campaigns, redemptions, profilesRes, allAppointments, paymentsRes] =
        await Promise.all([
          loadLoyaltyConfig(supabaseAdmin),
          loadPromotionalCampaigns(supabaseAdmin),
          loadLoyaltyRedemptions(supabaseAdmin),
          supabaseAdmin
            .from('profiles')
            .select('id, full_name, phone, role')
            .eq('role', 'client')
            .order('full_name', { ascending: true })
            .limit(1000),
          fetchAppointmentsResilient(supabaseAdmin, { limit: 1500 }),
          supabaseAdmin
            .from('payments')
            .select('client_id, appointment_id, amount_paid, status')
            .eq('status', 'paid')
            .limit(2000),
        ]);

      const completedByClient = new Map<
        string,
        { count: number; lastVisitDate: string | null }
      >();
      const aptClientMap = new Map<string, string>();
      for (const apt of allAppointments) {
        if (apt.client_id) {
          aptClientMap.set(apt.id, apt.client_id);
        }
        if (apt.client_id && apt.status === 'completed') {
          const prev = completedByClient.get(apt.client_id) ?? {
            count: 0,
            lastVisitDate: null,
          };
          const nextLast =
            !prev.lastVisitDate || apt.scheduled_date > prev.lastVisitDate
              ? apt.scheduled_date
              : prev.lastVisitDate;
          completedByClient.set(apt.client_id, {
            count: prev.count + 1,
            lastVisitDate: nextLast,
          });
        }
      }

      const spentByClient = new Map<string, number>();
      for (const pay of (paymentsRes.data ?? []) as Record<string, unknown>[]) {
        const cid =
          typeof pay.client_id === 'string' && pay.client_id
            ? pay.client_id
            : typeof pay.appointment_id === 'string'
              ? (aptClientMap.get(pay.appointment_id) ?? '')
              : '';
        if (!cid) continue;
        spentByClient.set(
          cid,
          roundMoney((spentByClient.get(cid) ?? 0) + (Number(pay.amount_paid) || 0)),
        );
      }

      const redeemedByClient = new Map<string, number>();
      for (const red of redemptions) {
        redeemedByClient.set(
          red.clientId,
          (redeemedByClient.get(red.clientId) ?? 0) + 1,
        );
      }

      const clients: AdminClientLoyaltyMetrics[] = (
        (profilesRes.data ?? []) as Record<string, unknown>[]
      )
        .filter((row) => String(row.role ?? '') === 'client')
        .map((row) => {
          const clientId = String(row.id ?? '');
          const stats = completedByClient.get(clientId) ?? {
            count: 0,
            lastVisitDate: null,
          };
          const totalSpent = roundMoney(spentByClient.get(clientId) ?? 0);
          const redeemedCount = redeemedByClient.get(clientId) ?? 0;
          const tier = classifyAdminClientTier(stats.count, totalSpent, {
            vipMinCompletedAppointments: config.vipMinCompletedAppointments,
            vipMinTotalSpent: config.vipMinTotalSpent,
          });
          return {
            clientId,
            fullName: safeProfileString(row, 'full_name') || 'Cliente',
            phone: safeProfileString(row, 'phone'),
            completedAppointments: stats.count,
            totalSpent,
            lastVisitDate: stats.lastVisitDate,
            redeemedCount,
            tier,
          };
        })
        .sort(
          (a, b) =>
            b.completedAppointments - a.completedAppointments ||
            b.totalSpent - a.totalSpent ||
            a.fullName.localeCompare(b.fullName),
        );

      res.status(200).json({
        ok: true,
        config,
        campaigns,
        redemptions,
        clients,
      });
      return;
    }

    // 10. Gestão de Avaliações Pós-Atendimento
    if (resource === 'reviews') {
      const reviews = await loadAllAdminReviewsMerged(supabaseAdmin);
      const summary = computeAdminReviewsSummary(reviews);
      res.status(200).json({
        ok: true,
        reviews,
        summary,
      });
      return;
    }

    // 11. Metas Mensais do Estúdio
    if (resource === 'goals') {
      const requestedMonth = readQueryParam(req, 'month').trim();
      const monthKey = /^\d{4}-\d{2}$/.test(requestedMonth)
        ? requestedMonth
        : todayIso.slice(0, 7);

      const [goals, allAppointments, paymentsRes, cashRes] = await Promise.all([
        loadBusinessGoals(supabaseAdmin),
        fetchAppointmentsResilient(supabaseAdmin, { limit: 1500 }),
        supabaseAdmin
          .from('payments')
          .select('paid_at, due_date, status, amount_paid')
          .neq('status', 'refunded')
          .limit(2000),
        supabaseAdmin
          .from('cash_transactions')
          .select('transaction_date, type, category, amount')
          .limit(2000),
      ]);

      const activeGoal = goals.find((g) => g.monthKey === monthKey) ?? null;

      const goalPayments = (
        (paymentsRes.data ?? []) as unknown as Record<string, unknown>[]
      ).map((p) => ({
        paidAt: toIsoDateOnly(
          typeof p.paid_at === 'string' ? p.paid_at : null,
        ),
        dueDate: toIsoDateOnly(
          typeof p.due_date === 'string' ? p.due_date : null,
        ),
        status: String(p.status ?? '') as PaymentStatus,
        amountPaid: Number(p.amount_paid ?? 0),
      }));

      const rawGoalCash = (
        (cashRes.data ?? []) as Record<string, unknown>[]
      ).map((tx) => ({
        transactionDate: toIsoDateOnly(
          typeof tx.transaction_date === 'string' ? tx.transaction_date : null,
        ),
        type: (tx.type === 'expense' ? 'expense' : 'income') as CashTransactionType,
        category: String(tx.category ?? ''),
        amount: Number(tx.amount ?? 0),
      }));

      const dedupedGoalCash = filterNonMirroredCashTransactions(
        rawGoalCash,
        goalPayments,
      );

      const progress = computeMonthlyGoalProgress({
        monthKey,
        goal: activeGoal,
        appointments: allAppointments.map((a) => ({
          scheduledDate: a.scheduled_date,
          status: a.status,
          price: Number(a.price ?? 0),
        })),
        payments: goalPayments.map((p) => ({
          paidAt: p.paidAt,
          status: p.amountPaid > 0 ? 'paid' : p.status,
          amountPaid: p.amountPaid,
        })),
        cashTransactions: dedupedGoalCash.map((tx) => ({
          transactionDate: tx.transactionDate,
          type: tx.type,
          amount: tx.amount,
        })),
      });

      res.status(200).json({
        ok: true,
        monthKey,
        goal: activeGoal,
        goals,
        progress,
      });
      return;
    }

    res.status(400).json({ error: 'Recurso financeiro desconhecido.' });
    return;
  }

  // ======================== POST ========================
  if (method === 'POST') {
    const body = readJsonBody<Record<string, unknown>>(req);
    const action = typeof body.action === 'string' ? body.action.trim() : '';

    if (action === 'create-note') {
      const clientId = isUuid(body.clientId) ? body.clientId.trim() : '';
      const noteText =
        typeof body.noteText === 'string' ? body.noteText.trim().slice(0, 1000) : '';
      const isPinned = body.isPinned === true;

      if (!clientId) {
        res.status(400).json({ error: 'Cliente inválida para registrar anotação.' });
        return;
      }
      if (noteText.length < 2) {
        res.status(400).json({ error: 'Escreva ao menos 2 caracteres na anotação.' });
        return;
      }

      const { data: created, error } = await supabaseAdmin
        .from('client_notes')
        .insert({
          client_id: clientId,
          author_id: actorId,
          note_text: noteText,
          is_pinned: isPinned,
        })
        .select('id, client_id, author_id, note_text, is_pinned, created_at')
        .single();

      if (error || !created) {
        res.status(500).json({ error: 'Não foi possível salvar a anotação privada.' });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'crm_client_note_created',
        resource: 'client_notes',
        details: { note_id: created.id, client_id: clientId },
        ip_address: ipHash,
      });

      res.status(201).json({
        ok: true,
        note: {
          id: created.id,
          clientId: created.client_id,
          authorId: created.author_id,
          authorName: auth.context.profile.full_name,
          noteText: created.note_text,
          isPinned: Boolean(created.is_pinned),
          createdAt: created.created_at,
        },
      });
      return;
    }

    if (action === 'create-payment') {
      const appointmentId = isUuid(body.appointmentId)
        ? body.appointmentId.trim()
        : null;
      let clientId = isUuid(body.clientId) ? body.clientId.trim() : null;
      let preClientId = isUuid(body.preClientId) ? body.preClientId.trim() : null;
      const paymentType =
        typeof body.paymentType === 'string' &&
        ALLOWED_PAYMENT_TYPES.includes(body.paymentType as PaymentType)
          ? (body.paymentType as PaymentType)
          : null;
      const paymentMethod =
        paymentType === 'deferred'
          ? null
          : typeof body.method === 'string' &&
              ALLOWED_METHODS.includes(body.method as PaymentMethod)
            ? (body.method as PaymentMethod)
            : null;
      const rawDueDate =
        typeof body.dueDate === 'string' ? body.dueDate.trim() : '';
      const dueDate = rawDueDate && isValidIsoDate(rawDueDate) ? rawDueDate : null;
      const notes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : '';

      if (!paymentType) {
        res.status(400).json({
          error: 'Selecione a modalidade do pagamento.',
        });
        return;
      }

      if (paymentType !== 'deferred' && !paymentMethod) {
        res.status(400).json({
          error: 'Selecione forma de pagamento (Dinheiro, Pix ou Cartão).',
        });
        return;
      }

      if (paymentType === 'deferred' && !dueDate) {
        res.status(400).json({
          error: 'Informe a data combinada para o pagamento em outra data.',
        });
        return;
      }

      let resolvedTotalPrice = Number(body.totalPrice);
      let linkedServiceName =
        typeof body.serviceName === 'string' ? body.serviceName.trim() : 'Atendimento';
      let linkedBookingCode: string | null = null;

      if (appointmentId) {
        const { data: aptRow } = await supabaseAdmin
          .from('appointments')
          .select('*')
          .eq('id', appointmentId)
          .maybeSingle();

        if (aptRow) {
          const normApt = normalizeAppointmentDbRow(
            aptRow as Record<string, unknown>,
          );
          if (!clientId && normApt.client_id) {
            clientId = normApt.client_id;
          }
          if (!preClientId && normApt.pre_registered_client_id) {
            preClientId = normApt.pre_registered_client_id;
          }
          if (!Number.isFinite(resolvedTotalPrice) || resolvedTotalPrice <= 0) {
            resolvedTotalPrice = normApt.price;
          }
          linkedServiceName = normApt.service_name || linkedServiceName;
          linkedBookingCode = normApt.booking_code ?? null;
        }
      }

      const paidInput =
        paymentType === 'deferred'
          ? 0
          : body.amountPaid !== undefined
            ? Number(body.amountPaid)
            : undefined;

      const calc = computePaymentAmounts({
        totalPrice: Number.isFinite(resolvedTotalPrice) ? resolvedTotalPrice : 0,
        paymentType,
        amountPaidInput: paidInput,
      });

      if (!calc.ok) {
        res.status(400).json({ error: calc.error ?? 'Valores de pagamento inválidos.' });
        return;
      }

      const isDeferred = paymentType === 'deferred';
      const nowIso = new Date().toISOString();
      const effectiveDueDate = calc.amountPending > 0 ? dueDate : null;

      const { data: created, error } = await supabaseAdmin
        .from('payments')
        .insert({
          appointment_id: appointmentId,
          client_id: clientId,
          pre_client_id: preClientId,
          method: paymentMethod,
          payment_type: paymentType,
          status: calc.status,
          amount_paid: calc.amountPaid,
          amount_pending: calc.amountPending,
          paid_at: isDeferred ? null : nowIso,
          due_date: effectiveDueDate,
          notes: notes || null,
        })
        .select(
          'id, appointment_id, client_id, pre_client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at, due_date',
        )
        .single();

      if (error || !created) {
        res.status(500).json({ error: 'Não foi possível registrar o pagamento.' });
        return;
      }

      let appointmentCompleted = false;
      if (appointmentId) {
        const nextPaymentStatus = isDeferred
          ? 'deferred'
          : calc.amountPending > 0
            ? 'partial'
            : 'paid';

        if (isDeferred) {
          const { error: aptUpdateErr } = await supabaseAdmin
            .from('appointments')
            .update({
              status: 'completed',
              payment_status: nextPaymentStatus,
              payment_due_date: effectiveDueDate,
            })
            .eq('id', appointmentId);
          appointmentCompleted = !aptUpdateErr;
        } else {
          appointmentCompleted = await completeAppointmentOnPaymentOrReceipt(
            supabaseAdmin,
            appointmentId,
            actorId,
            ipHash,
            { source: 'payment', paymentId: created.id },
          );
          await supabaseAdmin
            .from('appointments')
            .update({
              payment_status: nextPaymentStatus,
              payment_due_date: effectiveDueDate,
            })
            .eq('id', appointmentId)
            .then(undefined, () => undefined);
        }

        // Se houve pagamento efetivo no Caixa para este agendamento, abate/quita
        // automaticamente registros antigos com status = 'pending' do mesmo atendimento
        // para não deixar pendências financeiras fantasma em aberto.
        let hasRemainingPendingPayment = calc.amountPending > 0;
        if (!isDeferred && calc.amountPaid > 0) {
          const { data: priorPendingRows } = await supabaseAdmin
            .from('payments')
            .select('id, appointment_id, status, amount_paid, amount_pending, due_date')
            .eq('appointment_id', appointmentId)
            .eq('status', 'pending')
            .gt('amount_pending', 0)
            .neq('id', created.id);

          const priorSnapshots: PaymentStateSnapshot[] = (
            (priorPendingRows ?? []) as Record<string, unknown>[]
          ).map((row) => ({
            id: String(row.id ?? ''),
            appointment_id:
              typeof row.appointment_id === 'string' ? row.appointment_id : appointmentId,
            status: String(row.status ?? 'pending'),
            amount_paid: Number(row.amount_paid ?? 0),
            amount_pending: Number(row.amount_pending ?? 0),
            due_date:
              typeof row.due_date === 'string' ? row.due_date.slice(0, 10) : null,
          }));

          const settlementPatches = computeSettlementForExistingPendingPayments({
            existingPendingPayments: priorSnapshots,
            newAmountPaid: calc.amountPaid,
            newPaymentIsFullSettlement: calc.amountPending === 0,
            excludePaymentId: created.id,
          });

          for (const patch of settlementPatches) {
            await supabaseAdmin
              .from('payments')
              .update({
                status: patch.status,
                payment_type: patch.payment_type,
                amount_pending: patch.amount_pending,
                due_date: patch.due_date,
              })
              .eq('id', patch.id)
              .then(undefined, () => undefined);

            if (patch.status === 'paid' && patch.amount_pending === 0) {
              await supabaseAdmin
                .from('admin_pendencies')
                .update({
                  amount_due: 0,
                  status: 'resolved',
                  resolved_at: nowIso,
                  resolved_by: actorId,
                  updated_at: nowIso,
                })
                .eq('payment_id', patch.id)
                .in('status', [...OPEN_OR_SNOOZED_STATUSES])
                .then(undefined, () => undefined);
            }
          }

          const stillPendingAfterPatches = priorSnapshots.some((snap) => {
            const matched = settlementPatches.find((p) => p.id === snap.id);
            return matched ? matched.amount_pending > 0 : snap.amount_pending > 0;
          });
          hasRemainingPendingPayment =
            calc.amountPending > 0 || stillPendingAfterPatches;
        }

        // Marca pendências de baixa de atendimento (legadas e modernas, open e snoozed) como resolvidas
        await supabaseAdmin
          .from('admin_pendencies')
          .update({
            status: 'resolved',
            resolved_at: nowIso,
            resolved_by: actorId,
            updated_at: nowIso,
          })
          .eq('appointment_id', appointmentId)
          .in('pendency_type', [...PAST_APPOINTMENT_PENDENCY_TYPES])
          .in('status', [...OPEN_OR_SNOOZED_STATUSES])
          .then(undefined, () => undefined);

        // Se o pagamento foi quitado sem saldo pendente restante, encerra também todas as pendências financeiras do atendimento
        if (!isDeferred && !hasRemainingPendingPayment) {
          await supabaseAdmin
            .from('admin_pendencies')
            .update({
              amount_due: 0,
              status: 'resolved',
              resolved_at: nowIso,
              resolved_by: actorId,
              updated_at: nowIso,
            })
            .eq('appointment_id', appointmentId)
            .in('pendency_type', [...PAYMENT_PENDENCY_TYPES])
            .in('status', [...OPEN_OR_SNOOZED_STATUSES])
            .then(undefined, () => undefined);
        }
      }

      // Se houver saldo pendente com vencimento <= hoje, já registra pendência financeira
      const todayIsoNow = getLocalIsoDate(new Date());
      if (calc.amountPending > 0 && effectiveDueDate && effectiveDueDate <= todayIsoNow) {
        await supabaseAdmin
          .from('admin_pendencies')
          .insert({
            pendency_type: isDeferred ? 'deferred_payment_due' : 'partial_payment_due',
            appointment_id: appointmentId,
            payment_id: created.id,
            client_id: clientId,
            pre_client_id: preClientId,
            title: isDeferred
              ? `Pagamento agendado: ${linkedServiceName}`
              : `Saldo restante: ${linkedServiceName}`,
            description: notes || `Pagamento combinado com vencimento em ${effectiveDueDate}.`,
            amount_due: calc.amountPending,
            due_date: effectiveDueDate,
            status: 'open',
          })
          .then(undefined, () => undefined);
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'payment_recorded',
        resource: 'payments',
        details: {
          payment_id: created.id,
          appointment_id: appointmentId,
          pre_client_id: preClientId,
          method: paymentMethod,
          payment_type: paymentType,
          amount_paid: calc.amountPaid,
          amount_pending: calc.amountPending,
          due_date: effectiveDueDate,
          appointment_completed: appointmentCompleted,
        },
        ip_address: ipHash,
      });

      res.status(201).json({
        ok: true,
        appointmentCompleted,
        completedAppointmentId: appointmentCompleted ? appointmentId : null,
        payment: {
          id: created.id,
          appointmentId: created.appointment_id,
          clientId: created.client_id,
          preClientId: created.pre_client_id ?? null,
          serviceName: linkedServiceName,
          bookingCode: linkedBookingCode,
          method: (created.method as PaymentMethod | null) ?? null,
          paymentType: created.payment_type as PaymentType,
          status: created.status as PaymentStatus,
          amountPaid: Number(created.amount_paid) || 0,
          amountPending: Number(created.amount_pending) || 0,
          notes: created.notes ?? '',
          paidAt: created.paid_at,
          dueDate: created.due_date ?? null,
        },
      });
      return;
    }

    if (action === 'create-cash') {
      const txType =
        typeof body.type === 'string' &&
        ALLOWED_CASH_TYPES.includes(body.type as CashTransactionType)
          ? (body.type as CashTransactionType)
          : null;
      const category =
        typeof body.category === 'string' ? body.category.trim().slice(0, 80) : '';
      const description =
        typeof body.description === 'string'
          ? body.description.trim().slice(0, 240)
          : '';
      const amount = roundMoney(Number(body.amount));
      const rawDate =
        typeof body.transactionDate === 'string' ? body.transactionDate.trim() : '';
      const transactionDate = isValidIsoDate(rawDate)
        ? rawDate
        : getLocalIsoDate(new Date());

      if (!txType) {
        res.status(400).json({ error: 'Selecione Entrada ou Saída.' });
        return;
      }
      if (category.length < 2) {
        res.status(400).json({ error: 'Informe uma categoria para o lançamento.' });
        return;
      }
      if (description.length < 2) {
        res.status(400).json({ error: 'Descreva o lançamento de caixa.' });
        return;
      }
      if (!Number.isFinite(amount) || amount <= 0 || amount > 999_999.99) {
        res.status(400).json({ error: 'Informe um valor maior que zero.' });
        return;
      }

      const { data: created, error } = await supabaseAdmin
        .from('cash_transactions')
        .insert({
          type: txType,
          category,
          description,
          amount,
          transaction_date: transactionDate,
          created_by: actorId,
        })
        .select(
          'id, type, category, description, amount, transaction_date, created_by, created_at',
        )
        .single();

      if (error || !created) {
        res.status(500).json({ error: 'Não foi possível registrar no caixa.' });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'cash_transaction_created',
        resource: 'cash_transactions',
        details: {
          transaction_id: created.id,
          type: txType,
          category,
          amount,
          transaction_date: transactionDate,
        },
        ip_address: ipHash,
      });

      res.status(201).json({
        ok: true,
        transaction: {
          id: created.id,
          type: created.type as CashTransactionType,
          category: created.category,
          description: created.description,
          amount: Number(created.amount) || 0,
          transactionDate: created.transaction_date,
          createdBy: created.created_by,
          createdAt: created.created_at,
        },
      });
      return;
    }

    if (action === 'issue-receipt') {
      const paymentId = isUuid(body.paymentId) ? body.paymentId.trim() : '';
      if (!paymentId) {
        res.status(400).json({ error: 'Identificador de pagamento inválido.' });
        return;
      }

      const rpcCall = await (
        supabaseAdmin.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message?: string } | null }>
      )('issue_payment_receipt', { p_payment_id: paymentId });

      if (rpcCall.error || !rpcCall.data || typeof rpcCall.data !== 'object') {
        res.status(400).json({
          error:
            rpcCall.error?.message ||
            'Não foi possível emitir o recibo oficial para este pagamento.',
        });
        return;
      }

      const payload = rpcCall.data as Record<string, unknown>;
      if (payload.ok === false) {
        res.status(400).json({
          error:
            typeof payload.message === 'string'
              ? payload.message
              : 'Recibo indisponível para este pagamento.',
        });
        return;
      }

      let completedAppointmentId: string | null = null;
      const { data: payRow } = await supabaseAdmin
        .from('payments')
        .select('appointment_id')
        .eq('id', paymentId)
        .maybeSingle();

      if (payRow?.appointment_id) {
        const done = await completeAppointmentOnPaymentOrReceipt(
          supabaseAdmin,
          payRow.appointment_id,
          actorId,
          ipHash,
          { source: 'receipt', paymentId },
        );
        if (done) {
          completedAppointmentId = payRow.appointment_id;
        }
      }

      res.status(200).json({
        ok: true,
        receipt: payload,
        appointmentCompleted: Boolean(completedAppointmentId),
        completedAppointmentId,
      });
      return;
    }

    if (action === 'create-inventory-item') {
      const name =
        typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
      const category =
        typeof body.category === 'string'
          ? body.category.trim().slice(0, 80)
          : 'Insumos';
      const sku =
        typeof body.sku === 'string' ? body.sku.trim().slice(0, 40) : '';
      const unit =
        typeof body.unit === 'string' ? body.unit.trim().slice(0, 24) : 'un';
      const quantity = Math.max(0, Math.floor(Number(body.quantity) || 0));
      const minQuantity = Math.max(0, Math.floor(Number(body.minQuantity) || 0));
      const unitCost = roundMoney(Math.max(0, Number(body.unitCost) || 0));
      const supplier =
        typeof body.supplier === 'string'
          ? body.supplier.trim().slice(0, 100)
          : '';

      const validation = validateNewInventoryItem({
        name,
        category,
        unit,
        quantity,
        minQuantity,
        unitCost,
      });
      if (!validation.valid) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const { data: created, error } = await supabaseAdmin
        .from('inventory_items' as never)
        .insert({
          name,
          category,
          sku: sku || null,
          unit,
          quantity,
          min_quantity: minQuantity,
          unit_cost: unitCost,
          supplier: supplier || null,
        } as never)
        .select('*')
        .single();

      if (error || !created) {
        const errCode = String((error as { code?: unknown } | null)?.code ?? '');
        res.status(errCode === '42P01' || errCode === 'PGRST205' ? 501 : 500).json({
          error:
            errCode === '42P01' || errCode === 'PGRST205'
              ? 'Tabela de estoque ainda não provisionada no banco de dados.'
              : 'Não foi possível cadastrar o produto no estoque.',
        });
        return;
      }

      const row = created as Record<string, unknown>;
      const itemId = safeProfileString(row, 'id');
      let movementRecord: Record<string, unknown> | null = null;
      if (quantity > 0) {
        const { data: mov } = await supabaseAdmin
          .from('inventory_movements' as never)
          .insert({
            item_id: itemId,
            item_name: name,
            movement_type: 'in',
            delta: quantity,
            previous_quantity: 0,
            new_quantity: quantity,
            reason: 'Cadastro inicial em estoque',
            actor_id: actorId,
            actor_name: auth.context.profile.full_name,
          } as never)
          .select('*')
          .maybeSingle();
        movementRecord = (mov as Record<string, unknown> | null) ?? null;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'inventory_item_created',
        resource: 'inventory_items',
        details: { item_id: itemId, name, quantity, min_quantity: minQuantity },
        ip_address: ipHash,
      });

      res.status(201).json({
        ok: true,
        item: {
          id: itemId,
          name,
          category,
          sku,
          unit,
          quantity,
          minQuantity,
          unitCost,
          supplier,
          updatedAt:
            safeProfileString(row, 'updated_at') || new Date().toISOString(),
        },
        movement: movementRecord
          ? {
              id: safeProfileString(movementRecord, 'id'),
              itemId,
              itemName: name,
              type: 'in',
              delta: quantity,
              previousQuantity: 0,
              newQuantity: quantity,
              reason: 'Cadastro inicial em estoque',
              actorName: auth.context.profile.full_name,
              createdAt:
                safeProfileString(movementRecord, 'created_at') ||
                new Date().toISOString(),
            }
          : null,
      });
      return;
    }

    if (action === 'adjust-inventory') {
      const itemId = isUuid(body.itemId) ? body.itemId.trim() : '';
      const delta = Math.trunc(Number(body.delta) || 0);
      const reason =
        typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';

      if (!itemId) {
        res.status(400).json({ error: 'Item de estoque inválido.' });
        return;
      }
      if (delta === 0 || Math.abs(delta) > 999) {
        res.status(400).json({ error: 'Informe um ajuste de quantidade válido.' });
        return;
      }

      const { data: currentRaw, error: fetchErr } = await supabaseAdmin
        .from('inventory_items' as never)
        .select('*')
        .eq('id', itemId)
        .maybeSingle();

      if (fetchErr || !currentRaw) {
        res.status(404).json({ error: 'Produto de estoque não encontrado.' });
        return;
      }

      const row = currentRaw as Record<string, unknown>;
      const currentItem = {
        id: safeProfileString(row, 'id'),
        name: safeProfileString(row, 'name') || 'Insumo',
        category: safeProfileString(row, 'category') || 'Insumos',
        sku: safeProfileString(row, 'sku'),
        unit: safeProfileString(row, 'unit') || 'un',
        quantity: Math.max(0, Math.floor(Number(row.quantity) || 0)),
        minQuantity: Math.max(0, Math.floor(Number(row.min_quantity) || 0)),
        unitCost: roundMoney(Number(row.unit_cost) || 0),
        supplier: safeProfileString(row, 'supplier'),
        updatedAt:
          safeProfileString(row, 'updated_at') || new Date().toISOString(),
      };

      const adjusted = applyStockAdjustment(currentItem, delta, {
        reason,
        actorName: auth.context.profile.full_name,
      });

      if (!adjusted.changed || !adjusted.movement) {
        res.status(200).json({
          ok: true,
          changed: false,
          item: currentItem,
          movement: null,
        });
        return;
      }

      const { error: updErr } = await supabaseAdmin
        .from('inventory_items' as never)
        .update({
          quantity: adjusted.updatedItem.quantity,
          updated_at: adjusted.updatedItem.updatedAt,
        } as never)
        .eq('id', itemId);

      if (updErr) {
        res.status(500).json({ error: 'Não foi possível atualizar a quantidade.' });
        return;
      }

      const { data: movRow } = await supabaseAdmin
        .from('inventory_movements' as never)
        .insert({
          item_id: itemId,
          item_name: currentItem.name,
          movement_type: adjusted.movement.type,
          delta: adjusted.movement.delta,
          previous_quantity: adjusted.movement.previousQuantity,
          new_quantity: adjusted.movement.newQuantity,
          reason: adjusted.movement.reason,
          actor_id: actorId,
          actor_name: auth.context.profile.full_name,
        } as never)
        .select('*')
        .maybeSingle();

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'inventory_adjusted',
        resource: 'inventory_items',
        details: {
          item_id: itemId,
          delta: adjusted.movement.delta,
          new_quantity: adjusted.updatedItem.quantity,
        },
        ip_address: ipHash,
      });

      const savedMov = movRow as Record<string, unknown> | null;
      res.status(200).json({
        ok: true,
        changed: true,
        item: adjusted.updatedItem,
        movement: {
          ...adjusted.movement,
          id: savedMov ? safeProfileString(savedMov, 'id') : adjusted.movement.id,
          createdAt: savedMov
            ? safeProfileString(savedMov, 'created_at') ||
              adjusted.movement.createdAt
            : adjusted.movement.createdAt,
        },
      });
      return;
    }

    if (action === 'snooze-pendency') {
      const pendencyId = isUuid(body.pendencyId) ? body.pendencyId.trim() : '';
      const rawHours = Math.round(Number(body.hours ?? 24));
      const hours = Number.isFinite(rawHours)
        ? Math.max(1, Math.min(168, rawHours))
        : 24;

      if (!pendencyId) {
        res.status(400).json({ error: 'Identificador de pendência inválido.' });
        return;
      }

      const { data: existing } = await supabaseAdmin
        .from('admin_pendencies')
        .select('id, snooze_count')
        .eq('id', pendencyId)
        .eq('status', 'open')
        .maybeSingle();

      if (!existing) {
        res.status(404).json({ error: 'Pendência não encontrada ou já resolvida.' });
        return;
      }

      const snoozedUntil = new Date(
        Date.now() + hours * 60 * 60 * 1000,
      ).toISOString();

      const { error: snoozeErr } = await supabaseAdmin
        .from('admin_pendencies')
        .update({
          snoozed_until: snoozedUntil,
          snooze_count: (Number(existing.snooze_count) || 0) + 1,
          last_snoozed_by: actorId,
          updated_at: new Date().toISOString(),
        })
        .eq('id', pendencyId);

      if (snoozeErr) {
        res.status(500).json({ error: 'Não foi possível adiar esta pendência.' });
        return;
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'admin_pendency_snoozed',
        resource: 'admin_pendencies',
        details: { pendency_id: pendencyId, hours, snoozed_until: snoozedUntil },
        ip_address: ipHash,
      });

      res.status(200).json({
        ok: true,
        id: pendencyId,
        snoozedUntil,
      });
      return;
    }

    if (action === 'resolve-service-pendency') {
      const appointmentId = isUuid(body.appointmentId)
        ? body.appointmentId.trim()
        : '';
      const finalStatus =
        body.finalStatus === 'completed' ||
        body.finalStatus === 'no_show' ||
        body.finalStatus === 'cancelled_by_admin'
          ? body.finalStatus
          : null;
      const paymentMode =
        body.paymentMode === 'pay_later' ? 'pay_later' : 'pay_now';
      const paymentMethod =
        typeof body.paymentMethod === 'string' &&
        ALLOWED_METHODS.includes(body.paymentMethod as PaymentMethod)
          ? (body.paymentMethod as PaymentMethod)
          : null;
      const paymentType =
        body.paymentType === 'partial' ? 'partial' : 'full';
      const rawDueDate =
        typeof body.dueDate === 'string' ? body.dueDate.trim() : '';
      const dueDate = isValidIsoDate(rawDueDate) ? rawDueDate : null;
      const notes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : '';

      if (!appointmentId || !finalStatus) {
        res.status(400).json({
          error: 'Informe o atendimento e o status final (Concluído, Falta ou Cancelado).',
        });
        return;
      }

      const { data: aptRaw } = await supabaseAdmin
        .from('appointments')
        .select('*')
        .eq('id', appointmentId)
        .maybeSingle();

      if (!aptRaw) {
        res.status(404).json({ error: 'Atendimento não encontrado.' });
        return;
      }

      const normApt = normalizeAppointmentDbRow(aptRaw as Record<string, unknown>);
      const nowIso = new Date().toISOString();
      const todayIso = getLocalIsoDate(new Date());

      // Carrega metadados de cliente, categoria e WhatsApp do estúdio para o retorno rico
      const [cliRes, preRes, svcRes, settingsRes] = await Promise.all([
        normApt.client_id
          ? supabaseAdmin
              .from('profiles')
              .select('id, full_name, phone')
              .eq('id', normApt.client_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        normApt.pre_registered_client_id
          ? supabaseAdmin
              .from('pre_registered_clients')
              .select('*')
              .eq('id', normApt.pre_registered_client_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        normApt.service_id
          ? supabaseAdmin
              .from('services')
              .select('id, category_id')
              .eq('id', normApt.service_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        supabaseAdmin
          .from('business_settings')
          .select('phone_whatsapp')
          .limit(1)
          .maybeSingle(),
      ]);

      let serviceCategory: string | null = null;
      if (svcRes.data?.category_id) {
        const { data: catRow } = await supabaseAdmin
          .from('service_categories')
          .select('name')
          .eq('id', svcRes.data.category_id)
          .maybeSingle();
        serviceCategory = catRow?.name ?? null;
      }

      const preClient = preRes.data
        ? normalizePreRegisteredClientDbRow(preRes.data as Record<string, unknown>)
        : null;
      const clientName =
        cliRes.data?.full_name ?? preClient?.first_name ?? 'Cliente';
      const clientPhone = cliRes.data?.phone ?? preClient?.phone ?? null;
      const contactChannel = preClient?.contact_channel ?? 'whatsapp';
      const clientType =
        !normApt.client_id && normApt.pre_registered_client_id
          ? 'pre_registered'
          : 'registered';
      const studioWhatsapp = settingsRes.data?.phone_whatsapp ?? null;

      // Falta ou Cancelado
      if (finalStatus !== 'completed') {
        const { error: aptErr } = await supabaseAdmin
          .from('appointments')
          .update({
            status: finalStatus,
            payment_status: 'not_applicable',
            payment_due_date: null,
            cancellation_reason: notes || null,
          })
          .eq('id', appointmentId);

        if (aptErr) {
          res.status(500).json({ error: 'Não foi possível atualizar o status do atendimento.' });
          return;
        }

        // Estorna/zera eventuais pagamentos pendentes vinculados ao agendamento que virou falta/cancelado
        await supabaseAdmin
          .from('payments')
          .update({
            status: 'refunded',
            amount_pending: 0,
            due_date: null,
          })
          .eq('appointment_id', appointmentId)
          .eq('status', 'pending')
          .then(undefined, () => undefined);

        await supabaseAdmin
          .from('admin_pendencies')
          .update({
            status: 'resolved',
            resolved_at: nowIso,
            resolved_by: actorId,
            updated_at: nowIso,
          })
          .eq('appointment_id', appointmentId)
          .in('status', [...OPEN_OR_SNOOZED_STATUSES]);

        await supabaseAdmin.from('audit_logs').insert({
          user_id: actorId,
          action: 'service_pendency_resolved',
          resource: 'appointments',
          details: { appointment_id: appointmentId, final_status: finalStatus },
          ip_address: ipHash,
        });

        res.status(200).json({
          ok: true,
          appointmentId,
          status: finalStatus,
          paymentStatus: 'not_applicable',
          paymentId: null,
          receipt: null,
          clientType,
          contactChannel,
          clientName,
          clientPhone,
          serviceName: normApt.service_name,
          serviceCategory,
          appointmentDate: normApt.scheduled_date,
          startTime: normApt.start_time,
          amountPaid: 0,
          amountPending: 0,
          dueDate: null,
          studioWhatsapp,
        });
        return;
      }

      // Concluído + Pagar em outra data
      if (paymentMode === 'pay_later') {
        if (!dueDate) {
          res.status(400).json({
            error: 'Informe a data combinada para receber o pagamento.',
          });
          return;
        }

        const totalPrice = roundMoney(normApt.price);
        const { data: createdPay, error: payErr } = await supabaseAdmin
          .from('payments')
          .insert({
            appointment_id: appointmentId,
            client_id: normApt.client_id,
            pre_client_id: normApt.pre_registered_client_id,
            method: null,
            payment_type: 'deferred',
            status: 'pending',
            amount_paid: 0,
            amount_pending: totalPrice,
            notes: notes || `Pagamento combinado para ${dueDate}`,
            paid_at: null,
            due_date: dueDate,
          })
          .select('id')
          .single();

        if (payErr || !createdPay) {
          res.status(500).json({
            error: 'Não foi possível agendar o pagamento para outra data.',
          });
          return;
        }

        await supabaseAdmin
          .from('appointments')
          .update({
            status: 'completed',
            payment_status: 'deferred',
            payment_due_date: dueDate,
          })
          .eq('id', appointmentId);

        await supabaseAdmin
          .from('admin_pendencies')
          .update({
            status: 'resolved',
            resolved_at: nowIso,
            resolved_by: actorId,
            updated_at: nowIso,
          })
          .eq('appointment_id', appointmentId)
          .in('pendency_type', [...PAST_APPOINTMENT_PENDENCY_TYPES])
          .in('status', [...OPEN_OR_SNOOZED_STATUSES]);

        if (dueDate <= todayIso) {
          await supabaseAdmin
            .from('admin_pendencies')
            .insert({
              pendency_type: 'deferred_payment_due',
              appointment_id: appointmentId,
              payment_id: createdPay.id,
              client_id: normApt.client_id,
              pre_client_id: normApt.pre_registered_client_id,
              title: `Pagamento agendado: ${normApt.service_name}`,
              description: notes || `Pagamento combinado com vencimento em ${dueDate}.`,
              amount_due: totalPrice,
              due_date: dueDate,
              status: 'open',
            })
            .then(undefined, () => undefined);
        }

        await supabaseAdmin.from('audit_logs').insert({
          user_id: actorId,
          action: 'service_completed_deferred_payment',
          resource: 'payments',
          details: {
            appointment_id: appointmentId,
            payment_id: createdPay.id,
            amount_pending: totalPrice,
            due_date: dueDate,
          },
          ip_address: ipHash,
        });

        res.status(200).json({
          ok: true,
          appointmentId,
          status: 'completed',
          paymentStatus: 'deferred',
          paymentId: createdPay.id,
          receipt: null,
          clientType,
          contactChannel,
          clientName,
          clientPhone,
          serviceName: normApt.service_name,
          serviceCategory,
          appointmentDate: normApt.scheduled_date,
          startTime: normApt.start_time,
          amountPaid: 0,
          amountPending: totalPrice,
          dueDate,
          studioWhatsapp,
        });
        return;
      }

      // Concluído + Pago Agora (Integral ou Parcial)
      if (!paymentMethod) {
        res.status(400).json({
          error: 'Selecione a forma de pagamento (Pix, Dinheiro ou Cartão).',
        });
        return;
      }

      const totalPrice = roundMoney(normApt.price);
      const calc = computePaymentAmounts({
        totalPrice,
        paymentType,
        amountPaidInput:
          body.amountPaid !== undefined ? Number(body.amountPaid) : undefined,
      });

      if (!calc.ok) {
        res.status(400).json({ error: calc.error ?? 'Valor de pagamento inválido.' });
        return;
      }

      if (calc.amountPending > 0 && !dueDate) {
        res.status(400).json({
          error: 'Para pagamento parcial, informe a data prevista do valor restante.',
        });
        return;
      }

      const { data: createdPay, error: payErr } = await supabaseAdmin
        .from('payments')
        .insert({
          appointment_id: appointmentId,
          client_id: normApt.client_id,
          pre_client_id: normApt.pre_registered_client_id,
          method: paymentMethod,
          payment_type: paymentType,
          status: calc.amountPending > 0 ? 'pending' : 'paid',
          amount_paid: calc.amountPaid,
          amount_pending: calc.amountPending,
          notes: notes || null,
          paid_at: nowIso,
          due_date: calc.amountPending > 0 ? dueDate : null,
        })
        .select('id')
        .single();

      if (payErr || !createdPay) {
        res.status(500).json({ error: 'Não foi possível registrar o pagamento.' });
        return;
      }

      if (calc.amountPaid > 0) {
        await supabaseAdmin
          .from('cash_transactions')
          .insert({
            type: 'income',
            category: 'Atendimento',
            description: `${normApt.service_name} — ${clientName}`,
            amount: calc.amountPaid,
            transaction_date: todayIso,
            created_by: actorId,
            payment_id: createdPay.id,
            appointment_id: appointmentId,
          } as never)
          .then(undefined, () => undefined);
      }

      await supabaseAdmin
        .from('appointments')
        .update({
          status: 'completed',
          payment_status: calc.amountPending > 0 ? 'partial' : 'paid',
          payment_due_date: calc.amountPending > 0 ? dueDate : null,
        })
        .eq('id', appointmentId);

      await supabaseAdmin
        .from('admin_pendencies')
        .update({
          status: 'resolved',
          resolved_at: nowIso,
          resolved_by: actorId,
          updated_at: nowIso,
        })
        .eq('appointment_id', appointmentId)
        .in('pendency_type', [...PAST_APPOINTMENT_PENDENCY_TYPES])
        .in('status', [...OPEN_OR_SNOOZED_STATUSES]);

      if (calc.amountPending === 0) {
        await supabaseAdmin
          .from('payments')
          .update({
            status: 'paid',
            payment_type: 'full',
            amount_pending: 0,
            due_date: null,
          })
          .eq('appointment_id', appointmentId)
          .eq('status', 'pending')
          .neq('id', createdPay.id)
          .then(undefined, () => undefined);

        await supabaseAdmin
          .from('admin_pendencies')
          .update({
            amount_due: 0,
            status: 'resolved',
            resolved_at: nowIso,
            resolved_by: actorId,
            updated_at: nowIso,
          })
          .eq('appointment_id', appointmentId)
          .in('pendency_type', [...PAYMENT_PENDENCY_TYPES])
          .in('status', [...OPEN_OR_SNOOZED_STATUSES])
          .then(undefined, () => undefined);
      }

      if (calc.amountPending > 0 && dueDate && dueDate <= todayIso) {
        await supabaseAdmin
          .from('admin_pendencies')
          .insert({
            pendency_type: 'partial_payment_due',
            appointment_id: appointmentId,
            payment_id: createdPay.id,
            client_id: normApt.client_id,
            pre_client_id: normApt.pre_registered_client_id,
            title: `Saldo restante: ${normApt.service_name}`,
            description: notes || `Saldo restante combinado para ${dueDate}.`,
            amount_due: calc.amountPending,
            due_date: dueDate,
            status: 'open',
          })
          .then(undefined, () => undefined);
      }

      // Emite recibo oficial
      let receiptPayload: Record<string, unknown> | null = null;
      const receiptRpc = await (
        supabaseAdmin.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message?: string } | null }>
      )('issue_payment_receipt', { p_payment_id: createdPay.id });
      if (!receiptRpc.error && receiptRpc.data && typeof receiptRpc.data === 'object') {
        const rp = receiptRpc.data as Record<string, unknown>;
        if (rp.ok !== false) {
          receiptPayload = rp;
        }
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'service_pendency_paid',
        resource: 'payments',
        details: {
          appointment_id: appointmentId,
          payment_id: createdPay.id,
          amount_paid: calc.amountPaid,
          amount_pending: calc.amountPending,
          method: paymentMethod,
        },
        ip_address: ipHash,
      });

      res.status(200).json({
        ok: true,
        appointmentId,
        status: 'completed',
        paymentStatus: calc.amountPending > 0 ? 'partial' : 'paid',
        paymentId: createdPay.id,
        receipt: receiptPayload,
        clientType,
        contactChannel,
        clientName,
        clientPhone,
        serviceName: normApt.service_name,
        serviceCategory,
        appointmentDate: normApt.scheduled_date,
        startTime: normApt.start_time,
        amountPaid: calc.amountPaid,
        amountPending: calc.amountPending,
        dueDate: calc.amountPending > 0 ? dueDate : null,
        studioWhatsapp,
      });
      return;
    }

    if (action === 'settle-deferred-payment') {
      const paymentId = isUuid(body.paymentId) ? body.paymentId.trim() : '';
      const settleAction =
        body.settleAction === 'reschedule_date' ? 'reschedule_date' : 'pay';
      const paymentMethod =
        typeof body.paymentMethod === 'string' &&
        ALLOWED_METHODS.includes(body.paymentMethod as PaymentMethod)
          ? (body.paymentMethod as PaymentMethod)
          : null;
      const rawNewDueDate =
        typeof body.newDueDate === 'string' ? body.newDueDate.trim() : '';
      const newDueDate = isValidIsoDate(rawNewDueDate) ? rawNewDueDate : null;
      const notes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : '';

      if (!paymentId) {
        res.status(400).json({ error: 'Identificador de pagamento pendente inválido.' });
        return;
      }

      const { data: payRow } = await supabaseAdmin
        .from('payments')
        .select('*')
        .eq('id', paymentId)
        .maybeSingle();

      if (!payRow) {
        res.status(404).json({ error: 'Pagamento pendente não encontrado.' });
        return;
      }

      const currentPaid = roundMoney(Number(payRow.amount_paid ?? 0));
      const currentPending = roundMoney(Number(payRow.amount_pending ?? 0));
      const nowIso = new Date().toISOString();
      const todayIso = getLocalIsoDate(new Date());

      const aptRawRes = payRow.appointment_id
        ? await supabaseAdmin
            .from('appointments')
            .select('*')
            .eq('id', payRow.appointment_id)
            .maybeSingle()
        : { data: null };
      const normApt = aptRawRes.data
        ? normalizeAppointmentDbRow(aptRawRes.data as Record<string, unknown>)
        : null;

      const resolvedClientId = payRow.client_id ?? normApt?.client_id ?? null;
      const resolvedPreId =
        (payRow as Record<string, unknown>).pre_client_id &&
        typeof (payRow as Record<string, unknown>).pre_client_id === 'string'
          ? String((payRow as Record<string, unknown>).pre_client_id)
          : normApt?.pre_registered_client_id ?? null;

      const [cliRes, preRes, svcRes, settingsRes] = await Promise.all([
        resolvedClientId
          ? supabaseAdmin
              .from('profiles')
              .select('id, full_name, phone')
              .eq('id', resolvedClientId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        resolvedPreId
          ? supabaseAdmin
              .from('pre_registered_clients')
              .select('*')
              .eq('id', resolvedPreId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        normApt?.service_id
          ? supabaseAdmin
              .from('services')
              .select('id, category_id')
              .eq('id', normApt.service_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        supabaseAdmin
          .from('business_settings')
          .select('phone_whatsapp')
          .limit(1)
          .maybeSingle(),
      ]);

      let serviceCategory: string | null = null;
      if (svcRes.data?.category_id) {
        const { data: catRow } = await supabaseAdmin
          .from('service_categories')
          .select('name')
          .eq('id', svcRes.data.category_id)
          .maybeSingle();
        serviceCategory = catRow?.name ?? null;
      }

      const preClient = preRes.data
        ? normalizePreRegisteredClientDbRow(preRes.data as Record<string, unknown>)
        : null;
      const clientName =
        cliRes.data?.full_name ?? preClient?.first_name ?? 'Cliente';
      const clientPhone = cliRes.data?.phone ?? preClient?.phone ?? null;
      const contactChannel = preClient?.contact_channel ?? 'whatsapp';
      const clientType =
        !resolvedClientId && resolvedPreId ? 'pre_registered' : 'registered';
      const studioWhatsapp = settingsRes.data?.phone_whatsapp ?? null;

      if (settleAction === 'reschedule_date') {
        if (!newDueDate) {
          res.status(400).json({ error: 'Informe a nova data prevista de pagamento.' });
          return;
        }

        await supabaseAdmin
          .from('payments')
          .update({
            due_date: newDueDate,
            notes: notes || payRow.notes,
          })
          .eq('id', paymentId);

        if (normApt) {
          await supabaseAdmin
            .from('appointments')
            .update({ payment_due_date: newDueDate })
            .eq('id', normApt.id);
        }

        if (newDueDate > todayIso) {
          await supabaseAdmin
            .from('admin_pendencies')
            .update({
              due_date: newDueDate,
              status: 'resolved',
              resolved_at: nowIso,
              resolved_by: actorId,
              updated_at: nowIso,
            })
            .eq('payment_id', paymentId)
            .in('status', [...OPEN_OR_SNOOZED_STATUSES]);
        } else {
          await supabaseAdmin
            .from('admin_pendencies')
            .update({
              due_date: newDueDate,
              status: 'open',
              snoozed_until: null,
              updated_at: nowIso,
            })
            .eq('payment_id', paymentId)
            .in('status', [...OPEN_OR_SNOOZED_STATUSES]);
        }

        res.status(200).json({
          ok: true,
          action: 'reschedule_date',
          paymentId,
          appointmentId: normApt?.id ?? null,
          status: 'pending',
          paymentType: payRow.payment_type,
          method: payRow.method,
          amountPaid: currentPaid,
          amountPending: currentPending,
          dueDate: newDueDate,
          paidAt: payRow.paid_at,
          receipt: null,
          clientType,
          contactChannel,
          clientName,
          clientPhone,
          serviceName: normApt?.service_name ?? 'Atendimento',
          serviceCategory,
          appointmentDate: normApt?.scheduled_date ?? null,
          startTime: normApt?.start_time ?? null,
          studioWhatsapp,
        });
        return;
      }

      // Quitar / receber valor agora
      if (!paymentMethod) {
        res.status(400).json({
          error: 'Selecione a forma de pagamento (Pix, Dinheiro ou Cartão).',
        });
        return;
      }

      const paidNowRaw =
        body.amountPaid !== undefined
          ? roundMoney(Number(body.amountPaid))
          : currentPending;

      if (!Number.isFinite(paidNowRaw) || paidNowRaw <= 0 || paidNowRaw > currentPending) {
        res.status(400).json({
          error: `Informe um valor entre R$ 0,01 e R$ ${currentPending.toFixed(2).replace('.', ',')}.`,
        });
        return;
      }

      const newAmountPaid = roundMoney(currentPaid + paidNowRaw);
      const newAmountPending = roundMoney(Math.max(0, currentPending - paidNowRaw));
      const nextStatus: PaymentStatus = newAmountPending > 0 ? 'pending' : 'paid';
      const nextPaymentType: PaymentType =
        newAmountPending > 0 ? 'partial' : 'full';
      const nextDueDate =
        newAmountPending > 0 ? newDueDate ?? payRow.due_date ?? todayIso : null;

      const { error: updPayErr } = await supabaseAdmin
        .from('payments')
        .update({
          method: paymentMethod,
          payment_type: nextPaymentType,
          status: nextStatus,
          amount_paid: newAmountPaid,
          amount_pending: newAmountPending,
          paid_at: nowIso,
          due_date: nextDueDate,
          notes: notes || payRow.notes,
        })
        .eq('id', paymentId);

      if (updPayErr) {
        res.status(500).json({ error: 'Não foi possível confirmar o recebimento.' });
        return;
      }

      await supabaseAdmin
        .from('cash_transactions')
        .insert({
          type: 'income',
          category: 'Recebimento Pendente',
          description: `${normApt?.service_name ?? 'Atendimento'} — ${clientName}`,
          amount: paidNowRaw,
          transaction_date: todayIso,
          created_by: actorId,
          payment_id: paymentId,
          appointment_id: normApt?.id ?? null,
        } as never)
        .then(undefined, () => undefined);

      if (normApt) {
        await supabaseAdmin
          .from('appointments')
          .update({
            status: 'completed',
            payment_status: newAmountPending > 0 ? 'partial' : 'paid',
            payment_due_date: nextDueDate,
          })
          .eq('id', normApt.id);
      }

      if (newAmountPending === 0) {
        await supabaseAdmin
          .from('admin_pendencies')
          .update({
            amount_due: 0,
            status: 'resolved',
            resolved_at: nowIso,
            resolved_by: actorId,
            updated_at: nowIso,
          })
          .eq('payment_id', paymentId)
          .in('status', [...OPEN_OR_SNOOZED_STATUSES]);

        if (normApt) {
          // Fecha também pendências de baixa ou duplicadas do mesmo agendamento caso não reste saldo pendente
          const { data: otherPending } = await supabaseAdmin
            .from('payments')
            .select('id')
            .eq('appointment_id', normApt.id)
            .eq('status', 'pending')
            .gt('amount_pending', 0)
            .neq('id', paymentId)
            .limit(1);

          await supabaseAdmin
            .from('admin_pendencies')
            .update({
              status: 'resolved',
              resolved_at: nowIso,
              resolved_by: actorId,
              updated_at: nowIso,
            })
            .eq('appointment_id', normApt.id)
            .in('pendency_type', [...PAST_APPOINTMENT_PENDENCY_TYPES])
            .in('status', [...OPEN_OR_SNOOZED_STATUSES])
            .then(undefined, () => undefined);

          if (!otherPending || otherPending.length === 0) {
            await supabaseAdmin
              .from('admin_pendencies')
              .update({
                amount_due: 0,
                status: 'resolved',
                resolved_at: nowIso,
                resolved_by: actorId,
                updated_at: nowIso,
              })
              .eq('appointment_id', normApt.id)
              .in('pendency_type', [...PAYMENT_PENDENCY_TYPES])
              .in('status', [...OPEN_OR_SNOOZED_STATUSES])
              .then(undefined, () => undefined);
          }
        }
      } else {
        await supabaseAdmin
          .from('admin_pendencies')
          .update({
            pendency_type: 'partial_payment_due',
            amount_due: newAmountPending,
            due_date: nextDueDate,
            status: nextDueDate && nextDueDate > todayIso ? 'resolved' : 'open',
            resolved_at: nextDueDate && nextDueDate > todayIso ? nowIso : null,
            resolved_by: nextDueDate && nextDueDate > todayIso ? actorId : null,
            updated_at: nowIso,
          })
          .eq('payment_id', paymentId)
          .in('status', [...OPEN_OR_SNOOZED_STATUSES]);
      }

      let receiptPayload: Record<string, unknown> | null = null;
      const receiptRpc = await (
        supabaseAdmin.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message?: string } | null }>
      )('issue_payment_receipt', { p_payment_id: paymentId });
      if (!receiptRpc.error && receiptRpc.data && typeof receiptRpc.data === 'object') {
        const rp = receiptRpc.data as Record<string, unknown>;
        if (rp.ok !== false) {
          receiptPayload = rp;
        }
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'deferred_payment_settled',
        resource: 'payments',
        details: {
          payment_id: paymentId,
          paid_now: paidNowRaw,
          new_pending: newAmountPending,
          method: paymentMethod,
        },
        ip_address: ipHash,
      });

      res.status(200).json({
        ok: true,
        action: 'pay',
        paymentId,
        appointmentId: normApt?.id ?? null,
        status: nextStatus,
        paymentType: nextPaymentType,
        method: paymentMethod,
        amountPaid: newAmountPaid,
        amountPending: newAmountPending,
        dueDate: nextDueDate,
        paidAt: nowIso,
        receipt: receiptPayload,
        clientType,
        contactChannel,
        clientName,
        clientPhone,
        serviceName: normApt?.service_name ?? 'Atendimento',
        serviceCategory,
        appointmentDate: normApt?.scheduled_date ?? null,
        startTime: normApt?.start_time ?? null,
        studioWhatsapp,
      });
      return;
    }

    // --- Fidelização: Salvar Configuração do Cartão Fidelidade Digital ---
    if (action === 'save-loyalty-config') {
      const sanitized = sanitizeLoyaltyProgramConfig(body.config ?? body);
      // Garante que allowedClientIds contenha exclusivamente IDs de clientes reais (nunca admins)
      let safeAllowedIds = sanitized.allowedClientIds;
      if (safeAllowedIds.length > 0) {
        const { data: validClients } = await supabaseAdmin
          .from('profiles')
          .select('id')
          .eq('role', 'client')
          .in('id', safeAllowedIds);
        const validSet = new Set(
          ((validClients ?? []) as Record<string, unknown>[]).map((r) =>
            String(r.id ?? ''),
          ),
        );
        safeAllowedIds = safeAllowedIds.filter((id) => validSet.has(id));
      }

      const saved = await saveLoyaltyConfig(
        supabaseAdmin,
        { ...sanitized, allowedClientIds: safeAllowedIds },
        actorId,
        ipHash,
      );
      if (!saved.ok) {
        res.status(500).json({
          error: saved.error || 'Não foi possível salvar a configuração de fidelidade.',
        });
        return;
      }

      res.status(200).json({ ok: true, config: saved.config });
      return;
    }

    // --- Promoções: Criar ou Atualizar Campanha Promocional / Cupom ---
    if (action === 'save-campaign') {
      const existing = await loadPromotionalCampaigns(supabaseAdmin);
      const rawCampaign =
        body.campaign && typeof body.campaign === 'object'
          ? (body.campaign as Record<string, unknown>)
          : body;
      const incomingId =
        typeof rawCampaign.id === 'string' && rawCampaign.id.trim().length > 0
          ? rawCampaign.id.trim()
          : crypto.randomUUID();
      const prev = existing.find((c) => c.id === incomingId);
      const nowIso = new Date().toISOString();

      const candidate = sanitizePromotionalCampaign({
        ...rawCampaign,
        id: incomingId,
        usedCount: prev ? prev.usedCount : Number(rawCampaign.usedCount ?? 0),
        createdAt: prev ? prev.createdAt : nowIso,
        updatedAt: nowIso,
      });

      if (!candidate) {
        res.status(400).json({
          error: 'Informe um título válido (mínimo 2 caracteres) para a campanha.',
        });
        return;
      }

      let safeAllowedIds = candidate.allowedClientIds;
      if (safeAllowedIds.length > 0) {
        const { data: validClients } = await supabaseAdmin
          .from('profiles')
          .select('id')
          .eq('role', 'client')
          .in('id', safeAllowedIds);
        const validSet = new Set(
          ((validClients ?? []) as Record<string, unknown>[]).map((r) =>
            String(r.id ?? ''),
          ),
        );
        safeAllowedIds = safeAllowedIds.filter((id) => validSet.has(id));
      }

      const finalCampaign: PromotionalCampaignRecord = {
        ...candidate,
        allowedClientIds: safeAllowedIds,
      };
      const nextList = [
        finalCampaign,
        ...existing.filter((c) => c.id !== finalCampaign.id),
      ];

      const saved = await savePromotionalCampaigns(
        supabaseAdmin,
        nextList,
        actorId,
        ipHash,
      );
      if (!saved.ok) {
        res.status(500).json({
          error: saved.error || 'Não foi possível salvar a campanha promocional.',
        });
        return;
      }

      res.status(200).json({
        ok: true,
        campaign: finalCampaign,
        campaigns: saved.campaigns,
      });
      return;
    }

    // --- Promoções: Ativar / Pausar Campanha ---
    if (action === 'toggle-campaign') {
      const campaignId =
        typeof body.campaignId === 'string' ? body.campaignId.trim() : '';
      const isActive = Boolean(body.isActive);
      const existing = await loadPromotionalCampaigns(supabaseAdmin);
      const target = existing.find((c) => c.id === campaignId);
      if (!target) {
        res.status(404).json({ error: 'Campanha promocional não encontrada.' });
        return;
      }

      const updated: PromotionalCampaignRecord = {
        ...target,
        isActive,
        audienceMode:
          isActive && target.audienceMode === 'disabled'
            ? 'all'
            : target.audienceMode,
        updatedAt: new Date().toISOString(),
      };
      const nextList = existing.map((c) => (c.id === campaignId ? updated : c));
      const saved = await savePromotionalCampaigns(
        supabaseAdmin,
        nextList,
        actorId,
        ipHash,
      );
      if (!saved.ok) {
        res.status(500).json({
          error: saved.error || 'Não foi possível atualizar o status da campanha.',
        });
        return;
      }

      res.status(200).json({
        ok: true,
        campaign: updated,
        campaigns: saved.campaigns,
      });
      return;
    }

    // --- Promoções: Excluir Campanha ---
    if (action === 'delete-campaign') {
      const campaignId =
        typeof body.campaignId === 'string' ? body.campaignId.trim() : '';
      const existing = await loadPromotionalCampaigns(supabaseAdmin);
      const nextList = existing.filter((c) => c.id !== campaignId);
      const saved = await savePromotionalCampaigns(
        supabaseAdmin,
        nextList,
        actorId,
        ipHash,
      );
      if (!saved.ok) {
        res.status(500).json({
          error: saved.error || 'Não foi possível remover a campanha.',
        });
        return;
      }

      res.status(200).json({ ok: true, campaigns: saved.campaigns });
      return;
    }

    // --- Fidelização: Registrar/Validar Resgate de Recompensa ---
    if (action === 'register-redemption') {
      const clientId = isUuid(body.clientId) ? body.clientId.trim() : '';
      const notes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 240) : '';
      if (!clientId) {
        res.status(400).json({ error: 'Selecione uma cliente válida para resgate.' });
        return;
      }

      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, role')
        .eq('id', clientId)
        .eq('role', 'client')
        .maybeSingle();

      if (!profile) {
        res.status(404).json({ error: 'Cliente não encontrada para resgate.' });
        return;
      }

      const [config, existingRedemptions] = await Promise.all([
        loadLoyaltyConfig(supabaseAdmin),
        loadLoyaltyRedemptions(supabaseAdmin),
      ]);

      const voucherCode = `MQ-FID-${crypto
        .randomBytes(3)
        .toString('hex')
        .toUpperCase()}`;
      const record: LoyaltyRedemptionRecord = {
        id: crypto.randomUUID(),
        clientId,
        clientName: String(profile.full_name ?? 'Cliente'),
        voucherCode,
        rewardDescription:
          typeof body.rewardDescription === 'string' &&
          body.rewardDescription.trim().length > 0
            ? body.rewardDescription.trim().slice(0, 200)
            : config.rewardDescription,
        stampsConsumed: config.stampsRequired,
        notes,
        redeemedAt: new Date().toISOString(),
      };

      const nextList = [record, ...existingRedemptions];
      const saved = await saveLoyaltyRedemptions(
        supabaseAdmin,
        nextList,
        actorId,
        ipHash,
      );
      if (!saved.ok) {
        res.status(500).json({
          error: saved.error || 'Não foi possível registrar o resgate.',
        });
        return;
      }

      res.status(201).json({
        ok: true,
        redemption: record,
        redemptions: nextList,
      });
      return;
    }

    // --- Avaliações: Publicar / Ocultar Avaliação ---
    if (action === 'toggle-review-visibility') {
      const reviewId =
        typeof body.reviewId === 'string' ? body.reviewId.trim() : '';
      const appointmentId =
        typeof body.appointmentId === 'string' ? body.appointmentId.trim() : '';
      const isPublished = Boolean(body.isPublished);
      if (!reviewId && !appointmentId) {
        res.status(400).json({ error: 'Avaliação inválida.' });
        return;
      }

      if (isUuid(reviewId)) {
        await supabaseAdmin
          .from('appointment_reviews' as never)
          .update({ is_published: isPublished } as never)
          .eq('id', reviewId);
      }

      const visibilityMap = await loadReviewVisibilityMap(supabaseAdmin);
      if (reviewId) visibilityMap[reviewId] = isPublished;
      if (appointmentId) visibilityMap[appointmentId] = isPublished;
      const saved = await saveReviewVisibilityMap(
        supabaseAdmin,
        visibilityMap,
        actorId,
        ipHash,
      );
      if (!saved.ok) {
        res.status(500).json({
          error: saved.error || 'Não foi possível atualizar a visibilidade da avaliação.',
        });
        return;
      }

      res.status(200).json({
        ok: true,
        reviewId: reviewId || appointmentId,
        isPublished,
      });
      return;
    }

    // --- Metas: Salvar Meta Mensal de Faturamento e Atendimentos ---
    if (action === 'save-goal') {
      const monthKey =
        typeof body.monthKey === 'string' ? body.monthKey.trim() : '';
      if (!/^\d{4}-\d{2}$/.test(monthKey)) {
        res.status(400).json({ error: 'Mês de referência inválido (use AAAA-MM).' });
        return;
      }
      const revenueGoal = Math.max(0, roundMoney(Number(body.revenueGoal) || 0));
      const appointmentsGoal = Math.max(
        0,
        Math.trunc(Number(body.appointmentsGoal) || 0),
      );
      const notes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : '';

      const existing = await loadBusinessGoals(supabaseAdmin);
      const nextGoal: BusinessGoalRecord = {
        monthKey,
        revenueGoal,
        appointmentsGoal,
        notes,
        updatedAt: new Date().toISOString(),
      };
      const nextList = [
        nextGoal,
        ...existing.filter((g) => g.monthKey !== monthKey),
      ].sort((a, b) => b.monthKey.localeCompare(a.monthKey));

      const saved = await saveBusinessGoals(
        supabaseAdmin,
        nextList,
        actorId,
        ipHash,
      );
      if (!saved.ok) {
        res.status(500).json({
          error: saved.error || 'Não foi possível salvar a meta mensal.',
        });
        return;
      }

      res.status(200).json({
        ok: true,
        goal: nextGoal,
        goals: nextList,
      });
      return;
    }

    res.status(400).json({ error: 'Ação financeira não reconhecida.' });
    return;
  }

  // ======================== PATCH ========================
  if (method === 'PATCH') {
    const body = readJsonBody<Record<string, unknown>>(req);
    const action = typeof body.action === 'string' ? body.action.trim() : '';

    if (action === 'toggle-pin-note') {
      const noteId = isUuid(body.noteId) ? body.noteId.trim() : '';
      const isPinned = body.isPinned === true;
      if (!noteId) {
        res.status(400).json({ error: 'Anotação inválida.' });
        return;
      }

      const { data: updated, error } = await supabaseAdmin
        .from('client_notes')
        .update({ is_pinned: isPinned })
        .eq('id', noteId)
        .select('id, is_pinned')
        .maybeSingle();

      if (error || !updated) {
        res.status(404).json({ error: 'Anotação não encontrada.' });
        return;
      }

      res.status(200).json({ ok: true, id: updated.id, isPinned: updated.is_pinned });
      return;
    }

    if (action === 'update-payment') {
      const paymentId = isUuid(body.paymentId) ? body.paymentId.trim() : '';
      const status =
        typeof body.status === 'string' &&
        ALLOWED_PAYMENT_STATUSES.includes(body.status as PaymentStatus)
          ? (body.status as PaymentStatus)
          : undefined;
      const amountPaid =
        body.amountPaid !== undefined ? roundMoney(Number(body.amountPaid)) : undefined;
      const amountPending =
        body.amountPending !== undefined
          ? roundMoney(Number(body.amountPending))
          : undefined;

      if (!paymentId) {
        res.status(400).json({ error: 'Pagamento inválido.' });
        return;
      }

      const patch: {
        status?: PaymentStatus;
        amount_paid?: number;
        amount_pending?: number;
      } = {};
      if (status) patch.status = status;
      if (amountPaid !== undefined && amountPaid >= 0) patch.amount_paid = amountPaid;
      if (amountPending !== undefined && amountPending >= 0) {
        patch.amount_pending = amountPending;
      }

      const { data: updated, error } = await supabaseAdmin
        .from('payments')
        .update(patch)
        .eq('id', paymentId)
        .select(
          'id, appointment_id, client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at',
        )
        .maybeSingle();

      if (error || !updated) {
        res.status(404).json({ error: 'Pagamento não encontrado.' });
        return;
      }

      res.status(200).json({ ok: true, payment: updated });
      return;
    }

    res.status(400).json({ error: 'Ação de atualização inválida.' });
    return;
  }

  // ======================== DELETE ========================
  const noteId = readQueryParam(req, 'noteId').trim();
  const paymentId = readQueryParam(req, 'paymentId').trim();
  const transactionId = readQueryParam(req, 'transactionId').trim();

  if (noteId) {
    if (!isUuid(noteId)) {
      res.status(400).json({ error: 'Identificador de anotação inválido.' });
      return;
    }
    const { error } = await supabaseAdmin
      .from('client_notes')
      .delete()
      .eq('id', noteId);
    if (error) {
      res.status(500).json({ error: 'Não foi possível excluir a anotação.' });
      return;
    }
    await supabaseAdmin.from('audit_logs').insert({
      user_id: actorId,
      action: 'crm_client_note_deleted',
      resource: 'client_notes',
      details: { note_id: noteId },
      ip_address: ipHash,
    });
    res.status(200).json({ ok: true });
    return;
  }

  if (transactionId) {
    if (!isUuid(transactionId)) {
      res.status(400).json({ error: 'Identificador de lançamento inválido.' });
      return;
    }
    const { data: existingTx } = await supabaseAdmin
      .from('cash_transactions')
      .select('id, type, category, description, amount, transaction_date')
      .eq('id', transactionId)
      .maybeSingle();

    const { error } = await supabaseAdmin
      .from('cash_transactions')
      .delete()
      .eq('id', transactionId);
    if (error) {
      res.status(500).json({ error: 'Não foi possível excluir o lançamento de caixa.' });
      return;
    }
    await supabaseAdmin.from('audit_logs').insert({
      user_id: actorId,
      action: 'cash_transaction_deleted',
      resource: 'cash_transactions',
      details: {
        transaction_id: transactionId,
        type: existingTx?.type ?? null,
        category: existingTx?.category ?? null,
        amount: existingTx?.amount ?? null,
        transaction_date: existingTx?.transaction_date ?? null,
      },
      ip_address: ipHash,
    });
    res.status(200).json({ ok: true, deletedTransactionId: transactionId });
    return;
  }

  if (paymentId) {
    if (!isUuid(paymentId)) {
      res.status(400).json({ error: 'Identificador de pagamento inválido.' });
      return;
    }

    // 1. Lê o pagamento antes da exclusão (resiliente se pre_client_id não existir em schemas antigos)
    type TargetPaymentSnapshot = {
      id: string;
      appointment_id: string | null;
      client_id: string | null;
      pre_client_id?: string | null;
      amount_paid: number | null;
      amount_pending: number | null;
      status: string | null;
      paid_at: string | null;
      due_date: string | null;
    };

    let targetPayment: TargetPaymentSnapshot | null = null;
    const primaryPayLookup = await supabaseAdmin
      .from('payments')
      .select(
        'id, appointment_id, client_id, pre_client_id, amount_paid, amount_pending, status, paid_at, due_date',
      )
      .eq('id', paymentId)
      .maybeSingle();

    if (primaryPayLookup.error) {
      const fallbackPayLookup = await supabaseAdmin
        .from('payments')
        .select(
          'id, appointment_id, client_id, amount_paid, amount_pending, status, paid_at, due_date',
        )
        .eq('id', paymentId)
        .maybeSingle();
      targetPayment = (fallbackPayLookup.data as TargetPaymentSnapshot | null) ?? null;
    } else {
      targetPayment = (primaryPayLookup.data as TargetPaymentSnapshot | null) ?? null;
    }

    let serviceNameHint = '';
    let clientNameHint = '';
    const linkedAppointmentId = targetPayment?.appointment_id
      ? String(targetPayment.appointment_id)
      : null;

    if (targetPayment) {
      const [aptRes, cliRes, preRes] = await Promise.all([
        linkedAppointmentId
          ? supabaseAdmin
              .from('appointments')
              .select('id, service_name, client_id, pre_registered_client_id')
              .eq('id', linkedAppointmentId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        targetPayment.client_id
          ? supabaseAdmin
              .from('profiles')
              .select('full_name')
              .eq('id', String(targetPayment.client_id))
              .maybeSingle()
          : Promise.resolve({ data: null }),
        targetPayment.pre_client_id
          ? supabaseAdmin
              .from('pre_registered_clients')
              .select('first_name')
              .eq('id', String(targetPayment.pre_client_id))
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      const aptData = aptRes.data as Record<string, unknown> | null;
      const cliData = cliRes.data as Record<string, unknown> | null;
      const preData = preRes.data as Record<string, unknown> | null;
      serviceNameHint =
        typeof aptData?.service_name === 'string' ? aptData.service_name : '';
      clientNameHint =
        (typeof cliData?.full_name === 'string' ? cliData.full_name : '') ||
        (typeof preData?.first_name === 'string' ? preData.first_name : '');
    }

    // 2. Remove recibos e pendências financeiras vinculadas a este pagamento
    await Promise.allSettled([
      supabaseAdmin
        .from('payment_receipts')
        .delete()
        .eq('payment_id', paymentId),
      supabaseAdmin
        .from('admin_pendencies')
        .delete()
        .eq('payment_id', paymentId),
    ]);

    // 3. Remove lançamentos espelhados em cash_transactions (Atendimento / Recebimento Pendente)
    let deletedMirroredTransactionIds: string[] = [];
    if (targetPayment && Number(targetPayment.amount_paid ?? 0) > 0) {
      const { data: candidateTx } = await supabaseAdmin
        .from('cash_transactions')
        .select('id, type, category, description, amount, transaction_date')
        .eq('type', 'income')
        .order('transaction_date', { ascending: false })
        .limit(1000);

      deletedMirroredTransactionIds = findMirroredCashTransactionIdsForPayment(
        {
          amountPaid: Number(targetPayment.amount_paid) || 0,
          paidAt: targetPayment.paid_at ?? null,
          dueDate: targetPayment.due_date ?? null,
        },
        (candidateTx ?? []).map((tx) => ({
          id: String(tx.id),
          type: tx.type as CashTransactionType,
          category: String(tx.category ?? ''),
          description: String(tx.description ?? ''),
          amount: Number(tx.amount) || 0,
          transactionDate: String(tx.transaction_date ?? ''),
        })),
        {
          serviceName: serviceNameHint,
          clientName: clientNameHint,
        },
      );

      if (deletedMirroredTransactionIds.length > 0) {
        await supabaseAdmin
          .from('cash_transactions')
          .delete()
          .in('id', deletedMirroredTransactionIds)
          .then(undefined, () => undefined);
      }
    }

    // 4. Exclui o pagamento em si
    const { error } = await supabaseAdmin
      .from('payments')
      .delete()
      .eq('id', paymentId);
    if (error) {
      res.status(500).json({ error: 'Não foi possível excluir o pagamento.' });
      return;
    }

    // 5. Recalcula e sincroniza o status financeiro do agendamento vinculado (se existir)
    let recalculatedPaymentStatus: string | null = null;
    if (linkedAppointmentId) {
      const { data: remainingPayRows } = await supabaseAdmin
        .from('payments')
        .select('status, amount_paid, amount_pending, due_date')
        .eq('appointment_id', linkedAppointmentId);

      const nextState = computeAppointmentPaymentStateFromPayments(
        (remainingPayRows ?? []).map((p) => ({
          status: String(p.status ?? ''),
          amountPaid: Number(p.amount_paid) || 0,
          amountPending: Number(p.amount_pending) || 0,
          dueDate: p.due_date ?? null,
        })),
      );
      recalculatedPaymentStatus = nextState.paymentStatus;

      await supabaseAdmin
        .from('appointments')
        .update({
          payment_status: nextState.paymentStatus,
          payment_due_date: nextState.paymentDueDate,
        })
        .eq('id', linkedAppointmentId)
        .then(undefined, () => undefined);
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: actorId,
      action: 'payment_deleted',
      resource: 'payments',
      details: {
        payment_id: paymentId,
        appointment_id: linkedAppointmentId,
        amount_paid: targetPayment ? Number(targetPayment.amount_paid) || 0 : null,
        deleted_mirrored_transaction_ids: deletedMirroredTransactionIds,
        recalculated_payment_status: recalculatedPaymentStatus,
      },
      ip_address: ipHash,
    });
    res.status(200).json({
      ok: true,
      deletedPaymentId: paymentId,
      deletedMirroredTransactionIds,
      appointmentId: linkedAppointmentId,
      recalculatedPaymentStatus,
    });
    return;
  }

  const inventoryItemId = readQueryParam(req, 'inventoryItemId').trim();
  if (inventoryItemId) {
    if (!isUuid(inventoryItemId)) {
      res.status(400).json({ error: 'Identificador de produto inválido.' });
      return;
    }
    const { error } = await supabaseAdmin
      .from('inventory_items' as never)
      .delete()
      .eq('id', inventoryItemId);
    if (error) {
      res.status(500).json({ error: 'Não foi possível remover o item de estoque.' });
      return;
    }
    await supabaseAdmin.from('audit_logs').insert({
      user_id: actorId,
      action: 'inventory_item_deleted',
      resource: 'inventory_items',
      details: { item_id: inventoryItemId },
      ip_address: ipHash,
    });
    res.status(200).json({ ok: true });
    return;
  }

  res.status(400).json({ error: 'Informe o item a ser removido.' });
}
