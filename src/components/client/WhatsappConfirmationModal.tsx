import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Instagram,
  Loader2,
  Mail,
  MessageCircle,
  X,
} from 'lucide-react';
import { sendStudioDirectMessageToClient } from '../../services/clientMessagesService';
import {
  copyTextSafely,
  type EnqueueBotReplyResult,
} from '../../services/whatsappBotService';
import type { StudioDirectPortalMessagePayload } from '../../utils/clientAccountClassification';
import { toast } from '../../utils/toastBus';
import {
  resolveInstagramDirectHref,
  type WhatsappMessageResult,
} from '../../utils/whatsapp';

interface WhatsappConfirmationCardProps {
  readonly result: WhatsappMessageResult;
  readonly bookingCode?: string;
  readonly botReceipt?: EnqueueBotReplyResult | null;
  readonly portalDelivery?: StudioDirectPortalMessagePayload | null;
  readonly sessionToken?: string | null;
  readonly instagramTarget?: 'studio' | 'inbox';
  readonly primaryActionLabel?: string;
  readonly onPrimaryAction?: () => void;
  readonly secondaryActionLabel?: string;
  readonly onSecondaryAction?: () => void;
  readonly compact?: boolean;
}

/**
 * Painel limpo e luxuoso de conclusão para os fluxos de confirmação via WhatsApp Business (`wa.me`),
 * Instagram Direct e entrega direta no Portal da Cliente Cadastrada.
 * Usa âncora nativa `<a target="_blank" rel="noopener noreferrer">` (nunca `window.open`).
 */
