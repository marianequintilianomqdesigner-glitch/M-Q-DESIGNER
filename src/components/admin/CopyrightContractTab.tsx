import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Eye,
  FileSignature,
  Info,
  Loader2,
  Lock,
  MapPin,
  PenTool,
  RefreshCw,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import {
  getCopyrightContract,
  peekCachedCopyrightContract,
  signCopyrightContract,
} from '../../services/copyrightContractService';
import {
  COPYRIGHT_CONTRACT_CLAUSES,
  COPYRIGHT_CONTRACT_CODE,
  COPYRIGHT_CONTRACT_DATE_BR,
  COPYRIGHT_CONTRACT_DATE_LONG,
  COPYRIGHT_CONTRACT_SUPPORT_PERIOD_BR,
  COPYRIGHT_CONTRACT_TIMEZONE,
  COPYRIGHT_CONTRACT_TITLE,
  formatCopyrightSignatureDateTime,
  formatCurrencyBrl,
  formatShortSha256,
  resolveCopyrightContractPartyForUser,
  type CopyrightContractData,
  type CopyrightContractStatus,
  type CopyrightContractViewerCandidate,
} from '../../utils/copyrightContract';
import { generateCopyrightContractPdf } from '../../utils/generateCopyrightContractPdf';
import {
  drawOfficialPdfBrandLogo,
  preloadOfficialPdfLogo,
} from '../../utils/pdfBrandLogo';
import { normalizeSignatureImage } from '../../utils/signatureImageFit';
import { toast } from '../../utils/toastBus';
import { SignaturePadModal } from './SignaturePadModal';

// Referência documentada para garantir rastreabilidade de uso da Logo Oficial atual em PDFs
const OFFICIAL_PDF_BRAND_RENDERER = drawOfficialPdfBrandLogo;
void OFFICIAL_PDF_BRAND_RENDERER;

interface CopyrightContractTabUser extends CopyrightContractViewerCandidate {
  readonly name?: string | null;
}

export interface CopyrightContractTabProps {
  readonly user: CopyrightContractTabUser | null | undefined;
  readonly autoOpenSignModal?: boolean;
  readonly onConsumeAutoOpenSignModal?: () => void;
}

function getStatusBadgeMeta(status: CopyrightContractStatus): {
  readonly label: string;
  readonly className: string;
} {
  if (status === 'fully_signed') {
    return {
      label: 'Contrato Assinado e Selado (2 de 2)',
      className:
        'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (status === 'partially_signed') {
    return {
      label: 'Aguardando segunda assinatura (1 de 2)',
      className: 'border border-[#C9A24B]/50 bg-[#C9A24B]/15 text-[#F1D58A]',
    };
  }
  return {
    label: 'Aguardando assinaturas (0 de 2)',
    className: 'border border-amber-400/45 bg-amber-500/15 text-amber-200',
  };
}

function formatDateOnlyRondonia(
  iso: string | null | undefined,
  fallback = '27/12/2026',
): string {
  if (!iso) return fallback;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return fallback;
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: COPYRIGHT_CONTRACT_TIMEZONE,
    }).format(parsed);
  } catch {
    return fallback;
  }
}

function useNormalizedSignatureSrc(rawSrc: string | null | undefined): string | null {
  const [normalizedSrc, setNormalizedSrc] = useState<string | null>(
    rawSrc ?? null,
  );

  useEffect(() => {
    let active = true;
    const trimmed = String(rawSrc ?? '').trim();
    if (!trimmed) {
      setNormalizedSrc(null);
      return;
    }

    setNormalizedSrc(trimmed);

    void normalizeSignatureImage(trimmed)
      .then((result) => {
        if (active && result.dataUrl) {
          setNormalizedSrc(result.dataUrl);
        }
      })
      .catch(() => {
        if (active) {
          setNormalizedSrc(trimmed);
        }
      });

    return () => {
      active = false;
    };
  }, [rawSrc]);

  return normalizedSrc;
}

interface PartySignatureCardProps {
  readonly testId: string;
  readonly roleHeading: string;
  readonly fullName: string;
  readonly cpfLine: string;
  readonly signedAt: string | null;
  readonly signatureSrc: string | null;
  readonly signatureAlt: string;
  readonly signatureHash: string | null;
  readonly signatureIp: string | null;
  readonly needsCompletion: boolean;
  readonly canViewerCompleteNow: boolean;
  readonly copiedHashKey: string | null;
  readonly hashCopyKey: string;
  readonly onCopyHash: (hash: string, key: string) => void;
  readonly onOpenCompletionModal: () => void;
}

