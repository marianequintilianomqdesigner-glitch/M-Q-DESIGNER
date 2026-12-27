import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  FileSignature,
  Loader2,
  Lock,
  PenTool,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import {
  fetchCopyrightContract,
  peekCachedCopyrightContract,
  signCopyrightContract,
} from '../../services/copyrightContractService';
import {
  COPYRIGHT_CONTRACT_CLAUSES,
  COPYRIGHT_CONTRACT_CODE,
  resolveCopyrightContractPartyForUser,
  type CopyrightContractRecord,
  type CopyrightContractViewerCandidate,
} from '../../utils/copyrightContract';
import {
  drawOfficialPdfBrandLogo,
  loadOfficialPdfLogoDataUrl,
} from '../../utils/pdfBrandLogo';
import { toast } from '../../utils/toastBus';
import { SignaturePadModal } from './SignaturePadModal';

interface CopyrightContractTabUser extends CopyrightContractViewerCandidate {
  readonly name?: string | null;
}

export interface CopyrightContractTabProps {
  readonly user: CopyrightContractTabUser | null | undefined;
  readonly autoOpenSignModal?: boolean;
  readonly onConsumeAutoOpenSignModal?: () => void;
}

function formatSignatureDateTime(iso: string | null): string {
  if (!iso) return 'Pendente de assinatura';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Assinado eletronicamente';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: 'America/Manaus',
    }).format(parsed);
  } catch {
    return parsed.toLocaleString('pt-BR');
  }
}

