import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { BrandLogo } from '../brand/BrandLogo';
import {
  findBrazilianHolidayPreset,
  type BrazilianHolidayEffectMode,
  type BrazilianHolidayPreset,
} from './brazilianHolidayLibrary';

interface CommemorativeVideoStageProps {
  readonly videoPresetId: string | null | undefined;
  readonly customVideoUrl?: string | null;
  readonly title?: string;
  readonly ribbonOverride?: string;
  readonly compact?: boolean;
  readonly showControls?: boolean;
  readonly className?: string;
}

interface StageParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
  colorIndex: number;
  kind: number;
}

const LOOP_DURATION_SEC = 12;

function createSeededParticles(count: number): StageParticle[] {
  const list: StageParticle[] = [];
  for (let i = 0; i < count; i += 1) {
    const seed = (i + 1) * 9301 + 49297;
    const r1 = ((seed * 17) % 1000) / 1000;
    const r2 = ((seed * 31) % 1000) / 1000;
    const r3 = ((seed * 47) % 1000) / 1000;
    const r4 = ((seed * 73) % 1000) / 1000;
    list.push({
      x: r1,
      y: r2,
      vx: (r3 - 0.5) * 0.045,
      vy: 0.02 + r4 * 0.06,
      size: 1.8 + r3 * 4.2,
      alpha: 0.32 + r4 * 0.62,
      phase: r1 * Math.PI * 2,
      colorIndex: i % 3,
      kind: i % 4,
    });
  }
  return list;
}

function drawHeart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
) {
  ctx.beginPath();
  const topCurveHeight = size * 0.3;
  ctx.moveTo(x, y + topCurveHeight);
  ctx.bezierCurveTo(
    x,
    y,
    x - size / 2,
    y,
    x - size / 2,
    y + topCurveHeight,
  );
  ctx.bezierCurveTo(
    x - size / 2,
    y + (size + topCurveHeight) / 2,
    x,
    y + (size + topCurveHeight) / 1.35,
    x,
    y + size,
  );
  ctx.bezierCurveTo(
    x,
    y + (size + topCurveHeight) / 1.35,
    x + size / 2,
    y + (size + topCurveHeight) / 2,
    x + size / 2,
    y + topCurveHeight,
  );
  ctx.bezierCurveTo(x + size / 2, y, x, y, x, y + topCurveHeight);
  ctx.closePath();
  ctx.fill();
}

function drawStar4(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
) {
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const angle = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? radius : radius * 0.32;
    const px = x + Math.cos(angle) * r;
    const py = y + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function drawFireworkBurst(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  progress: number,
  maxRadius: number,
  color: string,
  secondary: string,
) {
  if (progress <= 0 || progress >= 1) return;
  const rays = 16;
  const fade = Math.sin(progress * Math.PI);
  ctx.save();
  for (let i = 0; i < rays; i += 1) {
    const angle = (i / rays) * Math.PI * 2;
    const dist = maxRadius * Math.pow(progress, 0.72);
    const x = cx + Math.cos(angle) * dist;
    const y = cy + Math.sin(angle) * dist + progress * progress * 14;
    ctx.globalAlpha = fade * 0.85;
    ctx.fillStyle = i % 2 === 0 ? color : secondary;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.1, 2.8 * (1 - progress * 0.6)), 0, Math.PI * 2);
    ctx.fill();

    // Subtle trail
    ctx.globalAlpha = fade * 0.28;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * dist * 0.65, cy + Math.sin(angle) * dist * 0.65);
    ctx.lineTo(x, y);
    ctx.stroke();
  }
  ctx.restore();
}

function renderStageFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  tSec: number,
  preset: BrazilianHolidayPreset,
  particles: readonly StageParticle[],
  compact: boolean,
) {
  const { palette, effectMode } = preset;
  const colors = [palette.primary, palette.secondary, palette.accent];

  // Rich radial-enhanced gradient backdrop
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, palette.bgFrom);
  bgGrad.addColorStop(0.52, palette.bgMid);
  bgGrad.addColorStop(1, palette.bgTo);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Ambient moving aura glow
  const glowX = width * (0.5 + Math.sin(tSec * 0.55) * 0.14);
  const glowY = height * (0.42 + Math.cos(tSec * 0.42) * 0.08);
  const aura = ctx.createRadialGradient(
    glowX,
    glowY,
    6,
    glowX,
    glowY,
    Math.max(width, height) * 0.56,
  );
  aura.addColorStop(0, palette.glowRgba);
  aura.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, width, height);

  // Special choreography by effectMode
  const mode: BrazilianHolidayEffectMode = effectMode;

  if (mode === 'lantern_bunting') {
    // Festive Festa Junina warm bunting arc + glowing lights
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 224, 130, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, height * 0.16);
    ctx.quadraticCurveTo(width * 0.5, height * 0.32, width, height * 0.16);
    ctx.stroke();
    const flags = compact ? 7 : 13;
    for (let i = 1; i < flags; i += 1) {
      const u = i / flags;
      const fx = width * u;
      const fy = height * (0.16 + 4 * 0.08 * u * (1 - u));
      const sway = Math.sin(tSec * 2.2 + i) * 2.5;
      ctx.fillStyle = colors[i % colors.length];
      ctx.globalAlpha = 0.72;
      ctx.beginPath();
      ctx.moveTo(fx - 6, fy);
      ctx.lineTo(fx + 6, fy);
      ctx.lineTo(fx + sway, fy + (compact ? 10 : 15));
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  if (mode === 'pink_ribbons' || mode === 'sapphire_waves' || mode === 'studio_aurora') {
    // Flowing silky ribbons / waves
    ctx.save();
    for (let band = 0; band < 3; band += 1) {
      ctx.beginPath();
      const baseY = height * (0.28 + band * 0.22);
      ctx.moveTo(0, baseY);
      for (let x = 0; x <= width; x += Math.max(12, width / 24)) {
        const y =
          baseY +
          Math.sin(x * 0.015 + tSec * (0.9 + band * 0.25) + band) *
            (compact ? 8 : 16);
        ctx.lineTo(x, y);
      }
      ctx.strokeStyle = colors[band % colors.length];
      ctx.globalAlpha = 0.24;
      ctx.lineWidth = compact ? 4 : 8;
      ctx.stroke();
    }
    ctx.restore();
  }

  if (mode === 'gold_streaks' || mode === 'amber_beams' || mode === 'terracotta_rays') {
    // Architectural diagonal luxury light beams
    ctx.save();
    for (let i = 0; i < 5; i += 1) {
      const offset = ((tSec * 0.08 + i * 0.23) % 1.4) - 0.2;
      const xStart = width * offset;
      ctx.strokeStyle = colors[i % colors.length];
      ctx.globalAlpha = 0.14;
      ctx.lineWidth = compact ? 10 : 22;
      ctx.beginPath();
      ctx.moveTo(xStart - 40, height);
      ctx.lineTo(xStart + width * 0.35, 0);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (mode === 'fireworks' || mode === 'dual_gala') {
    // Golden Champagne Fireworks (dual_gala blends snowflakes + periodic bursts!)
    const bursts = [
      { x: 0.24, y: 0.28, offset: 0.0 },
      { x: 0.76, y: 0.26, offset: 0.34 },
      { x: 0.52, y: 0.22, offset: 0.66 },
    ];
    for (const b of bursts) {
      const cycle = ((tSec / 3.8 + b.offset) % 1);
      if (mode === 'dual_gala' && Math.sin(tSec * 0.52) < -0.25) continue;
      drawFireworkBurst(
        ctx,
        width * b.x,
        height * b.y,
        cycle,
        Math.min(width, height) * (compact ? 0.2 : 0.25),
        palette.primary,
        palette.secondary,
      );
    }
  }

  // Particle choreography
  const activeCount = compact ? Math.min(22, particles.length) : particles.length;
  for (let i = 0; i < activeCount; i += 1) {
    const p = particles[i];
    const color = colors[p.colorIndex % colors.length];
    let px: number;
    let py: number;

    if (
      mode === 'warm_hearts' ||
      mode === 'crimson_hearts' ||
      mode === 'playful_bubbles'
    ) {
      // Gently rising
      px = ((p.x + Math.sin(tSec * 0.9 + p.phase) * 0.04) % 1 + 1) % 1;
      py = ((p.y - tSec * p.vy * 0.9) % 1 + 1) % 1;
    } else {
      // Gently drifting / falling
      px =
        ((p.x + tSec * p.vx * 0.5 + Math.sin(tSec * 0.8 + p.phase) * 0.03) % 1 +
          1) %
        1;
      py = ((p.y + tSec * p.vy * 0.85) % 1 + 1) % 1;
    }

    const x = px * width;
    const y = py * height;
    const twinkle = 0.55 + 0.45 * Math.sin(tSec * 2.6 + p.phase);
    const radius = (compact ? p.size * 0.72 : p.size) * (0.85 + twinkle * 0.25);

    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = p.alpha * twinkle;

    if (mode === 'warm_hearts' || mode === 'crimson_hearts') {
      drawHeart(ctx, x, y, radius * 2.6);
    } else if (mode === 'rose_petals') {
      ctx.translate(x, y);
      ctx.rotate(tSec * 0.8 + p.phase);
      ctx.beginPath();
      ctx.ellipse(0, 0, radius * 1.6, radius * 0.95, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (mode === 'confetti_shimmer') {
      ctx.translate(x, y);
      ctx.rotate(tSec * 2.4 + p.phase);
      ctx.fillRect(-radius * 1.2, -radius * 0.55, radius * 2.4, radius * 1.1);
    } else if (mode === 'playful_bubbles') {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(x, y, radius * 1.6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = p.alpha * 0.22;
      ctx.fill();
    } else if (
      mode === 'diamond_sparkle' ||
      mode === 'champagne_stars' ||
      mode === 'dual_gala' ||
      (mode === 'gold_snow' && p.kind === 0)
    ) {
      drawStar4(ctx, x, y, radius * 1.55);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Subtle decorative gold framing line (non-compact)
  if (!compact) {
    ctx.save();
    ctx.strokeStyle = 'rgba(212, 175, 85, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(10, 10, width - 20, height - 20);
    ctx.restore();
  }
}

export function CommemorativeVideoStage({
  videoPresetId,
  customVideoUrl,
  title,
  ribbonOverride,
  compact = false,
  showControls = !compact,
  className = '',
}: CommemorativeVideoStageProps) {
  const preset = useMemo(
    () => findBrazilianHolidayPreset(videoPresetId),
    [videoPresetId],
  );
  const particles = useMemo(
    () => createSeededParticles(compact ? 22 : 52),
    [compact],
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const [isPlaying, setIsPlaying] = useState(true);
  const [progress, setProgress] = useState(0);
  const elapsedRef = useRef<number>(0);

  // Reset custom video fallback state when URL changes
  useEffect(() => {
    setVideoFailed(false);
  }, [customVideoUrl]);

  const useCustomVideo = Boolean(
    customVideoUrl && customVideoUrl.trim().length > 0 && !videoFailed,
  );

  // Canvas 60fps loop with prefers-reduced-motion support
  useEffect(() => {
    if (useCustomVideo) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let lastTs = performance.now();

    const syncSizeAndDraw = (tSec: number) => {
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(120, Math.floor(rect.width || (compact ? 220 : 560)));
      const cssH = Math.max(70, Math.floor(rect.height || (compact ? 120 : 250)));
      const dpr = Math.min(window.devicePixelRatio || 1, compact ? 1.5 : 2);
      const targetW = Math.floor(cssW * dpr);
      const targetH = Math.floor(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderStageFrame(ctx, cssW, cssH, tSec, preset, particles, compact);
    };

    if (reducedMotion) {
      syncSizeAndDraw(2.4);
      setProgress(25);
      return;
    }

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      if (isPlaying) {
        elapsedRef.current = (elapsedRef.current + dt) % LOOP_DURATION_SEC;
        if (showControls) {
          setProgress((elapsedRef.current / LOOP_DURATION_SEC) * 100);
        }
      }
      syncSizeAndDraw(elapsedRef.current);
      if (isPlaying) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    syncSizeAndDraw(elapsedRef.current);
    if (isPlaying) {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [useCustomVideo, preset, particles, compact, isPlaying, showControls]);

  const handleTogglePlay = () => {
    if (useCustomVideo && videoRef.current) {
      if (videoRef.current.paused) {
        void videoRef.current.play().catch(() => undefined);
        setIsPlaying(true);
      } else {
        videoRef.current.pause();
        setIsPlaying(false);
      }
      return;
    }
    setIsPlaying((prev) => !prev);
  };

  const handleReplay = () => {
    if (useCustomVideo && videoRef.current) {
      videoRef.current.currentTime = 0;
      void videoRef.current.play().catch(() => undefined);
      setIsPlaying(true);
      return;
    }
    elapsedRef.current = 0;
    setProgress(0);
    setIsPlaying(true);
  };

  const ribbonLabel = ribbonOverride || preset.ribbonLabel;

  return (
    <div
      data-testid={
        compact ? `commemorative-preview-${preset.id}` : 'commemorative-video-stage'
      }
      className={`relative overflow-hidden bg-[#14120F] select-none ${
        compact ? 'aspect-[16/9] rounded-xl' : 'aspect-[16/9] w-full rounded-t-2xl sm:aspect-[21/10]'
      } ${className}`}
    >
      {useCustomVideo ? (
        <video
          ref={videoRef}
          src={customVideoUrl ?? undefined}
          autoPlay
          playsInline
          loop
          muted
          controls={!compact}
          onError={() => setVideoFailed(true)}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          className="h-full w-full object-cover"
        />
      ) : (
        <canvas
          ref={canvasRef}
          aria-label={`Apresentação comemorativa: ${preset.name}`}
          className="block h-full w-full"
        />
      )}

      {/* Gradiente de contraste medido para legibilidade perfeita do logo e textos */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#12100E]/90 via-transparent to-[#12100E]/45"
      />

      {/* Selo superior esquerdo + assinatura discreta da marca */}
      <div
        className={`pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 ${
          compact ? 'p-2' : 'p-3.5 sm:p-4'
        }`}
      >
        <span
          className={`inline-flex items-center rounded-md border border-[#D4AF55]/50 bg-[#14120F]/80 font-semibold uppercase tracking-[0.14em] text-[#F2D583] backdrop-blur-xs ${
            compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2.5 py-1 text-[10px]'
          }`}
        >
          {ribbonLabel}
        </span>

        {!compact && (
          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#14120F]/75 px-2.5 py-1 backdrop-blur-xs">
            <BrandLogo size="sm" />
            <div className="hidden text-left leading-tight sm:block">
              <p className="font-display text-[11px] font-semibold text-[#F7F7F5]">
                Mariane Quintiliano
              </p>
              <p className="text-[9px] uppercase tracking-[0.18em] text-[#D4AF55]">
                Nail Designer
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Centro cinematográfico quando não há vídeo MP4 próprio */}
      {!useCustomVideo && (
        <div
          className={`pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center ${
            compact ? 'pt-3' : 'pb-6 pt-6'
          }`}
        >
          {compact ? (
            <p className="line-clamp-2 font-display text-xs font-semibold text-[#F7F7F5] drop-shadow">
              {title || preset.defaultTitle}
            </p>
          ) : (
            <>
              <div className="mb-2.5 drop-shadow-[0_4px_18px_rgba(212,175,85,0.35)]">
                <BrandLogo size="md" />
              </div>
              <p className="max-w-lg font-display text-lg font-semibold leading-snug text-[#F7F7F5] drop-shadow sm:text-2xl">
                {title || preset.defaultTitle}
              </p>
              <p className="mt-1 text-[10px] font-semibold uppercase tracking-[0.24em] text-[#E6C267]">
                Mariane Quintiliano · Nail Designer
              </p>
            </>
          )}
        </div>
      )}

      {/* Barra de progresso + Controles Play/Pause e Replay (somente modo completo / canvas) */}
      {showControls && !useCustomVideo && (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-2.5 px-3.5 pb-2.5 pt-3 sm:px-4">
          <button
            type="button"
            data-testid="commemorative-play-pause-btn"
            onClick={handleTogglePlay}
            aria-label={isPlaying ? 'Pausar apresentação' : 'Reproduzir apresentação'}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-[#14120F]/80 text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55]"
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
          </button>

          <button
            type="button"
            data-testid="commemorative-replay-btn"
            onClick={handleReplay}
            aria-label="Reiniciar apresentação"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-[#14120F]/80 text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55]"
          >
            <RotateCcw size={13} />
          </button>

          <div
            aria-hidden="true"
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15"
          >
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#D4AF55] to-[#FFF2C6] transition-[width] duration-150"
              style={{ width: `${Math.max(4, Math.min(100, progress))}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
