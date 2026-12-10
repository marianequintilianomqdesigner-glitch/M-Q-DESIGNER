import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Instagram,
  Loader2,
  MessageCircle,
  Printer,
  ReceiptText,
  Sparkles,
  X,
} from 'lucide-react';
import {
  buildServiceThankYouMessage,
  dispatchThankYouWithReceiptInstagram,
  dispatchThankYouWithReceiptWhatsapp,
} from '../../services/messageDispatchService';
import {
  generateReceiptPngBlob,
  issueOfficialPaymentReceipt,
  type GeneratedReceiptImage,
} from '../../services/receiptImageGenerator';
import { resolveInstagramDirectHref } from '../../services/whatsappService';
import { buildPaymentReceiptPdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  buildReceiptShareCaption,
  type PaymentReceiptData,
  type ReceiptFallbackInput,
} from '../../utils/receiptFormatting';

export interface PaymentReceiptModalProps {
  readonly open: boolean;
  readonly paymentId: string | null;
  readonly fallback: ReceiptFallbackInput | null;
  readonly sessionToken?: string | null;
  readonly audience?: 'admin' | 'client';
  readonly onClose: () => void;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export function PaymentReceiptModal({
  open,
  paymentId,
  fallback,
  sessionToken = null,
  audience = 'admin',
  onClose,
}: PaymentReceiptModalProps) {
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [receiptData, setReceiptData] = useState<PaymentReceiptData | null>(null);
  const [image, setImage] = useState<GeneratedReceiptImage | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [waFallbackUrl, setWaFallbackUrl] = useState<string | null>(null);
  const [igReadyToOpen, setIgReadyToOpen] = useState<boolean>(false);

  useAutoDismiss(actionFeedback, () => setActionFeedback(null));

  useEffect(() => {
    if (!open || !paymentId || !fallback) {
      setReceiptData(null);
      setImage(null);
      setError(null);
      setActionFeedback(null);
      setWaFallbackUrl(null);
      setIgReadyToOpen(false);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    setActionFeedback(null);
    setWaFallbackUrl(null);
    setIgReadyToOpen(false);

    void issueOfficialPaymentReceipt(paymentId, fallback, {
      sessionToken,
      audience,
    })
      .then(async (issued) => {
        if (!active) return;
        setReceiptData(issued);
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
  }, [open, paymentId, fallback, sessionToken, audience]);

  const thankYouMessage = useMemo(() => {
    if (!receiptData) return '';
    return buildServiceThankYouMessage({
      clientName: receiptData.clientName,
      serviceName: receiptData.serviceName,
      serviceCategory: receiptData.serviceCategory ?? fallback?.serviceCategory ?? null,
      totalPaid: receiptData.amountPaid,
      studioName: receiptData.studioName,
    });
  }, [receiptData, fallback?.serviceCategory]);

  const shareCaption = useMemo(() => {
    if (!receiptData) return '';
    return audience === 'admin'
      ? thankYouMessage
      : buildReceiptShareCaption(receiptData);
  }, [audience, receiptData, thankYouMessage]);

  if (!open) return null;

  const handleSendWhatsapp = async () => {
    if (!image || !receiptData) return;
    setActionFeedback(null);
    const targetPhone =
      audience === 'client'
        ? receiptData.studioWhatsapp
        : receiptData.clientPhone;

    const outcome = await dispatchThankYouWithReceiptWhatsapp({
      message: shareCaption,
      clientPhone: targetPhone,
      receiptImage: image,
      receiptTitle: `Recibo ${receiptData.receiptCode}`,
    });

    if (outcome.url) {
      setWaFallbackUrl(outcome.url);
    }
    setActionFeedback(outcome.feedback);
  };

  const handleSendInstagram = async () => {
    if (!image || !receiptData) return;
    setActionFeedback(null);

    const outcome = await dispatchThankYouWithReceiptInstagram({
      message: shareCaption,
      receiptImage: image,
      receiptTitle: `Recibo ${receiptData.receiptCode}`,
    });

    if (outcome.method === 'instagram_direct') {
      setIgReadyToOpen(true);
    }
    setActionFeedback(outcome.feedback);
  };

  const handleDownloadPng = () => {
    if (!image) return;
    triggerBlobDownload(image.blob, image.filename);
    setActionFeedback(`Arquivo ${image.filename} baixado com sucesso!`);
  };

  const handleDownloadPdf = () => {
    if (!receiptData) return;
    const spec = buildPaymentReceiptPdfSpec(receiptData);
    const result = downloadStudioPdf(spec);
    setActionFeedback(`Recibo oficial em PDF baixado (${result.filename})!`);
  };

  const handlePrintReceipt = () => {
    if (typeof window === 'undefined' || !image) return;
    window.print();
  };

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Recibo oficial de pagamento"
        data-testid="payment-receipt-modal"
        className="mq-no-print fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-5"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl">
          {/* Cabeçalho compacto */}
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
                <ReceiptText size={16} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate font-display text-base font-semibold text-mq-white">
                  Recibo Oficial de Pagamento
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

          {/* Corpo 100dvh-safe com prévia nítida + mensagem de agradecimento + ações */}
          <div className="mq-scroll-isolated grid min-h-0 flex-1 grid-cols-1 gap-3 p-3.5 sm:grid-cols-[1fr_270px] sm:overflow-hidden sm:p-4">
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
                  className="max-h-[52dvh] w-auto rounded-lg object-contain shadow-lg sm:max-h-[72dvh]"
                />
              ) : null}
            </div>

            {/* Coluna de Agradecimento + Ações */}
            <div className="mq-scroll-isolated flex min-h-0 flex-col justify-between gap-2.5 overflow-y-auto pr-0.5">
              <div className="space-y-2.5">
                {audience === 'admin' && thankYouMessage && (
                  <div className="rounded-lg border border-mq-gold/35 bg-mq-black/80 p-2.5">
                    <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                      <Sparkles size={12} aria-hidden="true" />
                      <span>Mensagem de Agradecimento</span>
                    </p>
                    <p
                      data-testid="receipt-thank-you-preview"
                      className="max-h-32 overflow-y-auto whitespace-pre-line text-[11px] leading-relaxed text-mq-white/90"
                    >
                      {thankYouMessage}
                    </p>
                  </div>
                )}

                <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                  Enviar ou Salvar Recibo
                </p>

                <button
                  type="button"
                  disabled={!image}
                  data-testid="receipt-whatsapp-btn"
                  onClick={() => {
                    void handleSendWhatsapp();
                  }}
                  className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 py-2 text-center text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45"
                >
                  <MessageCircle size={15} className="shrink-0" aria-hidden="true" />
                  <span>
                    {audience === 'admin'
                      ? 'Enviar Agradecimento + Recibo no WhatsApp'
                      : 'Enviar no WhatsApp'}
                  </span>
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
                  className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-mq-gold/60 bg-mq-gold/15 px-3 py-2 text-center text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-45"
                >
                  <Instagram size={15} className="shrink-0" aria-hidden="true" />
                  <span>
                    {audience === 'admin'
                      ? 'Enviar Agradecimento + Recibo no Instagram'
                      : 'Enviar no Instagram'}
                  </span>
                </button>

                {igReadyToOpen && (
                  <a
                    href={resolveInstagramDirectHref()}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="receipt-instagram-open-link"
                    className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-black px-3 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                  >
                    <span>Abrir Direct do Instagram</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!image}
                    data-testid="receipt-download-btn"
                    onClick={handleDownloadPng}
                    className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold disabled:opacity-45"
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>Baixar PNG</span>
                  </button>

                  <button
                    type="button"
                    disabled={!image}
                    data-testid="receipt-print-btn"
                    onClick={handlePrintReceipt}
                    className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold disabled:opacity-45"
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
                  <span>Imprimir / Baixar Recibo (PDF)</span>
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
                className="flex h-9 w-full shrink-0 items-center justify-center rounded-lg border border-mq-border text-xs font-medium text-mq-muted hover:text-mq-white"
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
