import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Loader2,
  RotateCcw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import {
  revertAccidentalCompletion,
  type RevertAppointmentCompletionResult,
} from '../../services/appointmentCompletionService';
import { formatDateBR, formatTimeShort } from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';

export interface RevertCompletionTarget {
  readonly id: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly actualCompletionDate?: string | null;
}

interface RevertCompletionModalProps {
  readonly open: boolean;
  readonly target: RevertCompletionTarget | null;
  readonly sessionToken?: string | null;
  readonly onClose: () => void;
  readonly onReverted?: (result: RevertAppointmentCompletionResult) => void;
}

export function RevertCompletionModal({
  open,
  target,
  sessionToken = null,
  onClose,
  onReverted,
}: RevertCompletionModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';

  const [reason, setReason] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !target) return;
    setReason('');
    setSubmitting(false);
    setErrorMsg(null);
  }, [open, target]);

  if (!open || !target) return null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const result = await revertAccidentalCompletion({
        appointmentId: target.id,
        reason: reason.trim() || 'Conclusão acidental revertida pela administração',
        sessionToken,
      });
      toast.success(
        `Conclusão de ${target.clientName} revertida. O agendamento voltou para Confirmado e os lançamentos vinculados foram estornados.`,
      );
      onReverted?.(result);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível reverter a conclusão deste atendimento.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="revert-completion-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="revert-completion-modal-title"
      className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
        isDesktop ? 'lg:p-6' : ''
      }`}
    >
      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="safe-modal-panel flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-amber-400/55 bg-mq-charcoal shadow-2xl"
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-amber-400/50 bg-amber-950/45 text-amber-300">
              <RotateCcw size={17} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="revert-completion-modal-title"
                className="truncate font-display text-base font-semibold text-mq-white"
              >
                Reverter Conclusão
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                {target.clientName} · {target.serviceName}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Fechar modal de reversão"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white disabled:opacity-50"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4 sm:p-5">
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/50 bg-amber-950/30 p-3.5">
            <ShieldAlert
              size={18}
              className="mt-0.5 shrink-0 text-amber-300"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-1 text-xs leading-relaxed text-amber-100">
              <p className="font-semibold text-amber-200">
                O que acontece ao reverter esta conclusão:
              </p>
              <p>
                O atendimento de{' '}
                <strong className="text-mq-white">{target.clientName}</strong>{' '}
                ({formatDateBR(target.scheduledDate)} às{' '}
                {formatTimeShort(target.startTime)}) voltará imediatamente para{' '}
                <strong className="text-mq-gold">Confirmado</strong> e pendente de
                pagamento.
              </p>
              <p className="text-[11px] text-amber-100/85">
                Lançamentos financeiros no Caixa, recibos emitidos e lembretes de
                manutenção vinculados serão removidos automaticamente, preservando o
                registro completo de auditoria.
              </p>
            </div>
          </div>

          <div>
            <label
              htmlFor="revert-completion-reason"
              className="block text-xs font-medium text-mq-white"
            >
              Motivo da reversão (opcional)
            </label>
            <input
              id="revert-completion-reason"
              data-testid="revert-completion-reason-input"
              type="text"
              maxLength={240}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Ex.: Clique acidental ou cliente reagendou"
              className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
            />
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/45 px-3 py-2 text-xs text-red-200"
            >
              <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal px-4 text-xs font-medium text-mq-muted hover:text-mq-white disabled:opacity-50"
          >
            Manter Concluído
          </button>
          <button
            type="submit"
            data-testid="revert-completion-confirm-btn"
            disabled={submitting}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-amber-400 bg-amber-400 px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <RotateCcw size={14} aria-hidden="true" />
            )}
            <span>{submitting ? 'Revertendo...' : 'Confirmar Reversão'}</span>
          </button>
        </footer>
      </form>
    </div>
  );
}
