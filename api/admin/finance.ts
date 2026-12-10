import {
  extractRequestIp,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import {
  normalizeAppointmentDbRow,
  normalizePreRegisteredClientDbRow,
} from '../../server/lib/dbMappers.ts';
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
  computeDailyCashSummary,
  computePaymentAmounts,
  filterActiveTodayQueue,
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
  isValidIsoDate,
  toStudioIsoDate,
} from '../../src/utils/scheduling.ts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_METHODS: readonly PaymentMethod[] = ['cash', 'pix', 'card'];
const ALLOWED_PAYMENT_TYPES: readonly PaymentType[] = ['full', 'partial', 'deposit'];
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
  } = {},
) {
  const limit = options.limit ?? 500;
  let q1 = supabaseAdmin.from('appointments').select('*');
  if (options.clientId) q1 = q1.eq('client_id', options.clientId);
  if (options.dateIso) q1 = q1.eq('scheduled_date', options.dateIso);
  const res1 = await q1
    .order('scheduled_date', { ascending: false })
    .order('start_time', { ascending: false })
    .limit(limit);

  if (!res1.error) {
    return (res1.data ?? []).map((row) =>
      normalizeAppointmentDbRow(row as Record<string, unknown>),
    );
  }

  let q2 = supabaseAdmin.from('appointments').select('*');
  if (options.clientId) q2 = q2.eq('client_id', options.clientId);
  if (options.dateIso) q2 = q2.eq('appointment_date', options.dateIso);
  const res2 = await q2
    .order('appointment_date', { ascending: false })
    .order('start_time', { ascending: false })
    .limit(limit);

  if (!res2.error) {
    return (res2.data ?? []).map((row) =>
      normalizeAppointmentDbRow(row as Record<string, unknown>),
    );
  }

  let q3 = supabaseAdmin.from('appointments').select('*');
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
        allAppointments,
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
        fetchAppointmentsResilient(supabaseAdmin, { limit: 400 }),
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
          .limit(300),
        supabaseAdmin
          .from('cash_transactions')
          .select(
            'id, type, category, description, amount, transaction_date, created_by, created_at',
          )
          .gte('transaction_date', weekRange.startIso)
          .order('transaction_date', { ascending: false })
          .limit(300),
        supabaseAdmin
          .from('notification_events')
          .select(
            'id, recipient_role, event_type, title, message, metadata, is_read, created_at',
          )
          .order('created_at', { ascending: false })
          .limit(30),
        supabaseAdmin
          .from('appointment_renewal_requests')
          .select('id, status')
          .eq('status', 'pending')
          .limit(50),
        supabaseAdmin
          .from('profiles')
          .select('*')
          .limit(500),
        supabaseAdmin
          .from('pre_registered_clients')
          .select('*')
          .is('claimed_user_id', null)
          .limit(200),
      ]);

      // Mescla consulta dedicada de hoje + histórico da semana sem duplicação
      const mergedById = new Map<string, (typeof allAppointments)[number]>();
      for (const row of allAppointments) {
        mergedById.set(row.id, row);
      }
      for (const row of todayAppointmentsRows) {
        mergedById.set(row.id, row);
      }

      const normalizedAppointments = Array.from(mergedById.values())
        .filter((row) => row.scheduled_date >= weekRange.startIso)
        .sort((a, b) => {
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

      for (const tx of cashRes.data ?? []) {
        const amount = Number(tx.amount) || 0;
        const isToday = tx.transaction_date === todayIso;
        const inWeek =
          tx.transaction_date >= weekRange.startIso &&
          tx.transaction_date <= weekRange.endIso;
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
      const [profilesRes, allAppointments, paymentsRes, notesRes, preRegRes] =
        await Promise.all([
          supabaseAdmin
            .from('profiles')
            .select('*')
            .order('full_name', { ascending: true })
            .limit(500),
          fetchAppointmentsResilient(supabaseAdmin, { limit: 1500 }),
          supabaseAdmin
            .from('payments')
            .select('id, client_id, status, amount_paid, amount_pending')
            .not('client_id', 'is', null)
            .limit(1200),
          supabaseAdmin
            .from('client_notes')
            .select('id, client_id')
            .limit(1200),
          supabaseAdmin
            .from('pre_registered_clients')
            .select('*')
            .is('claimed_user_id', null)
            .order('created_at', { ascending: false })
            .limit(200),
        ]);

      if (profilesRes.error) {
        res.status(500).json({
          error:
            profilesRes.error.message ||
            'Falha ao carregar lista de clientes.',
        });
        return;
      }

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
        if (pay.status === 'paid') {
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

      const rawProfiles = (profilesRes.data ?? []) as Record<string, unknown>[];
      const clientProfiles = rawProfiles.filter((p) => {
        const role = safeProfileString(p, 'role').toLowerCase();
        return role !== 'owner' && role !== 'admin';
      });

      const clients = clientProfiles.map((p) => {
        const id = safeProfileString(p, 'id');
        const apts = appointmentsByClient.get(id) ?? [];
        const completedDates = apts
          .filter((a) => a.status === 'completed' || a.status === 'confirmed')
          .map((a) => a.scheduledDate)
          .filter(Boolean)
          .sort()
          .reverse();

        const spend = spendByClient.get(id) ?? { paid: 0, pending: 0 };
        const active = isClientActiveLast30Days(apts, todayDate);

        return {
          id,
          fullName: safeProfileString(p, 'full_name') || 'Cliente',
          cpf: safeProfileString(p, 'cpf'),
          phone: safeProfileString(p, 'phone'),
          email: safeProfileString(p, 'email'),
          isActiveAccount: p.is_active !== false,
          createdAt: safeProfileString(p, 'created_at') || new Date().toISOString(),
          totalAppointments: apts.length,
          completedAppointments: apts.filter((a) => a.status === 'completed').length,
          cancelledAppointments: apts.filter((a) => cancelledStatuses.has(a.status)).length,
          totalSpent: spend.paid,
          totalPending: spend.pending,
          lastVisitDate: completedDates[0] ?? null,
          activityStatus: active ? 'active' : 'inactive',
          notesCount: notesCountByClient.get(id) ?? 0,
        };
      });

      const preRegisteredClients = (preRegRes.data ?? []).map((row) =>
        normalizePreRegisteredClientDbRow(row as Record<string, unknown>),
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
          }),
          supabaseAdmin
            .from('payments')
            .select(
              'id, appointment_id, client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at',
            )
            .eq('client_id', clientId)
            .order('paid_at', { ascending: false })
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

      if (!profileRes.data) {
        res.status(404).json({ error: 'Cliente não encontrada.' });
        return;
      }

      const profileRow = profileRes.data as Record<string, unknown>;
      const profileFullName = safeProfileString(profileRow, 'full_name') || 'Cliente';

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
          clientName: profileFullName,
          serviceName: linked?.service_name ?? 'Atendimento',
          bookingCode: linked?.booking_code ?? null,
          method: p.method as PaymentMethod,
          paymentType: p.payment_type as PaymentType,
          status: p.status as PaymentStatus,
          amountPaid: Number(p.amount_paid) || 0,
          amountPending: Number(p.amount_pending) || 0,
          notes: p.notes ?? '',
          paidAt: p.paid_at,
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
            .limit(200),
          fetchAppointmentsResilient(supabaseAdmin, { limit: 150 }),
          supabaseAdmin
            .from('profiles')
            .select('*')
            .limit(500),
          supabaseAdmin
            .from('pre_registered_clients')
            .select('*')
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

      res.status(200).json({
        ok: true,
        date: targetDate,
        dailySummary,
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
      const paymentMethod =
        typeof body.method === 'string' &&
        ALLOWED_METHODS.includes(body.method as PaymentMethod)
          ? (body.method as PaymentMethod)
          : null;
      const paymentType =
        typeof body.paymentType === 'string' &&
        ALLOWED_PAYMENT_TYPES.includes(body.paymentType as PaymentType)
          ? (body.paymentType as PaymentType)
          : null;
      const notes =
        typeof body.notes === 'string' ? body.notes.trim().slice(0, 400) : '';

      if (!paymentMethod || !paymentType) {
        res.status(400).json({
          error: 'Selecione forma de pagamento (Dinheiro, Pix ou Cartão) e modalidade.',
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
          if (!Number.isFinite(resolvedTotalPrice) || resolvedTotalPrice <= 0) {
            resolvedTotalPrice = normApt.price;
          }
          linkedServiceName = normApt.service_name || linkedServiceName;
          linkedBookingCode = normApt.booking_code ?? null;
        }
      }

      const paidInput =
        body.amountPaid !== undefined ? Number(body.amountPaid) : undefined;

      const calc = computePaymentAmounts({
        totalPrice: Number.isFinite(resolvedTotalPrice) ? resolvedTotalPrice : 0,
        paymentType,
        amountPaidInput: paidInput,
      });

      if (!calc.ok) {
        res.status(400).json({ error: calc.error ?? 'Valores de pagamento inválidos.' });
        return;
      }

      const { data: created, error } = await supabaseAdmin
        .from('payments')
        .insert({
          appointment_id: appointmentId,
          client_id: clientId,
          method: paymentMethod,
          payment_type: paymentType,
          status: calc.status,
          amount_paid: calc.amountPaid,
          amount_pending: calc.amountPending,
          notes: notes || null,
        })
        .select(
          'id, appointment_id, client_id, method, payment_type, status, amount_paid, amount_pending, notes, paid_at',
        )
        .single();

      if (error || !created) {
        res.status(500).json({ error: 'Não foi possível registrar o pagamento.' });
        return;
      }

      let appointmentCompleted = false;
      if (appointmentId) {
        appointmentCompleted = await completeAppointmentOnPaymentOrReceipt(
          supabaseAdmin,
          appointmentId,
          actorId,
          ipHash,
          { source: 'payment', paymentId: created.id },
        );
      }

      await supabaseAdmin.from('audit_logs').insert({
        user_id: actorId,
        action: 'payment_recorded',
        resource: 'payments',
        details: {
          payment_id: created.id,
          appointment_id: appointmentId,
          method: paymentMethod,
          payment_type: paymentType,
          amount_paid: calc.amountPaid,
          amount_pending: calc.amountPending,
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
          serviceName: linkedServiceName,
          bookingCode: linkedBookingCode,
          method: created.method as PaymentMethod,
          paymentType: created.payment_type as PaymentType,
          status: created.status as PaymentStatus,
          amountPaid: Number(created.amount_paid) || 0,
          amountPending: Number(created.amount_pending) || 0,
          notes: created.notes ?? '',
          paidAt: created.paid_at,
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
      details: { transaction_id: transactionId },
      ip_address: ipHash,
    });
    res.status(200).json({ ok: true });
    return;
  }

  if (paymentId) {
    if (!isUuid(paymentId)) {
      res.status(400).json({ error: 'Identificador de pagamento inválido.' });
      return;
    }
    const { error } = await supabaseAdmin
      .from('payments')
      .delete()
      .eq('id', paymentId);
    if (error) {
      res.status(500).json({ error: 'Não foi possível excluir o pagamento.' });
      return;
    }
    await supabaseAdmin.from('audit_logs').insert({
      user_id: actorId,
      action: 'payment_deleted',
      resource: 'payments',
      details: { payment_id: paymentId },
      ip_address: ipHash,
    });
    res.status(200).json({ ok: true });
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
