import { formatPriceBRL } from './catalog.ts';
import {
  formatDateBR,
  formatTimeShort,
} from './scheduling.ts';
import { formatPhone } from './validators.ts';

export interface FormattedMetadataEntry {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
  readonly gold?: boolean;
}

export interface NotificationFormatContext {
  readonly eventType?: string | null;
  readonly category?: string | null;
  readonly title?: string | null;
  readonly message?: string | null;
  readonly summaryShort?: string | null;
  readonly isAutoResolved?: boolean;
  readonly autoReadReason?: string | null;
  readonly metadata?: Record<string, unknown> | null;
}

const RAW_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EMBEDDED_UUID_REGEX =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const HIDDEN_TECHNICAL_KEYS = new Set<string>([
  'id',
  'user_id',
  'client_id',
  'actor_id',
  'admin_id',
  'created_by',
  'updated_by',
  'verification_id',
  'pre_client_id',
  'pre_registered_client_id',
  'preclientid',
  'service_id',
  'appointment_id',
  'payment_id',
  'receipt_id',
  'archive_id',
  'conversation_id',
  'message_id',
  'notification_id',
  'backup_id',
  'job_id',
  'pendency_id',
  'review_id',
  'owner_user_id',
  'archived_by',
  'recipient_user_id',
  'source_record_id',
  'related_entity_id',
  'related_entity_type',
  'deduplication_key',
  'event_type',
  'event_key',
  'payload',
  'metadata',
  'created_at',
  'updated_at',
  'deleted_at',
  'read_at',
  'auto_read_at',
  'history',
  'appointments_history',
  'status_history',
  'otp_code',
  'whatsapp_dispatch_url',
  'whatsapp_message',
  'token',
  'token_hash',
  'encrypted_token',
  'allow_banned_phone_override',
]);

const PT_BR_FIELD_LABELS: Record<string, string> = {
  pre_client_code: 'Pré Clientes',
  pre_registered_code: 'Pré Clientes',
  booking_code: 'Código da reserva',
  new_booking_code: 'Novo código',
  old_booking_code: 'Código anterior',
  notification_code: 'Código do aviso',
  service_name: 'Serviço',
  service_snapshot_name: 'Serviço',
  client_name: 'Cliente',
  pre_client_name: 'Nome',
  full_name: 'Cliente',
  first_name: 'Nome',
  client_phone: 'Contato',
  phone: 'Contato',
  contact_channel: 'Canal',
  channel: 'Canal',
  instagram_handle: 'Instagram',
  origin: 'Origem',
  signup_origin: 'Origem',
  migrated_appointments_count: 'Agendamentos migrados',
  migrated_appointments: 'Agendamentos migrados',
  cancelled_future_appointments_count: 'Agendamentos futuros cancelados',
  cancelled_future_count: 'Agendamentos futuros cancelados',
  block_type: 'Tipo de bloqueio',
  moderation_action: 'Tipo de bloqueio',
  duration_days: 'Duração',
  remaining_days: 'Dias restantes',
  blocked_until: 'Bloqueado até',
  reason: 'Motivo',
  block_reason: 'Motivo',
  ban_reason: 'Motivo',
  cancellation_reason: 'Motivo do cancelamento',
  archive_reason: 'Motivo do arquivamento',
  violated_clause: 'Cláusula',
  clause_code: 'Cláusula',
  violated_clause_code: 'Cláusula',
  clause_title: 'Regra aplicada',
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
  remaining_amount: 'Saldo pendente',
  balance_due: 'Saldo restante',
  total_value: 'Valor total',
  method: 'Forma de pagamento',
  payment_method: 'Forma de pagamento',
  payment_type: 'Modalidade',
  receipt_code: 'Código do recibo',
  status: 'Situação',
  original_status: 'Situação anterior',
  previous_status: 'Situação anterior',
  new_status: 'Nova situação',
  justification: 'Observação da cliente',
  admin_note: 'Observação da equipe',
  notes: 'Anotações',
  cancelled_by: 'Cancelado por',
  slot_released: 'Vaga liberada na agenda',
  late_tolerance_minutes: 'Tolerância de atraso',
  delay_minutes: 'Atraso informado',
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
  expiry_minutes: 'Tempo de validade',
  registered_phone: 'WhatsApp cadastrado',
  client_email: 'E-mail da cliente',
  approved_manually: 'Aprovação manual',
  dispatch_mode: 'Modo de envio',
  verified_at: 'Confirmado em',
  ip_region: 'Origem do acesso',
  backup_file_name: 'Arquivo de backup',
  file_name: 'Arquivo',
  file_size_bytes: 'Tamanho do arquivo',
  records_count: 'Registros salvos',
  tables_count: 'Tabelas incluídas',
  pendency_type: 'Tipo de pendência',
  due_date: 'Vencimento',
};