export const CopyrightContractTab: React.FC<CopyrightContractTabProps> = ({
  user,
  autoOpenSignModal = false,
  onConsumeAutoOpenSignModal,
}) => {
  const party = useMemo(() => resolveCopyrightContractPartyForUser(user), [user]);
  const initialCached = useMemo(() => peekCachedCopyrightContract(), []);

  const [contract, setContract] = useState<CopyrightContractRecord | null>(
    initialCached,
  );
  const [loading, setLoading] = useState<boolean>(!initialCached);
  const [error, setError] = useState<string | null>(null);
  const [signModalOpen, setSignModalOpen] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);

  const autoOpenConsumedRef = useRef<boolean>(false);

  const loadContract = useCallback(
    async (silent = false) => {
      if (!party) return;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const record = await fetchCopyrightContract(party);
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

  const handleConfirmSign = useCallback(
    async (signatureDataUrl: string) => {
      if (!party || !contract) return;
      setSubmitting(true);
      try {
        const result = await signCopyrightContract({
          contractCode: contract.contractCode,
          signatureDataUrl,
          partyHint: party,
        });
        setContract(result.contract);
        setSignModalOpen(false);
        toast.success(
          'Contrato de Direitos Autorais assinado com sucesso. Pendência concluída.',
        );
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
    if (!contract || !contract.bothSigned || exportingPdf) return;
    setExportingPdf(true);
    try {
      const logoDataUrl = await loadOfficialPdfLogoDataUrl();
      const doc = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4',
      });

      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const marginX = 18;
      const contentWidth = pageWidth - marginX * 2;

      // Cabeçalho institucional escuro com dourado
      doc.setFillColor(18, 18, 18);
      doc.rect(0, 0, pageWidth, 34, 'F');
      doc.setDrawColor(201, 162, 75);
      doc.setLineWidth(0.6);
      doc.line(0, 34, pageWidth, 34);

      drawOfficialPdfBrandLogo(doc, {
        cx: marginX + 10,
        cy: 17,
        radius: 10,
        logoDataUrl,
      });

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13.5);
      doc.setTextColor(247, 241, 227);
      doc.text('CONTRATO DE DIREITOS AUTORAIS DO SISTEMA', marginX + 25, 14);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(212, 175, 85);
      doc.text(
        `Mariane Quintiliano - Nail Designer  |  Código ${contract.contractCode}`,
        marginX + 25,
        21,
      );
      doc.setFontSize(8.2);
      doc.setTextColor(196, 184, 158);
      doc.text(
        'Instrumento Consolidado com Validação Eletrônica de Ambas as Partes',
        marginX + 25,
        27,
      );

      let cursorY = 44;

      const ensureSpace = (neededMm: number) => {
        if (cursorY + neededMm > pageHeight - 20) {
          doc.addPage();
          cursorY = 20;
        }
      };

      for (const clause of COPYRIGHT_CONTRACT_CLAUSES) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        const bodyLines = doc.splitTextToSize(clause.body, contentWidth);
        const blockHeight = 6 + bodyLines.length * 4.6 + 4;
        ensureSpace(blockHeight);

        doc.setTextColor(28, 28, 28);
        doc.text(clause.title, marginX, cursorY);
        cursorY += 5;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.2);
        doc.setTextColor(60, 60, 60);
        doc.text(bodyLines, marginX, cursorY);
        cursorY += bodyLines.length * 4.5 + 4;
      }

      ensureSpace(46);
      cursorY += 4;
      doc.setDrawColor(201, 162, 75);
      doc.setLineWidth(0.4);
      doc.line(marginX, cursorY, pageWidth - marginX, cursorY);
      cursorY += 8;

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(28, 28, 28);
      doc.text('REGISTRO OFICIAL DE ASSINATURAS ELETRÔNICAS', marginX, cursorY);
      cursorY += 8;

      const colWidth = (contentWidth - 8) / 2;
      const drawSignatureBox = (
        x: number,
        y: number,
        title: string,
        name: string,
        signedAt: string | null,
      ) => {
        doc.setDrawColor(201, 162, 75);
        doc.setFillColor(250, 247, 238);
        doc.roundedRect(x, y, colWidth, 26, 2, 2, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(145, 110, 34);
        doc.text(title, x + 4, y + 6);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.2);
        doc.setTextColor(25, 25, 25);
        doc.text(doc.splitTextToSize(name, colWidth - 8), x + 4, y + 12);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(70, 70, 70);
        doc.text(
          `Assinado em: ${formatSignatureDateTime(signedAt)}`,
          x + 4,
          y + 22,
        );
      };

      drawSignatureBox(
        marginX,
        cursorY,
        'PROPRIETÁRIA DO ESTÚDIO',
        contract.ownerFullName,
        contract.ownerSignedAt,
      );
      drawSignatureBox(
        marginX + colWidth + 8,
        cursorY,
        'AUTOR E DESENVOLVEDOR',
        contract.developerFullName,
        contract.developerSignedAt,
      );

      doc.save(
        `Contrato_Direitos_Autorais_${contract.contractCode || COPYRIGHT_CONTRACT_CODE}.pdf`,
      );
      toast.success('PDF oficial do contrato gerado com sucesso.');
    } catch {
      toast.error('Não foi possível gerar o PDF oficial do contrato.');
    } finally {
      setExportingPdf(false);
    }
  }, [contract, exportingPdf]);

  // Isolamento absoluto: jamais renderiza para clientes ou outros admins
  if (!party) {
    return null;
  }

  const signerName =
    party === 'owner'
      ? contract?.ownerFullName ?? 'Mariane Quintiliano Malaquias da Silva'
      : contract?.developerFullName ?? 'Weslei Alves Santos';
  const signerRoleLabel =
    party === 'owner'
      ? 'Proprietária do Estúdio'
      : 'Autor e Desenvolvedor Responsável';

  return (
    <section
      data-testid="copyright-contract-tab"
      className="space-y-5 text-[#F7F1E3]"
    >
      {/* Cabeçalho principal */}
      <div className="rounded-2xl border border-[#C9A24B]/35 bg-gradient-to-br from-[#19150C] via-[#121212] to-[#17130A] p-5 sm:p-6 shadow-[0_14px_40px_rgba(0,0,0,0.45)]">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C9A24B]/45 bg-[#C9A24B]/15 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#E6C677]">
                <FileSignature className="w-3.5 h-3.5" />
                Direitos Autorais
              </span>
              <span className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 font-mono text-[11px] text-[#E7DEC8]">
                {contract?.contractCode ?? COPYRIGHT_CONTRACT_CODE}
              </span>
              {contract && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    contract.bothSigned
                      ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                      : contract.canSignNow
                        ? 'border border-amber-400/45 bg-amber-500/15 text-amber-200'
                        : 'border border-sky-400/35 bg-sky-500/15 text-sky-200'
                  }`}
                >
                  {contract.bothSigned ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Contrato concluído
                    </>
                  ) : contract.canSignNow ? (
                    <>
                      <Clock className="w-3.5 h-3.5" />
                      Aguardando sua assinatura
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Sua assinatura concluída
                    </>
                  )}
                </span>
              )}
            </div>

            <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#F7F1E3]">
              Contrato de Direitos Autorais do Sistema
            </h2>
            <p className="text-xs sm:text-sm text-[#C4B89E] max-w-2xl leading-relaxed">
              Instrumento exclusivo entre a Proprietária do Estúdio e o Desenvolvedor
              Responsável, contendo 11 cláusulas formais com assinatura eletrônica
              imutável e emissão de PDF oficial após a conclusão das duas assinaturas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {contract?.canSignNow ? (
              <button
                type="button"
                data-testid="open-copyright-sign-modal-btn"
                onClick={() => setSignModalOpen(true)}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#111111] shadow-[0_6px_20px_rgba(201,162,75,0.35)] hover:brightness-110 transition-all"
              >
                <PenTool className="w-4 h-4" />
                Assinar Contrato
              </button>
            ) : (
              contract && (
                <div
                  data-testid="copyright-viewer-signed-badge"
                  className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-emerald-200"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  Você já assinou este contrato
                </div>
              )
            )}

            <button
              type="button"
              data-testid="download-copyright-pdf-btn"
              onClick={() => void handleDownloadPdf()}
              disabled={!contract?.bothSigned || exportingPdf}
              title={
                contract?.bothSigned
                  ? 'Baixar PDF oficial consolidado'
                  : 'Disponível somente após ambas as assinaturas'
              }
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#C9A24B]/35 bg-white/5 px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#E6C677] hover:bg-white/10 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {exportingPdf ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : contract?.bothSigned ? (
                <Download className="w-4 h-4" />
              ) : (
                <Lock className="w-4 h-4" />
              )}
              {contract?.bothSigned
                ? 'Baixar PDF Oficial'
                : 'PDF bloqueado até ambas assinarem'}
            </button>
          </div>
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
          {/* Painel de status das duas partes */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-[#C9A24B]/25 bg-[#141414] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#C9A24B]">
                  Proprietária do Estúdio
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    contract.ownerSignedAt
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-200 border border-amber-500/30'
                  }`}
                >
                  {contract.ownerSignedAt ? 'Assinado' : 'Pendente'}
                </span>
              </div>
              <p className="text-sm font-semibold text-[#F7F1E3]">
                {contract.ownerFullName}
              </p>
              <p className="text-xs text-[#C4B89E]">
                {contract.ownerSignedAt
                  ? `Assinado em ${formatSignatureDateTime(contract.ownerSignedAt)}`
                  : 'Aguardando assinatura eletrônica da proprietária.'}
              </p>
              {contract.ownerSignatureDataUrl && (
                <div className="rounded-xl border border-[#C9A24B]/20 bg-[#FCF9F1] p-2">
                  <img
                    src={contract.ownerSignatureDataUrl}
                    alt="Assinatura eletrônica da Proprietária"
                    className="h-14 w-auto mx-auto object-contain"
                  />
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-[#C9A24B]/25 bg-[#141414] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#C9A24B]">
                  Autor e Desenvolvedor
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    contract.developerSignedAt
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-200 border border-amber-500/30'
                  }`}
                >
                  {contract.developerSignedAt ? 'Assinado' : 'Pendente'}
                </span>
              </div>
              <p className="text-sm font-semibold text-[#F7F1E3]">
                {contract.developerFullName}
              </p>
              <p className="text-xs text-[#C4B89E]">
                {contract.developerSignedAt
                  ? `Assinado em ${formatSignatureDateTime(contract.developerSignedAt)}`
                  : 'Aguardando assinatura eletrônica do desenvolvedor.'}
              </p>
              {contract.developerSignatureDataUrl && (
                <div className="rounded-xl border border-[#C9A24B]/20 bg-[#FCF9F1] p-2">
                  <img
                    src={contract.developerSignatureDataUrl}
                    alt="Assinatura eletrônica do Desenvolvedor"
                    className="h-14 w-auto mx-auto object-contain"
                  />
                </div>
              )}
            </div>
          </div>

          {/* 11 Cláusulas do Contrato */}
          <div className="rounded-2xl border border-white/10 bg-[#131313] p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
              <h3 className="font-serif text-base sm:text-lg font-semibold text-[#F7F1E3]">
                Cláusulas do Instrumento ({COPYRIGHT_CONTRACT_CLAUSES.length})
              </h3>
              <span className="text-[11px] font-mono text-[#C9A24B]">
                {contract.contractCode}
              </span>
            </div>

            <div className="space-y-4">
              {COPYRIGHT_CONTRACT_CLAUSES.map((clause) => (
                <article
                  key={clause.number}
                  className="rounded-xl border border-white/8 bg-[#181818]/80 p-4 space-y-1.5"
                >
                  <h4 className="text-xs sm:text-sm font-semibold text-[#E6C677]">
                    {clause.title}
                  </h4>
                  <p className="text-xs sm:text-sm leading-relaxed text-[#D7CEBC]">
                    {clause.body}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </>
      ) : null}

      <SignaturePadModal
        open={signModalOpen}
        contractCode={contract?.contractCode ?? COPYRIGHT_CONTRACT_CODE}
        signerName={signerName}
        signerRoleLabel={signerRoleLabel}
        submitting={submitting}
        onClose={() => setSignModalOpen(false)}
        onViewContract={() => setSignModalOpen(false)}
        onConfirmSign={handleConfirmSign}
      />
    </section>
  );
};
