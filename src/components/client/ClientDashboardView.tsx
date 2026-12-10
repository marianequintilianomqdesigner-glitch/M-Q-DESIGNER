import { useEffect, useMemo, useState } from 'react';
import {
  CalendarCheck,
  CalendarPlus,
  Clock,
  MessageCircle,
  ReceiptText,
  Sparkles,
  Timer,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import {
  fetchClientAppointments,
  peekCachedClientAppointments,
} from '../../services/appointmentsService';
import {
  fetchClientPaidReceipts,
  peekCachedClientPaidReceipts,
  type ClientPaidReceipt,
} from '../../services/financeService';
import { getLiveWhatsappConfig } from '../../services/whatsappService';
import type { AppNavId } from '../../types/layout';
import { formatPriceBRL, SERVICE_PERIOD_LABELS } from '../../utils/catalog';
import {
  formatCountdownParts,
  PAYMENT_METHOD_LABELS,
  PAYMENT_TYPE_LABELS,
} from '../../utils/crmFinance';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  type AppointmentRecord,
} from '../../utils/scheduling';
import { buildWhatsappUrl } from '../../utils/whatsapp';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';

interface ClientDashboardViewProps {
  readonly clientName: string;
  readonly onNavigateSlot: (slotId: AppNavId) => void;
}

