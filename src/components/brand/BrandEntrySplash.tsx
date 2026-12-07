import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  computeEntryLayoutGeometry,
  ENTRY_SPECIALTIES,
  resolveEntrySplashDurationMs,
  type EntrySpecialtyId,
} from '../../utils/entryAnimation';
import { OFFICIAL_LOGO_SRC } from './BrandLogo';

interface BrandEntrySplashProps {
  readonly viewportWidth: number;
  readonly onComplete: () => void;
}

const EASE_LUXURY: [number, number, number, number] = [0.22, 1, 0.36, 1];
const EASE_EXIT: [number, number, number, number] = [0.4, 0, 0.2, 1];

/**
 * Motivos vetoriais autorais em traço fino dourado representando
 * cada serviço do estúdio: Manicure, Pedicure e Cabelo & Tranças.
 */
function SpecialtyHairlineEmblem({
  id,
  reducedMotion,
  delaySec,
}: {
  readonly id: EntrySpecialtyId;
  readonly reducedMotion: boolean;
  readonly delaySec: number;
}) {
  const strokeTransition = reducedMotion
    ? { duration: 0.2 }
    : { duration: 0.65, delay: delaySec, ease: EASE_LUXURY };

  if (id === 'manicure') {
    // Unha amendoada esculpida com brilho metálico em folha de ouro
    return (
      <span className="flex h-10 w-10 items-center justify-center rounded-full border border-mq-gold/35 bg-mq-charcoal/65 sm:h-11 sm:w-11">
        <svg
          viewBox="0 0 28 28"
          className="h-5 w-5 text-mq-gold sm:h-6 sm:w-6"
          fill="none"
          aria-hidden="true"
        >
          <motion.path
            d="M9 22V14.5C9 9.5 11.2 5.2 14 4C16.8 5.2 19 9.5 19 14.5V22"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: reducedMotion ? 1 : 0, opacity: reducedMotion ? 1 : 0.2 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={strokeTransition}
          />
          <motion.path
            d="M11.6 11.2C12.3 9.4 13.3 8.1 14.3 7.5"
            stroke="#F2D27A"
            strokeWidth="1.4"
            strokeLinecap="round"
            initial={{ pathLength: reducedMotion ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.95 }}
            transition={
              reducedMotion
                ? { duration: 0.15 }
                : { duration: 0.45, delay: delaySec + 0.16, ease: EASE_LUXURY }
            }
          />
          <motion.path
            d="M8.5 22H19.5"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
            initial={{ opacity: reducedMotion ? 0.75 : 0 }}
            animate={{ opacity: 0.75 }}
            transition={strokeTransition}
          />
        </svg>
      </span>
    );
  }

  if (id === 'pedicure') {
    // Flor de lótus botânica + curva de spa dos pés
    return (
      <span className="flex h-10 w-10 items-center justify-center rounded-full border border-mq-gold/35 bg-mq-charcoal/65 sm:h-11 sm:w-11">
        <svg
          viewBox="0 0 28 28"
          className="h-5 w-5 text-mq-gold sm:h-6 sm:w-6"
          fill="none"
          aria-hidden="true"
        >
          <motion.path
            d="M14 5.5C16.2 9 16.8 12.6 14 17C11.2 12.6 11.8 9 14 5.5Z"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: reducedMotion ? 1 : 0, opacity: reducedMotion ? 1 : 0.2 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={strokeTransition}
          />
          <motion.path
            d="M14 17C10.8 16.7 7.6 14.8 6 11.5C9.2 11.2 11.8 13.1 14 17Z"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: reducedMotion ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.92 }}
            transition={
              reducedMotion
                ? { duration: 0.15 }
                : { duration: 0.5, delay: delaySec + 0.08, ease: EASE_LUXURY }
            }
          />
          <motion.path
            d="M14 17C17.2 16.7 20.4 14.8 22 11.5C18.8 11.2 16.2 13.1 14 17Z"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: reducedMotion ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.92 }}
            transition={
              reducedMotion
                ? { duration: 0.15 }
                : { duration: 0.5, delay: delaySec + 0.12, ease: EASE_LUXURY }
            }
          />
          <motion.path
            d="M8.5 21.2C10.5 22.3 17.5 22.3 19.5 21.2"
            stroke="#F2D27A"
            strokeWidth="1.35"
            strokeLinecap="round"
            initial={{ pathLength: reducedMotion ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.85 }}
            transition={strokeTransition}
          />
        </svg>
      </span>
    );
  }

  // Cabelo & Tranças: mechas onduladas e trançado fluido em fio de ouro
  return (
    <span className="flex h-10 w-10 items-center justify-center rounded-full border border-mq-gold/35 bg-mq-charcoal/65 sm:h-11 sm:w-11">
      <svg
        viewBox="0 0 28 28"
        className="h-5 w-5 text-mq-gold sm:h-6 sm:w-6"
        fill="none"
        aria-hidden="true"
      >
        <motion.path
          d="M9 5C15.5 7.2 16.8 11.4 11.2 14.5C7 16.8 9.2 21 16.5 23"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          initial={{ pathLength: reducedMotion ? 1 : 0, opacity: reducedMotion ? 1 : 0.2 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={strokeTransition}
        />
        <motion.path
          d="M18.8 5.2C12.8 7.6 11.8 11.8 17.2 15C21 17.2 18.6 21 11.6 23"
          stroke="#F2D27A"
          strokeWidth="1.45"
          strokeLinecap="round"
          initial={{ pathLength: reducedMotion ? 1 : 0, opacity: 0 }}
          animate={{ pathLength: 1, opacity: 0.95 }}
          transition={
            reducedMotion
              ? { duration: 0.15 }
              : { duration: 0.6, delay: delaySec + 0.08, ease: EASE_LUXURY }
          }
        />
      </svg>
    </span>
  );
}

export function BrandEntrySplash({
  viewportWidth,
  onComplete,
}: BrandEntrySplashProps) {
  const prefersReduced = useReducedMotion() ?? false;
  const [exiting, setExiting] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const completedRef = useRef(false);

  const geometry = useMemo(
    () => computeEntryLayoutGeometry(viewportWidth),
    [viewportWidth],
  );
  const totalDurationMs = useMemo(
    () => resolveEntrySplashDurationMs(prefersReduced),
    [prefersReduced],
  );

  const triggerExit = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    setExiting(true);
    window.setTimeout(() => {
      onComplete();
    }, prefersReduced ? 180 : 420);
  }, [onComplete, prefersReduced]);

  useEffect(() => {
    const autoExitDelay = Math.max(300, totalDurationMs - (prefersReduced ? 180 : 420));
    const timer = window.setTimeout(() => {
      triggerExit();
    }, autoExitDelay);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        triggerExit();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [prefersReduced, totalDurationMs, triggerExit]);

  const outerRingSize = geometry.ringRadiusPx * 2 + 24;

  return (
    <motion.div
      data-testid="brand-entry-splash"
      data-splash-mode={geometry.mode}
      role="region"
      aria-label="Abertura Mariane Quintiliano — Manicure, Pedicure e Cabelo"
      initial={{ opacity: 1 }}
      animate={
        exiting
          ? { opacity: 0, scale: prefersReduced ? 1 : 1.025 }
          : { opacity: 1, scale: 1 }
      }
      transition={{ duration: prefersReduced ? 0.18 : 0.42, ease: EASE_EXIT }}
      className="fixed inset-0 z-50 flex h-dvh w-full flex-col items-center justify-center overflow-hidden bg-mq-black px-5 text-mq-white select-none"
    >
      {/* Luz ambiente radial sutil em ouro quente (compositor-only) */}
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0, scale: 0.72 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: prefersReduced ? 0.2 : 1.1, ease: EASE_LUXURY }}
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 45%, rgba(212, 175, 85, 0.16) 0%, rgba(212, 175, 85, 0.04) 32%, rgba(28, 28, 28, 0) 64%)',
        }}
      />

      {/* Fios de seda dourados fluidos (Cabelo & Caligrafia da Logo) — Desktop & Tablet */}
      {geometry.showSideSilkRibbons && (
        <svg
          aria-hidden="true"
          viewBox="0 0 1440 420"
          preserveAspectRatio="none"
          className="pointer-events-none absolute top-1/2 left-0 w-full -translate-y-[56%] opacity-85"
          style={{ height: '340px' }}
        >
          <defs>
            <linearGradient id="mqSilkLeft" x1="0%" y1="50%" x2="100%" y2="50%">
              <stop offset="0%" stopColor="#D4AF55" stopOpacity="0" />
              <stop offset="55%" stopColor="#D4AF55" stopOpacity="0.48" />
              <stop offset="100%" stopColor="#F2D27A" stopOpacity="0.85" />
            </linearGradient>
            <linearGradient id="mqSilkRight" x1="100%" y1="50%" x2="0%" y2="50%">
              <stop offset="0%" stopColor="#D4AF55" stopOpacity="0" />
              <stop offset="55%" stopColor="#D4AF55" stopOpacity="0.48" />
              <stop offset="100%" stopColor="#F2D27A" stopOpacity="0.85" />
            </linearGradient>
          </defs>

          {/* Ondas de seda à esquerda convergindo para o medalhão */}
          <motion.path
            d="M 40 245 C 210 155, 360 285, 575 205"
            fill="none"
            stroke="url(#mqSilkLeft)"
            strokeWidth="1.25"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.75 }}
            transition={{ duration: prefersReduced ? 0.2 : 1.05, delay: 0.12, ease: EASE_LUXURY }}
          />
          <motion.path
            d="M 110 175 C 270 250, 415 150, 580 218"
            fill="none"
            stroke="url(#mqSilkLeft)"
            strokeWidth="0.9"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.45 }}
            transition={{ duration: prefersReduced ? 0.2 : 1.1, delay: 0.24, ease: EASE_LUXURY }}
          />

          {/* Ondas de seda à direita ecoando a cauda caligráfica do "Q" */}
          <motion.path
            d="M 1400 175 C 1230 265, 1080 135, 865 215"
            fill="none"
            stroke="url(#mqSilkRight)"
            strokeWidth="1.25"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.75 }}
            transition={{ duration: prefersReduced ? 0.2 : 1.05, delay: 0.16, ease: EASE_LUXURY }}
          />
          <motion.path
            d="M 1330 245 C 1170 170, 1025 270, 860 202"
            fill="none"
            stroke="url(#mqSilkRight)"
            strokeWidth="0.9"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.45 }}
            transition={{ duration: prefersReduced ? 0.2 : 1.1, delay: 0.28, ease: EASE_LUXURY }}
          />
        </svg>
      )}

      {/* Arcos fluídos verticais adaptados ao formato estreito Mobile */}
      {!geometry.showSideSilkRibbons && (
        <svg
          aria-hidden="true"
          viewBox="0 0 390 420"
          className="pointer-events-none absolute top-1/2 left-1/2 w-full max-w-[390px] -translate-x-1/2 -translate-y-[54%] opacity-75"
        >
          <defs>
            <linearGradient id="mqSilkMobile" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#D4AF55" stopOpacity="0" />
              <stop offset="50%" stopColor="#F2D27A" stopOpacity="0.65" />
              <stop offset="100%" stopColor="#D4AF55" stopOpacity="0" />
            </linearGradient>
          </defs>
          <motion.path
            d="M 28 115 C 95 45, 295 45, 362 115"
            fill="none"
            stroke="url(#mqSilkMobile)"
            strokeWidth="1.15"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.7 }}
            transition={{ duration: prefersReduced ? 0.2 : 0.95, delay: 0.14, ease: EASE_LUXURY }}
          />
          <motion.path
            d="M 362 305 C 295 375, 95 375, 28 305"
            fill="none"
            stroke="url(#mqSilkMobile)"
            strokeWidth="1.15"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.7 }}
            transition={{ duration: prefersReduced ? 0.2 : 0.95, delay: 0.22, ease: EASE_LUXURY }}
          />
        </svg>
      )}

      {/* Botão discreto e acessível para pular imediatamente (alvos táteis >= 44px) */}
      <motion.button
        type="button"
        onClick={triggerExit}
        initial={{ opacity: 0 }}
        animate={{ opacity: 0.82 }}
        whileHover={{ opacity: 1 }}
        transition={{ duration: 0.35, delay: prefersReduced ? 0 : 0.35 }}
        aria-label="Pular animação de entrada"
        className="absolute top-4 right-4 z-20 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-mq-border/70 bg-mq-charcoal/70 px-3.5 text-xs font-medium text-mq-muted backdrop-blur-xs transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold sm:top-6 sm:right-6"
      >
        Pular
      </motion.button>

      {/* Núcleo Central: Halo Caligráfico + Logo Oficial M&Q + Estrela 4 Pontas + Assinatura */}
      <div className="relative z-10 flex w-full max-w-2xl flex-col items-center text-center">
        {/* Medalhão Orbital */}
        <div
          className="relative flex items-center justify-center"
          style={{ width: outerRingSize, height: outerRingSize }}
        >
          {/* Anéis SVG de precisão inspirados na moldura circular e na cauda do Q da logo */}
          <svg
            aria-hidden="true"
            viewBox="0 0 260 260"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <defs>
              <linearGradient id="mqGoldRing" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#F2D27A" />
                <stop offset="50%" stopColor="#D4AF55" />
                <stop offset="100%" stopColor="#9E7B2C" />
              </linearGradient>
            </defs>

            {/* Anel externo fino dourado desenhando 360° */}
            <motion.circle
              cx="130"
              cy="130"
              r="118"
              fill="none"
              stroke="url(#mqGoldRing)"
              strokeWidth="1.25"
              strokeLinecap="round"
              transform="rotate(-90 130 130)"
              initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0.25 }}
              animate={{ pathLength: 1, opacity: 0.85 }}
              transition={{ duration: prefersReduced ? 0.2 : 0.95, ease: EASE_LUXURY }}
            />

            {/* Arco caligráfico interno tracejado em contra-rotação suave */}
            <motion.circle
              cx="130"
              cy="130"
              r="107"
              fill="none"
              stroke="#F7F7F5"
              strokeOpacity="0.24"
              strokeWidth="0.9"
              strokeDasharray="44 18 10 18"
              initial={{ rotate: 0, opacity: 0 }}
              animate={{ rotate: prefersReduced ? 0 : 48, opacity: 1 }}
              transition={{ duration: prefersReduced ? 0.2 : 2.4, ease: EASE_LUXURY }}
              style={{ transformOrigin: '130px 130px' }}
            />

            {/* Traço caligráfico dourado inspirado na cauda inferior direita do Q */}
            <motion.path
              d="M 164 196 C 186 218, 212 225, 236 214"
              fill="none"
              stroke="url(#mqGoldRing)"
              strokeWidth="2.1"
              strokeLinecap="round"
              initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: 0.9 }}
              transition={{
                duration: prefersReduced ? 0.15 : 0.72,
                delay: prefersReduced ? 0 : 0.58,
                ease: EASE_LUXURY,
              }}
            />
          </svg>

          {/* Logo Oficial M&Q com revelação suave e reflexo espelhado tipo gel */}
          <motion.div
            initial={{
              opacity: prefersReduced ? 1 : 0,
              scale: prefersReduced ? 1 : 0.84,
            }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{
              duration: prefersReduced ? 0.2 : 0.78,
              delay: prefersReduced ? 0 : 0.22,
              ease: EASE_LUXURY,
            }}
            className="relative flex items-center justify-center overflow-hidden rounded-full border border-mq-gold/65 bg-mq-black shadow-[0_0_48px_rgba(212,175,85,0.2)]"
            style={{
              width: geometry.emblemPx,
              height: geometry.emblemPx,
            }}
          >
            {logoError ? (
              <span className="font-display text-5xl font-bold tracking-wider text-mq-gold">
                MQ
              </span>
            ) : (
              <img
                src={OFFICIAL_LOGO_SRC}
                alt="Logotipo oficial Mariane Quintiliano — Nail Designer"
                referrerPolicy="no-referrer"
                onError={() => setLogoError(true)}
                className="h-full w-full object-cover"
              />
            )}

            {/* Varredura de brilho espelhado dourado sobre a logo (acabamento em gel) */}
            {!prefersReduced && (
              <motion.span
                aria-hidden="true"
                initial={{ x: '-145%', opacity: 0 }}
                animate={{ x: '165%', opacity: [0, 0.75, 0] }}
                transition={{
                  duration: 0.95,
                  delay: 0.75,
                  ease: [0.25, 0.1, 0.25, 1],
                }}
                className="pointer-events-none absolute inset-y-0 w-1/2 -skew-x-20"
                style={{
                  background:
                    'linear-gradient(90deg, rgba(242,210,122,0) 0%, rgba(242,210,122,0.52) 50%, rgba(242,210,122,0) 100%)',
                }}
              />
            )}
          </motion.div>

          {/* Estrela dourada de 4 pontas sincronizada ao quadrante superior direito da logo */}
          <motion.svg
            aria-hidden="true"
            viewBox="0 0 36 36"
            className="pointer-events-none absolute h-7 w-7 text-mq-gold-light sm:h-8 sm:w-8"
            style={{
              top: '13%',
              right: '14%',
              filter: 'drop-shadow(0 0 10px rgba(242, 210, 122, 0.65))',
            }}
            initial={{
              scale: prefersReduced ? 1 : 0,
              rotate: prefersReduced ? 0 : -30,
              opacity: prefersReduced ? 0.9 : 0,
            }}
            animate={{
              scale: prefersReduced ? 1 : [0, 1.22, 0.96, 1.04],
              rotate: 0,
              opacity: 1,
            }}
            transition={{
              duration: prefersReduced ? 0.2 : 0.85,
              delay: prefersReduced ? 0 : 0.7,
              ease: EASE_LUXURY,
            }}
          >
            <path
              d="M18 2 C19.5 12.2 23.8 16.5 34 18 C23.8 19.5 19.5 23.8 18 34 C16.5 23.8 12.2 19.5 2 18 C12.2 16.5 16.5 12.2 18 2 Z"
              fill="currentColor"
            />
          </motion.svg>
        </div>

        {/* Assinatura Editorial do Estúdio */}
        <motion.div
          initial={{
            opacity: prefersReduced ? 1 : 0,
            y: prefersReduced ? 0 : 14,
          }}
          animate={{ opacity: 1, y: 0 }}
          transition={{
            duration: prefersReduced ? 0.2 : 0.65,
            delay: prefersReduced ? 0 : 0.62,
            ease: EASE_LUXURY,
          }}
          className="mt-5 flex flex-col items-center sm:mt-6"
        >
          <h1 className="font-display text-3xl font-semibold tracking-wide text-mq-white sm:text-4xl lg:text-[42px]">
            Mariane Quintiliano
          </h1>

          {/* Filete dourado simétrico que se abre do centro */}
          <div className="mt-2.5 flex items-center justify-center gap-3">
            <motion.span
              aria-hidden="true"
              initial={{ scaleX: prefersReduced ? 1 : 0 }}
              animate={{ scaleX: 1 }}
              transition={{
                duration: prefersReduced ? 0.2 : 0.65,
                delay: prefersReduced ? 0 : 0.78,
                ease: EASE_LUXURY,
              }}
              className="h-px w-10 origin-right bg-gradient-to-l from-mq-gold to-transparent sm:w-16"
            />
            <span className="text-xs font-medium tracking-[0.16em] text-mq-gold sm:text-sm">
              Ateliê de Beleza
            </span>
            <motion.span
              aria-hidden="true"
              initial={{ scaleX: prefersReduced ? 1 : 0 }}
              animate={{ scaleX: 1 }}
              transition={{
                duration: prefersReduced ? 0.2 : 0.65,
                delay: prefersReduced ? 0 : 0.78,
                ease: EASE_LUXURY,
              }}
              className="h-px w-10 origin-left bg-gradient-to-r from-mq-gold to-transparent sm:w-16"
            />
          </div>
        </motion.div>

        {/* Sequência Coreografada de Especialidades: Manicure · Pedicure · Cabelo & Tranças */}
        <div
          aria-label="Especialidades do estúdio"
          className="mt-6 grid w-full max-w-sm grid-cols-3 gap-2 sm:mt-7 sm:max-w-lg sm:gap-5"
        >
          {ENTRY_SPECIALTIES.map((specialty) => (
            <motion.div
              key={specialty.id}
              initial={{
                opacity: prefersReduced ? 1 : 0,
                y: prefersReduced ? 0 : 12,
              }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: prefersReduced ? 0.2 : 0.52,
                delay: prefersReduced ? 0 : specialty.highlightDelaySec,
                ease: EASE_LUXURY,
              }}
              className="flex flex-col items-center gap-1.5"
            >
              <SpecialtyHairlineEmblem
                id={specialty.id}
                reducedMotion={prefersReduced}
                delaySec={specialty.highlightDelaySec}
              />
              <span className="text-xs font-medium tracking-wide text-mq-white/90 whitespace-nowrap sm:text-sm">
                {specialty.label}
              </span>
            </motion.div>
          ))}
        </div>

        {/* Filamento de progresso minimalista em ouro */}
        <div
          aria-hidden="true"
          className="mt-7 h-[2px] w-36 overflow-hidden rounded-full bg-mq-border/70 sm:mt-8 sm:w-48"
        >
          <motion.div
            initial={{ scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{
              duration: (totalDurationMs - (prefersReduced ? 180 : 420)) / 1000,
              ease: 'linear',
            }}
            className="h-full w-full origin-left bg-mq-gold-metallic"
          />
        </div>
      </div>
    </motion.div>
  );
}
