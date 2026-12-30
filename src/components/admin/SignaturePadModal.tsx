import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eraser,
  FileText,
  Loader2,
  PenTool,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  COPYRIGHT_CONTRACT_DEVELOPER_CPF,
  COPYRIGHT_CONTRACT_DEVELOPER_NAME,
  COPYRIGHT_CONTRACT_OWNER_CPF,
  COPYRIGHT_CONTRACT_OWNER_NAME,
  type ContractParty,
} from '../../utils/copyrightContract';
import { normalizeSignatureImage } from '../../utils/signatureImageFit';

export interface SignaturePadModalProps {
  readonly open: boolean;
  readonly contractCode: string;
  readonly viewerParty: ContractParty;
  readonly signerName: string;
  readonly signerCpf?: string;
  readonly signerRoleLabel?: string;
  readonly completionMode?: boolean;
  readonly submitting?: boolean;
  readonly onClose: () => void;
  readonly onViewContract?: () => void;
  readonly onConfirmSign: (signatureDataUrl: string) => Promise<void> | void;
}

const MIN_SERVER_SIGNATURE_LENGTH = 500;
const MAX_SERVER_SIGNATURE_LENGTH = 250000;

export const SignaturePadModal: React.FC<SignaturePadModalProps> = ({
  open,
  contractCode,
  viewerParty,
  signerName,
  signerCpf,
  completionMode = false,
  submitting = false,
  onClose,
  onViewContract,
  onConfirmSign,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dprRef = useRef<number>(1);
  const cssSizeRef = useRef<{ width: number; height: number }>({
    width: 480,
    height: 190,
  });
  const drawingRef = useRef<boolean>(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const strokeCountRef = useRef<number>(0);

  const [hasStroke, setHasStroke] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [processingExport, setProcessingExport] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const resolvedName =
    signerName.trim() ||
    (viewerParty === 'owner'
      ? COPYRIGHT_CONTRACT_OWNER_NAME
      : COPYRIGHT_CONTRACT_DEVELOPER_NAME);
  const resolvedCpf =
    signerCpf?.trim() ||
    (viewerParty === 'owner'
      ? COPYRIGHT_CONTRACT_OWNER_CPF
      : COPYRIGHT_CONTRACT_DEVELOPER_CPF);

  const exactPartyBanner =
    viewerParty === 'owner'
      ? `Assinatura da Cliente Proprietária — ${resolvedName} (CPF ${resolvedCpf})`
      : `Assinatura do Desenvolvedor — ${resolvedName} (CPF ${resolvedCpf})`;

  const prepareCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(260, Math.round(rect.width || 480));
    const cssHeight = Math.max(160, Math.round(rect.height || 190));
    // Respeita devicePixelRatio exato preservando nitidez e PNG leve (< 250 KB)
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    dprRef.current = dpr;
    cssSizeRef.current = { width: cssWidth, height: cssHeight };

    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Mantém o canvas 100% transparente (a linha-guia fica em camada visual CSS separada)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2.6;
  }, []);

  useEffect(() => {
    if (!open) return;
    setHasStroke(false);
    setAgreed(false);
    setProcessingExport(false);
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
      if (event.key === 'Escape' && !submitting && !processingExport) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, processingExport, onClose]);

  const getPoint = (
    event: React.PointerEvent<HTMLCanvasElement>,
  ): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const { width: logicalW, height: logicalH } = cssSizeRef.current;
    const scaleX = rect.width > 0 ? logicalW / rect.width : 1;
    const scaleY = rect.height > 0 ? logicalH / rect.height : 1;
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (submitting || processingExport) return;
    event.preventDefault();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // ignora se o ambiente não suportar pointer capture
    }

    const point = getPoint(event);
    drawingRef.current = true;
    lastPointRef.current = point;

    ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(point.x, point.y);
    ctx.lineTo(point.x + 0.1, point.y + 0.1);
    ctx.stroke();

    strokeCountRef.current += 1;
    if (!hasStroke) setHasStroke(true);
    if (localError) setLocalError(null);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || submitting || processingExport) return;
    event.preventDefault();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const prev = lastPointRef.current;
    if (!canvas || !ctx || !prev) return;

    const point = getPoint(event);
    ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2.6;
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
    if (submitting || processingExport) return;
    strokeCountRef.current = 0;
    setHasStroke(false);
    setLocalError(null);
    prepareCanvas();
  };

  const handleSubmit = async () => {
    if (submitting || processingExport) return;
    if (!hasStroke || strokeCountRef.current < 1) {
      setLocalError('Desenhe sua assinatura no quadro acima antes de confirmar.');
      return;
    }
    if (!agreed) {
      setLocalError(
        'Marque a declaração de ciência e concordância antes de confirmar sua assinatura.',
      );
      return;
    }
    const canvas = canvasRef.current;
    const rawDataUrl = canvas ? canvas.toDataURL('image/png') : '';
    if (!rawDataUrl || !rawDataUrl.startsWith('data:image/png;base64,')) {
      setLocalError('Não foi possível capturar o traço da assinatura. Tente novamente.');
      return;
    }

    setLocalError(null);
    setProcessingExport(true);

    try {
      // Recorta espaços vazios e centraliza automaticamente o traço antes de salvar no servidor
      const normalized = await normalizeSignatureImage(rawDataUrl, {
        minExportWidth: 420,
        minExportHeight: 140,
        maxExportWidth: 900,
        maxExportHeight: 360,
        skipCache: true,
      });

      let finalDataUrl = normalized.dataUrl || rawDataUrl;
      if (
        !finalDataUrl.startsWith('data:image/png;base64,') ||
        finalDataUrl.length < MIN_SERVER_SIGNATURE_LENGTH ||
        finalDataUrl.length > MAX_SERVER_SIGNATURE_LENGTH
      ) {
        finalDataUrl = rawDataUrl;
      }

      if (finalDataUrl.length < MIN_SERVER_SIGNATURE_LENGTH) {
        setLocalError(
          'O traço da assinatura ficou muito curto. Escreva sua assinatura completa no quadro acima.',
        );
        return;
      }

      await onConfirmSign(finalDataUrl);
    } finally {
      setProcessingExport(false);
    }
  };

  if (!open) return null;

  const busy = submitting || processingExport;

  return (
    <div
      className="fixed inset-0 z-[140] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-sm p-0 sm:p-4"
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
              {completionMode
                ? 'Selo Gráfico Definitivo'
                : 'Assinatura Eletrônica Única'}
            </div>
            <h3
              id="signature-pad-modal-title"
              className="mt-2 font-serif text-lg sm:text-xl font-semibold text-[#F7F1E3]"
            >
              {completionMode
                ? 'Registrar Assinatura Gráfica e Selar'
                : 'Assinar Contrato de Direitos Autorais'}
            </h3>
            <p
              data-testid="signature-modal-party-identity"
              className="mt-1 text-xs font-medium text-[#E6C677] leading-snug"
            >
              {exactPartyBanner}
            </p>
            <p className="mt-0.5 text-[11px] text-[#C4B89E]">
              Código de Verificação:{' '}
              <span className="font-mono text-[#F7F1E3]">{contractCode}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="shrink-0 rounded-xl border border-white/10 bg-white/5 p-2 text-[#C4B89E] hover:bg-white/10 hover:text-white transition-colors disabled:opacity-50"
            aria-label="Fechar janela de assinatura"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Conteúdo */}
        <div className="p-5 space-y-4 overflow-y-auto">
          <div className="flex items-center justify-between gap-2 text-xs text-[#C4B89E]">
            <span>Desenhe sua assinatura centralizada sobre a linha-guia abaixo:</span>
            <button
              type="button"
              data-testid="clear-signature-btn"
              onClick={handleClear}
              disabled={busy || !hasStroke}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-[#E6C677] hover:bg-white/10 transition-colors disabled:opacity-40 shrink-0"
            >
              <Eraser className="w-3.5 h-3.5" />
              Limpar assinatura
            </button>
          </div>

          <div className="relative rounded-2xl border-2 border-[#C9A24B]/45 bg-[#FAF8F3] overflow-hidden shadow-inner">
            {/* Linha-guia centralizada sutil (fora do bitmap exportado) */}
            <div
              aria-hidden="true"
              data-testid="signature-pad-center-guide"
              className="pointer-events-none absolute inset-x-7 top-[58%] border-b border-dashed border-[#C9A24B]/50"
            />
            <canvas
              ref={canvasRef}
              data-testid="signature-pad-canvas"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="relative z-10 block w-full h-[184px] sm:h-[200px] cursor-crosshair touch-none select-none"
            />
            {!hasStroke && (
              <div className="pointer-events-none absolute inset-0 z-0 flex flex-col items-center justify-center text-[#8B7952]/75 px-4 text-center pb-5">
                <PenTool className="w-5 h-5 mb-1.5" />
                <span className="text-xs font-medium">
                  Assine aqui ({resolvedName})
                </span>
              </div>
            )}
          </div>

          <label className="flex items-start gap-3 rounded-2xl border border-[#C9A24B]/25 bg-[#171510] p-3.5 cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="signature-agreement-checkbox"
              checked={agreed}
              disabled={busy}
              onChange={(event) => {
                setAgreed(event.target.checked);
                if (localError) setLocalError(null);
              }}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#C9A24B]/50 bg-[#101010] accent-[#C9A24B]"
            />
            <span className="text-xs leading-relaxed text-[#E7DEC8]">
              Declaro que li integralmente todas as cláusulas deste contrato, concordo com seus termos nos moldes da Medida Provisória nº 2.200-2/2001 e da Lei nº 14.063/2020, e estou ciente de que esta assinatura é única, definitiva e irretratável.
            </span>
          </label>

          {/* Aviso obrigatório de irretratabilidade antes do botão */}
          <div
            data-testid="signature-irreversible-warning"
            className="flex items-start gap-2.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300 mt-0.5" />
            <span>
              Atenção: a assinatura funciona apenas uma vez e não poderá ser refeita após confirmada.
            </span>
          </div>

          {localError && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {localError}
            </div>
          )}

          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-[11px] text-emerald-200/90">
            <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-400" />
            <span>
              Registro protegido com CPF, carimbo oficial no fuso de Rondônia, IP real e selo criptográfico SHA-256.
            </span>
          </div>
        </div>

        {/* Rodapé */}
        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 px-5 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:py-4 border-t border-[#C9A24B]/20 bg-[#0D0D0D]">
          <div className="flex items-center gap-2">
            {onViewContract && (
              <button
                type="button"
                onClick={onViewContract}
                disabled={busy}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#C9A24B]/30 bg-white/5 px-3.5 py-2.5 text-xs font-medium text-[#E6C677] hover:bg-white/10 transition-colors disabled:opacity-50"
              >
                <FileText className="w-3.5 h-3.5" />
                Visualizar Contrato
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="inline-flex items-center justify-center rounded-xl border border-white/10 bg-transparent px-3.5 py-2.5 text-xs font-medium text-[#C4B89E] hover:bg-white/5 hover:text-white transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
          </div>

          <button
            type="button"
            data-testid="confirm-copyright-sign-btn"
            onClick={() => void handleSubmit()}
            disabled={busy || !hasStroke || !agreed}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-5 py-2.5 text-xs sm:text-sm font-semibold text-[#111111] shadow-[0_6px_22px_rgba(201,162,75,0.35)] hover:brightness-110 transition-all disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {busy ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Registrando assinatura...
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                Confirmar e Assinar Definitivamente
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
