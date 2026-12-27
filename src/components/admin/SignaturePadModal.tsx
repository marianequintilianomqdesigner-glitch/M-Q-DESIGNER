import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eraser,
  FileText,
  Loader2,
  PenTool,
  ShieldCheck,
  X,
} from 'lucide-react';

export interface SignaturePadModalProps {
  readonly open: boolean;
  readonly contractCode: string;
  readonly signerName: string;
  readonly signerRoleLabel: string;
  readonly submitting?: boolean;
  readonly onClose: () => void;
  readonly onViewContract?: () => void;
  readonly onConfirmSign: (signatureDataUrl: string) => Promise<void> | void;
}

export const SignaturePadModal: React.FC<SignaturePadModalProps> = ({
  open,
  contractCode,
  signerName,
  signerRoleLabel,
  submitting = false,
  onClose,
  onViewContract,
  onConfirmSign,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef<boolean>(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const strokeCountRef = useRef<number>(0);

  const [hasStroke, setHasStroke] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const prepareCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(280, Math.round(rect.width || 560));
    const cssHeight = Math.max(160, Math.round(rect.height || 190));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#FCF9F1';
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    // Linha-guia sutil de assinatura
    ctx.strokeStyle = 'rgba(180, 146, 72, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(24, cssHeight - 34);
    ctx.lineTo(cssWidth - 24, cssHeight - 34);
    ctx.stroke();

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2.4;
  }, []);

  useEffect(() => {
    if (!open) return;
    setHasStroke(false);
    setAgreed(false);
    setLocalError(null);
    strokeCountRef.current = 0;
    const raf = window.requestAnimationFrame(() => {
      prepareCanvas();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, prepareCanvas]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  const getPoint = (
    event: React.PointerEvent<HTMLCanvasElement>,
  ): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (submitting) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(event.pointerId);
    const point = getPoint(event);
    drawingRef.current = true;
    lastPointRef.current = point;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(point.x, point.y);
    ctx.lineTo(point.x + 0.1, point.y + 0.1);
    ctx.stroke();
    strokeCountRef.current += 1;
    if (!hasStroke) setHasStroke(true);
    if (localError) setLocalError(null);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || submitting) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const prev = lastPointRef.current;
    if (!canvas || !ctx || !prev) return;
    const point = getPoint(event);
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
    lastPointRef.current = point;
    strokeCountRef.current += 1;
    if (!hasStroke) setHasStroke(true);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // ignora se o ponteiro já foi liberado
    }
  };

  const handleClear = () => {
    if (submitting) return;
    strokeCountRef.current = 0;
    setHasStroke(false);
    setLocalError(null);
    prepareCanvas();
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (!hasStroke || strokeCountRef.current < 1) {
      setLocalError('Desenhe sua assinatura no quadro acima antes de confirmar.');
      return;
    }
    if (!agreed) {
      setLocalError(
        'Confirme que leu as 11 cláusulas do contrato para concluir a assinatura.',
      );
      return;
    }
    const canvas = canvasRef.current;
    const dataUrl = canvas ? canvas.toDataURL('image/png') : '';
    setLocalError(null);
    await onConfirmSign(dataUrl);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="signature-pad-modal-title"
      data-testid="signature-pad-modal"
    >
      <div className="w-full sm:max-w-xl rounded-t-3xl sm:rounded-3xl border border-[#C9A24B]/40 bg-[#101010] text-[#F7F1E3] shadow-[0_24px_80px_rgba(0,0,0,0.85)] overflow-hidden flex flex-col max-h-[94dvh]">
        {/* Cabeçalho */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[#C9A24B]/20 bg-gradient-to-r from-[#1A160D] via-[#121212] to-[#1A160D]">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#C9A24B]/40 bg-[#C9A24B]/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#E6C677]">
              <PenTool className="w-3 h-3" />
              Assinatura Eletrônica Oficial
            </div>
            <h3
              id="signature-pad-modal-title"
              className="mt-2 font-serif text-lg sm:text-xl font-semibold text-[#F7F1E3]"
            >
              Assinar Contrato de Direitos Autorais
            </h3>
            <p className="mt-0.5 text-xs text-[#C4B89E]">
              Documento <span className="font-mono text-[#E6C677]">{contractCode}</span> ·{' '}
              {signerName} ({signerRoleLabel})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="shrink-0 rounded-xl border border-white/10 bg-white/5 p-2 text-[#C4B89E] hover:bg-white/10 hover:text-white transition-colors disabled:opacity-50"
            aria-label="Fechar janela de assinatura"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Conteúdo */}
        <div className="p-5 space-y-4 overflow-y-auto">
          <div className="flex items-center justify-between gap-2 text-xs text-[#C4B89E]">
            <span>Desenhe sua assinatura com o dedo ou mouse no quadro abaixo:</span>
            <button
              type="button"
              onClick={handleClear}
              disabled={submitting || !hasStroke}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-[#E6C677] hover:bg-white/10 transition-colors disabled:opacity-40"
            >
              <Eraser className="w-3.5 h-3.5" />
              Limpar
            </button>
          </div>

          <div className="relative rounded-2xl border-2 border-[#C9A24B]/45 bg-[#FCF9F1] overflow-hidden shadow-inner">
            <canvas
              ref={canvasRef}
              data-testid="signature-pad-canvas"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="block w-full h-[185px] sm:h-[200px] cursor-crosshair touch-none select-none"
            />
            {!hasStroke && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-[#8B7952]/75">
                <PenTool className="w-5 h-5 mb-1.5" />
                <span className="text-xs font-medium">
                  Assine aqui ({signerName})
                </span>
              </div>
            )}
          </div>

          <label className="flex items-start gap-3 rounded-2xl border border-[#C9A24B]/25 bg-[#171510] p-3.5 cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="signature-agreement-checkbox"
              checked={agreed}
              disabled={submitting}
              onChange={(event) => {
                setAgreed(event.target.checked);
                if (localError) setLocalError(null);
              }}
              className="mt-0.5 h-4 w-4 rounded border-[#C9A24B]/50 bg-[#101010] accent-[#C9A24B]"
            />
            <span className="text-xs leading-relaxed text-[#E7DEC8]">
              Declaro que li integralmente as 11 cláusulas do Contrato de Direitos Autorais{' '}
              <span className="font-mono text-[#E6C677]">{contractCode}</span> e confirmo o
              registro eletrônico definitivo e imutável da minha assinatura.
            </span>
          </label>

          {localError && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {localError}
            </div>
          )}

          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-[11px] text-emerald-200/90">
            <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-400" />
            <span>
              Assinatura vinculada à sua conta autenticada com carimbo oficial de data e hora.
            </span>
          </div>
        </div>

        {/* Rodapé */}
        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 px-5 py-4 border-t border-[#C9A24B]/20 bg-[#0D0D0D]">
          <div className="flex items-center gap-2">
            {onViewContract && (
              <button
                type="button"
                onClick={onViewContract}
                disabled={submitting}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#C9A24B]/30 bg-white/5 px-3.5 py-2.5 text-xs font-medium text-[#E6C677] hover:bg-white/10 transition-colors disabled:opacity-50"
              >
                <FileText className="w-3.5 h-3.5" />
                Visualizar contrato
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="inline-flex items-center justify-center rounded-xl border border-white/10 bg-transparent px-3.5 py-2.5 text-xs font-medium text-[#C4B89E] hover:bg-white/5 hover:text-white transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
          </div>

          <button
            type="button"
            data-testid="confirm-copyright-sign-btn"
            onClick={() => void handleSubmit()}
            disabled={submitting || !hasStroke || !agreed}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-5 py-2.5 text-xs sm:text-sm font-semibold text-[#111111] shadow-[0_6px_22px_rgba(201,162,75,0.35)] hover:brightness-110 transition-all disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Registrando assinatura...
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                Confirmar e Assinar Contrato
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
