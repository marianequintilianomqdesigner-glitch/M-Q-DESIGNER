import { useEffect, useState } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import {
  dismissCommemorativeCampaign,
  fetchActiveCommemorativeCampaign,
  type CommemorativeCampaignDisplay,
} from '../../services/commemorativeService';
import { CommemorativeVideoStage } from '../commemorative/CommemorativeVideoStage';
import { BrandLogo } from '../brand/BrandLogo';

const SESSION_DISMISSED_KEY = 'mq_commemorative_session_closed_v2';

function getSessionClosedIds(): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(SESSION_DISMISSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.map((v) => String(v)))
      : new Set();
  } catch {
    return new Set();
  }
}

function markClosedInSession(campaignId: string): void {
  try {
    const ids = getSessionClosedIds();
    ids.add(campaignId);
    window.sessionStorage.setItem(
      SESSION_DISMISSED_KEY,
      JSON.stringify(Array.from(ids)),
    );
  } catch {
    // ignore storage errors
  }
}

export interface CommemorativePresentationModalProps {
  /** Exclusivo para Cliente autenticado. Quando falso, nunca monta nem consulta RPC. */
  readonly isClient?: boolean;
  /** Nunca abrir durante estado de booting. */
  readonly isBooting?: boolean;
  /** Aguarda fechamento do ClientPendencyModal para jamais empilhar 2 modais. */
  readonly blockedByPendencyModal?: boolean;
  /** Modo pré-visualização usado na Central do Administrador ("Pré-visualizar como cliente"). */
  readonly previewCampaign?: CommemorativeCampaignDisplay | null;
  readonly onClosePreview?: () => void;
}

