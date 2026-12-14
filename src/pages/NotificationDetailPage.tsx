import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Bell,
  Calendar,
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  Clock,
  ClockAlert,
  Loader2,
  MessageCircle,
  MessageSquare,
  Package,
  ReceiptText,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  UserCheck,
  Wallet,
  XCircle,
} from 'lucide-react';
import { PaymentReceiptModal } from '../components/common/PaymentReceiptModal';
import {
  loadNotificationDetail,
  type NotificationDetailResult,
} from '../services/notificationsService';
import type {
  PaymentMethod,
  PaymentStatus,
  PaymentType,
} from '../types/database';
import type { AppNavId } from '../types/layout';
import {
  classifyNotificationDetailKind,
  formatManausDateTimeBR,
  formatPayloadEntries,
  getNotificationCategoryLabel,
  getNotificationSeverityMeta,
  translatePaymentMethod,
  translatePaymentType,
  translatePeriodLabel,
  translateStatusLabel,
  type NotificationDetailKind,
} from '../utils/archivesNotifications';
import { formatPriceBRL } from '../utils/catalog';
import type { ReceiptFallbackInput } from '../utils/receiptFormatting';
import { formatDateBR, formatTimeShort } from '../utils/scheduling';
import {
  buildWhatsappUrl,
  openExternalMessengerLink,
} from '../utils/whatsapp';
import { prepareAdminWhatsappVerificationSend } from '../services/whatsappVerificationService';
import { toast } from '../utils/toastBus';
import {
  formatPhoneDisplayBR,
  getDispatchModeLabel,
  getVerificationStatusLabel,
  type WhatsappOtpDispatchMode,
  type WhatsappVerificationStatus,
} from '../utils/whatsappVerification';

