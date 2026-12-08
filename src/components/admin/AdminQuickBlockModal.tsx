import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarOff,
  CheckCircle2,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  createAdminBlock,
  deleteAdminBlock,
} from '../../services/appointmentsService';
import { SERVICE_PERIOD_LABELS, type ServicePeriod } from '../../utils/catalog';
import {
  BLOCK_TYPE_LABELS,
  findAppointmentsImpactedByBlock,
  formatDateBR,
  getLocalIsoDate,
  validateBlockedTimeDraft,
  type AppointmentRecord,
  type BlockedTimeRecord,
  type BlockedTimeType,
} from '../../utils/scheduling';

interface AdminQuickBlockModalProps {
  readonly sessionToken: string | null;
  readonly defaultDate: string;
  readonly appointments: readonly AppointmentRecord[];
  readonly blocks: readonly BlockedTimeRecord[];
  readonly onBlocksChanged: (nextBlocks: BlockedTimeRecord[]) => void;
  readonly onClose: () => void;
}

export function AdminQuickBlockModal({
  sessionToken,
  defaultDate,
  appointments,
  blocks,
  onBlocksChanged,
  onClose,
}: AdminQuickBlockModalProps) {
  const [tab, setTab] = useState<'new' | 'list'>('new');
  const [blockType, setBlockType] = useState<BlockedTimeType>('period');
  const [startDate, setStartDate] = useState<string>(
    defaultDate || getLocalIsoDate(),
  );
  const [endDate, setEndDate] = useState<string>(
    defaultDate || getLocalIsoDate(),
  );
  const [periodName, setPeriodName] = useState<ServicePeriod>('morning');
  const [startTime, setStartTime] = useState<string>('14:00');
  const [endTime, setEndTime] = useState<string>('16:00');
  const [reason, setReason] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success';
    readonly message: string;
  } | null>(null);

  const impactedAppointments = useMemo(() => {
    return findAppointmentsImpactedByBlock(appointments, {
      blockType,
      startDate,
      endDate: endDate || startDate,
      periodName: blockType === 'period' ? periodName : null,
      startTime: blockType === 'custom_slot' ? startTime : null,
      endTime: blockType === 'custom_slot' ? endTime : null,
    });
  }, [appointments, blockType, startDate, endDate, periodName, startTime, endTime]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    const validated = validateBlockedTimeDraft({
      blockType,
      startDate,
      endDate: endDate || startDate,
      periodName: blockType === 'period' ? periodName : null,
      startTime: blockType === 'custom_slot' ? startTime : null,
      endTime: blockType === 'custom_slot' ? endTime : null,
      reason,
    });

    if (!validated.ok) {
      setFeedback({ type: 'error', message: validated.error });
      return;
    }

    setSaving(true);
    try {
      const created = await createAdminBlock(sessionToken, validated.data);
      onBlocksChanged([created, ...blocks]);
      setReason('');
      setFeedback({
        type: 'success',
        message:
          impactedAppointments.length > 0
            ? `Bloqueio registrado para novas reservas. As ${impactedAppointments.length} reserva(s) pré-existentes foram mantidas intactas.`
            : 'Bloqueio registrado na agenda com sucesso.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível criar o bloqueio.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteBlock = async (blockId: string) => {
    setDeletingId(blockId);
    setFeedback(null);
    try {
      await deleteAdminBlock(sessionToken, blockId);
      onBlocksChanged(blocks.filter((item) => item.id !== blockId));
      setFeedback({
        type: 'success',
        message: 'Bloqueio removido. Os horários voltaram a ficar liberados.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível remover o bloqueio.',
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Bloqueios rápidos da agenda"
      data-testid="admin-quick-block-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs sm:p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
              <CalendarOff size={17} aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-lg font-semibold text-mq-white">
                Bloqueios Rápidos
              </h2>
              <p className="text-[11px] text-mq-muted">
                Feche um dia, turno ou faixa de horário para novas reservas
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar bloqueios rápidos"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {/* Abas internas: Novo bloqueio vs Bloqueios ativos */}
        <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-mq-border bg-mq-charcoal px-4 py-2.5">
          <button
            type="button"
            onClick={() => setTab('new')}
            className={`min-h-[36px] rounded-lg border text-xs font-semibold transition-colors ${
              tab === 'new'
                ? 'border-mq-gold bg-mq-gold text-mq-black'
                : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
            }`}
          >
            Novo bloqueio
          </button>
          <button
            type="button"
            onClick={() => setTab('list')}
            className={`min-h-[36px] rounded-lg border text-xs font-semibold transition-colors ${
              tab === 'list'
                ? 'border-mq-gold bg-mq-gold text-mq-black'
                : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
            }`}
          >
            Bloqueios ativos ({blocks.length})
          </button>
        </div>

        <div className="mq-scroll-isolated min-h-0 flex-1 p-4">
          {feedback && (
            <div
              role="alert"
              className={`mb-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                feedback.type === 'error'
                  ? 'border-red-400/50 bg-red-950/40 text-red-200'
                  : 'border-mq-gold/50 bg-mq-gold/10 text-mq-white'
              }`}
            >
              {feedback.type === 'error' ? (
                <AlertCircle size={15} className="mt-0.5 shrink-0 text-red-300" aria-hidden="true" />
              ) : (
                <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-mq-gold" aria-hidden="true" />
              )}
              <span>{feedback.message}</span>
            </div>
          )}

          {tab === 'new' ? (
            <form onSubmit={handleSubmit} className="space-y-3.5">
              {/* Tipo de bloqueio */}
              <div>
                <span className="block text-xs font-medium text-mq-muted">
                  Tipo de bloqueio
                </span>
                <div className="mt-1.5 grid grid-cols-3 gap-2">
                  {(['period', 'full_day', 'custom_slot'] as const).map((type) => (
                    <button
                      key={type}
                      type="button"
                      data-testid={`block-type-${type}`}
                      onClick={() => setBlockType(type)}
                      className={`min-h-[40px] rounded-lg border px-2 text-xs font-semibold transition-colors ${
                        blockType === type
                          ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                          : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      {BLOCK_TYPE_LABELS[type]}
                    </button>
                  ))}
                </div>
              </div>

              {/* Datas */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="block-start-date"
                    className="block text-xs font-medium text-mq-muted"
                  >
                    Data inicial
                  </label>
                  <input
                    id="block-start-date"
                    type="date"
                    required
                    value={startDate}
                    onChange={(event) => {
                      const val = event.target.value;
                      setStartDate(val);
                      if (!endDate || endDate < val) {
                        setEndDate(val);
                      }
                    }}
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="block-end-date"
                    className="block text-xs font-medium text-mq-muted"
                  >
                    Data final
                  </label>
                  <input
                    id="block-end-date"
                    type="date"
                    required
                    min={startDate}
                    value={endDate}
                    onChange={(event) => setEndDate(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              {/* Turno (quando blockType === 'period') */}
              {blockType === 'period' && (
                <div>
                  <span className="block text-xs font-medium text-mq-muted">
                    Turno bloqueado
                  </span>
                  <div className="mt-1.5 grid grid-cols-3 gap-2">
                    {(['morning', 'afternoon', 'night'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setPeriodName(p)}
                        className={`min-h-[40px] rounded-lg border px-2 text-xs font-semibold transition-colors ${
                          periodName === p
                            ? 'border-mq-gold bg-mq-gold text-mq-black'
                            : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                        }`}
                      >
                        {SERVICE_PERIOD_LABELS[p]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Faixa específica (quando blockType === 'custom_slot') */}
              {blockType === 'custom_slot' && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="block-start-time"
                      className="block text-xs font-medium text-mq-muted"
                    >
                      Início
                    </label>
                    <input
                      id="block-start-time"
                      type="time"
                      required
                      value={startTime}
                      onChange={(event) => setStartTime(event.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="block-end-time"
                      className="block text-xs font-medium text-mq-muted"
                    >
                      Término
                    </label>
                    <input
                      id="block-end-time"
                      type="time"
                      required
                      value={endTime}
                      onChange={(event) => setEndTime(event.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* Motivo */}
              <div>
                <label
                  htmlFor="block-reason"
                  className="block text-xs font-medium text-mq-muted"
                >
                  Motivo interno (opcional)
                </label>
                <input
                  id="block-reason"
                  type="text"
                  maxLength={240}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Ex.: Curso técnico, feriado, compromisso pessoal..."
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              {/* Aviso prévio de agendamentos já marcados no período (sem exclusão!) */}
              {impactedAppointments.length > 0 ? (
                <div
                  data-testid="block-conflict-warning"
                  className="rounded-xl border border-amber-400/50 bg-amber-950/35 p-3 text-xs text-amber-100"
                >
                  <p className="flex items-center gap-1.5 font-semibold text-amber-200">
                    <AlertTriangle size={14} aria-hidden="true" />
                    Atenção: {impactedAppointments.length} agendamento(s) já marcado(s)
                    neste período
                  </p>
                  <ul className="mt-1.5 space-y-1 text-[11px] text-amber-100/90">
                    {impactedAppointments.slice(0, 4).map((apt) => (
                      <li key={apt.id} className="font-mono tabular-nums">
                        • {formatDateBR(apt.scheduledDate)} {apt.startTime}–{apt.endTime} ·{' '}
                        <span className="font-sans font-medium">
                          {apt.clientName ?? 'Cliente'} ({apt.serviceName})
                        </span>
                      </li>
                    ))}
                    {impactedAppointments.length > 4 && (
                      <li>
                        + {impactedAppointments.length - 4} outro(s) agendamento(s)
                      </li>
                    )}
                  </ul>
                  <p className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-mq-gold">
                    <ShieldAlert size={13} aria-hidden="true" />
                    Criar este bloqueio impede apenas novas reservas e NÃO cancela nem
                    remove agendamentos pré-existentes.
                  </p>
                </div>
              ) : (
                <p className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-[11px] text-mq-muted">
                  Nenhum agendamento ativo conflita com esta janela. Novas marcações
                  ficarão bloqueadas automaticamente no aplicativo das clientes.
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex min-h-[42px] items-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  data-testid="submit-quick-block-btn"
                  className="inline-flex min-h-[42px] items-center rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {saving ? 'Bloqueando...' : 'Aplicar bloqueio'}
                </button>
              </div>
            </form>
          ) : blocks.length === 0 ? (
            <p className="py-10 text-center text-xs text-mq-muted">
              Nenhum bloqueio de agenda cadastrado no momento.
            </p>
          ) : (
            <div className="space-y-2.5">
              {blocks.map((block) => (
                <div
                  key={block.id}
                  data-testid={`active-block-${block.id}`}
                  className="flex items-start justify-between gap-3 rounded-lg border border-mq-border bg-mq-black p-3"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-mq-white">
                      {BLOCK_TYPE_LABELS[block.blockType]}
                      {block.blockType === 'period' && block.periodName
                        ? ` · ${SERVICE_PERIOD_LABELS[block.periodName]}`
                        : ''}
                      {block.blockType === 'custom_slot' &&
                      block.startTime &&
                      block.endTime
                        ? ` · ${block.startTime}–${block.endTime}`
                        : ''}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-mq-gold tabular-nums">
                      {formatDateBR(block.startDate)}
                      {block.endDate !== block.startDate
                        ? ` até ${formatDateBR(block.endDate)}`
                        : ''}
                    </p>
                    {block.reason && (
                      <p className="mt-1 text-[11px] text-mq-muted">
                        {block.reason}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={deletingId === block.id}
                    onClick={() => {
                      void handleDeleteBlock(block.id);
                    }}
                    aria-label="Remover bloqueio"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-red-400 hover:text-red-300 disabled:opacity-45"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
