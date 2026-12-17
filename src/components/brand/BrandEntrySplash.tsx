import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  computeEntryLayoutGeometry,
  computeSplashProgress,
  resolveEntrySplashDurationMs,
} from '../../utils/entryAnimation';
import { OFFICIAL_LOGO_SRC } from './BrandLogo';

interface BrandEntrySplashProps {
  readonly viewportWidth: number;
  readonly appReady: boolean;
  readonly onComplete: () => void;
}

const EASE_LUXURY: [number, number, number, number] = [0.22, 1, 0.36, 1];
const EASE_EXIT: [number, number, number, number] = [0.4, 0, 0.2, 1];

export function BrandEntrySplash({
  viewportWidth,
  appReady,
  onComplete,
}: BrandEntrySplashProps) {
  const prefersReduced = useReducedMotion() ?? false;
  const [progress, setProgress] = useState<number>(0);
  const [exiting, setExiting] = useState<boolean>(false);
  const [logoError, setLogoError] = useState<boolean>(false);

  const appReadyRef = useRef<boolean>(appReady);
  const completedRef = useRef<boolean>(false);
  const onCompleteRef = useRef<() => void>(onComplete);

  useEffect(() => {
    appReadyRef.current = appReady;
  }, [appReady]);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const geometry = useMemo(
    () => computeEntryLayoutGeometry(viewportWidth),
    [viewportWidth],
  );
  const totalDurationMs = useMemo(
    () => resolveEntrySplashDurationMs(prefersReduced),
    [prefersReduced],
  );

  // Sistema real de progresso sincronizado com requestAnimationFrame + prontidão do app
  useEffect(() => {
    const exitFadeMs = prefersReduced ? 180 : 380;
    const holdAtFullMs = prefersReduced ? 40 : 140;
    const activeDurationMs = Math.max(
      400,
      totalDurationMs - exitFadeMs - holdAtFullMs,
    );
    const startTime = performance.now();
    let rafId = 0;
    let holdTimer = 0;
    let finishTimer = 0;

    const tick = (now: number) => {
      if (completedRef.current) return;
      const elapsed = now - startTime;
      const nextProgress = computeSplashProgress(
        elapsed,
        activeDurationMs,
        appReadyRef.current,
      );
      setProgress((prev) => (prev === nextProgress ? prev : nextProgress));

      if (nextProgress >= 100 && appReadyRef.current) {
        completedRef.current = true;
        holdTimer = window.setTimeout(() => {
          setExiting(true);
          finishTimer = window.setTimeout(() => {
            onCompleteRef.current();
          }, exitFadeMs);
        }, holdAtFullMs);
        return;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    // Garantia absoluta contra congelamento caso o Android suspenda requestAnimationFrame em segundo plano
    const hardFallbackTimer = window.setTimeout(() => {
      if (completedRef.current) return;
      completedRef.current = true;
      setProgress(100);
      setExiting(true);
      finishTimer = window.setTimeout(() => {
        onCompleteRef.current();
      }, exitFadeMs);
    }, 5500);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(hardFallbackTimer);
      if (holdTimer) {
        window.clearTimeout(holdTimer);
      }
      if (finishTimer) {
        window.clearTimeout(finishTimer);
      }
    };
  }, [prefersReduced, totalDurationMs]);

  const outerRingSize = geometry.ringRadiusPx * 2 + 28;

  return (
    <motion.div
      data-testid="brand-entry-splash"
      data-splash-mode={geometry.mode}
      role="status"
      aria-live="polite"
      aria-label="Carregando Mariane Quintiliano"
      initial={{ opacity: 1 }}
      animate={
        exiting
          ? { opacity: 0, scale: prefersReduced ? 1 : 1.03 }
          : { opacity: 1, scale: 1 }
      }
      transition={{ duration: prefersReduced ? 0.18 : 0.38, ease: EASE_EXIT }}
      className="safe-fullscreen fixed inset-0 z-50 flex h-full w-full flex-col items-center justify-center overflow-hidden bg-mq-black text-mq-white select-none"
    >
      {/* Luz radial dourada suave centrada atrás da logo */}
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0, scale: 0.72 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: prefersReduced ? 0.2 : 1.0, ease: EASE_LUXURY }}
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 47%, rgba(212, 175, 85, 0.17) 0%, rgba(212, 175, 85, 0.04) 30%, rgba(28, 28, 28, 0) 62%)',
        }}
      />

      {/* Fios dourados fluidos horizontais adaptados para Desktop e Tablet */}
      {geometry.showSideSilkRibbons && (
        <svg
          aria-hidden="true"
          viewBox="0 0 1440 420"
          preserveAspectRatio="none"
          className="pointer-events-none absolute top-1/2 left-0 w-full -translate-y-[56%] opacity-85"
          style={{ height: '360px' }}
        >
          <defs>
            <linearGradient id="mqSilkL" x1="0%" y1="50%" x2="100%" y2="50%">
              <stop offset="0%" stopColor="#D4AF55" stopOpacity="0" />
              <stop offset="55%" stopColor="#D4AF55" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#F2D27A" stopOpacity="0.88" />
            </linearGradient>
            <linearGradient id="mqSilkR" x1="100%" y1="50%" x2="0%" y2="50%">
              <stop offset="0%" stopColor="#D4AF55" stopOpacity="0" />
              <stop offset="55%" stopColor="#D4AF55" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#F2D27A" stopOpacity="0.88" />
            </linearGradient>
          </defs>

          <motion.path
            d="M 40 248 C 215 152, 375 288, 565 204"
            fill="none"
            stroke="url(#mqSilkL)"
            strokeWidth="1.35"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.78 }}
            transition={{
              duration: prefersReduced ? 0.2 : 0.95,
              delay: 0.08,
              ease: EASE_LUXURY,
            }}
          />
          <motion.path
            d="M 110 172 C 275 252, 420 148, 570 218"
            fill="none"
            stroke="url(#mqSilkL)"
            strokeWidth="0.95"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.45 }}
            transition={{
              duration: prefersReduced ? 0.2 : 1.0,
              delay: 0.18,
              ease: EASE_LUXURY,
            }}
          />

          <motion.path
            d="M 1400 172 C 1225 268, 1065 132, 875 216"
            fill="none"
            stroke="url(#mqSilkR)"
            strokeWidth="1.35"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.78 }}
            transition={{
              duration: prefersReduced ? 0.2 : 0.95,
              delay: 0.12,
              ease: EASE_LUXURY,
            }}
          />
          <motion.path
            d="M 1330 248 C 1165 168, 1020 272, 870 202"
            fill="none"
            stroke="url(#mqSilkR)"
            strokeWidth="0.95"
            strokeLinecap="round"
            initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.45 }}
            transition={{
              duration: prefersReduced ? 0.2 : 1.0,
              delay: 0.22,
              ease: EASE_LUXURY,
            }}
          />
        </svg>
      )}

      {/* Núcleo Exclusivo: Logo Oficial Animada + Sistema de Carregamento */}
      <div className="relative z-10 flex flex-col items-center justify-center">
        {/* Medalhão Orbital da Logo */}
        <div
          className="relative flex items-center justify-center"
          style={{ width: outerRingSize, height: outerRingSize }}
        >
          {/* Fios dourados delicados emoldurando a logo no Mobile sem cruzar a barra */}
          {!geometry.showSideSilkRibbons && (
            <svg
              aria-hidden="true"
              viewBox="0 0 360 280"
              className="pointer-events-none absolute top-1/2 left-1/2 w-[348px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 opacity-80"
            >
              <defs>
                <linearGradient
                  id="mqSilkMob"
                  x1="0%"
                  y1="0%"
                  x2="100%"
                  y2="100%"
                >
                  <stop offset="0%" stopColor="#D4AF55" stopOpacity="0" />
                  <stop offset="50%" stopColor="#F2D27A" stopOpacity="0.65" />
                  <stop offset="100%" stopColor="#D4AF55" stopOpacity="0" />
                </linearGradient>
              </defs>
              <motion.path
                d="M 28 76 C 102 10, 258 10, 332 76"
                fill="none"
                stroke="url(#mqSilkMob)"
                strokeWidth="1.2"
                strokeLinecap="round"
                initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
                animate={{ pathLength: 1, opacity: 0.72 }}
                transition={{
                  duration: prefersReduced ? 0.2 : 0.9,
                  delay: 0.1,
                  ease: EASE_LUXURY,
                }}
              />
              <motion.path
                d="M 332 204 C 258 270, 102 270, 28 204"
                fill="none"
                stroke="url(#mqSilkMob)"
                strokeWidth="1.2"
                strokeLinecap="round"
                initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
                animate={{ pathLength: 1, opacity: 0.72 }}
                transition={{
                  duration: prefersReduced ? 0.2 : 0.9,
                  delay: 0.18,
                  ease: EASE_LUXURY,
                }}
              />
            </svg>
          )}
          {/* Anéis dourados de precisão + cauda caligráfica inspirada no "Q" */}
          <svg
            aria-hidden="true"
            viewBox="0 0 260 260"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <defs>
              <linearGradient
                id="mqLogoGoldRing"
                x1="0%"
                y1="0%"
                x2="100%"
                y2="100%"
              >
                <stop offset="0%" stopColor="#F2D27A" />
                <stop offset="50%" stopColor="#D4AF55" />
                <stop offset="100%" stopColor="#9E7B2C" />
              </linearGradient>
            </defs>

            {/* Anel externo contínuo dourado desenhando 360° */}
            <motion.circle
              cx="130"
              cy="130"
              r="118"
              fill="none"
              stroke="url(#mqLogoGoldRing)"
              strokeWidth="1.4"
              strokeLinecap="round"
              transform="rotate(-90 130 130)"
              initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0.25 }}
              animate={{ pathLength: 1, opacity: 0.9 }}
              transition={{
                duration: prefersReduced ? 0.2 : 0.9,
                ease: EASE_LUXURY,
              }}
            />

            {/* Arco caligráfico interno em contra-rotação suave */}
            <motion.circle
              cx="130"
              cy="130"
              r="107"
              fill="none"
              stroke="#F7F7F5"
              strokeOpacity="0.28"
              strokeWidth="0.95"
              strokeDasharray="48 18 12 18"
              initial={{ rotate: 0, opacity: 0 }}
              animate={{ rotate: prefersReduced ? 0 : 60, opacity: 1 }}
              transition={{
                duration: prefersReduced ? 0.2 : 2.1,
                ease: EASE_LUXURY,
              }}
              style={{ transformOrigin: '130px 130px' }}
            />

            {/* Cauda caligráfica dourada no quadrante inferior direito (ecoando o Q da logo) */}
            <motion.path
              d="M 164 196 C 186 218, 212 225, 236 214"
              fill="none"
              stroke="url(#mqLogoGoldRing)"
              strokeWidth="2.2"
              strokeLinecap="round"
              initial={{ pathLength: prefersReduced ? 1 : 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: 0.95 }}
              transition={{
                duration: prefersReduced ? 0.15 : 0.65,
                delay: prefersReduced ? 0 : 0.45,
                ease: EASE_LUXURY,
              }}
            />
          </svg>

          {/* Logo Oficial M&Q com revelação fluida e varredura de brilho metálico */}
          <motion.div
            initial={{
              opacity: prefersReduced ? 1 : 0,
              scale: prefersReduced ? 1 : 0.84,
            }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{
              duration: prefersReduced ? 0.2 : 0.72,
              delay: prefersReduced ? 0 : 0.14,
              ease: EASE_LUXURY,
            }}
            className="relative flex items-center justify-center overflow-hidden rounded-full border border-mq-gold/70 bg-mq-black shadow-[0_0_54px_rgba(212,175,85,0.22)]"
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
                alt="Logotipo Mariane Quintiliano — Nail Designer"
                referrerPolicy="no-referrer"
                onError={() => setLogoError(true)}
                className="h-full w-full object-cover"
              />
            )}

            {/* Varredura de brilho espelhado dourado sobre o medalhão da logo */}
            {!prefersReduced && (
              <motion.span
                aria-hidden="true"
                initial={{ x: '-145%', opacity: 0 }}
                animate={{ x: '165%', opacity: [0, 0.78, 0] }}
                transition={{
                  duration: 0.92,
                  delay: 0.58,
                  ease: [0.25, 0.1, 0.25, 1],
                }}
                className="pointer-events-none absolute inset-y-0 w-1/2 -skew-x-20"
                style={{
                  background:
                    'linear-gradient(90deg, rgba(242,210,122,0) 0%, rgba(242,210,122,0.56) 50%, rgba(242,210,122,0) 100%)',
                }}
              />
            )}
          </motion.div>

          {/* Estrela dourada de 4 pontas sincronizada ao brilho da logo */}
          <motion.svg
            aria-hidden="true"
            viewBox="0 0 36 36"
            className="pointer-events-none absolute h-7 w-7 text-mq-gold-light sm:h-9 sm:w-9"
            style={{
              top: '12%',
              right: '13%',
              filter: 'drop-shadow(0 0 12px rgba(242, 210, 122, 0.7))',
            }}
            initial={{
              scale: prefersReduced ? 1 : 0,
              rotate: prefersReduced ? 0 : -30,
              opacity: prefersReduced ? 0.95 : 0,
            }}
            animate={{
              scale: prefersReduced ? 1 : [0, 1.24, 0.96, 1.05],
              rotate: 0,
              opacity: 1,
            }}
            transition={{
              duration: prefersReduced ? 0.2 : 0.78,
              delay: prefersReduced ? 0 : 0.52,
              ease: EASE_LUXURY,
            }}
          >
            <path
              d="M18 2 C19.5 12.2 23.8 16.5 34 18 C23.8 19.5 19.5 23.8 18 34 C16.5 23.8 12.2 19.5 2 18 C12.2 16.5 16.5 12.2 18 2 Z"
              fill="currentColor"
            />
          </motion.svg>
        </div>

        {/* Sistema de Carregamento Minimalista em Ouro (Barra + Percentual Tabular) */}
        <motion.div
          initial={{ opacity: prefersReduced ? 1 : 0, y: prefersReduced ? 0 : 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{
            duration: prefersReduced ? 0.15 : 0.45,
            delay: prefersReduced ? 0 : 0.28,
            ease: EASE_LUXURY,
          }}
          className="mt-9 flex flex-col items-center gap-2.5 sm:mt-10"
          style={{ width: geometry.loaderWidthPx }}
        >
          <div
            role="progressbar"
            aria-label="Progresso de carregamento"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            className="h-[3px] w-full overflow-hidden rounded-full bg-mq-charcoal-elevated"
          >
            <div
              className="h-full origin-left rounded-full bg-mq-gold-metallic"
              style={{ transform: `scaleX(${progress / 100})` }}
            />
          </div>

          <span
            data-testid="entry-splash-percent"
            className="font-mono text-xs font-medium tracking-[0.22em] text-mq-gold tabular-nums"
          >
            {progress}%
          </span>
        </motion.div>
      </div>
    </motion.div>
  );
}
