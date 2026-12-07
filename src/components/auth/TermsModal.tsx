import { useEffect } from 'react';
import { ShieldCheck, X } from 'lucide-react';

export interface ActiveTermsVersion {
  readonly id: string | null;
  readonly version: string;
  readonly content: string;
  readonly publishedAt: string | null;
}

export const FALLBACK_LGPD_TERMS: ActiveTermsVersion = {
  id: null,
  version: 'v1.0-lgpd',
  publishedAt: null,
  content: [
    'TERMOS DE USO E POLÍTICA DE PRIVACIDADE (LGPD — LEI Nº 13.709/2018)',
    '',
    '1. CONTROLADORA DOS DADOS',
    'Estúdio Mariane Quintiliano — Nail Designer é a controladora responsável pelo tratamento dos dados pessoais coletados nesta plataforma digital.',
    '',
    '2. DADOS COLETADOS E FINALIDADE',
    'Coletamos nome completo, CPF, telefone de contato e e-mail estritamente para identificação inequívoca da cliente, confirmação de cadastro, gestão de agendamentos, políticas de cancelamento, emissão de comprovantes e cumprimento de obrigações legais.',
    '',
    '3. SEGURANÇA E ARMAZENAMENTO',
    'Seus dados são protegidos por criptografia em trânsito, controle de acesso em nível de linha (Row Level Security) e auditoria de acessos administrativos. Dados sensíveis como CPF e telefone somente são visíveis à própria titular e à equipe administrativa autorizada.',
    '',
    '4. COMUNICAÇÕES',
    'O e-mail cadastrado é utilizado para envio de códigos de confirmação de conta e recuperação de senha via SMTP autenticado. Avisos de agendamento pelo WhatsApp Business ocorrem mediante ação direta da cliente.',
    '',
    '5. DIREITOS DA TITULAR (ART. 18 DA LGPD)',
    'Você pode, a qualquer momento, consultar seus consentimentos, solicitar a portabilidade dos seus dados pessoais, corrigir informações incompletas ou requerer a anonimização definitiva da sua conta, preservando-se apenas registros contábeis exigidos por lei.',
    '',
    '6. VIGÊNCIA E REGISTRO DE CONSENTIMENTO',
    'Ao marcar o aceite, a plataforma registra a versão vigente deste termo, a data e hora da manifestação e um identificador técnico anônimo (hash) para fins de comprovação de conformidade legal.',
  ].join('\n'),
};

interface TermsModalProps {
  readonly isOpen: boolean;
  readonly terms: ActiveTermsVersion;
  readonly loading: boolean;
  readonly onClose: () => void;
  readonly onAccept: () => void;
}

export function TermsModal({
  isOpen,
  terms,
  loading,
  onClose,
  onAccept,
}: TermsModalProps) {
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const formattedDate = terms.publishedAt
    ? new Date(terms.publishedAt).toLocaleDateString('pt-BR')
    : 'Versão vigente';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="lgpd-terms-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[85dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-mq-gold/60 bg-mq-charcoal shadow-2xl">
        {/* Cabeçalho fixo do modal */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/40 bg-mq-charcoal text-mq-gold">
              <ShieldCheck size={18} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="lgpd-terms-title"
                className="truncate text-lg font-semibold text-mq-white"
              >
                Termos de Uso e Privacidade (LGPD)
              </h2>
              <p className="font-mono text-[11px] text-mq-gold tabular-nums">
                Versão {terms.version} · {formattedDate}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar termos LGPD"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-mq-border text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        {/* Corpo com scroll interno isolado */}
        <div className="mq-scroll-isolated min-h-0 flex-1 px-5 py-4">
          {loading ? (
            <p className="text-sm text-mq-muted">
              Carregando a versão vigente dos termos de privacidade...
            </p>
          ) : (
            <div className="space-y-3 text-sm leading-relaxed text-mq-white/90 whitespace-pre-line">
              {terms.content}
            </div>
          )}
        </div>

        {/* Rodapé fixo com ações táteis >= 44px */}
        <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-mq-border bg-mq-black px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-border px-4 text-sm font-medium text-mq-muted transition-colors duration-150 hover:border-mq-gold/50 hover:text-mq-white whitespace-nowrap shrink-0"
          >
            Fechar
          </button>
          <button
            type="button"
            onClick={() => {
              onAccept();
              onClose();
            }}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
          >
            Li e concordo com os termos
          </button>
        </footer>
      </div>
    </div>
  );
}