const STATUS_TRANSLATIONS: Record<string, string> = {
  pending: 'Pendente',
  confirmed: 'Confirmado',
  in_progress: 'Em atendimento',
  completed: 'Concluído',
  cancelled: 'Cancelado',
  no_show: 'Não compareceu',
  suspended_late: 'Atraso em análise',
  late_rescheduled: 'Reagendado após atraso',
  rescheduled: 'Reagendado',
  paid: 'Pago',
  partial: 'Parcial',
  refunded: 'Estornado',
  active: 'Ativa',
  converted: 'Migrado para conta oficial',
  migrated: 'Migrado para conta oficial',
  blocked_temporary: 'Conta bloqueada temporariamente',
  blocked_indefinite: 'Conta bloqueada por tempo indeterminado',
  blocked: 'Conta bloqueada',
  unblocked: 'Conta ativa e desbloqueada',
  banned: 'Conta banida definitivamente',
  resolved: 'Resolvida',
  open: 'Em aberto',
  success: 'Concluído com sucesso',
  failed: 'Falhou',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  pix: 'PIX',
  credit_card: 'Cartão de Crédito',
  debit_card: 'Cartão de Débito',
  cash: 'Dinheiro',
  transfer: 'Transferência',
  card: 'Cartão',
};

const PAYMENT_TYPE_LABELS: Record<string, string> = {
  full: 'Pagamento integral',
  deposit: 'Sinal de reserva',
  remaining: 'Quitação do saldo',
  balance: 'Quitação do saldo',
};

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function isRawUuid(value: unknown): boolean {
  return typeof value === 'string' && RAW_UUID_REGEX.test(value.trim());
}

export function formatDateTimeManausPtBr(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  try {
    const parts = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Manaus',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(dt);
    const get = (type: string) =>
      parts.find((part) => part.type === type)?.value ?? '';
    return `${get('day')}/${get('month')}/${get('year')} às ${get('hour')}:${get('minute')}`;
  } catch {
    return iso;
  }
}

export function formatChannelPtBr(raw: unknown): string {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (normalized === 'instagram' || normalized === 'instagram_direct') {
    return 'Instagram';
  }
  if (normalized === 'whatsapp') {
    return 'WhatsApp';
  }
  if (normalized === 'gmail' || normalized === 'email') {
    return 'Gmail';
  }
  if (normalized === 'pwa_push' || normalized === 'push') {
    return 'Push no aplicativo';
  }
  return normalized ? String(raw).trim() : '—';
}

export function isPreRegistrationCreatedEvent(
  eventType?: string | null,
  metadata?: Record<string, unknown> | null,
): boolean {
  const evt = String(eventType ?? '').trim().toLowerCase();
  const meta = asObj(metadata);
  const status = String(meta.status ?? meta.pre_client_status ?? '')
    .trim()
    .toLowerCase();

  if (
    evt === 'pre_registration_created' ||
    evt === 'preregistration_created' ||
    evt === 'pre_client_created' ||
    evt === 'admin_pre_registration_created'
  ) {
    return true;
  }
  if (
    (evt.includes('pre_reg') || evt.includes('prereg') || evt.includes('pre_client')) &&
    !evt.includes('convert') &&
    !evt.includes('complete') &&
    !evt.includes('migrat') &&
    !evt.includes('delet') &&
    !evt.includes('cancel') &&
    status !== 'converted' &&
    status !== 'migrated'
  ) {
    return true;
  }
  return false;
}

