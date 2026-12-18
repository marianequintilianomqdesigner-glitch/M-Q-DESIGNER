import { useState } from 'react';
import { Award, Check, ChevronDown, ChevronUp, Gift, History, Sparkles } from 'lucide-react';
import type { LoyaltyProgressSummary } from '../../utils/loyaltyPrivacy';
import type { LoyaltyExperienceConfig } from '../../utils/clientExperienceConfig';
import type { LoyaltyHistoryPointItem } from '../../services/clientExperienceService';
import { formatDateBR } from '../../utils/scheduling';

interface LoyaltyStampCardProps {
  readonly progress: LoyaltyProgressSummary;
  readonly title?: string | null;
  readonly compact?: boolean;
  readonly experienceConfig?: LoyaltyExperienceConfig | null;
  readonly history?: readonly LoyaltyHistoryPointItem[];
}

export function LoyaltyStampCard({
  progress,
  title,
  compact = false,
  experienceConfig = null,
  history = [],
}: LoyaltyStampCardProps) {
  const visualStyle = experienceConfig?.visual_style ?? 'stamps_gold';
  const displayTitle =
    experienceConfig?.title?.trim() ||
    (title && title.trim().length > 0
      ? title.trim()
      : 'Cartão Fidelidade Digital');
  const displaySubtitle = experienceConfig?.subtitle?.trim() || null;
  const stampLabel = experienceConfig?.stamp_label?.trim() || 'Carimbo';
  const rewardDescription =
    experienceConfig?.reward_description?.trim() || progress.rewardTitle;
  const rulesText = experienceConfig?.rules_text?.trim() || null;
  const showPointsHistory =
    Boolean(experienceConfig?.show_points_history) && history.length > 0;

  const targetCount = Math.max(2, progress.stampsRequired || 5);
  const clampedCurrent = Math.min(targetCount, Math.max(0, progress.currentStamps));
  const progressPercent = Math.round((clampedCurrent / targetCount) * 100);

  const gridColsClass =
    targetCount <= 2
      ? 'grid-cols-2'
      : targetCount === 3 || targetCount === 6
        ? 'grid-cols-3'
        : targetCount === 4 || targetCount === 8
          ? 'grid-cols-4'
          : 'grid-cols-5';

  const [selectedStampIndex, setSelectedStampIndex] = useState<number | null>(
    null,
  );
  const [historyOpen, setHistoryOpen] = useState(false);

  const selectedSlot =
    selectedStampIndex !== null
      ? progress.slots.find((s) => s.index === selectedStampIndex) ?? null
      : null;

  return (
    <section
      aria-label={displayTitle}
      data-testid="client-loyalty-card"
      data-visual-style={visualStyle}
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
              ? `Parabéns! Você completou ${targetCount} e liberou seu benefício exclusivo.`
              : displaySubtitle ||
                `Faltam ${progress.remainingForNextReward} ${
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
          {clampedCurrent} de {targetCount}
        </span>
      </div>

      {/* Estilo 1: Carimbos Dourados Interativos */}
      {visualStyle === 'stamps_gold' && (
        <>
          <div
            className={`mt-3 grid ${gridColsClass} gap-1.5 sm:gap-2`}
            role="list"
            aria-label="Carimbos do cartão fidelidade"
          >
            {progress.slots.map((slot) => {
              const isSelected = selectedStampIndex === slot.index;
              const isRewardSlot = slot.index === targetCount;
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
                      ? `${stampLabel} ${slot.index} conquistado${slot.earnedDate ? ` em ${slot.earnedDate}` : ''}`
                      : `${stampLabel} ${slot.index} disponível`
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
                        ? stampLabel
                        : `#${slot.index}`}
                  </span>
                </button>
              );
            })}
          </div>

          {selectedSlot && (
            <div
              data-testid="loyalty-stamp-detail"
              className="mt-2.5 rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-[11px] text-mq-muted"
            >
              {selectedSlot.filled ? (
                <p>
                  <strong className="text-mq-gold">
                    {stampLabel} #{selectedSlot.index}:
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
                    {stampLabel} #{selectedSlot.index} em aberto:
                  </strong>{' '}
                  conclua novos atendimentos no estúdio para preencher automaticamente.
                </p>
              )}
            </div>
          )}
        </>
      )}

      {/* Estilo 2: Barra de Progresso Dourada */}
      {visualStyle === 'progress_bar' && (
        <div className="mt-3 rounded-lg border border-mq-border bg-mq-black/75 p-3">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-mq-white">
              Progresso para o prêmio
            </span>
            <span className="font-mono font-bold text-mq-gold tabular-nums">
              {progressPercent}%
            </span>
          </div>
          <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-mq-charcoal">
            <div
              className="h-full rounded-full bg-gradient-to-r from-mq-gold/80 to-mq-gold transition-all duration-300"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-mq-muted">
            Prêmio configurado:{' '}
            <strong className="text-mq-white">{rewardDescription}</strong>
          </p>
        </div>
      )}

      {/* Estilo 3: Cartão Minimalista */}
      {visualStyle === 'minimal_card' && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black/75 px-3.5 py-2.5">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-mq-muted">
              Prêmio ao completar {targetCount}
            </p>
            <p className="mt-0.5 text-xs font-semibold text-mq-white">
              {rewardDescription}
            </p>
          </div>
          <div className="flex items-center gap-1" aria-hidden="true">
            {Array.from({ length: Math.min(targetCount, 12) }).map((_, idx) => (
              <span
                key={idx}
                className={`h-2.5 w-2.5 rounded-full ${
                  idx < clampedCurrent
                    ? 'bg-mq-gold'
                    : 'border border-mq-border bg-mq-charcoal'
                }`}
              />
            ))}
          </div>
        </div>
      )}

      {/* Faixa de Benefício Desbloqueado */}
      {progress.hasAvailableReward && (
        <div
          data-testid="loyalty-reward-unlocked"
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-gold/70 bg-mq-gold/15 px-3 py-2 text-xs"
        >
          <div className="flex items-center gap-2 text-mq-white">
            <Gift size={15} className="shrink-0 text-mq-gold" aria-hidden="true" />
            <span>{rewardDescription}</span>
          </div>
          {progress.rewardVoucherCode && (
            <span className="font-mono text-xs font-bold text-mq-gold">
              Código: {progress.rewardVoucherCode}
            </span>
          )}
        </div>
      )}

      {/* Regras do programa definidas pelo Admin */}
      {rulesText && (
        <p className="mt-2.5 border-t border-mq-border/70 pt-2 text-[11px] leading-relaxed text-mq-muted">
          {rulesText}
        </p>
      )}

      {/* Histórico de pontos quando habilitado pelo Admin */}
      {showPointsHistory && (
        <div className="mt-2.5 border-t border-mq-border/70 pt-2">
          <button
            type="button"
            onClick={() => setHistoryOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-mq-gold hover:underline"
          >
            <History size={12} aria-hidden="true" />
            <span>
              {historyOpen
                ? 'Ocultar histórico de pontos'
                : `Ver histórico de pontos (${history.length})`}
            </span>
            {historyOpen ? (
              <ChevronUp size={12} aria-hidden="true" />
            ) : (
              <ChevronDown size={12} aria-hidden="true" />
            )}
          </button>

          {historyOpen && (
            <ul className="mt-2 space-y-1.5">
              {history.slice(0, 8).map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-mq-border/70 bg-mq-black/70 px-2.5 py-1.5 text-[11px]"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-mq-white">
                      {entry.notes || 'Movimentação fidelidade'}
                    </p>
                    <p className="text-[10px] text-mq-muted">
                      {entry.createdAt
                        ? formatDateBR(entry.createdAt.slice(0, 10))
                        : ''}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 font-mono text-[11px] font-bold tabular-nums ${
                      entry.points >= 0 ? 'text-mq-gold' : 'text-emerald-400'
                    }`}
                  >
                    {entry.points >= 0 ? `+${entry.points}` : entry.points}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