export function CommemorativePresentationModal({
  isClient = false,
  isBooting = false,
  blockedByPendencyModal = false,
  previewCampaign = null,
  onClosePreview,
}: CommemorativePresentationModalProps) {
  const isPreviewMode = Boolean(previewCampaign);
  const [loadedCampaign, setLoadedCampaign] =
    useState<CommemorativeCampaignDisplay | null>(null);
  const [open, setOpen] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const [busy, setBusy] = useState(false);

  // Carregamento exclusivo para cliente autenticado fora de boot e fora de preview
  useEffect(() => {
    if (isPreviewMode) {
      setDontShowAgain(false);
      setOpen(true);
      return;
    }
    if (!isClient || isBooting) {
      setOpen(false);
      setLoadedCampaign(null);
      return;
    }

    let cancelled = false;
    void fetchActiveCommemorativeCampaign()
      .then((found) => {
        if (cancelled) return;
        if (!found || !found.id) {
          setLoadedCampaign(null);
          setOpen(false);
          return;
        }
        if (getSessionClosedIds().has(found.id)) {
          setLoadedCampaign(null);
          setOpen(false);
          return;
        }
        setLoadedCampaign(found);
        setDontShowAgain(false);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [isClient, isBooting, isPreviewMode]);

  // Aguarda fechamento de qualquer modal de pendência antes de exibir
  useEffect(() => {
    if (isPreviewMode) {
      setOpen(Boolean(previewCampaign));
      return;
    }
    if (!loadedCampaign || !isClient || isBooting) {
      setOpen(false);
      return;
    }
    if (blockedByPendencyModal) {
      setOpen(false);
      return;
    }
    const timer = window.setTimeout(() => {
      if (!getSessionClosedIds().has(loadedCampaign.id)) {
        setOpen(true);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    loadedCampaign,
    isClient,
    isBooting,
    blockedByPendencyModal,
    isPreviewMode,
    previewCampaign,
  ]);

  const campaign = isPreviewMode ? previewCampaign : loadedCampaign;

  // Bloqueio absoluto: nunca renderiza fora de preview se não for cliente autenticado ou se estiver em boot/bloqueado
  if (!isPreviewMode && (!isClient || isBooting || blockedByPendencyModal)) {
    return null;
  }

  if (!open || !campaign) return null;

  const handleClose = async () => {
    if (busy) return;

    if (isPreviewMode) {
      setOpen(false);
      onClosePreview?.();
      return;
    }

    if (dontShowAgain) {
      setBusy(true);
      try {
        await dismissCommemorativeCampaign(campaign.id);
      } finally {
        markClosedInSession(campaign.id);
        setBusy(false);
        setOpen(false);
        setLoadedCampaign(null);
      }
      return;
    }

    // Fechar sem marcar "Não ver novamente": oculta apenas nesta aba (sessionStorage)
    markClosedInSession(campaign.id);
    setOpen(false);
    setLoadedCampaign(null);
  };

  const primaryButtonLabel = dontShowAgain
    ? 'Fechar e não ver novamente'
    : 'Fechar';

  return (
    <div
      data-testid="commemorative-presentation-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="commemorative-presentation-title"
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm sm:p-5"
      style={{
        paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
        paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
      }}
    >
      <div className="relative flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#D4AF55]/55 bg-[#1C1C1C] text-[#F7F7F5] shadow-[0_28px_80px_rgba(0,0,0,0.82)]">
        {/* Botão X superior discreto */}
        <button
          type="button"
          data-testid="commemorative-close-x-btn"
          onClick={() => {
            void handleClose();
          }}
          disabled={busy}
          aria-label="Fechar apresentação comemorativa"
          className="absolute top-3 right-3 z-20 flex h-9 w-9 items-center justify-center rounded-full border border-white/20 bg-[#14120F]/80 text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55]"
        >
          <X size={16} aria-hidden="true" />
        </button>

        {/* Palco cinematográfico em vídeo (Canvas 60fps ou MP4/WebM próprio com fallback automático) */}
        <CommemorativeVideoStage
          videoPresetId={campaign.video_preset_id}
          customVideoUrl={campaign.custom_video_url}
          title={campaign.title}
          showControls
        />

        {/* Mensagem comemorativa com scroll interno seguro em telas pequenas */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5">
          {isPreviewMode && (
            <div className="mb-3 inline-flex items-center rounded-md border border-[#D4AF55]/45 bg-[#D4AF55]/12 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#E6C267]">
              Pré-visualização como cliente
            </div>
          )}

          <div className="flex items-center gap-2.5">
            <BrandLogo size="sm" />
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[#D4AF55]">
                Mariane Quintiliano · Nail Designer
              </p>
              <h2
                id="commemorative-presentation-title"
                className="font-display text-lg font-semibold leading-snug text-[#F7F7F5] sm:text-xl"
              >
                {campaign.title}
              </h2>
            </div>
          </div>

          <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-[#E4E4DF]">
            {campaign.message}
          </p>
        </div>

        {/* Rodapé fixo com checkbox "Não ver novamente" + botão principal dinâmico */}
        <footer className="flex shrink-0 flex-col gap-3 border-t border-white/10 bg-[#161513] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <label
            data-testid="commemorative-dont-show-label"
            className="flex min-h-[40px] cursor-pointer items-center gap-2.5 select-none"
          >
            <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
              <input
                type="checkbox"
                data-testid="commemorative-dont-show-checkbox"
                checked={dontShowAgain}
                onChange={(e) => setDontShowAgain(e.target.checked)}
                disabled={busy}
                className="peer sr-only"
              />
              <span
                className={`flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                  dontShowAgain
                    ? 'border-[#D4AF55] bg-[#D4AF55] text-[#1C1C1C]'
                    : 'border-white/30 bg-[#262522] text-transparent hover:border-[#D4AF55]/70'
                }`}
              >
                <Check size={13} strokeWidth={3} aria-hidden="true" />
              </span>
            </span>
            <span className="text-xs font-medium text-[#F7F7F5]">
              Não ver novamente
            </span>
          </label>

          <button
            type="button"
            data-testid="commemorative-primary-close-btn"
            disabled={busy}
            onClick={() => {
              void handleClose();
            }}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#D4AF55] px-5 text-xs font-bold text-[#1C1C1C] transition-opacity hover:opacity-90 disabled:opacity-60 whitespace-nowrap sm:w-auto sm:text-sm"
          >
            {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
            <span>{primaryButtonLabel}</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
