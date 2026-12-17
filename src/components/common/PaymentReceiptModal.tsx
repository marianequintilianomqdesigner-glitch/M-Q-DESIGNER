import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Instagram,
  Loader2,
  Mail,
  MessageCircle,
  Printer,
  ReceiptText,
  Sparkles,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { sendStudioDirectMessageToClient } from '../../services/clientMessagesService';
import { triggerGmailPushBotEvent } from '../../services/gmailPushBotService';
import {
  buildThankYouForReceipt,
  classifyThankYouServiceDomain,
  dispatchThankYouWithReceiptInstagram,
  dispatchThankYouWithReceiptWhatsapp,
  getInstagramDirectUrl,
  triggerReceiptBlobDownload,
  type ThankYouServiceDomain,
} from '../../services/messageDispatchService';
import {
  generateReceiptPngBlob,
  issueOfficialPaymentReceipt,
  type GeneratedReceiptImage,
} from '../../services/receiptImageGenerator';
import { formatPriceBRL } from '../../utils/catalog';
import {
  buildDirectPortalMessageFromReceipt,
  classifyClientAccount,
} from '../../utils/clientAccountClassification';
import { PAYMENT_METHOD_LABELS } from '../../utils/crmFinance';
import { buildPaymentReceiptPdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  buildReceiptShareCaption,
  formatReceiptDateTimeBR,
  type PaymentReceiptData,
  type ReceiptFallbackInput,
} from '../../utils/receiptFormatting';

export interface PaymentReceiptModalProps {
  readonly open: boolean;
  readonly paymentId: string | null;
  readonly fallback: ReceiptFallbackInput | null;
  readonly serviceCategory?: string | null;
  readonly sessionToken?: string | null;
  readonly audience?: 'admin' | 'client';
  readonly onClose: () => void;
}

const DOMAIN_BADGE_LABELS: Record<ThankYouServiceDomain, string> = {
  manicure: 'Unhas / Manicure',
  pedicure: 'Pedicure',
  trancas: 'Tranças',
  cabelo: 'Cabelo',
  generic: 'Atendimento',
};