export function ClientDashboardView({
  clientName,
  onNavigateSlot,
}: ClientDashboardViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isMobile = shellMode === 'mobile';

  const cachedApts = peekCachedClientAppointments();
  const cachedReceipts = peekCachedClientPaidReceipts();

  const [appointments, setAppointments] = useState<AppointmentRecord[]>(
    () => cachedApts?.appointments ?? [],
  );
  const [receipts, setReceipts] = useState<ClientPaidReceipt[]>(
    () => cachedReceipts ?? [],
  );
  const [studioPhone, setStudioPhone] = useState<string>(
    () =>
      cachedApts?.settings.phoneWhatsapp || getLiveWhatsappConfig().studioPhone,
  );
  const [loading, setLoading] = useState<boolean>(!cachedApts);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [mobileTab, setMobileTab] = useState<'history' | 'receipts'>('history');
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(null);

  useEffect(() => {
    let active = true;
    const loadAll = async () => {
      try {
        const [aptRes, recRes] = await Promise.all([
          fetchClientAppointments(),
          fetchClientPaidReceipts(),
        ]);
        if (!active) return;
        setAppointments(aptRes.appointments);
        setReceipts(recRes);
        if (aptRes.settings.phoneWhatsapp) {
          setStudioPhone(aptRes.settings.phoneWhatsapp);
        }
      } catch {
        // mantém estado atual seguro
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadAll();
    return () => {
      active = false;
    };
  }, []);

  // Atualiza contagem regressiva a cada 30 segundos
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const todayIso = useMemo(() => getLocalIsoDate(new Date(nowMs)), [nowMs]);

  const nextAppointment = useMemo(() => {
    const upcoming = appointments
      .filter(
        (a) =>
          (a.status === 'confirmed' || a.status === 'pending') &&
          a.scheduledDate >= todayIso,
      )
      .sort((a, b) => {
        const dateCmp = a.scheduledDate.localeCompare(b.scheduledDate);
        if (dateCmp !== 0) return dateCmp;
        return a.startTime.localeCompare(b.startTime);
      });
    return upcoming[0] ?? null;
  }, [appointments, todayIso]);

  const countdown = useMemo(() => {
    if (!nextAppointment) return null;
    return formatCountdownParts(
      nextAppointment.scheduledDate,
      nextAppointment.startTime,
      nowMs,
    );
  }, [nextAppointment, nowMs]);

  const historyList = useMemo(() => {
    return appointments
      .filter((a) => a.id !== nextAppointment?.id)
      .sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate));
  }, [appointments, nextAppointment?.id]);

  const firstName = clientName.trim().split(/\s+/)[0] || 'Cliente';
  const studioWhatsappUrl = useMemo(
    () =>
      buildWhatsappUrl(
        studioPhone,
        `Olá, Mariane! Sou ${clientName} e gostaria de falar com o estúdio.`,
      ),
    [studioPhone, clientName],
  );

  return (
    <div
      data-testid="client-dashboard-view"
      className="flex h-full min-h-0 w-full flex-col gap-2.5 overflow-hidden px-3 py-2.5 lg:gap-3.5 lg:px-6 lg:py-4"
    >
      {/* Saudação compacta */}
      <header className="flex shrink-0 items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="truncate font-display text-lg font-semibold text-mq-white lg:text-2xl">
            Olá, {firstName}
          </h1>
          <p className="truncate text-[11px] text-mq-muted">
            Acompanhe seu próximo horário, atalhos e comprovantes pagos.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateSlot('agendar')}
          className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
        >
          <CalendarPlus size={15} aria-hidden="true" />
          <span>Agendar</span>
        </button>
      </header>

      {/* Cartão Hero: Próximo Agendamento com Contagem Regressiva */}
      <section
        aria-label="Próximo agendamento"
        data-testid="client-next-appointment-card"
        className="shrink-0 rounded-xl border border-mq-gold/55 bg-mq-charcoal p-3.5 lg:p-4"
      >
        {loading ? (
          <p className="text-xs text-mq-muted">Consultando seu próximo horário...</p>
        ) : nextAppointment && countdown ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                <Timer size={14} aria-hidden="true" />
                <span>Próximo atendimento</span>
              </div>
              <h2 className="mt-1 truncate text-base font-semibold text-mq-white lg:text-lg">
                {nextAppointment.serviceName}
              </h2>
              <p className="mt-0.5 text-xs text-mq-muted">
                {formatDateBR(nextAppointment.scheduledDate)} ·{' '}
                {nextAppointment.period
                  ? SERVICE_PERIOD_LABELS[nextAppointment.period]
                  : 'Turno'}{' '}
                às{' '}
                <span className="font-mono font-semibold text-mq-white tabular-nums">
                  {formatTimeShort(nextAppointment.startTime)}
                </span>
                {nextAppointment.bookingCode && (
                  <span className="ml-2 font-mono text-[11px] text-mq-gold">
                    #{nextAppointment.bookingCode}
                  </span>
                )}
              </p>
            </div>

            <div className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-mq-gold/40 bg-mq-black px-3.5 py-2 sm:flex-col sm:items-end">
              <span className="text-[10px] tracking-wider text-mq-muted uppercase">
                Faltam
              </span>
              <span
                data-testid="client-countdown-value"
                className="font-mono text-lg font-semibold text-mq-gold tabular-nums lg:text-xl"
              >
                {countdown.label}
              </span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-start justify-between gap-2.5 sm:flex-row sm:items-center">
            <div>
              <p className="text-xs font-semibold text-mq-gold">
                Nenhum atendimento futuro marcado
              </p>
              <p className="mt-0.5 text-xs text-mq-muted">
                Reserve seu próximo horário diretamente pelo agendador.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSlot('agendar')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90 whitespace-nowrap"
            >
              <CalendarPlus size={14} aria-hidden="true" />
              <span>Escolher horário</span>
            </button>
          </div>
        )}
      </section>

      {/* Atalhos Rápidos */}
      <section
        aria-label="Atalhos rápidos"
        className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-4"
      >
        <button
          type="button"
          onClick={() => onNavigateSlot('agendar')}
          className="flex min-h-[44px] items-center gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-left text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
        >
          <CalendarPlus size={15} className="shrink-0 text-mq-gold" />
          <span className="truncate">Novo horário</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigateSlot('reservas')}
          className="flex min-h-[44px] items-center gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-left text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
        >
          <CalendarCheck size={15} className="shrink-0 text-mq-gold" />
          <span className="truncate">Minhas reservas</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigateSlot('servicos')}
          className="flex min-h-[44px] items-center gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-left text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
        >
          <Sparkles size={15} className="shrink-0 text-mq-gold" />
          <span className="truncate">Ver serviços</span>
        </button>

        {studioWhatsappUrl ? (
          <a
            href={studioWhatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-[44px] items-center gap-2 rounded-lg border border-mq-gold/45 bg-mq-black px-3 text-left text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
          >
            <MessageCircle size={15} className="shrink-0" />
            <span className="truncate">WhatsApp Estúdio</span>
          </a>
        ) : (
          <button
            type="button"
            onClick={() => onNavigateSlot('perfil')}
            className="flex min-h-[44px] items-center gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-left text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
          >
            <Clock size={15} className="shrink-0 text-mq-gold" />
            <span className="truncate">Minha conta</span>
          </button>
        )}
      </section>

      {/* Alternador Mobile: Histórico vs Recibos Pagos */}
      {isMobile && (
        <div className="grid shrink-0 grid-cols-2 gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal p-1">
          <button
            type="button"
            onClick={() => setMobileTab('history')}
            className={`min-h-[36px] rounded-md text-xs font-semibold transition-colors ${
              mobileTab === 'history'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Histórico ({historyList.length})
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('receipts')}
            className={`min-h-[36px] rounded-md text-xs font-semibold transition-colors ${
              mobileTab === 'receipts'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Recibos ({receipts.length})
          </button>
        </div>
      )}

      {/* Área inferior em 2 colunas (Desktop) ou Aba ativa (Mobile) */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden lg:grid-cols-2">
        {(!isMobile || mobileTab === 'history') && (
          <section
            aria-label="Histórico de atendimentos"
            className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black/60 px-3.5 py-2.5">
              <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                Histórico Recente
              </h2>
              <button
                type="button"
                onClick={() => onNavigateSlot('reservas')}
                className="text-[11px] font-semibold text-mq-gold hover:underline"
              >
                Ver tudo
              </button>
            </div>

            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5">
              {historyList.length === 0 ? (
                <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
                  Seus atendimentos anteriores aparecerão aqui.
                </div>
              ) : (
                historyList.map((item) => (
                  <div
                    key={item.id}
                    className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-mq-white">
                        {item.serviceName}
                      </p>
                      <p className="text-[11px] text-mq-muted">
                        {formatDateBR(item.scheduledDate)} às{' '}
                        {formatTimeShort(item.startTime)} ·{' '}
                        {APPOINTMENT_STATUS_LABELS[item.status]}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                      {formatPriceBRL(item.price)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {(!isMobile || mobileTab === 'receipts') && (
          <section
            aria-label="Meus recibos pagos"
            data-testid="client-paid-receipts-section"
            className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black/60 px-3.5 py-2.5">
              <div className="flex items-center gap-1.5">
                <ReceiptText
                  size={14}
                  className="text-mq-gold"
                  aria-hidden="true"
                />
                <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                  Meus Recibos Pagos
                </h2>
              </div>
              <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                {receipts.length === 1 ? '1 pago' : `${receipts.length} pagos`}
              </span>
            </div>

            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5">
              {receipts.length === 0 ? (
                <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
                  Seus comprovantes de pagamento confirmados aparecerão aqui.
                </div>
              ) : (
                receipts.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-mq-white">
                        {rec.serviceName}
                      </p>
                      <p className="text-[11px] text-mq-muted">
                        {formatDateBR(rec.paidAt.slice(0, 10))} ·{' '}
                        {PAYMENT_METHOD_LABELS[rec.method]} (
                        {PAYMENT_TYPE_LABELS[rec.paymentType]})
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <div className="text-right">
                        <p className="font-mono text-xs font-semibold text-emerald-400 tabular-nums">
                          {formatPriceBRL(rec.amountPaid)}
                        </p>
                        {rec.amountPending > 0 && (
                          <p className="font-mono text-[10px] text-amber-300 tabular-nums">
                            Resta {formatPriceBRL(rec.amountPending)}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        data-testid="client-open-receipt-btn"
                        onClick={() =>
                          setReceiptTarget({
                            paymentId: rec.id,
                            fallback: {
                              paymentId: rec.id,
                              appointmentId: rec.appointmentId,
                              studioWhatsapp: studioPhone,
                              clientName,
                              serviceName: rec.serviceName,
                              appointmentDate: rec.scheduledDate,
                              appointmentTime: rec.startTime,
                              bookingCode: rec.bookingCode,
                              paymentMethod: rec.method,
                              paymentType: rec.paymentType,
                              paymentStatus: rec.status,
                              amountPaid: rec.amountPaid,
                              amountPending: rec.amountPending,
                              totalServiceValue: rec.amountPaid + rec.amountPending,
                              notes: null,
                              paidAt: rec.paidAt,
                            },
                          })
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                      >
                        <ReceiptText size={12} aria-hidden="true" />
                        <span>Ver Recibo</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}
      </div>

      <PaymentReceiptModal
        open={Boolean(receiptTarget)}
        paymentId={receiptTarget?.paymentId ?? null}
        fallback={receiptTarget?.fallback ?? null}
        audience="client"
        onClose={() => setReceiptTarget(null)}
      />
    </div>
  );
}
