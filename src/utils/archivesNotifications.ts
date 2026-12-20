import { formatPriceBRL } from './catalog.ts';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  getManausDateParts,
  STUDIO_TIMEZONE,
  type AppointmentStatus,
} from './scheduling.ts';

/**
 * Helpers puros de formatação humana, filtros de período (America/Manaus),
 * classificação de notificações/arquivos e roteamento de URLs.
 * Nenhuma exibição deve vazar JSON cru ao usuário final.
 */

export type ArchivePeriodPreset = 'today' | '7d' | '30d' | 'all' | 'custom';

export type NotificationDetailKind =
  | 'new_booking'
  | 'cancellation'
  | 'reschedule'
  | 'late_renewal'
  | 'payment_receipt'
  | 'inventory_low_stock'
  | 'review_loyalty'
  | 'archive_lgpd'
  | 'direct_message'
  | 'account_moderation'
  | 'client_signup_normal'
  | 'preregistration'
  | 'pendency'
  | 'whatsapp_login_code'
  | 'whatsapp_verification'
  | 'general';

export interface ArchiveCategoryMeta {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly tone: 'gold' | 'emerald' | 'amber' | 'red' | 'sky' | 'neutral';
}

export const ARCHIVE_CATEGORY_META: Record<string, ArchiveCategoryMeta> = {
  appointment_completed: {
    id: 'appointment_completed',
    label: 'Atendimento Concluído',
    shortLabel: 'Concluído',
    tone: 'emerald',
  },
  appointment_cancelled: {
    id: 'appointment_cancelled',
    label: 'Cancelado / Falta',
    shortLabel: 'Cancelado',
    tone: 'amber',
  },
  appointment_deleted: {
    id: 'appointment_deleted',
    label: 'Agendamento Excluído',
    shortLabel: 'Excluído',
    tone: 'red',
  },
  client_account_deleted: {
    id: 'client_account_deleted',
    label: 'Conta Excluída (LGPD)',
    shortLabel: 'LGPD Anonimizado',
    tone: 'gold',
  },
  payment_record: {
    id: 'payment_record',
    label: 'Registro de Pagamento',
    shortLabel: 'Pagamento',
    tone: 'sky',
  },
  system_record: {
    id: 'system_record',
    label: 'Registro do Sistema',
    shortLabel: 'Sistema',
    tone: 'neutral',
  },
};

export function getArchiveCategoryMeta(category: string): ArchiveCategoryMeta {
  return (
    ARCHIVE_CATEGORY_META[category] ?? {
      id: category,
      label: 'Registro Arquivado',
      shortLabel: 'Arquivo',
      tone: 'neutral',
    }
  );
}

/**
 * Calcula datas ISO [dateFrom, dateTo] no fuso oficial do Amazonas (America/Manaus).
 */