export function PaymentReceiptModal({
  open,
  paymentId,
  fallback,
  serviceCategory = null,
  sessionToken = null,
  audience = 'admin',
  onClose,
}: PaymentReceiptModalProps) {
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [receiptData, setReceiptData] = useState<PaymentReceiptData | null>(null);
  const [image, setImage] = useState<GeneratedReceiptImage | null>(null);
  const [thankYouMessage, setThankYouMessage] = useState<string>('');
  const [copiedText, setCopiedText] = useState<boolean>(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [waFallbackUrl, setWaFallbackUrl] = useState<string | null>(null);
  const [igReadyToOpen, setIgReadyToOpen] = useState<boolean>(false);
  const [sendingToPortal, setSendingToPortal] = useState<boolean>(false);
  const [sentToPortal, setSentToPortal] = useState<boolean>(false);

  useAutoDismiss(actionFeedback, () => setActionFeedback(null), 5000);
  useAutoDismiss(copiedText ? 'copied' : null, () => setCopiedText(false), 3000);

  useEffect(() => {
    if (!open || !paymentId || !fallback) {
      setReceiptData(null);
      setImage(null);
      setError(null);
      setThankYouMessage('');
      setActionFeedback(null);
      setWaFallbackUrl(null);
      setIgReadyToOpen(false);
      setSendingToPortal(false);
      setSentToPortal(false);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    setActionFeedback(null);
    setWaFallbackUrl(null);
    setIgReadyToOpen(false);
    setSendingToPortal(false);
    setSentToPortal(false);

    void issueOfficialPaymentReceipt(paymentId, fallback, {
      sessionToken,
      audience,
    })
      .then(async (issued) => {
        if (!active) return;
        setReceiptData(issued);
        setThankYouMessage(
          audience === 'admin'
            ? buildThankYouForReceipt(issued, serviceCategory)
            : buildReceiptShareCaption(issued),
        );
        const generated = await generateReceiptPngBlob(issued);
        if (!active) return;
        setImage(generated);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Não foi possível gerar a imagem oficial do recibo.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, paymentId, fallback, serviceCategory, sessionToken, audience]);

  const detectedDomain = useMemo<ThankYouServiceDomain>(
    () =>
      receiptData
        ? classifyThankYouServiceDomain(receiptData.serviceName, serviceCategory)
        : 'generic',
    [receiptData, serviceCategory],
  );

  const effectiveMessage = useMemo(() => {
    const trimmed = thankYouMessage.trim();
    if (trimmed) return trimmed;
    if (!receiptData) return '';
    return audience === 'admin'
      ? buildThankYouForReceipt(receiptData, serviceCategory)
      : buildReceiptShareCaption(receiptData);
  }, [thankYouMessage, receiptData, audience, serviceCategory]);

  const clientClassification = useMemo(
    () =>
      classifyClientAccount({
        clientId: receiptData?.clientId ?? fallback?.clientId ?? null,
        preClientId: receiptData?.preClientId ?? fallback?.preClientId ?? null,
        contactChannel:
          receiptData?.contactChannel ?? fallback?.contactChannel ?? null,
        clientPhone: receiptData?.clientPhone ?? fallback?.clientPhone ?? null,
      }),
    [receiptData, fallback],
  );

  if (!open) return null;

  const isAdmin = audience === 'admin';
  const instagramTarget: 'studio' | 'inbox' = isAdmin ? 'inbox' : 'studio';

  const handleCopyMessage = async () => {
    if (!effectiveMessage) return;
    try {
      await navigator.clipboard?.writeText(effectiveMessage);
      setCopiedText(true);
      setActionFeedback('Mensagem de agradecimento copiada!');
    } catch {
      setActionFeedback('Selecione o texto acima para copiar manualmente.');
    }
  };

  const handleSendToClientPortal = async () => {
    if (!receiptData || !clientClassification.canSendInAppToClientPortal) return;
    const payload = buildDirectPortalMessageFromReceipt({
      receipt: receiptData,
      thankYouMessage: effectiveMessage,
      serviceCategory,
    });
    if (!payload) return;

    setSendingToPortal(true);
    setActionFeedback(null);
    try {
      await sendStudioDirectMessageToClient(payload, sessionToken);
      if (receiptData.clientId) {
        const formattedAmount = formatPriceBRL(receiptData.amountPaid);
        const methodLabel =
          PAYMENT_METHOD_LABELS[receiptData.paymentMethod] ??
          receiptData.paymentMethod;
        const formattedPaidAt = formatReceiptDateTimeBR(receiptData.paidAt);

        void triggerGmailPushBotEvent({
          botFlow: 'payment_receipt',
          targetScope: 'client_user',
          targetUserId: receiptData.clientId,
          pushCategory: 'payments',
          title: `Recibo oficial disponível · ${receiptData.receiptCode}`,
          body: `${receiptData.serviceName} (${formattedAmount}) — agradecemos sua preferência!`,
          actionUrl: '/mensagens',
          templatePayload: {
            clientName: receiptData.clientName,
            serviceName: receiptData.serviceName,
            amountFormatted: formattedAmount,
            receiptCode: receiptData.receiptCode,
            paymentMethod: methodLabel,
            paidAt: formattedPaidAt,
            thankYouMessage: effectiveMessage,
          },
          relatedEntityId: receiptData.paymentId,
          sessionToken,
        });
      }
      setSentToPortal(true);
      setActionFeedback(
        'Recibo enviado no Portal da Cliente e disparado automaticamente via Gmail e Push!',
      );
    } catch (err) {
      setActionFeedback(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar para o portal da cliente.',
      );
    } finally {
      setSendingToPortal(false);
    }
  };

  const handleSendWhatsapp = async () => {
    if (!image || !receiptData) return;
    setActionFeedback(null);

    const targetPhone =
      audience === 'client'
        ? receiptData.studioWhatsapp
        : receiptData.clientPhone;

    const result = await dispatchThankYouWithReceiptWhatsapp({
      file: image.file,
      blob: image.blob,
      filename: image.filename,
      receiptCode: receiptData.receiptCode,
      message: effectiveMessage,
      targetPhone,
      fallbackToStudio: audience === 'client',
      autoOpen: true,
    });

    if (result.fallbackUrl) {
      setWaFallbackUrl(result.fallbackUrl);
    }
    if (result.feedback) {
      setActionFeedback(result.feedback);
    }
  };

  const handleSendInstagram = async () => {
    if (!image || !receiptData) return;
    setActionFeedback(null);

    const result = await dispatchThankYouWithReceiptInstagram({
      file: image.file,
      blob: image.blob,
      filename: image.filename,
      receiptCode: receiptData.receiptCode,
      message: effectiveMessage,
      target: instagramTarget,
      autoOpen: true,
    });

    if (!result.sharedNatively) {
      setIgReadyToOpen(true);
    }
    if (result.feedback) {
      setActionFeedback(result.feedback);
    }
  };

  const handleDownloadPng = () => {
    if (!image) return;
    triggerReceiptBlobDownload(image.blob, image.filename);
    setActionFeedback(`Recibo PNG baixado (${image.filename})!`);
  };

  const handlePrint = () => {
    if (!image) return;
    window.print();
  };

  const handleDownloadPdf = () => {
    if (!receiptData) return;
    const spec = buildPaymentReceiptPdfSpec(receiptData);
    const result = downloadStudioPdf(spec);
    setActionFeedback(`Recibo oficial em PDF baixado (${result.filename})!`);
  };

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Recibo oficial de pagamento"
        data-testid="payment-receipt-modal"
        className="mq-no-print safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/85 sm:p-5"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
            isAdmin ? 'max-w-4xl' : 'max-w-2xl'
          }`}
        >
          {/* Cabeçalho compacto */}
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
                <ReceiptText size={16} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate font-display text-base font-semibold text-mq-white">
                  {isAdmin
                    ? 'Agradecimento e Recibo Oficial'
                    : 'Recibo Oficial de Pagamento'}
                </h2>
                <p className="truncate font-mono text-[11px] text-mq-gold tabular-nums">
                  {receiptData
                    ? `${receiptData.receiptCode} · ${receiptData.clientName}`
                    : 'Gerando comprovante em alta resolução...'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar recibo"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </header>

          {/* Corpo 100dvh-safe com prévia PNG nítida + agradecimento inteligente + ações */}
          <div
            className={`mq-scroll-isolated grid min-h-0 flex-1 grid-cols-1 gap-3.5 p-3.5 sm:overflow-hidden sm:p-4 ${
              isAdmin
                ? 'lg:grid-cols-[minmax(0,1fr)_350px]'
                : 'sm:grid-cols-[1fr_230px]'
            }`}
          >
            {/* Prévia real da imagem PNG 1080x1520 */}
            <div className="flex min-h-[240px] items-center justify-center overflow-hidden rounded-xl border border-mq-border bg-mq-black p-2.5">
              {loading ? (
                <div className="flex flex-col items-center gap-2 text-xs text-mq-muted">
                  <Loader2 size={22} className="animate-spin text-mq-gold" />
                  <span>Renderizando recibo em alta definição...</span>
                </div>
              ) : error ? (
                <div className="flex max-w-xs flex-col items-center gap-2 text-center text-xs text-red-300">
                  <AlertCircle size={22} aria-hidden="true" />
                  <span>{error}</span>
                </div>
              ) : image ? (
                <img
                  src={image.dataUrl}
                  alt={`Recibo oficial ${receiptData?.receiptCode ?? ''}`}
                  data-testid="receipt-png-preview"
                  className="max-h-[50dvh] w-auto rounded-lg object-contain shadow-lg lg:max-h-[72dvh]"
                />
              ) : null}
            </div>

            {/* Coluna direita: Mensagem de Agradecimento (Admin) + Botões de Envio/Exportação */}
            <div className="mq-scroll-isolated flex min-h-0 flex-col justify-start gap-2.5">
              {isAdmin && (
                <div className="space-y-1.5 rounded-xl border border-mq-border bg-mq-black p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Sparkles
                        size={13}
                        className="shrink-0 text-mq-gold"
                        aria-hidden="true"
                      />
                      <label
                        htmlFor="receipt-thankyou-editor"
                        className="truncate text-[11px] font-semibold uppercase tracking-wide text-mq-gold"
                      >
                        Mensagem de Agradecimento
                      </label>
                    </div>
                    <span
                      data-testid="receipt-service-domain-badge"
                      className="shrink-0 rounded border border-mq-gold/40 bg-mq-charcoal px-1.5 py-0.5 text-[10px] font-medium text-mq-gold"
                    >
                      {DOMAIN_BADGE_LABELS[detectedDomain]}
                    </span>
                  </div>

                  <textarea
                    id="receipt-thankyou-editor"
                    data-testid="receipt-thankyou-textarea"
                    rows={7}
                    value={thankYouMessage}
                    onChange={(e) => setThankYouMessage(e.target.value)}
                    placeholder="Carregando mensagem personalizada..."
                    className="w-full resize-none rounded-lg border border-mq-border bg-mq-charcoal p-2 text-[11px] leading-relaxed text-mq-white focus:border-mq-gold focus:outline-none"
                  />

                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="receipt-copy-thankyou-btn"
                      disabled={!effectiveMessage}
                      onClick={() => {
                        void handleCopyMessage();
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-mq-border bg-mq-charcoal px-2 text-[10px] font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold disabled:opacity-45"
                    >
                      {copiedText ? <Check size={11} /> : <Copy size={11} />}
                      <span>{copiedText ? 'Copiada!' : 'Copiar texto'}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                    {isAdmin
                      ? 'Enviar Agradecimento e Recibo'
                      : 'Enviar ou Salvar Recibo'}
                  </p>
                  {isAdmin && (
                    <span
                      data-testid="receipt-client-account-badge"
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                        clientClassification.isRegistered
                          ? 'border-emerald-400/50 bg-emerald-950/35 text-emerald-200'
                          : 'border-amber-400/50 bg-amber-950/35 text-amber-200'
                      }`}
                    >
                      {clientClassification.isRegistered ? (
                        <UserCheck size={10} aria-hidden="true" />
                      ) : (
                        <UserPlus size={10} aria-hidden="true" />
                      )}
                      <span>{clientClassification.statusLabel}</span>
                    </span>
                  )}
                </div>

                {isAdmin && clientClassification.canSendInAppToClientPortal && (
                  <button
                    type="button"
                    disabled={!receiptData || sendingToPortal}
                    data-testid="receipt-send-portal-btn"
                    onClick={() => {
                      void handleSendToClientPortal();
                    }}
                    className={`flex h-10 w-full items-center justify-center gap-2 rounded-lg px-3 text-xs font-bold transition-opacity hover:opacity-90 disabled:opacity-45 ${
                      sentToPortal
                        ? 'border border-emerald-400/60 bg-emerald-950/45 text-emerald-200'
                        : 'bg-mq-gold text-mq-black'
                    }`}
                  >
                    {sendingToPortal ? (
                      <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    ) : sentToPortal ? (
                      <CheckCircle2 size={15} aria-hidden="true" />
                    ) : (
                      <Mail size={15} aria-hidden="true" />
                    )}
                    <span>
                      {sendingToPortal
                        ? 'Enviando via Gmail + Push...'
                        : sentToPortal
                          ? 'Enviado via Gmail + Push!'
                          : 'Enviar via Gmail + Push (Portal)'}
                    </span>
                  </button>
                )}

                {isAdmin && clientClassification.isPreRegistered && (
                  <>
                    <p
                      data-testid="receipt-prereg-portal-hint"
                      className="rounded-lg border border-amber-400/35 bg-amber-950/20 px-2.5 py-1.5 text-[10px] leading-relaxed text-amber-200"
                    >
                      Cliente em pré-cadastro: envie o recibo pelo WhatsApp ou Instagram. Assim que ela concluir o cadastro pelo link, receberá tudo via Gmail e Push.
                    </p>

                    <button
                      type="button"
                      disabled={!image}
                      data-testid="receipt-whatsapp-btn"
                      onClick={() => {
                        void handleSendWhatsapp();
                      }}
                      className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45"
                    >
                      <MessageCircle size={15} aria-hidden="true" />
                      <span>WhatsApp (Pré-Cadastro · Recibo)</span>
                    </button>

                    {waFallbackUrl && (
                      <a
                        href={waFallbackUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="receipt-whatsapp-open-link"
                        className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-400/50 bg-emerald-950/35 px-3 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500 hover:text-mq-black"
                      >
                        <span>Abrir conversa no WhatsApp</span>
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    )}

                    <button
                      type="button"
                      disabled={!image}
                      data-testid="receipt-instagram-btn"
                      onClick={() => {
                        void handleSendInstagram();
                      }}
                      className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-mq-gold/60 bg-mq-gold/15 px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-45"
                    >
                      <Instagram size={15} aria-hidden="true" />
                      <span>Instagram Direct (Pré-Cadastro)</span>
                    </button>

                    {igReadyToOpen && (
                      <a
                        href={getInstagramDirectUrl(instagramTarget)}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="receipt-instagram-open-link"
                        className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-black px-3 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                      >
                        <span>Abrir Direct do Instagram</span>
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    )}
                  </>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!image}
                    data-testid="receipt-download-btn"
                    onClick={handleDownloadPng}
                    className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold disabled:opacity-45"
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>Baixar PNG</span>
                  </button>

                  <button
                    type="button"
                    disabled={!image}
                    data-testid="receipt-print-btn"
                    onClick={handlePrint}
                    className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold disabled:opacity-45"
                  >
                    <Printer size={14} aria-hidden="true" />
                    <span>Imprimir</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!receiptData}
                  data-testid="receipt-pdf-btn"
                  onClick={handleDownloadPdf}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45"
                >
                  <FileText size={15} aria-hidden="true" />
                  <span>Baixar Recibo Oficial (PDF)</span>
                </button>
              </div>

              {actionFeedback && (
                <div
                  role="status"
                  className="flex items-start gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-950/35 px-2.5 py-2 text-[11px] leading-snug text-emerald-100"
                >
                  <CheckCircle2
                    size={13}
                    className="mt-0.5 shrink-0 text-emerald-300"
                    aria-hidden="true"
                  />
                  <span>{actionFeedback}</span>
                </div>
              )}

              <button
                type="button"
                onClick={onClose}
                className="mt-auto flex h-9 w-full shrink-0 items-center justify-center rounded-lg border border-mq-border text-xs font-medium text-mq-muted hover:text-mq-white"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Portal invisível em tela, exclusivo para impressão limpa em A5/A4 */}
      {image &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="mq-print-receipt-root" aria-hidden="true">
            <img
              src={image.dataUrl}
              alt={`Recibo ${receiptData?.receiptCode ?? ''}`}
              className="mq-print-receipt-img"
            />
          </div>,
          document.body,
        )}
    </>
  );
}