export interface NotificationDetailPageProps {
  readonly isStaff: boolean;
  readonly sessionToken?: string | null;
  readonly notificationId: string;
  readonly backLabel?: string;
  readonly onBack: () => void;
  readonly onNavigateSlot: (slotId: AppNavId) => void;
  readonly onOpenArchiveRecord?: (archiveId?: string | null) => void;
  readonly onOpenConversation?: (conversationId?: string | null) => void;
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readStr(
  sources: ReadonlyArray<Record<string, unknown>>,
  ...keys: string[]
): string | null {
  for (const src of sources) {
    for (const key of keys) {
      const v = src[key];
      if (typeof v === 'string' && v.trim().length > 0) return v.trim();
    }
  }
  return null;
}

function readNum(
  sources: ReadonlyArray<Record<string, unknown>>,
  ...keys: string[]
): number | null {
  for (const src of sources) {
    for (const key of keys) {
      const v = src[key];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && v.trim().length > 0) {
        const parsed = Number(v);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
  }
  return null;
}

function readBool(
  sources: ReadonlyArray<Record<string, unknown>>,
  ...keys: string[]
): boolean | null {
  for (const src of sources) {
    for (const key of keys) {
      if (typeof src[key] === 'boolean') return src[key] as boolean;
    }
  }
  return null;
}

function parsePaymentMethod(raw: string | null): PaymentMethod {
  if (raw === 'cash' || raw === 'card' || raw === 'pix') return raw;
  return 'pix';
}

function parsePaymentType(raw: string | null): PaymentType {
  if (raw === 'partial' || raw === 'deposit' || raw === 'full') return raw;
  return 'full';
}

function parsePaymentStatus(raw: string | null): PaymentStatus {
  if (raw === 'pending' || raw === 'refunded' || raw === 'paid') return raw;
  return 'paid';
}

function renderKindHeroIcon(kind: NotificationDetailKind) {
  switch (kind) {
    case 'whatsapp_login_code':
      return <MessageCircle size={20} className="text-emerald-300" aria-hidden="true" />;
    case 'whatsapp_verification':
      return <ShieldCheck size={20} className="text-mq-gold" aria-hidden="true" />;
    case 'direct_message':
      return <MessageSquare size={20} className="text-mq-gold" aria-hidden="true" />;
    case 'account_moderation':
      return <ShieldAlert size={20} className="text-amber-300" aria-hidden="true" />;
    case 'preregistration':
      return <UserCheck size={20} className="text-emerald-300" aria-hidden="true" />;
    case 'pendency':
      return <ClockAlert size={20} className="text-amber-300" aria-hidden="true" />;
    case 'new_booking':
      return <CalendarCheck size={20} className="text-emerald-300" aria-hidden="true" />;
    case 'cancellation':
      return <XCircle size={20} className="text-red-300" aria-hidden="true" />;
    case 'reschedule':
      return <CalendarClock size={20} className="text-sky-300" aria-hidden="true" />;
    case 'late_renewal':
      return <ClockAlert size={20} className="text-amber-300" aria-hidden="true" />;
    case 'payment_receipt':
      return <ReceiptText size={20} className="text-mq-gold" aria-hidden="true" />;
    case 'inventory_low_stock':
      return <Package size={20} className="text-amber-300" aria-hidden="true" />;
    case 'review_loyalty':
      return <Sparkles size={20} className="text-mq-gold" aria-hidden="true" />;
    case 'archive_lgpd':
      return <Archive size={20} className="text-mq-gold" aria-hidden="true" />;
    default:
      return <Bell size={20} className="text-mq-gold" aria-hidden="true" />;
  }
}

interface DetailTileProps {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
  readonly gold?: boolean;
}

function DetailTile({ label, value, mono = false, gold = false }: DetailTileProps) {
  return (
    <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
      <p className="text-[11px] text-mq-muted">{label}</p>
      <p
        className={`mt-0.5 break-words text-sm font-semibold ${
          gold ? 'text-mq-gold' : 'text-mq-white'
        } ${mono ? 'font-mono tabular-nums' : ''}`}
      >
        {value}
      </p>
    </div>
  );
}

export function NotificationDetailPage({
  isStaff,
  sessionToken = null,
  notificationId,
  backLabel = 'Voltar',
  onBack,
  onNavigateSlot,
  onOpenArchiveRecord,
  onOpenConversation,
}: NotificationDetailPageProps) {
  const [detail, setDetail] = useState<NotificationDetailResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [receiptModalOpen, setReceiptModalOpen] = useState<boolean>(false);
  const [sendingVerificationCode, setSendingVerificationCode] =
    useState<boolean>(false);

  const fetchDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await loadNotificationDetail(
        { isStaff, sessionToken },
        notificationId,
      );
      if (!response.ok || !response.notification) {
        setError(
          response.message || 'Notificação não encontrada ou indisponível.',
        );
        setDetail(null);
      } else {
        setDetail(response);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar os detalhes da notificação.',
      );
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [isStaff, notificationId, sessionToken]);

  useEffect(() => {
    void fetchDetail();
  }, [fetchDetail]);

  const notification = detail?.notification ?? null;
  const related = useMemo(() => asObj(detail?.relatedData), [detail?.relatedData]);
  const meta = useMemo(() => asObj(notification?.metadata), [notification?.metadata]);
  const appointment = useMemo(() => asObj(related.appointment), [related]);
  const clientObj = useMemo(() => asObj(related.client), [related]);
  const paymentObj = useMemo(() => asObj(related.payment), [related]);
  const receiptObj = useMemo(() => asObj(related.receipt), [related]);
  const renewalObj = useMemo(() => asObj(related.renewal_request), [related]);
  const archiveObj = useMemo(() => asObj(related.archive), [related]);
  const inventoryObj = useMemo(() => asObj(related.product ?? related.inventory), [related]);
  const reviewObj = useMemo(() => asObj(related.review ?? related.loyalty), [related]);
  const verificationObj = useMemo(() => asObj(related.verification), [related]);

  const sources = useMemo(
    () => [
      appointment,
      paymentObj,
      receiptObj,
      renewalObj,
      archiveObj,
      inventoryObj,
      reviewObj,
      verificationObj,
      clientObj,
      related,
      meta,
    ],
    [
      appointment,
      archiveObj,
      clientObj,
      inventoryObj,
      meta,
      paymentObj,
      receiptObj,
      related,
      renewalObj,
      reviewObj,
      verificationObj,
    ],
  );

  const kind: NotificationDetailKind = useMemo(() => {
    if (!notification) return 'general';
    return classifyNotificationDetailKind(
      notification.eventType,
      notification.category,
    );
  }, [notification]);

  const receiptCandidate = useMemo<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(() => {
    if (!notification) return null;
    const hasPaymentSignal =
      kind === 'payment_receipt' ||
      Boolean(readStr(sources, 'receipt_code', 'payment_id')) ||
      (detail?.availableActions ?? []).includes('open_receipt');
    if (!hasPaymentSignal) return null;

    const paymentId =
      readStr([paymentObj, receiptObj, meta], 'id', 'payment_id') ??
      (notification.relatedEntityType === 'payment' && notification.relatedEntityId
        ? notification.relatedEntityId
        : `preview-notif-${notification.id}`);

    const amountPaid = readNum(sources, 'amount_paid', 'amount') ?? 0;
    const amountPending = readNum(sources, 'amount_pending', 'balance_due') ?? 0;
    const totalServiceValue =
      readNum(sources, 'total_service_value', 'price', 'price_snapshot') ??
      amountPaid + amountPending;

    return {
      paymentId,
      fallback: {
        paymentId,
        appointmentId:
          readStr([appointment, meta], 'id', 'appointment_id') ?? null,
        clientName:
          readStr(sources, 'client_name', 'full_name', 'first_name') ?? 'Cliente',
        clientPhone: readStr([clientObj, meta], 'phone', 'client_phone'),
        serviceName:
          readStr(sources, 'service_name', 'service_snapshot_name') ??
          'Atendimento',
        appointmentDate: readStr(sources, 'scheduled_date', 'appointment_date'),
        appointmentTime: readStr(sources, 'start_time'),
        bookingCode: readStr(sources, 'booking_code', 'new_booking_code'),
        paymentMethod: parsePaymentMethod(
          readStr([paymentObj, meta], 'method', 'payment_method'),
        ),
        paymentType: parsePaymentType(
          readStr([paymentObj, meta], 'payment_type'),
        ),
        paymentStatus: parsePaymentStatus(
          readStr([paymentObj, meta], 'status'),
        ),
        amountPaid,
        amountPending,
        totalServiceValue,
        notes: notification.message,
        paidAt: notification.createdAt,
      },
    };
  }, [
    appointment,
    clientObj,
    detail?.availableActions,
    kind,
    meta,
    notification,
    paymentObj,
    receiptObj,
    sources,
  ]);

  const extraHumanEntries = useMemo(() => {
    if (!notification) return [];
    const skipForStructured =
      kind === 'general'
        ? []
        : [
            'booking_code',
            'new_booking_code',
            'service_name',
            'service_snapshot_name',
            'client_name',
            'full_name',
            'scheduled_date',
            'appointment_date',
            'start_time',
            'end_time',
            'old_date',
            'old_start_time',
            'new_date',
            'new_start_time',
            'period',
            'price',
            'price_snapshot',
            'status',
            'method',
            'payment_method',
            'payment_type',
            'amount_paid',
            'amount_pending',
            'receipt_code',
            'cancellation_reason',
            'cancelled_by',
            'slot_released',
            'justification',
            'admin_note',
            'late_tolerance_minutes',
            'product_name',
            'current_quantity',
            'min_quantity',
            'rating',
            'comment',
            'anonymized_label',
            'archive_reason',
            'total_appointments',
            'total_financial',
            'otp_code',
            'request_ref',
            'expires_at',
            'expires_in_minutes',
            'whatsapp_dispatch_url',
            'whatsapp_message',
            'client_phone',
            'client_email',
            'phone',
            'expiry_minutes',
            'verified_at',
            'approved_manually',
          ];
    return formatPayloadEntries(notification.metadata, skipForStructured);
  }, [kind, notification]);

  const actionsSet = useMemo(
    () => new Set(detail?.availableActions ?? []),
    [detail?.availableActions],
  );

  const clientPhoneForWhatsapp = useMemo(
    () => readStr([clientObj, meta], 'phone', 'client_phone'),
    [clientObj, meta],
  );

  const whatsappHref = useMemo(() => {
    if (!isStaff || !notification) return null;
    const directDispatchUrl = readStr(sources, 'whatsapp_dispatch_url');
    if (
      kind === 'whatsapp_login_code' &&
      directDispatchUrl &&
      directDispatchUrl.startsWith('https://wa.me/')
    ) {
      return directDispatchUrl;
    }
    if (!clientPhoneForWhatsapp) return null;
    const clientName =
      readStr(sources, 'client_name', 'full_name', 'first_name') ?? 'cliente';
    if (kind === 'whatsapp_login_code') {
      const otpCodeMeta = readStr(sources, 'otp_code');
      const requestRefMeta = readStr(sources, 'request_ref');
      if (otpCodeMeta) {
        return buildWhatsappUrl(
          clientPhoneForWhatsapp,
          `Olá, ${clientName}! Seu código de confirmação de login no app Mariane Quintiliano — Nail Designer é: *${otpCodeMeta}*${requestRefMeta ? ` (Ref. ${requestRefMeta})` : ''}. Válido por 10 minutos.`,
        );
      }
    }
    return buildWhatsappUrl(
      clientPhoneForWhatsapp,
      `Olá ${clientName}, sobre a atualização "${notification.title}" no estúdio Mariane Quintiliano — Nail Designer.`,
    );
  }, [clientPhoneForWhatsapp, isStaff, kind, notification, sources]);

  const archiveTargetId = useMemo(
    () =>
      readStr([archiveObj, meta], 'id', 'archive_id') ??
      (notification?.relatedEntityType === 'archive'
        ? notification.relatedEntityId
        : null),
    [archiveObj, meta, notification],
  );

  const handleOpenArchive = () => {
    if (onOpenArchiveRecord) {
      onOpenArchiveRecord(archiveTargetId);
    } else {
      onNavigateSlot('arquivos');
    }
  };

  // Campos reutilizados nas visualizações adaptativas
  const serviceName =
    readStr(sources, 'service_name', 'service_snapshot_name') ?? null;
  const clientName =
    readStr(sources, 'client_name', 'full_name', 'first_name') ?? null;
  const bookingCode =
    readStr(sources, 'new_booking_code', 'booking_code') ?? null;
  const scheduledDate = readStr(sources, 'scheduled_date', 'appointment_date');
  const startTime = readStr(sources, 'start_time');
  const endTime = readStr(sources, 'end_time');
  const periodRaw = readStr(sources, 'period');
  const priceVal = readNum(sources, 'price', 'price_snapshot');
  const statusRaw = readStr([appointment, renewalObj, paymentObj, meta], 'status');
  const lateTolerance = readNum(sources, 'late_tolerance_minutes') ?? 15;

  return (
    <section
      data-testid="notification-detail-page"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Topo fixo com botão Voltar inteligente */}
      <header className="shrink-0 border-b border-mq-border bg-mq-charcoal px-3 py-2.5 sm:px-5 sm:py-3">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-3">
          <button
            type="button"
            data-testid="notification-detail-back"
            onClick={onBack}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span className="truncate">{backLabel}</span>
          </button>

          {notification && (
            <div className="flex items-center gap-1.5">
              <span className="hidden rounded-md border border-mq-border bg-mq-black px-2 py-0.5 text-[10px] font-medium text-mq-muted sm:inline-flex">
                {getNotificationCategoryLabel(
                  notification.category,
                  notification.eventType,
                )}
              </span>
              <span
                className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                  getNotificationSeverityMeta(notification.severity).badgeClass
                }`}
              >
                {getNotificationSeverityMeta(notification.severity).label}
              </span>
            </div>
          )}
        </div>
      </header>

      {/* Corpo com rolagem isolada */}
      <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5 sm:py-5">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
          {loading ? (
            <div className="space-y-3">
              <div className="h-28 animate-pulse rounded-xl border border-mq-border bg-mq-charcoal/70" />
              <div className="h-44 animate-pulse rounded-xl border border-mq-border bg-mq-charcoal/70" />
            </div>
          ) : error || !notification ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal px-6 py-12 text-center">
              <Bell size={28} className="text-mq-gold/70" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-mq-white">
                {error || 'Notificação indisponível'}
              </p>
              <button
                type="button"
                onClick={onBack}
                className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black"
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Voltar</span>
              </button>
            </div>
          ) : (
            <>
              {/* Bloco principal: Ícone, Título, Data/Hora Manaus, Status de Leitura e Mensagem Completa */}
              <div className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
                <div className="flex items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-mq-gold/45 bg-mq-black">
                    {renderKindHeroIcon(kind)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <h1 className="font-display text-lg font-semibold leading-snug text-mq-white sm:text-xl">
                      {notification.title}
                    </h1>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-mq-muted">
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Clock size={12} className="text-mq-gold" aria-hidden="true" />
                        Recebida em {formatManausDateTimeBR(notification.createdAt)}
                      </span>
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <CheckCircle2 size={12} aria-hidden="true" />
                        {notification.readAt
                          ? `Lida em ${formatManausDateTimeBR(notification.readAt)}`
                          : 'Marcada como lida agora'}
                      </span>
                    </div>
                  </div>
                </div>

                <p className="mt-4 rounded-lg border border-mq-border/80 bg-mq-black px-4 py-3 text-sm leading-relaxed text-mq-white/95">
                  {notification.message}
                </p>
              </div>

              {/* Painel Adaptativo por Tipo de Evento (9 cenários humanos) */}

              {/* 1. Novo Agendamento */}
              {kind === 'new_booking' && (
                <div className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-mq-gold">
                    Detalhes do Agendamento
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {serviceName && (
                      <DetailTile label="Serviço" value={serviceName} />
                    )}
                    {clientName && (
                      <DetailTile label="Cliente" value={clientName} />
                    )}
                    {isStaff && clientPhoneForWhatsapp && (
                      <DetailTile
                        label="Contato"
                        value={clientPhoneForWhatsapp}
                        mono
                      />
                    )}
                    {scheduledDate && (
                      <DetailTile
                        label="Data e Horário"
                        value={
                          startTime
                            ? endTime
                              ? `${formatDateBR(scheduledDate)} · ${formatTimeShort(startTime)} às ${formatTimeShort(endTime)}`
                              : `${formatDateBR(scheduledDate)} às ${formatTimeShort(startTime)}`
                            : formatDateBR(scheduledDate)
                        }
                        mono
                      />
                    )}
                    {periodRaw && (
                      <DetailTile
                        label="Turno"
                        value={translatePeriodLabel(periodRaw)}
                      />
                    )}
                    {bookingCode && (
                      <DetailTile
                        label="Código da reserva"
                        value={bookingCode}
                        mono
                        gold
                      />
                    )}
                    {priceVal !== null && (
                      <DetailTile
                        label="Valor do serviço"
                        value={formatPriceBRL(priceVal)}
                        mono
                        gold
                      />
                    )}
                    {statusRaw && (
                      <DetailTile
                        label="Status atual"
                        value={translateStatusLabel(statusRaw)}
                      />
                    )}
                    <DetailTile
                      label="Tolerância de atraso"
                      value={`Até ${lateTolerance} minutos`}
                    />
                  </div>
                </div>
              )}

              {/* 2. Cancelamento / Falta / Prazo perdido */}
              {kind === 'cancellation' && (
                <div className="rounded-xl border border-red-400/35 bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-red-300">
                    Resumo do Cancelamento ou Falta
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {serviceName && (
                      <DetailTile label="Serviço" value={serviceName} />
                    )}
                    {clientName && (
                      <DetailTile label="Cliente" value={clientName} />
                    )}
                    {scheduledDate && (
                      <DetailTile
                        label="Atendimento previsto"
                        value={`${formatDateBR(scheduledDate)}${startTime ? ` às ${formatTimeShort(startTime)}` : ''}`}
                        mono
                      />
                    )}
                    {bookingCode && (
                      <DetailTile
                        label="Código da reserva"
                        value={bookingCode}
                        mono
                        gold
                      />
                    )}
                    <DetailTile
                      label="Cancelado por"
                      value={
                        readStr(sources, 'cancelled_by') ??
                        (notification.eventType.includes('admin')
                          ? 'Equipe do estúdio'
                          : 'Cliente')
                      }
                    />
                    <DetailTile
                      label="Status"
                      value={translateStatusLabel(
                        statusRaw ?? notification.eventType,
                      )}
                    />
                  </div>
                  {readStr(sources, 'cancellation_reason', 'reason') && (
                    <div className="mt-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">
                        Motivo registrado
                      </p>
                      <p className="mt-0.5 text-sm text-mq-white">
                        {readStr(sources, 'cancellation_reason', 'reason')}
                      </p>
                    </div>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-mq-muted">
                    {readBool(sources, 'slot_released') !== false && (
                      <span className="inline-flex items-center gap-1.5 text-emerald-300">
                        <CheckCircle2 size={14} aria-hidden="true" />
                        Horário liberado automaticamente na agenda
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1.5 text-mq-gold">
                      <Archive size={14} aria-hidden="true" />
                      Registro preservado em Arquivos
                    </span>
                  </div>
                </div>
              )}

              {/* 3. Reagendamento — Comparativo Visual */}
              {kind === 'reschedule' && (
                <div className="rounded-xl border border-sky-400/35 bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-sky-300">
                    Comparativo do Reagendamento
                  </h2>
                  <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-[1fr_auto_1fr]">
                    <div className="rounded-xl border border-mq-border bg-mq-black p-3.5">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-mq-muted">
                        Horário Anterior
                      </p>
                      <p className="mt-1 font-mono text-sm font-semibold text-mq-white/75 line-through tabular-nums">
                        {readStr(sources, 'old_date')
                          ? `${formatDateBR(readStr(sources, 'old_date')!)} ${
                              readStr(sources, 'old_start_time')
                                ? `às ${formatTimeShort(readStr(sources, 'old_start_time')!)}`
                                : ''
                            }`
                          : 'Horário anterior substituído'}
                      </p>
                    </div>

                    <div className="flex justify-center text-mq-gold">
                      <ArrowRight
                        size={20}
                        className="rotate-90 sm:rotate-0"
                        aria-hidden="true"
                      />
                    </div>

                    <div className="rounded-xl border border-mq-gold/60 bg-mq-gold/10 p-3.5">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-mq-gold">
                        Novo Horário Confirmado
                      </p>
                      <p className="mt-1 font-mono text-sm font-bold text-mq-white tabular-nums">
                        {readStr(sources, 'new_date', 'scheduled_date')
                          ? `${formatDateBR(
                              readStr(sources, 'new_date', 'scheduled_date')!,
                            )}${
                              readStr(sources, 'new_start_time', 'start_time')
                                ? ` às ${formatTimeShort(
                                    readStr(
                                      sources,
                                      'new_start_time',
                                      'start_time',
                                    )!,
                                  )}`
                                : ''
                            }`
                          : 'Confirmado na agenda'}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {serviceName && (
                      <DetailTile label="Serviço" value={serviceName} />
                    )}
                    {clientName && (
                      <DetailTile label="Cliente" value={clientName} />
                    )}
                    {bookingCode && (
                      <DetailTile
                        label="Novo código"
                        value={bookingCode}
                        mono
                        gold
                      />
                    )}
                  </div>
                </div>
              )}

              {/* 4. Suspensão por Atraso e Renovação */}
              {kind === 'late_renewal' && (
                <div className="rounded-xl border border-amber-400/40 bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-amber-300">
                    Atraso e Solicitação de Renovação
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {serviceName && (
                      <DetailTile label="Serviço" value={serviceName} />
                    )}
                    {clientName && (
                      <DetailTile label="Cliente" value={clientName} />
                    )}
                    {scheduledDate && (
                      <DetailTile
                        label="Horário original"
                        value={`${formatDateBR(scheduledDate)}${startTime ? ` às ${formatTimeShort(startTime)}` : ''}`}
                        mono
                      />
                    )}
                    <DetailTile
                      label="Regra de tolerância"
                      value={`Limite de ${lateTolerance} minutos`}
                    />
                    <DetailTile
                      label="Situação da solicitação"
                      value={translateStatusLabel(
                        readStr([renewalObj, meta], 'status') ?? statusRaw ?? 'pending',
                      )}
                      gold
                    />
                  </div>

                  {readStr([renewalObj, meta], 'justification') && (
                    <div className="mt-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">
                        Justificativa enviada pela cliente
                      </p>
                      <p className="mt-0.5 text-sm text-mq-white">
                        {readStr([renewalObj, meta], 'justification')}
                      </p>
                    </div>
                  )}

                  {readStr([renewalObj, meta], 'admin_note') && (
                    <div className="mt-2.5 rounded-lg border border-mq-gold/40 bg-mq-gold/10 px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-gold">
                        Observação da equipe
                      </p>
                      <p className="mt-0.5 text-sm text-mq-white">
                        {readStr([renewalObj, meta], 'admin_note')}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* 5. Pagamento e Recibo */}
              {kind === 'payment_receipt' && (
                <div className="rounded-xl border border-mq-gold/45 bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-mq-gold">
                    Comprovante de Pagamento
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    <DetailTile
                      label="Valor pago"
                      value={formatPriceBRL(
                        readNum(sources, 'amount_paid', 'amount') ?? 0,
                      )}
                      mono
                      gold
                    />
                    <DetailTile
                      label="Saldo pendente"
                      value={formatPriceBRL(
                        readNum(sources, 'amount_pending', 'balance_due') ?? 0,
                      )}
                      mono
                    />
                    <DetailTile
                      label="Forma de pagamento"
                      value={translatePaymentMethod(
                        readStr(sources, 'method', 'payment_method'),
                      )}
                    />
                    <DetailTile
                      label="Modalidade"
                      value={translatePaymentType(
                        readStr(sources, 'payment_type'),
                      )}
                    />
                    {readStr(sources, 'receipt_code') && (
                      <DetailTile
                        label="Código do recibo"
                        value={readStr(sources, 'receipt_code')!}
                        mono
                        gold
                      />
                    )}
                    {serviceName && (
                      <DetailTile label="Serviço" value={serviceName} />
                    )}
                    {clientName && (
                      <DetailTile label="Cliente" value={clientName} />
                    )}
                  </div>
                </div>
              )}

              {/* 6. Estoque Baixo */}
              {kind === 'inventory_low_stock' && (
                <div className="rounded-xl border border-amber-400/40 bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-amber-300">
                    Alerta de Reposição de Estoque
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <DetailTile
                      label="Produto"
                      value={
                        readStr(sources, 'product_name', 'name') ??
                        notification.title
                      }
                    />
                    <DetailTile
                      label="Quantidade atual"
                      value={String(
                        readNum(sources, 'current_quantity', 'quantity') ?? 0,
                      )}
                      mono
                      gold
                    />
                    <DetailTile
                      label="Estoque mínimo"
                      value={String(
                        readNum(sources, 'min_quantity', 'threshold') ?? 0,
                      )}
                      mono
                    />
                  </div>
                </div>
              )}

              {/* 7. Avaliação e Fidelidade */}
              {kind === 'review_loyalty' && (
                <div className="rounded-xl border border-mq-gold/45 bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-mq-gold">
                    <Star size={14} aria-hidden="true" />
                    <span>Avaliação e Programa de Fidelidade</span>
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {readNum(sources, 'rating') !== null && (
                      <DetailTile
                        label="Nota registrada"
                        value={`${readNum(sources, 'rating')} de 5 estrelas`}
                        gold
                      />
                    )}
                    {readNum(sources, 'stamps_count') !== null && (
                      <DetailTile
                        label="Carimbos acumulados"
                        value={String(readNum(sources, 'stamps_count'))}
                        mono
                        gold
                      />
                    )}
                    {readStr(sources, 'reward_label') && (
                      <DetailTile
                        label="Benefício liberado"
                        value={readStr(sources, 'reward_label')!}
                      />
                    )}
                    {serviceName && (
                      <DetailTile label="Serviço" value={serviceName} />
                    )}
                  </div>
                  {readStr(sources, 'comment') && (
                    <div className="mt-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
                      <p className="text-[11px] text-mq-muted">Comentário</p>
                      <p className="mt-0.5 text-sm text-mq-white">
                        {readStr(sources, 'comment')}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* 8. Conta Excluída (LGPD) / Registro Arquivado */}
              {kind === 'archive_lgpd' && (
                <div className="rounded-xl border border-mq-gold/50 bg-mq-charcoal p-4 sm:p-5">
                  <div className="mb-3 flex items-start gap-2.5 rounded-lg border border-mq-gold/40 bg-mq-gold/10 p-3 text-xs leading-relaxed text-mq-white">
                    <ShieldAlert
                      size={17}
                      className="mt-0.5 shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                    <span>
                      Dados pessoais apagados definitivamente a pedido do
                      titular; histórico operacional preservado de forma anônima
                      em Arquivos.
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <DetailTile
                      label="Identificador no arquivo"
                      value={
                        readStr(
                          sources,
                          'anonymized_label',
                          'client_display_label',
                        ) ?? 'Registro arquivado'
                      }
                      mono
                      gold
                    />
                    <DetailTile
                      label="Motivo"
                      value={
                        readStr(sources, 'archive_reason', 'reason') ??
                        'Solicitação do próprio cliente (LGPD)'
                      }
                    />
                    {readNum(sources, 'total_appointments') !== null && (
                      <DetailTile
                        label="Atendimentos preservados"
                        value={String(readNum(sources, 'total_appointments'))}
                        mono
                      />
                    )}
                    {readNum(sources, 'total_financial', 'amount_snapshot') !==
                      null && (
                      <DetailTile
                        label="Resumo financeiro preservado"
                        value={formatPriceBRL(
                          readNum(sources, 'total_financial', 'amount_snapshot')!,
                        )}
                        mono
                        gold
                      />
                    )}
                  </div>
                </div>
              )}

              {/* 8B. Mensagem Direta */}
              {kind === 'direct_message' && (
                <div className="rounded-xl border border-mq-gold/45 bg-mq-charcoal p-4 sm:p-5">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <DetailTile
                      label="Remetente"
                      value={
                        readStr(sources, 'sender_name', 'client_name', 'full_name') ??
                        (isStaff ? 'Cliente' : 'Equipe Mariane Quintiliano')
                      }
                    />
                    <DetailTile
                      label="Canal"
                      value="Central de Mensagens"
                      gold
                    />
                  </div>
                  {(readStr(sources, 'message_preview', 'content') ||
                    notification.message) && (
                    <div className="mt-3 rounded-lg border border-mq-border bg-mq-black p-3.5 text-sm leading-relaxed text-mq-white/95">
                      {readStr(sources, 'message_preview', 'content') ??
                        notification.message}
                    </div>
                  )}
                </div>
              )}

              {/* 8C. Segurança e Moderação de Conta */}
              {kind === 'account_moderation' && (
                <div className="rounded-xl border border-amber-400/45 bg-mq-charcoal p-4 sm:p-5">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <DetailTile
                      label="Cliente"
                      value={
                        readStr(sources, 'client_name', 'full_name', 'anonymized_label') ??
                        'Conta de cliente'
                      }
                    />
                    <DetailTile
                      label="Cláusula da Política"
                      value={
                        readStr(sources, 'clause_code', 'violated_clause_code') ??
                        'Política de Privacidade'
                      }
                      mono
                      gold
                    />
                    {readStr(sources, 'blocked_until') && (
                      <DetailTile
                        label="Liberação prevista"
                        value={formatManausDateTimeBR(
                          readStr(sources, 'blocked_until'),
                        )}
                        mono
                      />
                    )}
                    {readStr(sources, 'clause_title', 'reason') && (
                      <DetailTile
                        label="Motivo registrado"
                        value={readStr(sources, 'clause_title', 'reason')!}
                      />
                    )}
                  </div>
                </div>
              )}

              {/* 8D. Pré-Cadastro Concluído */}
              {kind === 'preregistration' && (
                <div className="rounded-xl border border-emerald-400/45 bg-mq-charcoal p-4 sm:p-5">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <DetailTile
                      label="Cliente cadastrada"
                      value={
                        readStr(sources, 'client_name', 'full_name') ?? 'Cliente'
                      }
                      gold
                    />
                    <DetailTile
                      label="Situação"
                      value="Pré-cadastro migrado para conta oficial"
                    />
                  </div>
                </div>
              )}

              {/* 8E. Pendências (Serviço ou Pagamento Posterior) */}
              {kind === 'pendency' && (
                <div className="rounded-xl border border-amber-400/50 bg-mq-charcoal p-4 sm:p-5">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <DetailTile
                      label="Cliente"
                      value={
                        readStr(sources, 'client_name', 'full_name') ?? 'Cliente'
                      }
                    />
                    <DetailTile
                      label="Serviço"
                      value={
                        readStr(sources, 'service_name', 'service_snapshot_name') ??
                        'Atendimento'
                      }
                    />
                    {readNum(sources, 'amount', 'remaining_amount', 'total_price') !==
                      null && (
                      <DetailTile
                        label="Valor pendente"
                        value={formatPriceBRL(
                          readNum(
                            sources,
                            'amount',
                            'remaining_amount',
                            'total_price',
                          )!,
                        )}
                        mono
                        gold
                      />
                    )}
                  </div>
                </div>
              )}

              {/* 8F. Código de Confirmação de Login via WhatsApp Business (Admin) */}
              {isStaff && kind === 'whatsapp_login_code' && (
                <div className="rounded-xl border border-emerald-500/45 bg-mq-charcoal p-4 sm:p-5">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-emerald-300">
                      <MessageCircle size={14} aria-hidden="true" />
                      <span>Confirmação de Login — WhatsApp Business</span>
                    </h2>
                    {readStr(sources, 'request_ref') && (
                      <span className="font-mono text-xs font-semibold text-mq-gold">
                        {readStr(sources, 'request_ref')}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <DetailTile
                      label="Cliente"
                      value={
                        readStr(sources, 'client_name', 'full_name') ?? 'Cliente'
                      }
                    />
                    <DetailTile
                      label="WhatsApp cadastrado"
                      value={
                        readStr(sources, 'client_phone', 'phone') ??
                        'Não informado'
                      }
                      mono
                    />
                    {readStr(sources, 'otp_code') && (
                      <DetailTile
                        label="Código de confirmação (6 dígitos)"
                        value={readStr(sources, 'otp_code')!}
                        mono
                        gold
                      />
                    )}
                    {readStr(sources, 'expires_at') && (
                      <DetailTile
                        label="Validade do código"
                        value={formatManausDateTimeBR(
                          readStr(sources, 'expires_at'),
                        )}
                        mono
                      />
                    )}
                  </div>
                  <p className="mt-3 text-xs leading-relaxed text-mq-muted">
                    Toque em{' '}
                    <strong className="text-emerald-300">
                      Enviar código no WhatsApp Business
                    </strong>{' '}
                    abaixo para encaminhar a mensagem pronta diretamente para o
                    WhatsApp da cliente.
                  </p>
                </div>
              )}

              {/* 8G. Verificação de WhatsApp Business (1º Login) */}
              {kind === 'whatsapp_verification' && (
                <div
                  data-testid="notification-whatsapp-verification-card"
                  className="rounded-xl border border-mq-gold/45 bg-mq-charcoal p-4 sm:p-5"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-mq-gold">
                      <ShieldCheck size={14} aria-hidden="true" />
                      <span>Verificação de WhatsApp — 1º Login</span>
                    </h2>
                    <span className="rounded-md border border-mq-gold/35 bg-mq-gold/10 px-2 py-0.5 text-[11px] font-semibold text-mq-gold">
                      {getVerificationStatusLabel(
                        (readStr(sources, 'status') ??
                          (notification.eventType ===
                          'whatsapp_verification_completed'
                            ? 'verified'
                            : 'pending')) as WhatsappVerificationStatus,
                      )}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <DetailTile
                      label="Cliente"
                      value={
                        readStr(sources, 'client_name', 'full_name') ?? 'Cliente'
                      }
                    />
                    <DetailTile
                      label="WhatsApp cadastrado"
                      value={formatPhoneDisplayBR(
                        readStr(
                          sources,
                          'phone',
                          'registered_phone',
                          'client_phone',
                          'whatsapp_verified_phone',
                        ),
                      )}
                      mono
                      gold
                    />
                    {readStr(sources, 'client_email') && (
                      <DetailTile
                        label="E-mail"
                        value={readStr(sources, 'client_email')!}
                      />
                    )}
                    {readStr(sources, 'expires_at') && (
                      <DetailTile
                        label="Validade do código"
                        value={formatManausDateTimeBR(
                          readStr(sources, 'expires_at'),
                        )}
                        mono
                      />
                    )}
                    {readStr(sources, 'verified_at', 'whatsapp_verified_at') && (
                      <DetailTile
                        label="Confirmado em"
                        value={formatManausDateTimeBR(
                          readStr(sources, 'verified_at', 'whatsapp_verified_at'),
                        )}
                        mono
                      />
                    )}
                    {readStr(sources, 'dispatch_mode') && (
                      <DetailTile
                        label="Modo de envio"
                        value={getDispatchModeLabel(
                          readStr(sources, 'dispatch_mode') as WhatsappOtpDispatchMode,
                        )}
                      />
                    )}
                  </div>

                  {isStaff &&
                    notification.eventType ===
                      'whatsapp_verification_requested' && (
                      <p className="mt-3 text-xs leading-relaxed text-mq-muted">
                        Use{' '}
                        <strong className="text-mq-gold">
                          Enviar Código no WhatsApp
                        </strong>{' '}
                        para abrir o WhatsApp Business já com a mensagem e o
                        código de 6 dígitos prontos, ou abra a fila de
                        Verificações para aprovar manualmente.
                      </p>
                    )}
                </div>
              )}

              {/* 9. Geral / Convite / Segurança / Informações Complementares traduzidas */}
              {extraHumanEntries.length > 0 && (
                <div className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-mq-muted">
                    {kind === 'general'
                      ? 'Detalhes do Aviso'
                      : 'Informações Adicionais'}
                  </h2>
                  <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {extraHumanEntries.map((entry) => (
                      <DetailTile
                        key={entry.label}
                        label={entry.label}
                        value={entry.value}
                      />
                    ))}
                  </dl>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Barra fixa inferior de ações contextuais */}
      {notification && !loading && (
        <footer className="shrink-0 border-t border-mq-border bg-mq-charcoal px-3 py-3 sm:px-5">
          <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-end gap-2">
            {/* Ação: Abrir Conversa */}
            {(kind === 'direct_message' ||
              actionsSet.has('open_conversation') ||
              Boolean(readStr(sources, 'conversation_id'))) && (
              <button
                type="button"
                data-testid="notification-open-conversation-btn"
                onClick={() => {
                  const convId = readStr(sources, 'conversation_id');
                  if (onOpenConversation) {
                    onOpenConversation(convId);
                  } else {
                    onNavigateSlot('mensagens');
                  }
                }}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
              >
                <MessageSquare size={15} aria-hidden="true" />
                <span>Abrir Conversa</span>
              </button>
            )}

            {/* Ação: Resolver Pendência (Admin) */}
            {isStaff &&
              (kind === 'pendency' || actionsSet.has('resolve_pendency')) && (
                <button
                  type="button"
                  data-testid="notification-resolve-pendency-btn"
                  onClick={() => {
                    const pendencyId = readStr(sources, 'pendency_id');
                    window.dispatchEvent(
                      new CustomEvent('mq:open-pendency-modal', {
                        detail: { pendencyId },
                      }),
                    );
                  }}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
                >
                  <ClockAlert size={15} aria-hidden="true" />
                  <span>Resolver Pendência</span>
                </button>
              )}

            {/* Ação: Abrir Recibo em Imagem (PNG) */}
            {receiptCandidate && (
              <button
                type="button"
                data-testid="notification-open-receipt-btn"
                onClick={() => setReceiptModalOpen(true)}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
              >
                <ReceiptText size={15} aria-hidden="true" />
                <span>Abrir Recibo em Imagem (PNG)</span>
              </button>
            )}

            {/* Ação: Solicitações de Renovação (Admin) */}
            {isStaff &&
              (kind === 'late_renewal' ||
                actionsSet.has('open_renewal_queue')) && (
                <button
                  type="button"
                  onClick={() => onNavigateSlot('admin-agenda')}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
                >
                  <ClockAlert size={15} aria-hidden="true" />
                  <span>Ir para Solicitações de Renovação</span>
                </button>
              )}

            {/* Ação: Ver na Agenda / Ver em Minhas Reservas */}
            {(actionsSet.has('open_appointment') ||
              kind === 'new_booking' ||
              kind === 'reschedule' ||
              (!isStaff && kind === 'late_renewal')) && (
              <button
                type="button"
                onClick={() =>
                  onNavigateSlot(isStaff ? 'admin-agenda' : 'reservas')
                }
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-mq-gold/60 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
              >
                <Calendar size={15} aria-hidden="true" />
                <span>
                  {isStaff ? 'Ver na Agenda' : 'Ver em Minhas Reservas'}
                </span>
              </button>
            )}

            {/* Ação: Abrir Fluxo de Caixa (Admin) */}
            {isStaff &&
              (actionsSet.has('open_payment') || kind === 'payment_receipt') && (
                <button
                  type="button"
                  onClick={() => onNavigateSlot('admin-caixa')}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
                >
                  <Wallet size={15} aria-hidden="true" />
                  <span>Abrir Fluxo de Caixa</span>
                </button>
              )}

            {/* Ação: Ver em Arquivos */}
            {(actionsSet.has('open_archive') ||
              kind === 'archive_lgpd' ||
              kind === 'cancellation') && (
              <button
                type="button"
                onClick={handleOpenArchive}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-mq-gold/55 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
              >
                <Archive size={15} aria-hidden="true" />
                <span>Ver em Arquivos</span>
              </button>
            )}

            {/* Ação: Abrir Estoque/Serviços (Admin) */}
            {isStaff &&
              (actionsSet.has('open_inventory') ||
                kind === 'inventory_low_stock') && (
                <button
                  type="button"
                  onClick={() => onNavigateSlot('admin-servicos')}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
                >
                  <Package size={15} aria-hidden="true" />
                  <span>Gerenciar Serviços e Estoque</span>
                </button>
              )}

            {/* Ações: Verificação de WhatsApp (1º Login) para Admin */}
            {isStaff &&
              (kind === 'whatsapp_verification' ||
                actionsSet.has('open_whatsapp_verifications')) && (
                <>
                  {notification.eventType !==
                    'whatsapp_verification_completed' &&
                    (readStr([verificationObj, meta], 'id', 'verification_id') ||
                      notification.relatedEntityId) && (
                      <button
                        type="button"
                        data-testid="notification-send-whatsapp-otp-btn"
                        disabled={sendingVerificationCode}
                        onClick={async () => {
                          const verifId =
                            readStr(
                              [verificationObj, meta],
                              'id',
                              'verification_id',
                            ) ?? notification.relatedEntityId;
                          if (!verifId || sendingVerificationCode) return;
                          setSendingVerificationCode(true);
                          try {
                            const res =
                              await prepareAdminWhatsappVerificationSend(
                                verifId,
                                sessionToken,
                              );
                            if (!res.ok || !res.whatsappSendUrl) {
                              toast.error(
                                res.error ||
                                  'Não foi possível preparar o envio do código no WhatsApp.',
                              );
                              return;
                            }
                            openExternalMessengerLink(res.whatsappSendUrl);
                            toast.success(
                              'Mensagem com código pronta no WhatsApp Business!',
                            );
                          } finally {
                            setSendingVerificationCode(false);
                          }
                        }}
                        className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60"
                      >
                        {sendingVerificationCode ? (
                          <Loader2
                            size={15}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <MessageCircle size={15} aria-hidden="true" />
                        )}
                        <span>Enviar Código no WhatsApp</span>
                      </button>
                    )}

                  <button
                    type="button"
                    data-testid="notification-open-verifications-btn"
                    onClick={() => {
                      if (typeof window !== 'undefined') {
                        const url = new URL(window.location.href);
                        url.searchParams.set('aba', 'verificacoes');
                        window.history.replaceState(
                          {},
                          '',
                          `${url.pathname}${url.search}${url.hash}`,
                        );
                      }
                      onNavigateSlot('admin-crm');
                      window.setTimeout(() => {
                        window.dispatchEvent(
                          new CustomEvent('mq:open-crm-verifications'),
                        );
                      }, 60);
                    }}
                    className="inline-flex h-10 items-center gap-2 rounded-lg border border-mq-gold/60 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                  >
                    <ShieldCheck size={15} aria-hidden="true" />
                    <span>Abrir Verificações</span>
                  </button>
                </>
              )}

            {/* Ação: Avisar / Enviar Código no WhatsApp Business (Admin com telefone) */}
            {whatsappHref && kind !== 'whatsapp_verification' && (
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-emerald-400/50 bg-emerald-950/50 px-4 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-900/60"
              >
                <MessageCircle size={15} aria-hidden="true" />
                <span>
                  {kind === 'whatsapp_login_code'
                    ? 'Enviar código no WhatsApp Business'
                    : 'Avisar no WhatsApp'}
                </span>
              </a>
            )}
          </div>
        </footer>
      )}

      {/* Modal oficial de recibo PNG reutilizado */}
      <PaymentReceiptModal
        open={receiptModalOpen && Boolean(receiptCandidate)}
        paymentId={receiptCandidate?.paymentId ?? null}
        fallback={receiptCandidate?.fallback ?? null}
        sessionToken={sessionToken}
        audience={isStaff ? 'admin' : 'client'}
        onClose={() => setReceiptModalOpen(false)}
      />
    </section>
  );
}