export function isPreRegistrationConvertedEvent(
  eventType?: string | null,
  metadata?: Record<string, unknown> | null,
): boolean {
  const evt = String(eventType ?? '').trim().toLowerCase();
  const meta = asObj(metadata);
  const origin = String(meta.origin ?? meta.signup_origin ?? '')
    .trim()
    .toLowerCase();
  const status = String(meta.status ?? meta.pre_client_status ?? '')
    .trim()
    .toLowerCase();

  if (
    evt === 'pre_registration_converted' ||
    evt === 'preregistration_converted' ||
    evt === 'pre_registration_completed' ||
    evt === 'preregistration_completed' ||
    evt === 'client_signup_preregistration' ||
    evt === 'client_signup_via_preregistration_link'
  ) {
    return true;
  }
  if (origin === 'preregistration_link') return true;
  if (
    (evt.includes('pre_reg') || evt.includes('prereg')) &&
    (evt.includes('convert') ||
      evt.includes('complete') ||
      evt.includes('migrat') ||
      status === 'converted' ||
      status === 'migrated')
  ) {
    return true;
  }
  return false;
}

function isModerationBlockEvent(
  eventType?: string | null,
  metadata?: Record<string, unknown> | null,
): boolean {
  const evt = String(eventType ?? '').trim().toLowerCase();
  const meta = asObj(metadata);
  const action = String(
    meta.moderation_action ?? meta.action ?? meta.block_type ?? meta.account_status ?? '',
  )
    .trim()
    .toLowerCase();
  if (evt.includes('ban') || action === 'banned' || action === 'ban') {
    return false;
  }
  return (
    evt.includes('block') ||
    evt.includes('bloquei') ||
    action.includes('block') ||
    action === 'temporary' ||
    action === 'indefinite'
  );
}

function isModerationUnblockEvent(
  eventType?: string | null,
  metadata?: Record<string, unknown> | null,
): boolean {
  const evt = String(eventType ?? '').trim().toLowerCase();
  const meta = asObj(metadata);
  const action = String(meta.moderation_action ?? meta.action ?? '')
    .trim()
    .toLowerCase();
  return evt.includes('unblock') || evt.includes('desbloquei') || action === 'unblock';
}

function isModerationBanEvent(
  eventType?: string | null,
  metadata?: Record<string, unknown> | null,
): boolean {
  const evt = String(eventType ?? '').trim().toLowerCase();
  const meta = asObj(metadata);
  const action = String(
    meta.moderation_action ?? meta.action ?? meta.account_status ?? '',
  )
    .trim()
    .toLowerCase();
  return evt.includes('ban') || action === 'banned' || action === 'ban';
}

function isNormalClientSignupEvent(
  eventType?: string | null,
  metadata?: Record<string, unknown> | null,
): boolean {
  if (
    isPreRegistrationCreatedEvent(eventType, metadata) ||
    isPreRegistrationConvertedEvent(eventType, metadata)
  ) {
    return false;
  }
  const evt = String(eventType ?? '').trim().toLowerCase();
  const meta = asObj(metadata);
  const origin = String(meta.origin ?? meta.signup_origin ?? '')
    .trim()
    .toLowerCase();
  return (
    origin === 'normal' ||
    evt === 'client_signup' ||
    evt === 'client_signup_normal' ||
    evt === 'new_client_registered' ||
    evt.includes('signup_normal') ||
    evt.includes('new_client')
  );
}

/**
 * Garante que notificações de BLOQUEIO ou DESBLOQUEIO jamais exibam textos
 * falsos afirmando que a conta, conversas ou dados foram excluídos/apagados.
 */