const PartySignatureCard: React.FC<PartySignatureCardProps> = ({
  testId,
  roleHeading,
  fullName,
  cpfLine,
  signedAt,
  signatureSrc,
  signatureAlt,
  signatureHash,
  signatureIp,
  needsCompletion,
  canViewerCompleteNow,
  copiedHashKey,
  hashCopyKey,
  onCopyHash,
  onOpenCompletionModal,
}) => {
  const badgeLabel = needsCompletion
    ? 'Completar assinatura gráfica'
    : signedAt
      ? 'Assinado'
      : 'Pendente';

  const badgeClassName = needsCompletion
    ? 'bg-amber-500/15 text-amber-200 border border-amber-400/40'
    : signedAt
      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
      : 'bg-amber-500/15 text-amber-200 border border-amber-500/30';

  const signedDateShort = formatDateOnlyRondonia(signedAt, '27/12/2026');
  const isCopied = copiedHashKey === hashCopyKey;

  return (
    <div
      data-testid={testId}
      className="h-full flex flex-col justify-between rounded-2xl border border-[#C9A24B]/25 bg-[#141414] p-4 sm:p-5 gap-3.5"
    >
      {/* Topo: Papel + Selo + Identificação + Data */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#C9A24B]">
            {roleHeading}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badgeClassName}`}
          >
            {badgeLabel}
          </span>
        </div>

        <div className="space-y-0.5">
          <p className="text-sm font-semibold text-[#F7F1E3]">{fullName}</p>
          <p className="text-xs font-mono text-[#C4B89E]">{cpfLine}</p>
        </div>

        <p className="text-xs text-[#D7CEBC]">
          {signedAt
            ? `Assinado em ${formatCopyrightSignatureDateTime(signedAt)} (RO)`
            : 'Pendente de assinatura'}
        </p>
      </div>

      {/* Centro e Rodapé: Quadro Padronizado de Assinatura + Selo SHA-256 / IP abaixo */}
      <div className="space-y-3">
        {/* Quadro da Assinatura Gráfica — SEMPRE centralizado e sem texto sobreposto */}
        <div
          data-testid={`${testId}-signature-box`}
          className="h-32 sm:h-36 w-full rounded-xl bg-[#FAF8F3] border border-[#D4AF55]/40 p-3 flex items-center justify-center overflow-hidden relative"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-5 bottom-3 h-px bg-[#C9A24B]/25"
          />
          {signatureSrc ? (
            <img
              src={signatureSrc}
              alt={signatureAlt}
              className="relative z-10 max-w-full max-h-full w-auto h-auto object-contain select-none pointer-events-none"
            />
          ) : needsCompletion ? (
            <span className="relative z-10 text-center text-xs font-medium text-[#7A6330] px-3">
              Assinatura gráfica pendente de selo definitivo
            </span>
          ) : (
            <span className="relative z-10 text-center text-xs font-medium text-[#8B7952] px-3">
              Aguardando assinatura eletrônica
            </span>
          )}
        </div>

        {/* Fluxo de Regularização Única (Cenário B) */}
        {needsCompletion && canViewerCompleteNow && (
          <div
            data-testid={`${testId}-completion-box`}
            className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-3 space-y-2.5"
          >
            <p className="text-xs leading-relaxed text-amber-100">
              Assinatura registrada em {signedDateShort} sem imagem gráfica e selo SHA-256. Conclua agora sua assinatura gráfica definitiva para selar o contrato e o PDF.
            </p>
            <button
              type="button"
              data-testid="complete-graphic-signature-btn"
              onClick={onOpenCompletionModal}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-4 py-2.5 text-xs font-semibold text-[#111111] shadow-[0_6px_18px_rgba(201,162,75,0.32)] hover:brightness-110 transition-all"
            >
              <PenTool className="w-3.5 h-3.5 shrink-0" />
              Registrar Assinatura Gráfica e Selar
            </button>
          </div>
        )}

        {needsCompletion && !canViewerCompleteNow && (
          <div className="rounded-xl border border-amber-400/25 bg-amber-500/5 px-3 py-2 text-[11px] leading-relaxed text-amber-200/90">
            Assinatura registrada em {signedDateShort}. Aguardando o registro da assinatura gráfica definitiva para concluir o selo SHA-256.
          </div>
        )}

        {/* Rodapé do Selo Criptográfico (FORA e ABAIXO da caixa branca da assinatura) */}
        <div
          data-testid={`${testId}-crypto-footer`}
          className="rounded-xl border border-white/10 bg-[#181713] px-3 py-2.5 space-y-1.5 text-[11px]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 truncate font-mono text-[#E7DEC8]">
              <span className="text-[#A99E86]">SHA-256: </span>
              <span title={signatureHash ?? undefined}>
                {signatureHash
                  ? formatShortSha256(signatureHash, 24)
                  : 'Pendente de selo criptográfico'}
              </span>
            </div>
            {signatureHash && (
              <button
                type="button"
                onClick={() => onCopyHash(signatureHash, hashCopyKey)}
                title="Copiar hash SHA-256 completo"
                aria-label="Copiar hash SHA-256 completo"
                className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[#C9A24B]/30 bg-white/5 px-2 py-0.5 text-[10px] font-medium text-[#E6C677] hover:bg-white/10 transition-colors"
              >
                {isCopied ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-300" />
                    Copiado
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    Copiar
                  </>
                )}
              </button>
            )}
          </div>

          <div className="font-mono text-[#C4B89E] truncate">
            <span className="text-[#A99E86]">IP: </span>
            <span>{signatureIp ?? 'Aguardando registro'}</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export const CopyrightContractTab: React.FC<CopyrightContractTabProps> = ({
  user,
  autoOpenSignModal = false,
  onConsumeAutoOpenSignModal,
}) => {
  const party = useMemo(
    () => resolveCopyrightContractPartyForUser(user),
    [user],
  );
  const initialCached = useMemo(() => peekCachedCopyrightContract(), []);

  const [contract, setContract] = useState<CopyrightContractData | null>(
    initialCached,
  );
  const [loading, setLoading] = useState<boolean>(!initialCached);
  const [error, setError] = useState<string | null>(null);
  const [viewerModalOpen, setViewerModalOpen] = useState<boolean>(false);
  const [signModalOpen, setSignModalOpen] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);
  const [copiedHashKey, setCopiedHashKey] = useState<string | null>(null);

  const autoOpenConsumedRef = useRef<boolean>(false);

  const normalizedOwnerSignatureSrc = useNormalizedSignatureSrc(
    contract?.ownerSignatureDataUrl,
  );
  const normalizedDeveloperSignatureSrc = useNormalizedSignatureSrc(
    contract?.developerSignatureDataUrl,
  );

  useEffect(() => {
    preloadOfficialPdfLogo();
  }, []);

  const loadContract = useCallback(
    async (silent = false) => {
      if (!party) return;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const record = await getCopyrightContract(party);
        setContract(record);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar o Contrato de Direitos Autorais.',
        );
      } finally {
        setLoading(false);
      }
    },
    [party],
  );

  useEffect(() => {
    if (!party) return;
    void loadContract(Boolean(initialCached));
  }, [party, loadContract, initialCached]);

  // Se chegou via clique direto em "Ir para assinatura" (Modal ou Aba Pendências),
  // abre automaticamente o modal de assinatura assim que o contrato carregar.
  useEffect(() => {
    if (!autoOpenSignModal) {
      autoOpenConsumedRef.current = false;
      return;
    }
    if (!contract || autoOpenConsumedRef.current) return;
    autoOpenConsumedRef.current = true;
    if (contract.canSignNow) {
      setSignModalOpen(true);
    } else {
      toast.info('Sua assinatura eletrônica já está registrada neste contrato.');
    }
    onConsumeAutoOpenSignModal?.();
  }, [autoOpenSignModal, contract, onConsumeAutoOpenSignModal]);

  // Fecha o modal de leitura com ESC
  useEffect(() => {
    if (!viewerModalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setViewerModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [viewerModalOpen]);

  const handleCopyHash = useCallback((hash: string, key: string) => {
    if (!hash) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(hash)
        .then(() => {
          setCopiedHashKey(key);
          toast.success('Selo SHA-256 copiado para a área de transferência.');
          window.setTimeout(() => {
            setCopiedHashKey((current) => (current === key ? null : current));
          }, 2200);
        })
        .catch(() => {
          toast.info('Não foi possível copiar automaticamente o selo SHA-256.');
        });
    }
  }, []);

  const handleConfirmSign = useCallback(
    async (signatureDataUrl: string) => {
      if (!party || !contract) return;
      const wasCompletionFlow =
        (party === 'developer' && contract.developerNeedsSignatureCompletion) ||
        (party === 'owner' && contract.ownerNeedsSignatureCompletion);

      setSubmitting(true);
      try {
        const result = await signCopyrightContract({
          contractCode: contract.contractCode,
          signature_data_url: signatureDataUrl,
          accepted_terms: true,
          partyHint: party,
        });
        setContract(result.contract);
        setSignModalOpen(false);
        if (wasCompletionFlow) {
          toast.success(
            'Assinatura gráfica definitiva e selo SHA-256 registrados com sucesso. O contrato e o PDF agora estão 100% selados.',
          );
        } else if (result.contract.status === 'fully_signed') {
          toast.success(
            'Contrato assinado por ambas as partes com sucesso. O download em PDF já está liberado.',
          );
        } else {
          toast.success(
            'Sua assinatura foi registrada com sucesso. Aguardando a assinatura da outra parte para liberar o PDF.',
          );
        }
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'Não foi possível registrar sua assinatura no momento.',
        );
      } finally {
        setSubmitting(false);
      }
    },
    [party, contract],
  );

  const handleDownloadPdf = useCallback(async () => {
    if (!contract || !contract.bothSigned || !contract.canDownloadPdf || exportingPdf) {
      return;
    }
    setExportingPdf(true);
    try {
      await generateCopyrightContractPdf(contract);
      if (
        contract.ownerNeedsSignatureCompletion ||
        contract.developerNeedsSignatureCompletion
      ) {
        toast.info(
          'PDF gerado. Assim que a assinatura gráfica pendente for registrada, o documento contará com o selo definitivo completo.',
        );
      } else {
        toast.success('Contrato assinado em PDF gerado com sucesso.');
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o PDF oficial do contrato.',
      );
    } finally {
      setExportingPdf(false);
    }
  }, [contract, exportingPdf]);

  // Isolamento absoluto: jamais renderiza para clientes ou outros admins
  if (!party) {
    return null;
  }

  const effectiveParty = contract?.viewerParty ?? party;
  const signerName =
    effectiveParty === 'owner'
      ? contract?.ownerFullName ?? 'Mariane Quintiliano Malaquias da Silva'
      : contract?.developerFullName ?? 'Weslei Alves Santos';
  const signerCpf =
    effectiveParty === 'owner'
      ? contract?.ownerCpf ?? '052.084.822-58'
      : contract?.developerCpf ?? '059.862.851-74';
  const signerRoleLabel =
    effectiveParty === 'owner'
      ? 'Cliente Proprietária (Cessionária)'
      : 'Desenvolvedor (Cedente)';

  const clauses =
    contract?.clauses && contract.clauses.length > 0
      ? contract.clauses
      : COPYRIGHT_CONTRACT_CLAUSES;

  const statusMeta = contract ? getStatusBadgeMeta(contract.status) : null;
  const pdfDisabled = !contract?.bothSigned || !contract?.canDownloadPdf || exportingPdf;

  const viewerNeedsCompletion = Boolean(
    contract &&
      ((effectiveParty === 'developer' &&
        contract.developerNeedsSignatureCompletion) ||
        (effectiveParty === 'owner' && contract.ownerNeedsSignatureCompletion)),
  );

  const anyMissingGraphicOrSeal = Boolean(
    contract &&
      (contract.ownerNeedsSignatureCompletion ||
        contract.developerNeedsSignatureCompletion ||
        (contract.bothSigned &&
          (!contract.ownerSignatureDataUrl ||
            !contract.developerSignatureDataUrl ||
            !contract.ownerSignatureHashSha256 ||
            !contract.developerSignatureHashSha256))),
  );

  return (
    <section
      data-testid="copyright-contract-tab"
      className="space-y-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-[#F7F1E3]"
    >
      {/* Cabeçalho Executivo */}
      <div className="rounded-2xl border border-[#C9A24B]/35 bg-gradient-to-br from-[#19150C] via-[#121212] to-[#17130A] p-5 sm:p-6 shadow-[0_14px_40px_rgba(0,0,0,0.45)] space-y-5">
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C9A24B]/45 bg-[#C9A24B]/15 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#E6C677]">
              <FileSignature className="w-3.5 h-3.5" />
              Direitos Autorais
            </span>
            <span
              data-testid="copyright-contract-code-badge"
              className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 font-mono text-[11px] text-[#E7DEC8]"
            >
              {contract?.contractCode ?? COPYRIGHT_CONTRACT_CODE}
            </span>
            {statusMeta && (
              <span
                data-testid="copyright-contract-status-badge"
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold ${statusMeta.className}`}
              >
                {contract?.status === 'fully_signed' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                )}
                {statusMeta.label}
              </span>
            )}
          </div>

          <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#F7F1E3]">
            Direitos Autorais e Cessão do Sistema
          </h2>
          <p className="text-xs sm:text-sm text-[#C4B89E] max-w-3xl leading-relaxed">
            Instrumento jurídico particular de cessão de direitos patrimoniais de software, licença de reaproveitamento técnico e suporte técnico de 24 meses, com assinatura eletrônica única, trilha criptográfica SHA-256 e liberação automática do PDF oficial após a confirmação de ambas as partes.
          </p>
        </div>

        {/* Barra de Ações */}
        <div className="space-y-2.5 border-t border-white/10 pt-4">
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
            {/* Botão 1 — Visualizar Contrato (SEMPRE disponível) */}
            <button
              type="button"
              data-testid="open-copyright-document-viewer-btn"
              onClick={() => setViewerModalOpen(true)}
              disabled={!contract}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#C9A24B]/40 bg-white/5 px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#F7F1E3] hover:bg-white/10 transition-colors disabled:opacity-45"
            >
              <Eye className="w-4 h-4 text-[#E6C677]" />
              Visualizar Contrato
            </button>

            {/* Botão 2 — Assinar Contrato ou Regularizar Assinatura Gráfica (EXCLUSIVO quando canSignNow === true) */}
            {contract?.canSignNow && (
              <button
                type="button"
                data-testid="open-copyright-sign-modal-btn"
                onClick={() => setSignModalOpen(true)}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#111111] shadow-[0_6px_20px_rgba(201,162,75,0.35)] hover:brightness-110 transition-all"
              >
                <PenTool className="w-4 h-4" />
                {viewerNeedsCompletion
                  ? 'Registrar Assinatura Gráfica e Selar'
                  : 'Assinar Contrato'}
              </button>
            )}

            {/* Botão 3 — Baixar Contrato Assinado (PDF) */}
            <button
              type="button"
              data-testid="download-copyright-pdf-btn"
              onClick={() => void handleDownloadPdf()}
              disabled={pdfDisabled}
              title={
                contract?.canDownloadPdf
                  ? 'Baixar Contrato Assinado em PDF Oficial'
                  : 'O download em PDF será liberado automaticamente após a assinatura das duas partes (Mariane e Weslei).'
              }
              className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs sm:text-sm font-semibold transition-all ${
                contract?.canDownloadPdf
                  ? 'bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] text-[#111111] shadow-[0_6px_20px_rgba(201,162,75,0.3)] hover:brightness-110'
                  : 'border border-white/15 bg-white/5 text-[#A99E86] opacity-60 cursor-not-allowed'
              }`}
            >
              {exportingPdf ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : contract?.canDownloadPdf ? (
                <Download className="w-4 h-4" />
              ) : (
                <Lock className="w-4 h-4" />
              )}
              Baixar Contrato Assinado (PDF)
            </button>
          </div>

          {contract && !contract.canDownloadPdf && (
            <p
              data-testid="copyright-pdf-locked-hint"
              className="flex items-start gap-2 text-xs text-[#C4B89E]"
            >
              <Lock className="w-3.5 h-3.5 shrink-0 text-[#C9A24B] mt-0.5" />
              <span>
                O download em PDF será liberado automaticamente após a assinatura das duas partes (Mariane e Weslei).
              </span>
            </p>
          )}

          {contract && contract.canDownloadPdf && anyMissingGraphicOrSeal && (
            <div
              data-testid="copyright-pdf-incomplete-seal-notice"
              className="flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100 leading-relaxed"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300 mt-0.5" />
              <span>
                Uma das partes ainda possui pendência de imagem gráfica ou selo SHA-256. O arquivo PDF exibirá o selo definitivo completo assim que a assinatura gráfica pendente for registrada.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Erro ou Carregamento */}
      {loading && !contract ? (
        <div className="rounded-2xl border border-white/10 bg-[#141414] p-8 flex items-center justify-center gap-3 text-sm text-[#C4B89E]">
          <Loader2 className="w-5 h-5 animate-spin text-[#C9A24B]" />
          Carregando contrato oficial...
        </div>
      ) : error && !contract ? (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="text-sm text-rose-200">{error}</p>
          <button
            type="button"
            onClick={() => void loadContract(false)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-100 hover:bg-rose-500/25"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Tentar novamente
          </button>
        </div>
      ) : contract ? (
        <>
          {/* Aviso discreto exclusivo para o Desenvolvedor após contrato 100% assinado */}
          {effectiveParty === 'developer' &&
            contract.status === 'fully_signed' && (
              <div
                data-testid="developer-download-copy-notice"
                className="flex items-start gap-3 rounded-2xl border border-[#C9A24B]/30 bg-[#18150D] px-4 py-3.5 text-xs text-[#E7DEC8] leading-relaxed"
              >
                <Info className="w-4 h-4 shrink-0 text-[#E6C677] mt-0.5" />
                <span>
                  Lembre-se de baixar sua cópia em PDF. Caso a proprietária desative seu acesso administrativo no futuro, sua conta não terá mais acesso ao portal.
                </span>
              </div>
            )}

          {/* Cards Simétricos e Alinhados das Duas Partes */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
            <PartySignatureCard
              testId="copyright-party-card-owner"
              roleHeading="Cliente Proprietária (Cessionária)"
              fullName={contract.ownerFullName}
              cpfLine={`CPF ${contract.ownerCpf}`}
              signedAt={contract.ownerSignedAt}
              signatureSrc={normalizedOwnerSignatureSrc}
              signatureAlt="Assinatura eletrônica da Cliente Proprietária"
              signatureHash={contract.ownerSignatureHashSha256}
              signatureIp={contract.ownerSignatureIp}
              needsCompletion={contract.ownerNeedsSignatureCompletion}
              canViewerCompleteNow={
                contract.ownerNeedsSignatureCompletion &&
                effectiveParty === 'owner'
              }
              copiedHashKey={copiedHashKey}
              hashCopyKey="owner-hash"
              onCopyHash={handleCopyHash}
              onOpenCompletionModal={() => setSignModalOpen(true)}
            />

            <PartySignatureCard
              testId="copyright-party-card-developer"
              roleHeading="Desenvolvedor (Cedente)"
              fullName={contract.developerFullName}
              cpfLine={`CPF ${contract.developerCpf} · ${contract.developerMaritalStatus}`}
              signedAt={contract.developerSignedAt}
              signatureSrc={normalizedDeveloperSignatureSrc}
              signatureAlt="Assinatura eletrônica do Desenvolvedor"
              signatureHash={contract.developerSignatureHashSha256}
              signatureIp={contract.developerSignatureIp}
              needsCompletion={contract.developerNeedsSignatureCompletion}
              canViewerCompleteNow={
                contract.developerNeedsSignatureCompletion &&
                effectiveParty === 'developer'
              }
              copiedHashKey={copiedHashKey}
              hashCopyKey="developer-hash"
              onCopyHash={handleCopyHash}
              onOpenCompletionModal={() => setSignModalOpen(true)}
            />
          </div>

          {/* Card de Resumo Comercial e Jurídico */}
          <div
            data-testid="copyright-commercial-summary-card"
            className="rounded-2xl border border-white/10 bg-[#131313] p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
              <h3 className="font-serif text-base font-semibold text-[#F7F1E3]">
                Resumo Comercial e Condições Essenciais
              </h3>
              <span className="text-[11px] text-[#C4B89E]">
                {clauses.length} cláusulas formais registradas
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-white/8 bg-[#181818] p-3.5 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#C9A24B]">
                  <Wallet className="w-3.5 h-3.5" />
                  Valor e Quitação
                </div>
                <p className="text-sm font-semibold text-[#F7F1E3]">
                  {formatCurrencyBrl(contract.amountBrl)}
                </p>
                <p className="text-xs text-[#C4B89E]">
                  {contract.paymentTerms}
                </p>
              </div>

              <div className="rounded-xl border border-white/8 bg-[#181818] p-3.5 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#C9A24B]">
                  <Calendar className="w-3.5 h-3.5" />
                  Data do Contrato
                </div>
                <p className="text-sm font-semibold text-[#F7F1E3]">
                  {COPYRIGHT_CONTRACT_DATE_BR}
                </p>
                <p className="text-xs text-[#C4B89E]">
                  {COPYRIGHT_CONTRACT_DATE_LONG}
                </p>
              </div>

              <div className="rounded-xl border border-white/8 bg-[#181818] p-3.5 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#C9A24B]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Suporte Técnico
                </div>
                <p className="text-sm font-semibold text-[#F7F1E3]">
                  {contract.supportMonths} meses ({COPYRIGHT_CONTRACT_SUPPORT_PERIOD_BR})
                </p>
                <p className="text-[11px] text-[#C4B89E]">
                  Após o prazo, fica a critério do Desenvolvedor cobrar ou não.
                </p>
              </div>

              <div className="rounded-xl border border-white/8 bg-[#181818] p-3.5 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#C9A24B]">
                  <MapPin className="w-3.5 h-3.5" />
                  Foro Eleito
                </div>
                <p className="text-sm font-semibold text-[#F7F1E3]">
                  {contract.forumCity}
                </p>
                <p className="text-xs text-[#C4B89E]">
                  Comarca de Ariquemes, Rondônia
                </p>
              </div>
            </div>

            {contract.finalDocumentHashSha256 && (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
                  <ShieldCheck className="w-4 h-4" />
                  Selo Final SHA-256 Verificado
                </span>
                <span className="font-mono text-[11px] text-[#E7DEC8] break-all">
                  {contract.finalDocumentHashSha256}
                </span>
              </div>
            )}
          </div>
        </>
      ) : null}

      {/* Modal Dedicado de Leitura Completa do Contrato */}
      {viewerModalOpen && contract && (
        <div
          className="fixed inset-0 z-[135] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-sm p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="copyright-document-viewer-title"
          data-testid="copyright-document-viewer-modal"
        >
          <div className="w-full sm:max-w-3xl rounded-t-3xl sm:rounded-3xl border border-[#C9A24B]/40 bg-[#101010] text-[#F7F1E3] shadow-[0_24px_80px_rgba(0,0,0,0.9)] overflow-hidden flex flex-col max-h-[94dvh]">
            {/* Cabeçalho do Leitor */}
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[#C9A24B]/25 bg-gradient-to-r from-[#1A160D] via-[#121212] to-[#1A160D]">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C9A24B]/45 bg-[#C9A24B]/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-[#E6C677]">
                    <FileSignature className="w-3 h-3" />
                    Documento Oficial Completo
                  </span>
                  <span className="font-mono text-[11px] text-[#C4B89E]">
                    {contract.contractCode}
                  </span>
                </div>
                <h3
                  id="copyright-document-viewer-title"
                  className="font-serif text-base sm:text-lg font-semibold text-[#F7F1E3] leading-snug"
                >
                  {contract.contractTitle || COPYRIGHT_CONTRACT_TITLE}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setViewerModalOpen(false)}
                className="shrink-0 rounded-xl border border-white/10 bg-white/5 p-2 text-[#C4B89E] hover:bg-white/10 hover:text-white transition-colors"
                aria-label="Fechar visualização do contrato"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo Rolável do Contrato Integral */}
            <div className="p-5 sm:p-6 overflow-y-auto space-y-5">
              {/* Qualificação das Partes */}
              <div className="rounded-2xl border border-[#C9A24B]/25 bg-[#16140F] p-4 space-y-2.5 text-xs sm:text-sm text-[#E7DEC8] leading-relaxed">
                <h4 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#E6C677]">
                  Identificação Oficial das Partes
                </h4>
                <p>
                  <strong className="text-[#F7F1E3]">DESENVOLVEDOR (CEDENTE):</strong>{' '}
                  {contract.developerFullName}, brasileiro, {contract.developerMaritalStatus.toLowerCase()}, CPF nº{' '}
                  <span className="font-mono">{contract.developerCpf}</span>, residente e domiciliado na {contract.developerAddress}.
                </p>
                <p>
                  <strong className="text-[#F7F1E3]">CLIENTE PROPRIETÁRIA (CESSIONÁRIA):</strong>{' '}
                  {contract.ownerFullName}, brasileira, CPF nº{' '}
                  <span className="font-mono">{contract.ownerCpf}</span>, residente e domiciliada na {contract.ownerAddress}, titular do e-mail oficial{' '}
                  <span className="font-mono text-[#E6C677]">
                    {contract.ownerProtectedEmail}
                  </span>
                  .
                </p>
              </div>

              {/* 11 Cláusulas Numeradas */}
              <div className="space-y-3.5">
                {clauses.map((clause, index) => (
                  <article
                    key={`${clause.number}-${index}`}
                    data-testid={`copyright-clause-${index + 1}`}
                    className="rounded-xl border border-white/10 bg-[#161616] p-4 space-y-1.5"
                  >
                    <h4 className="text-xs sm:text-sm font-semibold text-[#E6C677]">
                      {clause.title}
                    </h4>
                    <p className="text-xs sm:text-sm leading-relaxed text-[#DCD3C0]">
                      {clause.body}
                    </p>
                  </article>
                ))}
              </div>

              {/* Local e Data */}
              <p className="text-center font-serif text-sm sm:text-base font-medium text-[#F7F1E3] pt-2">
                {contract.forumCity}, {COPYRIGHT_CONTRACT_DATE_LONG}.
              </p>

              {/* Quadro de Assinaturas ao Vivo (Simétrico e Centralizado) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-stretch">
                <div className="flex flex-col justify-between rounded-2xl border border-[#C9A24B]/30 bg-[#171510] p-4 space-y-2.5 text-center">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#C9A24B]">
                    Cliente Proprietária (Cessionária)
                  </p>
                  <div className="h-28 w-full rounded-xl border border-[#D4AF55]/35 bg-[#FAF8F3] p-3 flex items-center justify-center overflow-hidden relative">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-4 bottom-2.5 h-px bg-[#C9A24B]/25"
                    />
                    {normalizedOwnerSignatureSrc ? (
                      <img
                        src={normalizedOwnerSignatureSrc}
                        alt="Assinatura da Cliente Proprietária"
                        className="relative z-10 max-w-full max-h-full w-auto h-auto object-contain select-none pointer-events-none"
                      />
                    ) : (
                      <span className="relative z-10 text-xs text-[#8B7952]">
                        Pendente de assinatura
                      </span>
                    )}
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-[#F7F1E3]">
                      {contract.ownerFullName}
                    </p>
                    <p className="text-[11px] font-mono text-[#C4B89E]">
                      CPF {contract.ownerCpf}
                    </p>
                    <p className="text-[11px] text-[#D7CEBC]">
                      {contract.ownerSignedAt
                        ? `Assinado em ${formatCopyrightSignatureDateTime(contract.ownerSignedAt)} (RO)`
                        : 'Pendente de assinatura'}
                    </p>
                    <p className="font-mono text-[10px] text-[#C9A24B] truncate">
                      SHA-256:{' '}
                      {contract.ownerSignatureHashSha256
                        ? formatShortSha256(contract.ownerSignatureHashSha256, 22)
                        : 'Pendente de selo criptográfico'}
                    </p>
                    <p className="font-mono text-[10px] text-[#A99E86]">
                      IP: {contract.ownerSignatureIp ?? 'Aguardando registro'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-2xl border border-[#C9A24B]/30 bg-[#171510] p-4 space-y-2.5 text-center">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#C9A24B]">
                    Desenvolvedor (Cedente)
                  </p>
                  <div className="h-28 w-full rounded-xl border border-[#D4AF55]/35 bg-[#FAF8F3] p-3 flex items-center justify-center overflow-hidden relative">
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-4 bottom-2.5 h-px bg-[#C9A24B]/25"
                    />
                    {normalizedDeveloperSignatureSrc ? (
                      <img
                        src={normalizedDeveloperSignatureSrc}
                        alt="Assinatura do Desenvolvedor"
                        className="relative z-10 max-w-full max-h-full w-auto h-auto object-contain select-none pointer-events-none"
                      />
                    ) : contract.developerNeedsSignatureCompletion ? (
                      <span className="relative z-10 text-xs text-[#7A6330]">
                        Assinatura gráfica pendente de selo definitivo
                      </span>
                    ) : (
                      <span className="relative z-10 text-xs text-[#8B7952]">
                        Pendente de assinatura
                      </span>
                    )}
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-[#F7F1E3]">
                      {contract.developerFullName}
                    </p>
                    <p className="text-[11px] font-mono text-[#C4B89E]">
                      CPF {contract.developerCpf}
                    </p>
                    <p className="text-[11px] text-[#D7CEBC]">
                      {contract.developerSignedAt
                        ? `Assinado em ${formatCopyrightSignatureDateTime(contract.developerSignedAt)} (RO)`
                        : 'Pendente de assinatura'}
                    </p>
                    <p className="font-mono text-[10px] text-[#C9A24B] truncate">
                      SHA-256:{' '}
                      {contract.developerSignatureHashSha256
                        ? formatShortSha256(contract.developerSignatureHashSha256, 22)
                        : 'Pendente de selo criptográfico'}
                    </p>
                    <p className="font-mono text-[10px] text-[#A99E86]">
                      IP: {contract.developerSignatureIp ?? 'Aguardando registro'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Selo de Autenticidade Eletrônica */}
              <div
                data-testid="copyright-authenticity-seal"
                className="rounded-2xl border border-[#C9A24B]/35 bg-[#14120C] p-4 space-y-2 text-xs"
              >
                <div className="flex items-center gap-2 font-semibold text-[#E6C677]">
                  <ShieldCheck className="w-4 h-4" />
                  Selo de Autenticidade e Integridade Eletrônica
                </div>
                <p className="text-[#C4B89E] leading-relaxed">
                  Instrumento amparado pelo art. 10, § 2º, da Medida Provisória nº 2.200-2/2001 e pela Lei nº 14.063/2020.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 font-mono text-[11px] text-[#D7CEBC]">
                  <div>
                    <span className="text-[#A99E86]">Código: </span>
                    {contract.contractCode}
                  </div>
                  <div>
                    <span className="text-[#A99E86]">Status: </span>
                    {statusMeta?.label}
                  </div>
                  <div>
                    <span className="text-[#A99E86]">IP Cliente Proprietária: </span>
                    {contract.ownerSignatureIp ?? 'Aguardando registro'}
                  </div>
                  <div>
                    <span className="text-[#A99E86]">IP Desenvolvedor: </span>
                    {contract.developerSignatureIp ?? 'Aguardando registro'}
                  </div>
                  <div className="sm:col-span-2 break-all">
                    <span className="text-[#A99E86]">Hash Canônico SHA-256: </span>
                    {contract.canonicalTextHashSha256 ?? 'Registrado no servidor'}
                  </div>
                  {contract.finalDocumentHashSha256 && (
                    <div className="sm:col-span-2 break-all text-emerald-300">
                      <span className="text-emerald-200/80">Hash Final Selado SHA-256: </span>
                      {contract.finalDocumentHashSha256}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Rodapé do Leitor */}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 px-5 pt-3.5 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:py-3.5 border-t border-[#C9A24B]/20 bg-[#0D0D0D]">
              <button
                type="button"
                onClick={() => setViewerModalOpen(false)}
                className="inline-flex items-center justify-center rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-[#E7DEC8] hover:bg-white/10 transition-colors"
              >
                Fechar
              </button>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                {contract.canSignNow && (
                  <button
                    type="button"
                    onClick={() => {
                      setViewerModalOpen(false);
                      setSignModalOpen(true);
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-4 py-2 text-xs font-semibold text-[#111111] hover:brightness-110 transition-all"
                  >
                    <PenTool className="w-3.5 h-3.5" />
                    {viewerNeedsCompletion
                      ? 'Registrar Assinatura Gráfica e Selar'
                      : 'Assinar Contrato'}
                  </button>
                )}

                {contract.canDownloadPdf && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadPdf()}
                    disabled={exportingPdf}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-4 py-2 text-xs font-semibold text-[#111111] hover:brightness-110 transition-all disabled:opacity-50"
                  >
                    {exportingPdf ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    Baixar Contrato Assinado (PDF)
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Assinatura Eletrônica Única */}
      <SignaturePadModal
        open={signModalOpen}
        contractCode={contract?.contractCode ?? COPYRIGHT_CONTRACT_CODE}
        viewerParty={effectiveParty}
        signerName={signerName}
        signerCpf={signerCpf}
        signerRoleLabel={signerRoleLabel}
        completionMode={viewerNeedsCompletion}
        submitting={submitting}
        onClose={() => setSignModalOpen(false)}
        onViewContract={() => {
          setSignModalOpen(false);
          setViewerModalOpen(true);
        }}
        onConfirmSign={handleConfirmSign}
      />
    </section>
  );
};
