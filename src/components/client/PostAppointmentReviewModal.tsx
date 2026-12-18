import { useState } from 'react';
import { CheckCircle2, Sparkles, Star, X } from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { submitClientReviewRpc } from '../../services/clientExperienceService';
import { submitClientAppointmentReview } from '../../services/loyaltyPrivacyService';
import {
  validateClientReviewInput,
  type ClientReviewRecord,
} from '../../utils/loyaltyPrivacy';
import { formatDateBR } from '../../utils/scheduling';

interface PostAppointmentReviewModalProps {
  readonly open: boolean;
  readonly appointment: {
    readonly id: string;
    readonly serviceName: string;
    readonly scheduledDate: string;
  } | null;
  readonly existingReview?: ClientReviewRecord | null;
  readonly onSubmitted: (review: ClientReviewRecord) => void;
  readonly onClose: () => void;
}

const RATING_LABELS: Record<number, string> = {
  1: 'Precisa melhorar',
  2: 'Regular',
  3: 'Bom atendimento',
  4: 'Muito bom',
  5: 'Excelente experiência',
};

export function PostAppointmentReviewModal({
  open,
  appointment,
  existingReview = null,
  onSubmitted,
  onClose,
}: PostAppointmentReviewModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const [rating, setRating] = useState<number>(existingReview?.rating ?? 5);
  const [hoverRating, setHoverRating] = useState<number>(0);
  const [testimonial, setTestimonial] = useState<string>(
    existingReview?.testimonial ?? '',
  );
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<boolean>(false);

  useAutoDismiss(error, () => setError(null), 6000);

  if (!open || !appointment) return null;

  const activeStars = hoverRating || rating;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    const check = validateClientReviewInput({ rating, testimonial });
    if (!check.valid) {
      setError(check.error ?? 'Selecione sua nota em estrelas.');
      return;
    }

    setSubmitting(true);
    try {
      let saved: ClientReviewRecord;
      try {
        const rpcRes = await submitClientReviewRpc({
          appointmentId: appointment.id,
          rating: check.rating,
          comment: check.testimonial,
        });
        saved = {
          id: rpcRes.id ?? `rev-${appointment.id}`,
          appointmentId: appointment.id,
          serviceName: appointment.serviceName,
          scheduledDate: appointment.scheduledDate,
          rating: check.rating,
          testimonial: check.testimonial,
          createdAt: new Date().toISOString(),
        };
      } catch {
        saved = await submitClientAppointmentReview({
          appointmentId: appointment.id,
          serviceName: appointment.serviceName,
          scheduledDate: appointment.scheduledDate,
          rating: check.rating,
          testimonial: check.testimonial,
        });
      }
      setDone(true);
      onSubmitted(saved);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar sua avaliação agora.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Avaliar atendimento concluído"
      data-testid="post-appointment-review-modal"
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
        isDesktop ? 'p-6' : 'p-3'
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className={`flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-xl border border-mq-gold/60 bg-mq-charcoal shadow-2xl ${
          isDesktop ? 'max-w-xl' : 'max-w-md'
        }`}
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
              <Sparkles size={13} aria-hidden="true" />
              <span>Avaliação Pós-Atendimento</span>
            </p>
            <h2 className="mt-0.5 truncate font-display text-lg font-semibold text-mq-white">
              {appointment.serviceName}
            </h2>
            <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
              Atendimento concluído em {formatDateBR(appointment.scheduledDate)}
            </p>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Fechar avaliação"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="mq-scroll-isolated p-4">
          {done ? (
            <div
              data-testid="review-submitted-confirmation"
              className="flex flex-col items-center py-6 text-center"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
                <CheckCircle2 size={24} aria-hidden="true" />
              </span>
              <h3 className="mt-3 font-display text-lg font-semibold text-mq-white">
                Obrigada pela sua avaliação!
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                Seu feedback ajuda o estúdio Mariane Quintiliano a manter o mais
                alto padrão de cuidado.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-5 min-h-[42px] rounded-lg bg-mq-gold px-6 text-xs font-semibold text-mq-black hover:opacity-90"
              >
                Concluir
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <p
                  role="alert"
                  className="rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  {error}
                </p>
              )}

              <div className="rounded-xl border border-mq-border bg-mq-black px-4 py-3.5 text-center">
                <p className="text-xs font-medium text-mq-white">
                  Como foi sua experiência no estúdio?
                </p>

                <div
                  className="mt-3 flex items-center justify-center gap-2"
                  role="radiogroup"
                  aria-label="Nota de 1 a 5 estrelas"
                >
                  {[1, 2, 3, 4, 5].map((star) => {
                    const active = star <= activeStars;
                    return (
                      <button
                        key={star}
                        type="button"
                        role="radio"
                        aria-checked={rating === star}
                        data-testid={`review-star-${star}`}
                        aria-label={`Avaliar com ${star} ${
                          star === 1 ? 'estrela' : 'estrelas'
                        }`}
                        onMouseEnter={() => setHoverRating(star)}
                        onMouseLeave={() => setHoverRating(0)}
                        onClick={() => setRating(star)}
                        className="flex h-11 w-11 items-center justify-center rounded-lg border border-transparent transition-transform hover:scale-105 focus:border-mq-gold focus:outline-none"
                      >
                        <Star
                          size={28}
                          className={
                            active
                              ? 'fill-mq-gold text-mq-gold'
                              : 'text-mq-muted/50'
                          }
                          aria-hidden="true"
                        />
                      </button>
                    );
                  })}
                </div>

                <p className="mt-2 text-xs font-semibold text-mq-gold">
                  {RATING_LABELS[activeStars] ?? 'Selecione uma nota'}
                </p>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label
                    htmlFor="review-testimonial-input"
                    className="text-xs font-medium text-mq-white"
                  >
                    Depoimento (opcional)
                  </label>
                  <span className="font-mono text-[10px] text-mq-muted tabular-nums">
                    {testimonial.length}/500
                  </span>
                </div>
                <textarea
                  id="review-testimonial-input"
                  data-testid="review-testimonial-input"
                  rows={3}
                  maxLength={500}
                  value={testimonial}
                  onChange={(e) => setTestimonial(e.target.value)}
                  placeholder="Conte o que mais gostou no acabamento, atendimento ou ambiente..."
                  className="w-full resize-none rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={onClose}
                  className="min-h-[40px] rounded-lg border border-mq-border px-4 text-xs font-semibold text-mq-muted hover:text-mq-white"
                >
                  Avaliar depois
                </button>
                <button
                  type="submit"
                  data-testid="review-submit-btn"
                  disabled={submitting}
                  className="min-h-[40px] rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                >
                  {submitting ? 'Enviando...' : 'Enviar avaliação'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