export function WhatsappConfirmationCard({
  result,
  bookingCode,
  botReceipt = null,
  portalDelivery = null,
  sessionToken = null,
  instagramTarget = 'inbox',
  primaryActionLabel,
  onPrimaryAction,
  secondaryActionLabel,
  onSecondaryAction,
  compact = false,
}: WhatsappConfirmationCardProps) {
  const isInstagram = result.channel === 'instagram';
  const [copied, setCopied] = useState(false);
  const [autoCopied, setAutoCopied] = useState(false);
  const [sendingPortal, setSendingPortal] = useState(false);
  const [sentPortal, setSentPortal] = useState(false);
  const [portalFeedback, setPortalFeedback] = useState<string | null>(null);

  const handleCopy = useCallback(async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(result.message);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2600);
      }
    } catch {
      setCopied(false);
    }
  }, [result.message]);

  useEffect(() => {
    if (!isInstagram) return;
    let active = true;
    const autoCopy = async () => {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(result.message);
          if (active) {
            setAutoCopied(true);
            setCopied(true);
          }
        }
      } catch {
        // Alguns navegadores exigem clique explícito para clipboard; botão manual cobre 100%.
      }
    };
    void autoCopy();
    return () => {
      active = false;
    };
  }, [isInstagram, result.message]);

  const handleSendPortal = async () => {
    if (!portalDelivery) return;
    setSendingPortal(true);
    setPortalFeedback(null);
    try {
      await sendStudioDirectMessageToClient(portalDelivery, sessionToken);
      setSentPortal(true);
      setPortalFeedback(
        'Mensagem com detalhes do serviço, valor e horário enviada direto para o Portal da Cliente!',
      );
    } catch (err) {
      setPortalFeedback(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar para o portal da cliente.',
      );
    } finally {
      setSendingPortal(false);
    }
  };

  const instagramDirectHref = resolveInstagramDirectHref(
    undefined,
    instagramTarget,
  );

  return (
    <div
      data-testid={`whatsapp-flow-${result.flow}`}
      className={`flex min-h-0 flex-col rounded-xl border border-mq-gold/60 bg-mq-charcoal ${
        compact ? 'p-4' : 'p-5 sm:p-6'
      }`}
    >
      <div className="flex items-start gap-3 pr-8">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-mq-gold/50 bg-mq-black text-mq-gold">
          {isInstagram ? (
            <Instagram size={19} aria-hidden="true" />
          ) : (
            <CheckCircle2 size={20} aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-semibold text-mq-white sm:text-xl">
            {result.title}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-mq-muted">
            {result.subtitle}
          </p>
          {bookingCode && (
            <p className="mt-2 font-mono text-xs font-semibold text-mq-gold tabular-nums">
              Código da reserva: {bookingCode}
            </p>
          )}
        </div>
      </div>

      {/* Prévia da mensagem formatada com rolagem interna isolada */}
      <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-mq-border bg-mq-black">
        <div className="flex items-center justify-between gap-2 border-b border-mq-border px-3 py-2">
          <span className="truncate text-[11px] font-semibold text-mq-muted">
            {isInstagram
              ? 'Mensagem pronta para o Direct do Instagram'
              : 'Mensagem pronta para envio'}
          </span>
          <button
            type="button"
            data-testid="confirmation-copy-btn"
            onClick={() => {
              void handleCopy();
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-mq-border px-2 py-1 text-[11px] font-medium text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
          >
            {copied ? (
              <>
                <Check size={12} className="text-mq-gold" aria-hidden="true" />
                <span className="text-mq-gold">Copiada</span>
              </>
            ) : (
              <>
                <Copy size={12} aria-hidden="true" />
                <span>Copiar texto</span>
              </>
            )}
          </button>
        </div>
        <pre
          data-testid="confirmation-message-preview"
          className="mq-scroll-isolated max-h-56 whitespace-pre-wrap break-words px-3 py-2.5 font-sans text-xs leading-relaxed text-mq-white/90"
        >
          {result.message}
        </pre>
      </div>

      {isInstagram && autoCopied && (
        <p
          data-testid="instagram-autocopied-notice"
          className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-mq-gold"
        >
          <Check size={12} aria-hidden="true" />
          <span>
            Texto copiado automaticamente — basta abrir o Direct e colar na conversa.
          </span>
        </p>
      )}

      {portalFeedback && (
        <p
          role="status"
          data-testid="confirmation-portal-feedback"
          className="mt-2 rounded-lg border border-emerald-400/45 bg-emerald-950/35 px-3 py-2 text-[11px] text-emerald-200"
        >
          {portalFeedback}
        </p>
      )}

      <div className="mt-4 flex flex-col gap-2">
        {portalDelivery && (
          <button
            type="button"
            disabled={sendingPortal}
            data-testid="confirmation-send-portal-btn"
            onClick={() => {
              void handleSendPortal();
            }}
            className={`inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg px-4 text-center text-xs font-bold transition-opacity hover:opacity-90 disabled:opacity-50 ${
              sentPortal
                ? 'border border-emerald-400/60 bg-emerald-950/45 text-emerald-200'
                : 'bg-mq-gold text-mq-black'
            }`}
          >
            {sendingPortal ? (
              <Loader2 size={15} className="animate-spin" aria-hidden="true" />
            ) : sentPortal ? (
              <CheckCircle2 size={16} aria-hidden="true" />
            ) : (
              <Mail size={16} aria-hidden="true" />
            )}
            <span>
              {sendingPortal
                ? 'Enviando ao Portal da Cliente...'
                : sentPortal
                  ? 'Enviado no Portal da Cliente!'
                  : 'Enviar no Portal da Cliente (Sem Link)'}
            </span>
          </button>
        )}

        {!isInstagram && botReceipt && botReceipt.targetUrl ? (
          <div className="space-y-1.5">
            <a
              href={botReceipt.targetUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="whatsapp-bot-receipt-btn"
              onClick={() => {
                void copyTextSafely(botReceipt.triggerMessage).then((ok) => {
                  if (ok && botReceipt.linkStrategy === 'official_link_copy') {
                    toast.info(
                      'Mensagem curta copiada! Cole e envie no WhatsApp Business para receber seu comprovante automático.',
                      { durationMs: 5000 },
                    );
                  }
                });
              }}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#25D366] px-4 text-center text-xs font-bold text-[#111111] transition-opacity hover:opacity-90"
            >
              <MessageCircle size={17} className="shrink-0" aria-hidden="true" />
              <span>Confirmar e receber comprovante automático no WhatsApp</span>
              <ExternalLink size={14} className="shrink-0" aria-hidden="true" />
            </a>
            {botReceipt.linkStrategy === 'official_link_copy' && (
              <p className="text-center text-[10px] leading-snug text-mq-muted">
                Ao abrir nosso WhatsApp Business, cole e envie a mensagem curta
                (#{botReceipt.referenceCode}) para receber o comprovante
                automático na hora.
              </p>
            )}
          </div>
        ) : result.url ? (
          <a
            href={result.url}
            target="_blank"
            rel="noopener noreferrer"
            data-testid={
              isInstagram
                ? 'instagram-direct-action-link'
                : 'whatsapp-action-link'
            }
            onClick={() => {
              if (isInstagram) {
                void handleCopy();
              }
            }}
            className={`inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg px-4 text-center text-xs font-bold transition-opacity hover:opacity-90 ${
              isInstagram
                ? 'bg-mq-gold text-mq-black'
                : 'bg-[#25D366] text-[#111111]'
            }`}
          >
            {isInstagram ? (
              <Instagram size={17} className="shrink-0" aria-hidden="true" />
            ) : (
              <MessageCircle size={17} className="shrink-0" aria-hidden="true" />
            )}
            <span>{result.buttonLabel}</span>
            <ExternalLink size={14} className="shrink-0" aria-hidden="true" />
          </a>
        ) : (
          <div className="w-full rounded-lg border border-mq-gold/40 bg-mq-black px-3 py-2.5 text-xs text-mq-muted">
            Telefone não informado. Use o botão{' '}
            <strong className="text-mq-white">Copiar texto</strong> acima ou envie pelo Instagram Direct.
          </div>
        )}

        {!isInstagram && (
          <a
            href={instagramDirectHref}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="confirmation-instagram-secondary-link"
            onClick={() => {
              void handleCopy();
            }}
            className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-4 text-center text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
          >
            <Instagram size={15} className="shrink-0" aria-hidden="true" />
            <span>Copiar e Abrir Instagram Direct</span>
            <ExternalLink size={13} className="shrink-0" aria-hidden="true" />
          </a>
        )}

        {((primaryActionLabel && onPrimaryAction) ||
          (secondaryActionLabel && onSecondaryAction)) && (
          <div className="flex flex-col gap-2 sm:flex-row">
            {primaryActionLabel && onPrimaryAction && (
              <button
                type="button"
                onClick={onPrimaryAction}
                className="inline-flex min-h-[42px] flex-1 items-center justify-center rounded-lg border border-mq-gold/55 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
              >
                {primaryActionLabel}
              </button>
            )}

            {secondaryActionLabel && onSecondaryAction && (
              <button
                type="button"
                onClick={onSecondaryAction}
                className="inline-flex min-h-[42px] flex-1 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60"
              >
                {secondaryActionLabel}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface WhatsappConfirmationModalProps {
  readonly result: WhatsappMessageResult;
  readonly bookingCode?: string;
  readonly botReceipt?: EnqueueBotReplyResult | null;
  readonly portalDelivery?: StudioDirectPortalMessagePayload | null;
  readonly sessionToken?: string | null;
  readonly instagramTarget?: 'studio' | 'inbox';
  readonly onClose: () => void;
}

export function WhatsappConfirmationModal({
  result,
  bookingCode,
  botReceipt = null,
  portalDelivery = null,
  sessionToken = null,
  instagramTarget = 'inbox',
  onClose,
}: WhatsappConfirmationModalProps) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={result.title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs sm:p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="relative flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden">
        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar confirmação"
          className="absolute top-3 right-3 z-10 flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-white"
        >
          <X size={16} aria-hidden="true" />
        </button>

        <WhatsappConfirmationCard
          result={result}
          bookingCode={bookingCode}
          botReceipt={botReceipt}
          portalDelivery={portalDelivery}
          sessionToken={sessionToken}
          instagramTarget={instagramTarget}
          secondaryActionLabel="Concluir"
          onSecondaryAction={onClose}
        />
      </div>
    </div>
  );
}
