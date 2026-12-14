import { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, FileText, Loader2, ShieldCheck, X } from 'lucide-react';
import {
  fetchLegalDocumentsBundle,
  getFallbackLegalBundle,
  type LegalBundlePayload,
  type LegalDocType,
} from '../../services/legalDocumentsService';

import type { ActiveTermsVersion } from '../auth/TermsModal';

export type LegalDocumentTab = 'lgpd' | 'privacy' | LegalDocType;

function normalizeTab(tab?: LegalDocumentTab): LegalDocType {
  if (tab === 'lgpd' || tab === 'lgpd_terms') return 'lgpd_terms';
  return 'privacy_policy';
}

interface LegalDocumentsModalProps {
  readonly isOpen: boolean;
  readonly initialTab?: LegalDocumentTab;
  readonly legacyTerms?: ActiveTermsVersion;
  readonly legacyLoading?: boolean;
  readonly onClose: () => void;
  readonly onAcceptDocument?: (docType: LegalDocType) => void;
  readonly onAcceptCurrentTab?: (tab: 'lgpd' | 'privacy') => void;
}

export function LegalDocumentsModal({
  isOpen,
  initialTab = 'privacy_policy',
  legacyTerms,
  legacyLoading = false,
  onClose,
  onAcceptDocument,
  onAcceptCurrentTab,
}: LegalDocumentsModalProps) {
  const [activeTab, setActiveTab] = useState<LegalDocType>(() =>
    normalizeTab(initialTab),
  );
  const [bundle, setBundle] = useState<LegalBundlePayload>(() =>
    getFallbackLegalBundle(),
  );
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(normalizeTab(initialTab));
      setLoading(true);
      void fetchLegalDocumentsBundle()
        .then(setBundle)
        .finally(() => setLoading(false));
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isPrivacy = activeTab === 'privacy_policy';
  const effectiveLgpdContent =
    bundle.lgpdTerms.content || legacyTerms?.content || '';
  const currentDoc = isPrivacy ? bundle.privacyPolicy : bundle.lgpdTerms;
  const isDocLoading = loading && (isPrivacy || legacyLoading);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-docs-modal-title"
      data-testid="legal-documents-modal"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-mq-gold/50 bg-mq-charcoal text-mq-white shadow-2xl">
        {/* Cabeçalho */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
              {isPrivacy ? (
                <FileText size={16} aria-hidden="true" />
              ) : (
                <ShieldCheck size={16} aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <h2
                id="legal-docs-modal-title"
                className="truncate font-display text-base font-semibold text-mq-white sm:text-lg"
              >
                {currentDoc.title}
              </h2>
              <p className="text-[11px] text-mq-gold">
                Versão {currentDoc.version} · Mariane Quintiliano — Nail Designer
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar documento legal"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {/* Seletor de Abas: Política de Privacidade | Termo LGPD */}
        <div
          role="tablist"
          aria-label="Documentos legais"
          className="grid shrink-0 grid-cols-2 gap-1.5 border-b border-mq-border bg-mq-black/60 p-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'privacy_policy'}
            data-testid="legal-tab-privacy"
            onClick={() => setActiveTab('privacy_policy')}
            className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeTab === 'privacy_policy'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Política de Privacidade (CL-01 a CL-08)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'lgpd_terms'}
            data-testid="legal-tab-lgpd"
            onClick={() => setActiveTab('lgpd_terms')}
            className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeTab === 'lgpd_terms'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Termo de Consentimento LGPD
          </button>
        </div>

        {/* Conteúdo com rolagem isolada */}
        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 p-4 text-xs leading-relaxed sm:p-5">
          {isDocLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-mq-muted">
              <Loader2 size={15} className="animate-spin text-mq-gold" />
              <span>Carregando documento oficial...</span>
            </div>
          ) : isPrivacy ? (
            <>
              <div className="rounded-xl border border-mq-border bg-mq-black/75 p-3.5 text-mq-white/90 whitespace-pre-line">
                {bundle.privacyPolicy.content}
              </div>
              <div className="space-y-2.5">
                {bundle.clauses.map((clause) => (
                  <article
                    key={clause.clauseCode}
                    data-testid={`privacy-clause-${clause.clauseCode}`}
                    className="rounded-xl border border-mq-border bg-mq-black p-3.5"
                  >
                    <div className="flex items-center gap-2">
                      <span className="rounded border border-mq-gold/55 bg-mq-gold/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-mq-gold">
                        {clause.clauseCode}
                      </span>
                      <h3 className="text-xs font-semibold text-mq-white sm:text-sm">
                        {clause.title}
                      </h3>
                    </div>
                    <p className="mt-1.5 text-[11px] font-medium text-mq-gold/90">
                      {clause.summary}
                    </p>
                    <p className="mt-1.5 text-xs leading-relaxed text-mq-muted">
                      {clause.fullText}
                    </p>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-mq-border bg-mq-black p-4 text-xs leading-relaxed whitespace-pre-line text-mq-white/90">
              {effectiveLgpdContent}
            </div>
          )}
        </div>

        {/* Rodapé */}
        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/60"
          >
            Fechar
          </button>
          {(onAcceptDocument || onAcceptCurrentTab) && (
            <button
              type="button"
              data-testid="legal-modal-accept-btn"
              onClick={() => {
                onAcceptDocument?.(activeTab);
                onAcceptCurrentTab?.(isPrivacy ? 'privacy' : 'lgpd');
                onClose();
              }}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black hover:opacity-90"
            >
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>
                {isPrivacy
                  ? 'Li e aceito a Política de Privacidade'
                  : 'Li e aceito o Termo LGPD'}
              </span>
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}

interface PrivacyPolicyPageProps {
  readonly onBack: () => void;
}

/**
 * Rota dedicada `/privacidade` em 100dvh com rolagem isolada interna.
 */
export function PrivacyPolicyPage({ onBack }: PrivacyPolicyPageProps) {
  const [activeTab, setActiveTab] = useState<LegalDocType>('privacy_policy');
  const [bundle, setBundle] = useState<LegalBundlePayload>(() =>
    getFallbackLegalBundle(),
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void fetchLegalDocumentsBundle()
      .then(setBundle)
      .finally(() => setLoading(false));
  }, []);

  return (
    <div
      data-testid="privacy-policy-page"
      className="flex h-dvh w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-charcoal px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white hover:border-mq-gold/60 hover:text-mq-gold"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Voltar</span>
          </button>
          <div className="min-w-0">
            <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg">
              Política de Privacidade e LGPD
            </h1>
            <p className="truncate text-[11px] text-mq-gold">
              Mariane Quintiliano — Nail Designer
            </p>
          </div>
        </div>
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-3 overflow-hidden p-4 sm:p-6">
        <div
          role="tablist"
          className="grid shrink-0 grid-cols-2 gap-1.5 rounded-xl border border-mq-border bg-mq-charcoal p-1.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'privacy_policy'}
            onClick={() => setActiveTab('privacy_policy')}
            className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeTab === 'privacy_policy'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Política de Privacidade (CL-01 a CL-08)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'lgpd_terms'}
            onClick={() => setActiveTab('lgpd_terms')}
            className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeTab === 'lgpd_terms'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Termo de Consentimento LGPD
          </button>
        </div>

        <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 rounded-2xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
          {loading ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-mq-muted">
              <Loader2 size={15} className="animate-spin text-mq-gold" />
              <span>Carregando documentos vigentes...</span>
            </div>
          ) : activeTab === 'privacy_policy' ? (
            <>
              <div className="rounded-xl border border-mq-border bg-mq-black p-4 text-xs leading-relaxed text-mq-white/90 whitespace-pre-line">
                {bundle.privacyPolicy.content}
              </div>
              {bundle.clauses.map((clause) => (
                <article
                  key={clause.clauseCode}
                  className="rounded-xl border border-mq-border bg-mq-black p-4"
                >
                  <div className="flex items-center gap-2">
                    <span className="rounded border border-mq-gold/55 bg-mq-gold/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-mq-gold">
                      {clause.clauseCode}
                    </span>
                    <h2 className="text-sm font-semibold text-mq-white">
                      {clause.title}
                    </h2>
                  </div>
                  <p className="mt-1.5 text-xs font-medium text-mq-gold/90">
                    {clause.summary}
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-mq-muted">
                    {clause.fullText}
                  </p>
                </article>
              ))}
            </>
          ) : (
            <div className="rounded-xl border border-mq-border bg-mq-black p-4 text-xs leading-relaxed whitespace-pre-line text-mq-white/90">
              {bundle.lgpdTerms.content}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
