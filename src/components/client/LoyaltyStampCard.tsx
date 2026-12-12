import { useState } from 'react';
import { Award, Check, Gift, Sparkles } from 'lucide-react';
import type { LoyaltyProgressSummary } from '../../utils/loyaltyPrivacy';
import { formatDateBR } from '../../utils/scheduling';

interface LoyaltyStampCardProps {
  readonly progress: LoyaltyProgressSummary;
  readonly title?: string | null;
  readonly compact?: boolean;
}

export function LoyaltyStampCard({
  progress,
  title,
  compact = false,
}: LoyaltyStampCardProps) {
  const displayTitle =
    title && title.trim().length > 0 ? title.trim() : 'Cartão Fidelidade Digital';
  const gridColsClass =
    progress.stampsRequired <= 2
      ? 'grid-cols-2'
      : progress.stampsRequired === 3 || progress.stampsRequired === 6
        ? 'grid-cols-3'
        : progress.stampsRequired === 4 || progress.stampsRequired === 8
          ? 'grid-cols-4'
          : 'grid-cols-5';
  const [selectedStampIndex, setSelectedStampIndex] = useState<number | null>(
    null,
  );

  const selectedSlot =
    selectedStampIndex !== null
      ? progress.slots.find((s) => s.index === selectedStampIndex) ?? null
      : null;

  return (
    <section
      aria-label="Cartão Fidelidade Digital"
      data-testid="client-loyalty-card"
      className={`shrink-0 rounded-xl border bg-mq-charcoal ${
        progress.hasAvailableReward
          ? 'border-mq-gold bg-gradient-to-br from-mq-charcoal via-mq-charcoal to-mq-gold/10'
          : 'border-mq-gold/45'
      } ${compact ? 'p-3' : 'p-3.5 lg:p-4'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
            <Award size={14} aria-hidden="true" />
            <span>{displayTitle}</span>
          </div>
          <p className="mt-0.5 text-xs text-mq-muted">
            {progress.hasAvailableReward
              ? `Parabéns! Você completou os ${progress.stampsRequired} carimbos e liberou seu benefício.`
              : `Faltam ${progress.remainingForNextReward} ${
                  progress.remainingForNextReward === 1
                    ? 'atendimento concluído'
                    : 'atendimentos concluídos'
                } para liberar seu benefício exclusivo.`}
          </p>
        </div>

        <span
          data-testid="loyalty-progress-counter"
          className="shrink-0 font-mono text-xs font-bold text-mq-gold tabular-nums"
        >
          {progress.currentStamps} de {progress.stampsRequired} carimbos
        </span>
      </div>

      {/* Carimbos Dourados Interativos */}
      <div
        className={`mt-3 grid ${gridColsClass} gap-1.5 sm:gap-2`}
        role="list"
        aria-label="Carimbos do cartão fidelidade"
      >
        {progress.slots.map((slot) => {
          const isSelected = selectedStampIndex === slot.index;
          const isRewardSlot = slot.index === progress.stampsRequired;
          return (
            <button
              key={slot.index}
              type="button"
              role="listitem"
              data-testid={`loyalty-stamp-${slot.index}`}
              data-filled={slot.filled ? 'true' : 'false'}
              onClick={() =>
                setSelectedStampIndex((prev) =>
                  prev === slot.index ? null : slot.index,
                )
              }
              aria-label={
                slot.filled
                  ? `Carimbo ${slot.index} conquistado em ${slot.earnedDate ?? ''}`
                  : `Carimbo ${slot.index} disponível`
              }
              className={`group flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-xl border transition-all ${
                slot.filled
                  ? isSelected
                    ? 'border-mq-white bg-mq-gold text-mq-black shadow-md'
                    : 'border-mq-gold bg-mq-gold/20 text-mq-gold hover:bg-mq-gold/30'
                  : isSelected
                    ? 'border-mq-gold/70 bg-mq-black text-mq-white'
                    : 'border-dashed border-mq-border bg-mq-black/70 text-mq-muted hover:border-mq-gold/50'
              }`}
            >
              <span
                className={`flex h-7 w-7 items-center justify-center rounded-full ${
                  slot.filled
                    ? isSelected
                      ? 'bg-mq-black text-mq-gold'
                      : 'bg-mq-gold text-mq-black'
                    : 'border border-mq-border bg-mq-charcoal text-mq-muted'
                }`}
              >
                {slot.filled ? (
                  isRewardSlot ? (
                    <Gift size={14} aria-hidden="true" />
                  ) : (
                    <Check size={14} strokeWidth={2.6} aria-hidden="true" />
                  )
                ) : isRewardSlot ? (
                  <Sparkles size={13} aria-hidden="true" />
                ) : (
                  <span className="font-mono text-[11px] font-semibold">
                    {slot.index}
                  </span>
                )}
              </span>
              <span
                className={`max-w-full truncate px-0.5 text-[9px] font-semibold sm:text-[10px] ${
                  slot.filled && isSelected ? 'text-mq-black' : ''
                }`}
              >
                {isRewardSlot
                  ? 'Prêmio'
                  : slot.filled
                    ? 'Carimbado'
                    : `#${slot.index}`}
              </span>
            </button>
          );
        })}
      </div>

      {/* Detalhe interativo do carimbo clicado */}
      {selectedSlot && (
        <div
          data-testid="loyalty-stamp-detail"
          className="mt-2.5 rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-[11px] text-mq-muted"
        >
          {selectedSlot.filled ? (
            <p>
              <strong className="text-mq-gold">
                Carimbo #{selectedSlot.index}:
              </strong>{' '}
              {selectedSlot.serviceName ?? 'Atendimento concluído'}
              {selectedSlot.earnedDate
                ? ` em ${formatDateBR(selectedSlot.earnedDate)}`
                : ''}
              .
            </p>
          ) : (
            <p>
              <strong className="text-mq-white">
                Carimbo #{selectedSlot.index} em aberto:
              </strong>{' '}
              conclua novos atendimentos no estúdio para preencher automaticamente.
            </p>
          )}
        </div>
      )}

      {/* Faixa de Benefício Desbloqueado (5/5) */}
      {progress.hasAvailableReward && (
        <div
          data-testid="loyalty-reward-unlocked"
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-gold/70 bg-mq-gold/15 px-3 py-2 text-xs"
        >
          <div className="flex items-center gap-2 text-mq-white">
            <Gift size={15} className="shrink-0 text-mq-gold" aria-hidden="true" />
            <span>{progress.rewardTitle}</span>
          </div>
          {progress.rewardVoucherCode && (
            <span className="font-mono text-xs font-bold text-mq-gold">
              Código: {progress.rewardVoucherCode}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