export function sanitizeBlockNotificationText(
  text: string | null | undefined,
  eventType?: string | null,
  metadata?: Record<string, unknown> | null,
): string {
  const raw = String(text ?? '')
    .replace(EMBEDDED_UUID_REGEX, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!raw) return '';

  const isBlockOrUnblock =
    isModerationBlockEvent(eventType, metadata) ||
    isModerationUnblockEvent(eventType, metadata);
  if (!isBlockOrUnblock) {
    return raw.replace(/\s+&\s+/g, ' e ');
  }

  const falseDeletionSentenceRegex =
    /[^.!?]*(?:conta|dados|conversas|mensagens|informa[cç][õo]es|hist[oó]rico)[^.!?]*(?:exclu[ií]d[ao]s?|apagad[ao]s?|removid[ao]s?|eliminad[ao]s?)[^.!?]*[.!?]?/gi;

  const cleaned = raw
    .replace(falseDeletionSentenceRegex, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+&\s+/g, ' e ')
    .trim();

  if (cleaned) return cleaned;

  if (isModerationUnblockEvent(eventType, metadata)) {
    return 'A conta da cliente foi desbloqueada e o acesso à plataforma está liberado novamente.';
  }
  return 'O acesso da conta foi suspenso pela administração do estúdio. Os dados e o histórico permanecem preservados.';
}

function readFirstString(
  sources: readonly Record<string, unknown>[],
  ...keys: string[]
): string | null {
  for (const src of sources) {
    for (const key of keys) {
      const value = src[key];
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed && !isRawUuid(trimmed)) {
          return trimmed;
        }
      }
    }
  }
  return null;
}

function readFirstNumber(
  sources: readonly Record<string, unknown>[],
  ...keys: string[]
): number | null {
  for (const src of sources) {
    for (const key of keys) {
      const value = src[key];
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
      }
      if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
  }
  return null;
}

function computeDurationDays(
  sources: readonly Record<string, unknown>[],
): number | null {
  const explicit = readFirstNumber(
    sources,
    'duration_days',
    'days',
    'block_days',
    'remaining_days',
  );
  if (explicit !== null && explicit > 0) {
    return Math.max(1, Math.ceil(explicit));
  }
  const blockedUntil = readFirstString(sources, 'blocked_until');
  if (!blockedUntil) return null;
  const endMs = new Date(blockedUntil).getTime();
  if (Number.isNaN(endMs)) return null;
  const createdAt = readFirstString(sources, 'blocked_at', 'created_at');
  const startMs = createdAt ? new Date(createdAt).getTime() : Date.now();
  const baseMs = Number.isNaN(startMs) ? Date.now() : startMs;
  const diffDays = Math.ceil((endMs - baseMs) / (24 * 60 * 60 * 1000));
  return diffDays > 0 ? diffDays : 1;
}

export function resolvePreClientCode(
  notification: NotificationFormatContext | null | undefined,
  relatedData?: Record<string, unknown> | null,
): string | null {
  const meta = asObj(notification?.metadata);
  const related = asObj(relatedData);
  const preObj = asObj(
    related.pre_registered_client ?? related.pre_client ?? related.preregistration,
  );
  return readFirstString(
    [meta, preObj, related],
    'pre_client_code',
    'pre_registered_code',
    'reference_code',
  );
}