export function resolveArchiveDateRange(
  preset: ArchivePeriodPreset,
  customFrom: string,
  customTo: string,
  referenceDate: Date = new Date(),
): { readonly dateFrom: string | null; readonly dateTo: string | null } {
  if (preset === 'all') {
    return { dateFrom: null, dateTo: null };
  }

  if (preset === 'custom') {
    return {
      dateFrom: customFrom.trim() || null,
      dateTo: customTo.trim() || null,
    };
  }

  const p = getManausDateParts(referenceDate);
  const formatUtcIso = (dt: Date) =>
    `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;

  const end = new Date(Date.UTC(p.year, p.month - 1, p.day, 12, 0, 0));
  const endIso = formatUtcIso(end);

  if (preset === 'today') {
    return { dateFrom: endIso, dateTo: endIso };
  }

  const daysBack = preset === '7d' ? 6 : 29;
  const start = new Date(
    Date.UTC(p.year, p.month - 1, p.day - daysBack, 12, 0, 0),
  );
  return { dateFrom: formatUtcIso(start), dateTo: endIso };
}

export function formatManausDateTimeBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return formatDateBR(iso);
  try {
    const parts = new Intl.DateTimeFormat('pt-BR', {
      timeZone: STUDIO_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ts));
    const read = (type: string) =>
      parts.find((item) => item.type === type)?.value ?? '';
    const rawHour = read('hour') === '24' ? '00' : read('hour');
    return `${read('day')}/${read('month')}/${read('year')} às ${rawHour}:${read('minute')}`;
  } catch {
    return iso;
  }
}

export function formatNotificationRelativeTime(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.max(0, Math.floor((nowMs - ts) / 60_000));
  if (diffMin < 1) return 'Agora';
  if (diffMin < 60) return `Há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `Há ${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays <= 7) return `Há ${diffDays}d`;
  return formatManausDateTimeBR(iso).split(' às ')[0] ?? '';
}

export function translatePeriodLabel(raw: unknown): string {
  if (raw === 'morning') return 'Manhã';
  if (raw === 'afternoon') return 'Tarde';
  if (raw === 'night') return 'Noite';
  return typeof raw === 'string' && raw.trim() ? raw : '—';
}

export function translatePaymentMethod(raw: unknown): string {
  switch (String(raw ?? '').toLowerCase()) {
    case 'pix':
      return 'Pix';
    case 'cash':
    case 'dinheiro':
      return 'Dinheiro';
    case 'card':
    case 'credit_card':
    case 'debit_card':
    case 'cartao':
      return 'Cartão';
    default:
      return typeof raw === 'string' && raw.trim() ? raw : '—';
  }
}

export function translatePaymentType(raw: unknown): string {
  switch (String(raw ?? '').toLowerCase()) {
    case 'full':
    case 'integral':
      return 'Integral';
    case 'partial':
    case 'parcial':
      return 'Parcial';
    case 'deposit':
    case 'sinal':
      return 'Sinal de Reserva';
    default:
      return typeof raw === 'string' && raw.trim() ? raw : '—';
  }
}

export function translateStatusLabel(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '—';
  const normalized = raw.trim().toLowerCase();
  if (normalized in APPOINTMENT_STATUS_LABELS) {
    return APPOINTMENT_STATUS_LABELS[normalized as AppointmentStatus];
  }
  switch (normalized) {
    case 'approved':
    case 'reschedule_late':
      return 'Reagendado pela equipe';
    case 'require_new_booking':
      return 'Novo agendamento solicitado';
    case 'resolved':
      return 'Resolvido';
    case 'paid':
      return 'Pago';
    case 'refunded':
      return 'Estornado';
    case 'active':
      return 'Ativo';
    case 'claimed':
      return 'Vinculado';
    default:
      return raw;
  }
}

export function classifyNotificationDetailKind(
  eventType: string,
  category?: string,
): NotificationDetailKind {
  const evt = (eventType || '').toLowerCase();
  const cat = (category || '').toLowerCase();

  if (evt.includes('whatsapp_login_code')) {
    return 'whatsapp_login_code';
  }
  if (evt.includes('whatsapp_verification') || cat === 'verifications') {
    return 'whatsapp_verification';
  }
  if (
    evt.includes('direct_message') ||
    evt.includes('message_received') ||
    evt.includes('chat_message') ||
    cat === 'messages'
  ) {
    return 'direct_message';
  }
  if (
    evt.includes('preregistration') ||
    evt.includes('pre_registration') ||
    evt.includes('claimed')
  ) {
    return 'preregistration';
  }
  if (
    evt.includes('client_signup') ||
    evt.includes('signup_normal') ||
    evt.includes('new_client')
  ) {
    return 'client_signup_normal';
  }
  if (
    evt.includes('account_blocked') ||
    evt.includes('account_unblocked') ||
    evt.includes('account_banned') ||
    evt.includes('moderation') ||
    cat === 'moderation' ||
    cat === 'accounts'
  ) {
    return 'account_moderation';
  }
  if (
    evt.includes('pendency') ||
    evt.includes('deferred_payment_due') ||
    evt.includes('service_pendency_due') ||
    cat === 'pendencies'
  ) {
    return 'pendency';
  }
  if (
    evt.includes('account_deleted') ||
    evt.includes('account_self_deleted') ||
    evt.includes('deleted_messages') ||
    evt.includes('record_archived') ||
    evt.includes('archive') ||
    cat === 'archives' ||
    cat === 'lgpd'
  ) {
    return 'archive_lgpd';
  }
  if (
    evt.includes('payment') ||
    evt.includes('receipt') ||
    evt.includes('refund') ||
    cat === 'payments'
  ) {
    return 'payment_receipt';
  }
  if (evt.includes('inventory') || evt.includes('stock') || cat === 'inventory') {
    return 'inventory_low_stock';
  }
  if (
    evt.includes('review') ||
    evt.includes('loyalty') ||
    evt.includes('reward') ||
    cat === 'loyalty' ||
    cat === 'reviews'
  ) {
    return 'review_loyalty';
  }
  if (
    evt.includes('suspend') ||
    evt.includes('renewal') ||
    evt.includes('late_suspension') ||
    cat === 'renewals' ||
    cat === 'late_suspensions'
  ) {
    return 'late_renewal';
  }
  if (
    evt.includes('resched') ||
    evt.includes('rebook') ||
    cat === 'reschedules'
  ) {
    return 'reschedule';
  }
  if (
    evt.includes('cancel') ||
    evt.includes('no_show') ||
    evt.includes('missed_deadline') ||
    cat === 'cancellations'
  ) {
    return 'cancellation';
  }
  if (
    evt.includes('new_booking') ||
    evt.includes('booking_created') ||
    evt.includes('appointment_created') ||
    evt.includes('admin_manual') ||
    cat === 'bookings' ||
    cat === 'appointments' ||
    cat === 'new_booking'
  ) {
    return 'new_booking';
  }
  return 'general';
}

export interface NotificationCategoryOption {
  readonly id: string;
  readonly label: string;
  readonly matchCategories: readonly string[];
  readonly matchEventHints: readonly string[];
}

export const ADMIN_NOTIFICATION_CATEGORIES: readonly NotificationCategoryOption[] = [
  { id: 'all', label: 'Todas categorias', matchCategories: [], matchEventHints: [] },
  {
    id: 'verifications',
    label: 'Verificações WhatsApp',
    matchCategories: ['verifications'],
    matchEventHints: ['whatsapp_verification'],
  },
  {
    id: 'messages',
    label: 'Mensagens',
    matchCategories: ['messages'],
    matchEventHints: ['direct_message', 'message_received', 'deleted_messages'],
  },
  {
    id: 'bookings',
    label: 'Agendamentos',
    matchCategories: ['bookings', 'appointments', 'new_booking'],
    matchEventHints: ['new_booking', 'booking_created', 'appointment_created'],
  },
  {
    id: 'cancellations',
    label: 'Cancelamentos',
    matchCategories: ['cancellations'],
    matchEventHints: ['cancel', 'no_show', 'missed_deadline'],
  },
  {
    id: 'reschedules',
    label: 'Reagendamentos',
    matchCategories: ['reschedules'],
    matchEventHints: ['resched', 'rebook'],
  },
  {
    id: 'renewals',
    label: 'Atrasos / Pendências',
    matchCategories: ['renewals', 'late_suspensions', 'delays', 'pendencies'],
    matchEventHints: ['suspend', 'renewal', 'pendency', 'deferred_payment'],
  },
  {
    id: 'payments',
    label: 'Pagamentos',
    matchCategories: ['payments', 'finance'],
    matchEventHints: ['payment', 'receipt', 'refund'],
  },
  {
    id: 'inventory',
    label: 'Estoque',
    matchCategories: ['inventory', 'stock'],
    matchEventHints: ['inventory', 'stock'],
  },
  {
    id: 'archives',
    label: 'Contas, Cadastros e LGPD',
    matchCategories: ['archives', 'lgpd', 'accounts', 'moderation', 'clients', 'signups'],
    matchEventHints: [
      'archive',
      'account_deleted',
      'account_blocked',
      'account_banned',
      'preregistration',
      'pre_registration',
      'client_signup',
      'signup_normal',
      'new_client',
      'lgpd',
    ],
  },
];

export const CLIENT_NOTIFICATION_CATEGORIES: readonly NotificationCategoryOption[] = [
  { id: 'all', label: 'Todas categorias', matchCategories: [], matchEventHints: [] },
  {
    id: 'messages',
    label: 'Mensagens',
    matchCategories: ['messages'],
    matchEventHints: ['direct_message', 'message_received'],
  },
  {
    id: 'bookings',
    label: 'Meus Agendamentos',
    matchCategories: ['bookings', 'appointments', 'new_booking', 'reminders'],
    matchEventHints: ['new_booking', 'booking_created', 'reminder', 'confirmed'],
  },
  {
    id: 'changes',
    label: 'Alterações / Atrasos',
    matchCategories: ['cancellations', 'reschedules', 'renewals', 'late_suspensions'],
    matchEventHints: ['cancel', 'resched', 'suspend', 'renewal', 'no_show', 'missed'],
  },
  {
    id: 'payments',
    label: 'Pagamentos e Recibos',
    matchCategories: ['payments', 'finance'],
    matchEventHints: ['payment', 'receipt', 'refund'],
  },
  {
    id: 'loyalty',
    label: 'Fidelidade',
    matchCategories: ['loyalty', 'reviews'],
    matchEventHints: ['loyalty', 'reward', 'review'],
  },
];

export function matchesNotificationCategoryOption(
  item: { readonly category: string; readonly eventType: string },
  optionId: string,
  isStaff: boolean,
): boolean {
  if (!optionId || optionId === 'all') return true;
  const list = isStaff
    ? ADMIN_NOTIFICATION_CATEGORIES
    : CLIENT_NOTIFICATION_CATEGORIES;
  const option = list.find((entry) => entry.id === optionId);
  if (!option) return true;
  const cat = (item.category || '').toLowerCase();
  const evt = (item.eventType || '').toLowerCase();
  return (
    option.matchCategories.includes(cat) ||
    option.matchEventHints.some((hint) => evt.includes(hint))
  );
}

export function getNotificationSeverityMeta(severity: string): {
  readonly label: string;
  readonly badgeClass: string;
  readonly borderClass: string;
} {
  switch ((severity || '').toLowerCase()) {
    case 'success':
      return {
        label: 'Confirmado',
        badgeClass: 'border-emerald-400/40 bg-emerald-950/50 text-emerald-200',
        borderClass: 'border-emerald-400/35',
      };
    case 'warning':
      return {
        label: 'Atenção',
        badgeClass: 'border-amber-400/45 bg-amber-950/50 text-amber-200',
        borderClass: 'border-amber-400/40',
      };
    case 'danger':
    case 'error':
      return {
        label: 'Crítico',
        badgeClass: 'border-red-400/45 bg-red-950/55 text-red-200',
        borderClass: 'border-red-400/40',
      };
    default:
      return {
        label: 'Informativo',
        badgeClass: 'border-mq-gold/45 bg-mq-gold/10 text-mq-gold',
        borderClass: 'border-mq-gold/35',
      };
  }
}

export function getNotificationCategoryLabel(
  category: string,
  eventType: string,
): string {
  const kind = classifyNotificationDetailKind(eventType, category);
  switch (kind) {
    case 'whatsapp_login_code':
      return 'Código de Login (WhatsApp)';
    case 'whatsapp_verification':
      return 'Verificação de WhatsApp (1º Login)';
    case 'direct_message':
      return 'Mensagem Direta';
    case 'account_moderation':
      return 'Segurança e Moderação';
    case 'client_signup_normal':
      return 'Novo Cadastro';
    case 'preregistration':
      return 'Link Único de Pré-Cadastro';
    case 'pendency':
      return 'Pendência do Estúdio';
    case 'new_booking':
      return 'Agendamento';
    case 'cancellation':
      return 'Cancelamento / Falta';
    case 'reschedule':
      return 'Reagendamento';
    case 'late_renewal':
      return 'Atraso / Renovação';
    case 'payment_receipt':
      return 'Pagamento e Recibo';
    case 'inventory_low_stock':
      return 'Estoque';
    case 'review_loyalty':
      return 'Avaliação e Fidelidade';
    case 'archive_lgpd':
      return 'Arquivos e LGPD';
    default:
      return 'Aviso do Sistema';
  }
}

export interface ClientSignupNotificationPresentation {
  readonly origin: 'normal' | 'preregistration_link';
  readonly badgeLabel: string;
  readonly badgeClass: string;
  readonly displayTitle: string;
  readonly displayMessage: string;
}

/**
 * Diferencia visualmente notificações de cadastro normal vs cadastro concluído
 * via link único de pré-cadastro (com exclusão automática do pré-cadastro).
 */
export function getClientSignupNotificationBadge(item: {
  readonly eventType: string;
  readonly title?: string;
  readonly message?: string;
  readonly summaryShort?: string | null;
  readonly metadata?: Record<string, unknown> | null;
}): ClientSignupNotificationPresentation | null {
  const evt = (item.eventType || '').toLowerCase();
  const meta = item.metadata ?? {};
  const originRaw =
    typeof meta.origin === 'string' ? meta.origin.toLowerCase().trim() : '';

  const isPreRegLink =
    originRaw === 'preregistration_link' ||
    evt.includes('preregistration') ||
    evt.includes('pre_registration');

  if (isPreRegLink) {
    const preClientName =
      typeof meta.pre_client_name === 'string' && meta.pre_client_name.trim()
        ? meta.pre_client_name.trim()
        : typeof meta.client_name === 'string' && meta.client_name.trim()
          ? meta.client_name.trim()
          : '';
    const migratedRaw =
      meta.migrated_appointments_count ?? meta.migrated_appointments ?? 0;
    const migratedCount =
      typeof migratedRaw === 'number' && Number.isFinite(migratedRaw)
        ? migratedRaw
        : Number(migratedRaw) || 0;

    const baseMessage = (item.summaryShort || item.message || '').trim();
    const migratedSuffix =
      migratedCount > 0
        ? ` ${migratedCount} agendamento${migratedCount === 1 ? '' : 's'} migrado${migratedCount === 1 ? '' : 's'} e pré-cadastro excluído automaticamente.`
        : ' Pré-cadastro excluído automaticamente após conversão.';

    const displayMessage = baseMessage
      ? baseMessage.toLowerCase().includes('exclu')
        ? baseMessage
        : `${baseMessage}${migratedSuffix}`
      : `${preClientName ? `${preClientName} concluiu` : 'Cliente concluiu'} o cadastro via link único.${migratedSuffix}`;

    return {
      origin: 'preregistration_link',
      badgeLabel: 'Link único de pré-cadastro',
      badgeClass: 'border-mq-gold/75 bg-mq-gold/20 text-mq-gold',
      displayTitle:
        item.title && item.title.trim().length > 0
          ? item.title
          : 'Cadastro concluído via link único',
      displayMessage,
    };
  }

  const isNormalSignup =
    originRaw === 'normal' ||
    evt.includes('client_signup') ||
    evt.includes('signup_normal') ||
    evt.includes('new_client');

  if (isNormalSignup) {
    const baseMessage = (item.summaryShort || item.message || '').trim();
    return {
      origin: 'normal',
      badgeLabel: 'Cadastro normal',
      badgeClass: 'border-sky-400/50 bg-sky-950/50 text-sky-200',
      displayTitle:
        item.title && item.title.trim().length > 0
          ? item.title
          : 'Novo cadastro de cliente',
      displayMessage:
        baseMessage || 'Nova cliente realizou cadastro normal na plataforma.',
    };
  }

  return null;
}

export interface HumanKeyValueEntry {
  readonly label: string;
  readonly value: string;
}

const HUMAN_FIELD_LABELS: Record<string, string> = {
  booking_code: 'Código da reserva',
  new_booking_code: 'Novo código',
  old_booking_code: 'Código anterior',
  service_name: 'Serviço',
  service_snapshot_name: 'Serviço',
  client_name: 'Cliente',
  full_name: 'Cliente',
  first_name: 'Cliente',
  client_phone: 'Telefone',
  phone: 'Telefone',
  contact_channel: 'Canal de contato',
  scheduled_date: 'Data agendada',
  appointment_date: 'Data do atendimento',
  old_date: 'Data anterior',
  new_date: 'Nova data',
  start_time: 'Início',
  end_time: 'Término',
  old_start_time: 'Horário anterior',
  new_start_time: 'Novo horário',
  period: 'Turno',
  duration_minutes: 'Duração',
  price: 'Valor',
  price_snapshot: 'Valor do serviço',
  amount: 'Valor',
  amount_paid: 'Valor pago',
  amount_pending: 'Saldo pendente',
  balance_due: 'Saldo restante',
  method: 'Forma de pagamento',
  payment_method: 'Forma de pagamento',
  payment_type: 'Modalidade',
  receipt_code: 'Código do recibo',
  status: 'Status',
  original_status: 'Status original',
  previous_status: 'Status anterior',
  new_status: 'Novo status',
  cancellation_reason: 'Motivo do cancelamento',
  archive_reason: 'Motivo do arquivamento',
  reason: 'Motivo',
  justification: 'Observação da cliente',
  admin_note: 'Observação da equipe',
  notes: 'Anotações',
  cancelled_by: 'Cancelado por',
  slot_released: 'Vaga liberada na agenda',
  late_tolerance_minutes: 'Tolerância de atraso',
  product_name: 'Produto',
  current_quantity: 'Quantidade atual',
  min_quantity: 'Estoque mínimo',
  rating: 'Avaliação',
  comment: 'Comentário',
  stamps_count: 'Carimbos acumulados',
  reward_label: 'Benefício liberado',
  invite_email: 'E-mail convidado',
  invited_role: 'Perfil convidado',
  expires_at: 'Validade',
  expiry_minutes: 'Tempo de validade (min)',
  registered_phone: 'WhatsApp cadastrado',
  client_email: 'E-mail da cliente',
  approved_manually: 'Aprovação manual',
  dispatch_mode: 'Modo de envio',
  verified_at: 'Confirmado em',
  ip_region: 'Origem do acesso',
  channel: 'Canal de envio',
};

const HIDDEN_TECHNICAL_KEYS = new Set([
  'id',
  'user_id',
  'client_id',
  'verification_id',
  'pre_registered_client_id',
  'service_id',
  'appointment_id',
  'payment_id',
  'receipt_id',
  'archive_id',
  'owner_user_id',
  'archived_by',
  'recipient_user_id',
  'source_record_id',
  'payload',
  'metadata',
  'created_at',
  'updated_at',
  'deleted_at',
  'history',
  'appointments_history',
  'status_history',
]);

export function formatHumanFieldValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';

  const lower = key.toLowerCase();
  if (
    typeof value === 'number' &&
    (lower.includes('price') ||
      lower.includes('amount') ||
      lower.includes('balance') ||
      lower.includes('financial') ||
      lower.includes('total_value'))
  ) {
    return formatPriceBRL(value);
  }
  if (typeof value === 'number' && lower.includes('duration')) {
    return `${value} min`;
  }
  if (typeof value === 'number' && lower.includes('tolerance')) {
    return `${value} min`;
  }
  if (typeof value === 'number' && lower === 'rating') {
    return `${value} / 5 estrelas`;
  }
  if (typeof value === 'string') {
    if (lower.includes('status')) return translateStatusLabel(value);
    if (lower === 'period') return translatePeriodLabel(value);
    if (lower === 'method' || lower === 'payment_method') {
      return translatePaymentMethod(value);
    }
    if (lower === 'payment_type') return translatePaymentType(value);
    if (lower === 'contact_channel' || lower === 'channel') {
      return value === 'instagram'
        ? 'Instagram Direct'
        : value === 'whatsapp'
          ? 'WhatsApp'
          : value;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDateBR(value);
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(value)) return formatTimeShort(value);
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return formatManausDateTimeBR(value);
    return value;
  }
  if (typeof value === 'number') {
    return String(value);
  }
  return '';
}

/**
 * Converte um objeto arbitrário (`payload` ou `metadata`) em pares legíveis em português.
 * Ignora objetos aninhados/arrays crus para garantir que JSON cru nunca seja exibido.
 */
export function formatPayloadEntries(
  source: Record<string, unknown> | null | undefined,
  extraSkipKeys: readonly string[] = [],
): HumanKeyValueEntry[] {
  if (!source) return [];
  const skip = new Set([...HIDDEN_TECHNICAL_KEYS, ...extraSkipKeys]);
  const entries: HumanKeyValueEntry[] = [];

  for (const [key, rawValue] of Object.entries(source)) {
    if (skip.has(key)) continue;
    if (rawValue === null || rawValue === undefined || rawValue === '') continue;
    if (typeof rawValue === 'object') continue;

    const formatted = formatHumanFieldValue(key, rawValue);
    if (!formatted || formatted === '—') continue;

    const label =
      HUMAN_FIELD_LABELS[key] ??
      key
        .replace(/_/g, ' ')
        .replace(/^\w/, (ch) => ch.toUpperCase());

    entries.push({ label, value: formatted });
  }

  return entries;
}

export interface LgpdAttendanceRow {
  readonly bookingCode: string;
  readonly serviceName: string;
  readonly dateLabel: string;
  readonly timeLabel: string;
  readonly statusLabel: string;
  readonly amount: number | null;
}

export interface LgpdAccountDossier {
  readonly anonymizedLabel: string;
  readonly totalAppointments: number;
  readonly completedCount: number;
  readonly cancelledCount: number;
  readonly noShowCount: number;
  readonly paymentsCount: number;
  readonly totalFinancial: number;
  readonly reason: string;
  readonly history: readonly LgpdAttendanceRow[];
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toNum(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function extractLgpdAccountDossier(
  payload: Record<string, unknown>,
  fallbackLabel: string,
  fallbackReason?: string | null,
): LgpdAccountDossier {
  const stats = asObj(payload.stats ?? payload.summary);
  const rawHistory = Array.isArray(payload.appointments_history)
    ? payload.appointments_history
    : Array.isArray(payload.history)
      ? payload.history
      : Array.isArray(payload.appointments)
        ? payload.appointments
        : [];

  const history: LgpdAttendanceRow[] = rawHistory.map((item) => {
    const row = asObj(item);
    const rawDate =
      typeof row.scheduled_date === 'string'
        ? row.scheduled_date
        : typeof row.appointment_date === 'string'
          ? row.appointment_date
          : typeof row.date === 'string'
            ? row.date
            : '';
    const start =
      typeof row.start_time === 'string' ? formatTimeShort(row.start_time) : '';
    const end =
      typeof row.end_time === 'string' ? formatTimeShort(row.end_time) : '';
    const priceVal = row.price ?? row.price_snapshot ?? row.amount;
    return {
      bookingCode:
        typeof row.booking_code === 'string' && row.booking_code
          ? row.booking_code
          : '—',
      serviceName:
        typeof row.service_name === 'string' && row.service_name
          ? row.service_name
          : typeof row.service_snapshot_name === 'string' &&
              row.service_snapshot_name
            ? row.service_snapshot_name
            : 'Atendimento',
      dateLabel: rawDate ? formatDateBR(rawDate) : '—',
      timeLabel: start && end ? `${start}–${end}` : start || '—',
      statusLabel: translateStatusLabel(row.status),
      amount:
        priceVal !== undefined && priceVal !== null && priceVal !== ''
          ? toNum(priceVal, 0)
          : null,
    };
  });

  return {
    anonymizedLabel:
      typeof payload.anonymized_label === 'string' && payload.anonymized_label
        ? payload.anonymized_label
        : fallbackLabel || 'Conta Excluída — Dados Anonimizados LGPD',
    totalAppointments: toNum(
      stats.total_appointments ?? payload.total_appointments,
      history.length,
    ),
    completedCount: toNum(stats.completed ?? payload.completed_appointments, 0),
    cancelledCount: toNum(stats.cancelled ?? payload.cancelled_appointments, 0),
    noShowCount: toNum(stats.no_show ?? payload.no_show_appointments, 0),
    paymentsCount: toNum(stats.payments_count ?? payload.payments_count, 0),
    totalFinancial: toNum(
      stats.total_financial ??
        stats.total_paid ??
        payload.total_financial ??
        payload.amount_snapshot,
      0,
    ),
    reason:
      (typeof payload.reason === 'string' && payload.reason.trim()) ||
      (fallbackReason?.trim() ?? 'Solicitação do próprio cliente (LGPD)'),
    history,
  };
}

/**
 * Extrai o ID de notificação da URL `/notificacoes/:id` ou `/{slug}/notificacoes/:id`.
 */
export function parseNotificationIdFromPath(pathname: string): string | null {
  const cleaned = pathname.trim().replace(/\/+$/, '');
  const match = /\/notificacoes\/([^/?#]+)$/i.exec(cleaned);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function isNotificationsPathname(pathname: string): boolean {
  const cleaned = pathname.trim().replace(/\/+$/, '');
  return /\/notificacoes(\/[^/?#]+)?$/i.test(cleaned);
}

export function isArchivesPathname(pathname: string): boolean {
  const cleaned = pathname.trim().replace(/\/+$/, '');
  return /\/arquivos$/i.test(cleaned);
}
