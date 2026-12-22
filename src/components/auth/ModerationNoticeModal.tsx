import { Clock, ShieldAlert, ShieldOff, X } from 'lucide-react';
import {
  buildModerationNoticePresentation,
  type ModerationNoticePayload,
} from '../../utils/moderationNotice';

interface ModerationNoticeModalProps {
  readonly notice: ModerationNoticePayload | null;
  readonly onClose: () => void;
}

/**
 * Modal respeitoso e transparente para avisar clientes quando a conta encontra-se
 * bloqueada temporariamente, bloqueada por tempo indeterminado ou banida permanentemente.
 */
export function ModerationNoticeModal({
  notice,
  onClose,
}: ModerationNoticeModalProps) {
  if (!notice) return null;

  const presentation = buildModerationNoticePresentation(notice);
  const isBanned = presentation.status === 'banned';
  const isTemp = presentation.status === 'blocked_temporary';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="moderation-notice-title"
      data-testid="moderation-notice-modal"
      data-moderation-status={presentation.status}
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-mq-gold/55 bg-mq-charcoal text-mq-white shadow-2xl">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                isBanned
                  ? 'border-red-400/50 bg-red-950/45 text-red-200'
                  : 'border-mq-gold/50 bg-mq-gold/10 text-mq-gold'
              }`}
            >
              {isBanned ? (
                <ShieldOff size={18} aria-hidden="true" />
              ) : isTemp ? (
                <Clock size={18} aria-hidden="true" />
              ) : (
                <ShieldAlert size={18} aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-mq-gold">
                {presentation.badgeLabel}
              </p>
              <h2
                id="moderation-notice-title"
                className="font-display text-base font-semibold leading-snug text-mq-white sm:text-lg"
              >
                {presentation.title}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar aviso"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3.5 p-5">
          <p className="text-sm leading-relaxed text-mq-white/95">
            {presentation.body}
          </p>

          {presentation.periodLine && (
            <div
              data-testid="moderation-notice-period"
              className="rounded-xl border border-mq-gold/45 bg-mq-black px-3.5 py-3"
            >
              <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                Previsão de liberação
              </p>
              <p className="mt-1 font-mono text-xs font-medium leading-relaxed text-mq-white">
                {presentation.periodLine}
              </p>
            </div>
          )}

          {(presentation.reason || presentation.violatedClause) && (
            <div
              data-testid="moderation-notice-reason"
              className="space-y-2 rounded-xl border border-mq-border bg-mq-black px-3.5 py-3"
            >
              {presentation.reason && (
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-mq-muted">
                    Motivo informado
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-mq-white/95">
                    {presentation.reason}
                  </p>
                </div>
              )}
              {presentation.violatedClause && (
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-mq-muted">
                    Cláusula de referência
                  </p>
                  <p className="mt-0.5 font-mono text-xs font-semibold text-mq-gold">
                    {presentation.violatedClause}
                  </p>
                </div>
              )}
            </div>
          )}

          <p className="rounded-lg border border-mq-border/70 bg-mq-black/60 px-3.5 py-2.5 text-xs leading-relaxed text-mq-muted">
            {presentation.contactNote}
          </p>
        </div>

        <footer className="flex shrink-0 justify-end border-t border-mq-border bg-mq-black/75 px-5 py-3.5">
          <button
            type="button"
            data-testid="moderation-notice-confirm-btn"
            onClick={onClose}
            className="inline-flex min-h-[42px] w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 sm:w-auto"
          >
            {presentation.buttonLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}