export function resolveNotificationStatusLabel(
  notification: NotificationFormatContext | null | undefined,
  relatedData?: Record<string, unknown> | null,
): string | null {
  if (!notification) return null;
  const meta = asObj(notification.metadata);
  const related = asObj(relatedData);
  const preObj = asObj(
    related.pre_registered_client ?? related.pre_client ?? related.preregistration,
  );
  const sources = [meta, preObj, related];

  if (isPreRegistrationCreatedEvent(notification.eventType, meta)) {
    const preStatus = String(
      preObj.status ?? meta.pre_client_status ?? meta.status ?? 'pending',
    )
      .trim()
      .toLowerCase();
    if (
      notification.isAutoResolved ||
      preStatus === 'converted' ||
      preStatus === 'migrated'
    ) {
      return 'Migrado para conta oficial';
    }
    return 'Aguardando migração para conta oficial';
  }

  if (isPreRegistrationConvertedEvent(notification.eventType, meta)) {
    return notification.isAutoResolved
      ? 'Resolvida automaticamente'
      : 'Migrado para conta oficial';
  }

  if (isNormalClientSignupEvent(notification.eventType, meta)) {
    return 'Cadastro concluído';
  }

  if (isModerationBanEvent(notification.eventType, meta)) {
    return 'Conta banida definitivamente';
  }

  if (isModerationUnblockEvent(notification.eventType, meta)) {
    return 'Conta ativa e desbloqueada';
  }

  if (isModerationBlockEvent(notification.eventType, meta)) {
    const blockKind = String(
      meta.block_type ?? meta.moderation_action ?? meta.account_status ?? '',
    )
      .trim()
      .toLowerCase();
    const hasUntil = Boolean(readFirstString(sources, 'blocked_until'));
    if (
      blockKind.includes('temp') ||
      blockKind.includes('custom') ||
      hasUntil
    ) {
      return 'Conta bloqueada temporariamente';
    }
    return 'Conta bloqueada por tempo indeterminado';
  }

  const rawStatus = readFirstString(sources, 'status');
  if (rawStatus) {
    const mapped = STATUS_TRANSLATIONS[rawStatus.toLowerCase()];
    if (mapped) return mapped;
  }

  return null;
}

export function resolveNotificationDisplayMessage(
  notification: NotificationFormatContext | null | undefined,
  relatedData?: Record<string, unknown> | null,
): string {
  if (!notification) return '';
  const meta = asObj(notification.metadata);
  const related = asObj(relatedData);
  const preObj = asObj(
    related.pre_registered_client ?? related.pre_client ?? related.preregistration,
  );
  const sources = [meta, preObj, related];

  if (isPreRegistrationCreatedEvent(notification.eventType, meta)) {
    const name =
      readFirstString(
        sources,
        'pre_client_name',
        'first_name',
        'client_name',
        'full_name',
      ) ?? 'Cliente';
    const channelRaw = readFirstString(sources, 'contact_channel', 'channel');
    const channelLabel = channelRaw ? formatChannelPtBr(channelRaw) : 'WhatsApp';
    return `Pré-cadastro de ${name} criado pelo canal ${channelLabel}. Pré-cadastro será excluído automaticamente após conversão para conta oficial.`;
  }

  const baseMessage = (notification.message || notification.summaryShort || '').trim();
  return sanitizeBlockNotificationText(baseMessage, notification.eventType, meta);
}

function formatGenericFieldValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (typeof value === 'string' && isRawUuid(value)) return '';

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
  if (typeof value === 'number' && lower === 'file_size_bytes') {
    if (value >= 1024 * 1024) {
      return `${(value / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
    }
    return `${Math.max(1, Math.round(value / 1024))} KB`;
  }
  if (typeof value === 'number' && (lower === 'duration_days' || lower === 'remaining_days')) {
    const n = Math.max(1, Math.ceil(value));
    return `${n} ${n === 1 ? 'dia' : 'dias'}`;
  }
  if (typeof value === 'number' && (lower.includes('duration') || lower.includes('tolerance') || lower.includes('delay_minutes') || lower === 'expiry_minutes')) {
    return `${value} min`;
  }
  if (typeof value === 'number' && lower === 'rating') {
    return `${value} / 5 estrelas`;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (lower === 'contact_channel' || lower === 'channel') {
      return formatChannelPtBr(trimmed);
    }
    if (lower === 'phone' || lower === 'client_phone' || lower === 'registered_phone') {
      return formatPhone(trimmed) || trimmed;
    }
    if (lower === 'origin' || lower === 'signup_origin') {
      if (trimmed.toLowerCase() === 'normal') return 'Cadastro normal';
      if (trimmed.toLowerCase() === 'preregistration_link') {
        return 'Link único de pré-cadastro';
      }
      return trimmed;
    }
    if (lower === 'block_type' || lower === 'moderation_action') {
      const v = trimmed.toLowerCase();
      if (v.includes('temp') || v.includes('custom')) {
        return 'Temporário (personalizado)';
      }
      if (v.includes('indef')) return 'Tempo indeterminado';
      if (v === 'unblock') return 'Desbloqueio';
      if (v.includes('ban')) return 'Banimento definitivo';
    }
    if (lower.includes('status')) {
      return STATUS_TRANSLATIONS[trimmed.toLowerCase()] ?? trimmed;
    }
    if (lower === 'period') {
      const normalized = trimmed.toLowerCase();
      if (normalized === 'morning' || normalized === 'manha' || normalized === 'manhã') {
        return 'Manhã';
      }
      if (normalized === 'afternoon' || normalized === 'tarde') {
        return 'Tarde';
      }
      if (normalized === 'evening' || normalized === 'night' || normalized === 'noite') {
        return 'Noite';
      }
      return trimmed;
    }
    if (lower === 'method' || lower === 'payment_method') {
      return PAYMENT_METHOD_LABELS[trimmed.toLowerCase()] ?? trimmed;
    }
    if (lower === 'payment_type') {
      return PAYMENT_TYPE_LABELS[trimmed.toLowerCase()] ?? trimmed;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return formatDateBR(trimmed);
    }
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
      return formatTimeShort(trimmed);
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
      return formatDateTimeManausPtBr(trimmed);
    }
    return trimmed
      .replace(EMBEDDED_UUID_REGEX, '')
      .replace(/\s+&\s+/g, ' e ')
      .trim();
  }
  if (typeof value === 'number') {
    return String(value);
  }
  return '';
}

function pushUniqueEntry(
  entries: FormattedMetadataEntry[],
  seenLabels: Set<string>,
  entry: FormattedMetadataEntry,
): void {
  const cleanValue = entry.value.trim();
  if (!cleanValue || cleanValue === '—' || isRawUuid(cleanValue)) return;
  const key = entry.label.trim().toLowerCase();
  if (seenLabels.has(key)) return;
  seenLabels.add(key);
  entries.push({ ...entry, value: cleanValue });
}

/**
 * Formatador central profissional de metadados de notificações (Admin e Cliente).
 * Garante 100% português claro, zero UUID cru, zero chave técnica em inglês
 * (como "Pre clientid") e formatação pt-BR para datas, horários e moeda.
 */
export function formatNotificationMetadataEntries(
  notification: NotificationFormatContext | null | undefined,
  relatedData?: Record<string, unknown> | null,
  extraSkipKeys: readonly string[] = [],
): FormattedMetadataEntry[] {
  if (!notification) return [];
  const meta = asObj(notification.metadata);
  const related = asObj(relatedData);
  const preObj = asObj(
    related.pre_registered_client ?? related.pre_client ?? related.preregistration,
  );
  const clientObj = asObj(related.client);
  const sources = [meta, preObj, clientObj, related];

  const entries: FormattedMetadataEntry[] = [];
  const seenLabels = new Set<string>();
  const skip = new Set<string>([
    ...HIDDEN_TECHNICAL_KEYS,
    ...extraSkipKeys.map((k) => k.toLowerCase()),
  ]);

  const preCode = resolvePreClientCode(notification, related);
  const statusLabel = resolveNotificationStatusLabel(notification, related);

  // 1) Pré-cadastro criado
  if (isPreRegistrationCreatedEvent(notification.eventType, meta)) {
    if (statusLabel && !skip.has('status')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Situação',
        value: statusLabel,
      });
    }
    if (preCode && !skip.has('pre_client_code')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Pré Clientes',
        value: preCode,
        mono: true,
        gold: true,
      });
    }
    const name = readFirstString(
      sources,
      'pre_client_name',
      'first_name',
      'client_name',
      'full_name',
    );
    if (name && !skip.has('first_name') && !skip.has('client_name')) {
      pushUniqueEntry(entries, seenLabels, { label: 'Nome', value: name });
    }
    const channelRaw = readFirstString(sources, 'contact_channel', 'channel');
    if (channelRaw && !skip.has('contact_channel') && !skip.has('channel')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Canal',
        value: formatChannelPtBr(channelRaw),
      });
    }
    const phone = readFirstString(sources, 'phone', 'client_phone');
    if (!skip.has('phone') && !skip.has('client_phone')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Contato',
        value: phone
          ? formatPhone(phone) || phone
          : channelRaw?.toLowerCase() === 'instagram'
            ? 'Instagram Direct (telefone será informado no link único)'
            : '',
        mono: Boolean(phone),
      });
    }
    return entries;
  }

  // 2) Pré-cadastro convertido para conta oficial
  if (isPreRegistrationConvertedEvent(notification.eventType, meta)) {
    if (statusLabel && !skip.has('status')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Situação',
        value: statusLabel,
      });
    }
    if (preCode && !skip.has('pre_client_code')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Pré Clientes',
        value: preCode,
        mono: true,
        gold: true,
      });
    }
    const clientName = readFirstString(
      sources,
      'client_name',
      'full_name',
      'pre_client_name',
      'first_name',
    );
    if (clientName && !skip.has('client_name') && !skip.has('full_name')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Cliente',
        value: clientName,
      });
    }
    const migrated = readFirstNumber(
      sources,
      'migrated_appointments_count',
      'migrated_appointments',
    );
    if (migrated !== null && !skip.has('migrated_appointments_count')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Agendamentos migrados',
        value: String(Math.max(0, Math.floor(migrated))),
        mono: true,
      });
    }
    return entries;
  }

  // 3) Cadastro normal de cliente
  if (isNormalClientSignupEvent(notification.eventType, meta)) {
    if (statusLabel && !skip.has('status')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Situação',
        value: statusLabel,
      });
    }
    const clientName = readFirstString(sources, 'client_name', 'full_name', 'first_name');
    if (clientName && !skip.has('client_name') && !skip.has('full_name')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Cliente',
        value: clientName,
      });
    }
    if (!skip.has('origin')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Origem',
        value: 'Cadastro normal',
      });
    }
    return entries;
  }

  // 4) Moderação de conta (Bloqueio temporário, indeterminado, desbloqueio, banimento)
  if (
    isModerationBlockEvent(notification.eventType, meta) ||
    isModerationUnblockEvent(notification.eventType, meta) ||
    isModerationBanEvent(notification.eventType, meta)
  ) {
    if (statusLabel && !skip.has('status')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Situação',
        value: statusLabel,
      });
    }
    const clientName = readFirstString(
      sources,
      'client_name',
      'full_name',
      'anonymized_label',
    );
    if (clientName && !skip.has('client_name') && !skip.has('full_name')) {
      pushUniqueEntry(entries, seenLabels, {
        label: 'Cliente',
        value: clientName,
      });
    }

    if (isModerationBlockEvent(notification.eventType, meta)) {
      const blockedUntil = readFirstString(sources, 'blocked_until');
      const blockKindRaw = String(
        meta.block_type ?? meta.moderation_action ?? meta.account_status ?? '',
      )
        .trim()
        .toLowerCase();
      const isTemporary =
        blockKindRaw.includes('temp') ||
        blockKindRaw.includes('custom') ||
        Boolean(blockedUntil);

      if (!skip.has('block_type')) {
        pushUniqueEntry(entries, seenLabels, {
          label: 'Tipo de bloqueio',
          value: isTemporary
            ? 'Temporário (personalizado)'
            : 'Tempo indeterminado',
        });
      }

      if (isTemporary) {
        const durationDays = computeDurationDays(sources);
        if (durationDays !== null && !skip.has('duration_days')) {
          pushUniqueEntry(entries, seenLabels, {
            label: 'Duração',
            value: `${durationDays} ${durationDays === 1 ? 'dia' : 'dias'}`,
            mono: true,
          });
        }
        if (blockedUntil && !skip.has('blocked_until')) {
          pushUniqueEntry(entries, seenLabels, {
            label: 'Bloqueado até',
            value: formatDateTimeManausPtBr(blockedUntil),
            mono: true,
          });
        }
      }

      const reason = sanitizeBlockNotificationText(
        readFirstString(sources, 'reason', 'block_reason', 'clause_title'),
        notification.eventType,
        meta,
      );
      if (reason && !skip.has('reason')) {
        pushUniqueEntry(entries, seenLabels, {
          label: 'Motivo',
          value: reason,
        });
      }

      const clause = readFirstString(
        sources,
        'violated_clause',
        'clause_code',
        'violated_clause_code',
      );
      if (clause && !skip.has('violated_clause') && !skip.has('clause_code')) {
        pushUniqueEntry(entries, seenLabels, {
          label: 'Cláusula',
          value: clause,
          mono: true,
          gold: true,
        });
      }

      const cancelledFuture = readFirstNumber(
        sources,
        'cancelled_future_appointments_count',
        'cancelled_future_count',
      );
      if (
        cancelledFuture !== null &&
        !skip.has('cancelled_future_appointments_count')
      ) {
        pushUniqueEntry(entries, seenLabels, {
          label: 'Agendamentos futuros cancelados',
          value: String(Math.max(0, Math.floor(cancelledFuture))),
          mono: true,
        });
      }
      return entries;
    }

    if (isModerationBanEvent(notification.eventType, meta)) {
      const reason = readFirstString(sources, 'reason', 'ban_reason', 'clause_title');
      if (reason && !skip.has('reason')) {
        pushUniqueEntry(entries, seenLabels, { label: 'Motivo', value: reason });
      }
      const clause = readFirstString(
        sources,
        'violated_clause',
        'clause_code',
        'violated_clause_code',
      );
      if (clause && !skip.has('violated_clause') && !skip.has('clause_code')) {
        pushUniqueEntry(entries, seenLabels, {
          label: 'Cláusula',
          value: clause,
          mono: true,
          gold: true,
        });
      }
      return entries;
    }

    // Desbloqueio
    return entries;
  }

  // 5) Demais tipos (Agendamentos, Pendências, Atrasos, Pagamentos, Avaliações, Backups)
  if (preCode && !skip.has('pre_client_code')) {
    pushUniqueEntry(entries, seenLabels, {
      label: 'Pré Clientes',
      value: preCode,
      mono: true,
      gold: true,
    });
  }

  for (const [rawKey, rawValue] of Object.entries(meta)) {
    const keyLower = rawKey.toLowerCase();
    if (skip.has(keyLower)) continue;
    if (keyLower.endsWith('_id') || keyLower.endsWith('id') && keyLower.includes('client')) {
      continue;
    }
    if (rawValue === null || rawValue === undefined || rawValue === '') continue;
    if (typeof rawValue === 'object') continue;
    if (isRawUuid(rawValue)) continue;

    // Nunca expõe chaves desconhecidas em inglês técnico sem mapeamento explícito
    const mappedLabel = PT_BR_FIELD_LABELS[keyLower];
    if (!mappedLabel) continue;

    const formatted = formatGenericFieldValue(keyLower, rawValue);
    if (!formatted) continue;

    pushUniqueEntry(entries, seenLabels, {
      label: mappedLabel,
      value: formatted,
      mono:
        keyLower.includes('code') ||
        keyLower.includes('date') ||
        keyLower.includes('time') ||
        keyLower.includes('price') ||
        keyLower.includes('amount'),
      gold: keyLower === 'pre_client_code' || keyLower === 'booking_code',
    });
  }

  return entries;
}
