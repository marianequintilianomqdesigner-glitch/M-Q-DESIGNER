import { useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Mail,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import type { IosPreferredChannel } from '../../utils/iosPwaDetection';

interface IosPwaChoiceModalProps {
  readonly open: boolean;
  readonly initialStep?: 'choice' | 'guide';
  readonly onClose: () => void;
  readonly onChooseChannel: (channel: IosPreferredChannel) => Promise<void> | void;
}

function SafariStepOneIllustration() {
  return (
    <svg
      viewBox="0 0 280 144"
      className="h-[118px] w-full max-w-[270px] sm:h-[136px]"
      role="img"
      aria-label="Ilustração do botão Compartilhar na barra inferior do Safari no iPhone"
    >
      <rect
        x="4"
        y="4"
        width="272"
        height="136"
        rx="16"
        fill="#1C1C1C"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />
      {/* Barra superior simulada do app */}
      <rect x="16" y="16" width="248" height="62" rx="10" fill="#2A2A2A" />
      <circle cx="42" cy="47" r="14" fill="#1C1C1C" stroke="#D4AF55" strokeWidth="1.5" />
      <text
        x="42"
        y="51"
        textAnchor="middle"
        fill="#D4AF55"
        fontSize="10"
        fontWeight="700"
        fontFamily="Georgia, serif"
      >
        M&amp;Q
      </text>
      <rect x="66" y="36" width="128" height="8" rx="4" fill="#F7F7F5" opacity="0.88" />
      <rect x="66" y="50" width="84" height="6" rx="3" fill="#A3A3A0" opacity="0.55" />

      {/* Barra inferior do Safari */}
      <rect x="16" y="88" width="248" height="42" rx="10" fill="#242422" stroke="#3A3A38" />
      {/* Setas esquerda/direita */}
      <path d="M40 109 L48 103 M40 109 L48 115" stroke="#8F8F8B" strokeWidth="2" strokeLinecap="round" fill="none" />
      <path d="M84 103 L92 109 L84 115" stroke="#8F8F8B" strokeWidth="2" strokeLinecap="round" fill="none" />

      {/* Destaque Dourado no botão Compartilhar */}
      <circle cx="140" cy="109" r="19" fill="#D4AF55" opacity="0.2" />
      <circle cx="140" cy="109" r="15" fill="#D4AF55" stroke="#F2D27A" strokeWidth="1.5" />
      {/* Ícone oficial Compartilhar (quadrado + seta para cima) */}
      <rect
        x="133"
        y="107"
        width="14"
        height="11"
        rx="2"
        fill="none"
        stroke="#1C1C1C"
        strokeWidth="1.9"
      />
      <path
        d="M140 112 V100 M136 104 L140 100 L144 104"
        stroke="#1C1C1C"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />

      {/* Ícones favoritos e abas */}
      <rect x="184" y="102" width="14" height="14" rx="2.5" fill="none" stroke="#8F8F8B" strokeWidth="1.6" />
      <rect x="228" y="103" width="12" height="12" rx="2" fill="none" stroke="#8F8F8B" strokeWidth="1.6" />
      <rect x="232" y="99" width="12" height="12" rx="2" fill="#242422" stroke="#8F8F8B" strokeWidth="1.6" />
    </svg>
  );
}

function SafariStepTwoIllustration() {
  return (
    <svg
      viewBox="0 0 280 144"
      className="h-[118px] w-full max-w-[270px] sm:h-[136px]"
      role="img"
      aria-label="Ilustração do menu Adicionar à Tela de Início no iOS"
    >
      <rect
        x="4"
        y="4"
        width="272"
        height="136"
        rx="16"
        fill="#1C1C1C"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />
      {/* Alça superior do Share Sheet */}
      <rect x="122" y="13" width="36" height="4" rx="2" fill="#52524E" />

      {/* Linha inativa superior */}
      <rect x="20" y="26" width="240" height="28" rx="8" fill="#2A2A2A" opacity="0.65" />
      <rect x="34" y="37" width="110" height="6" rx="3" fill="#8F8F8B" opacity="0.6" />

      {/* Linha destacada: Adicionar à Tela de Início */}
      <rect
        x="16"
        y="62"
        width="248"
        height="40"
        rx="10"
        fill="#2A2A2A"
        stroke="#D4AF55"
        strokeWidth="1.8"
      />
      <text
        x="30"
        y="86"
        fill="#F7F7F5"
        fontSize="12"
        fontWeight="600"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Adicionar à Tela de Início
      </text>
      {/* Ícone [+] do iOS */}
      <rect
        x="226"
        y="71"
        width="22"
        height="22"
        rx="5"
        fill="#D4AF55"
      />
      <path
        d="M237 76 V88 M231 82 H243"
        stroke="#1C1C1C"
        strokeWidth="2.2"
        strokeLinecap="round"
      />

      {/* Linha inativa inferior */}
      <rect x="20" y="109" width="240" height="22" rx="7" fill="#2A2A2A" opacity="0.45" />
      <rect x="34" y="117" width="88" height="5" rx="2.5" fill="#8F8F8B" opacity="0.5" />
    </svg>
  );
}

function SafariStepThreeIllustration() {
  return (
    <svg
      viewBox="0 0 280 144"
      className="h-[118px] w-full max-w-[270px] sm:h-[136px]"
      role="img"
      aria-label="Ilustração confirmando Adicionar e abrindo o ícone M&Q Designer na Tela de Início do iPhone"
    >
      <rect
        x="4"
        y="4"
        width="272"
        height="136"
        rx="16"
        fill="#1C1C1C"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />
      {/* Barra superior com botão Adicionar */}
      <rect x="16" y="14" width="248" height="32" rx="9" fill="#2A2A2A" />
      <text
        x="28"
        y="34"
        fill="#8F8F8B"
        fontSize="10"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Cancelar
      </text>
      <rect x="192" y="20" width="64" height="20" rx="6" fill="#D4AF55" />
      <text
        x="224"
        y="34"
        textAnchor="middle"
        fill="#1C1C1C"
        fontSize="10"
        fontWeight="700"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Adicionar
      </text>

      {/* Ícone instalado na Tela de Início */}
      <rect
        x="114"
        y="58"
        width="52"
        height="52"
        rx="14"
        fill="#2A2A2A"
        stroke="#D4AF55"
        strokeWidth="2"
      />
      <text
        x="140"
        y="89"
        textAnchor="middle"
        fill="#D4AF55"
        fontSize="15"
        fontWeight="700"
        fontFamily="Georgia, serif"
      >
        M&amp;Q
      </text>
      {/* Badge de sino Push ativo */}
      <circle cx="163" cy="61" r="10" fill="#D4AF55" stroke="#1C1C1C" strokeWidth="2" />
      <path
        d="M163 56 C160.8 56 159.5 57.5 159.5 59.5 V62 L158.2 63.3 H167.8 L166.5 62 V59.5 C166.5 57.5 165.2 56 163 56 Z"
        fill="#1C1C1C"
      />
      <text
        x="140"
        y="126"
        textAnchor="middle"
        fill="#F7F7F5"
        fontSize="10.5"
        fontWeight="600"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Mariane Quintiliano
      </text>
    </svg>
  );
}

const GUIDE_STEPS = [
  {
    number: 1,
    title: 'Toque em Compartilhar no Safari',
    description:
      'Na barra inferior do Safari no seu iPhone ou iPad, toque no ícone de compartilhar (quadrado com seta para cima).',
    Illustration: SafariStepOneIllustration,
  },
  {
    number: 2,
    title: 'Escolha "Adicionar à Tela de Início"',
    description:
      'Role as opções do menu que abriu e toque em "Adicionar à Tela de Início" (ícone com o sinal +).',
    Illustration: SafariStepTwoIllustration,
  },
  {
    number: 3,
    title: 'Confirme e abra pelo ícone instalado',
    description:
      'Toque em "Adicionar" no canto superior direito. Depois, abra o app pelo ícone na Tela de Início para ativar o Push!',
    Illustration: SafariStepThreeIllustration,
  },
] as const;

export function IosPwaChoiceModal({
  open,
  initialStep = 'choice',
  onClose,
  onChooseChannel,
}: IosPwaChoiceModalProps) {
  const [view, setView] = useState<'choice' | 'guide'>(initialStep);
  const [guideIndex, setGuideIndex] = useState<number>(0);
  const [busyChoice, setBusyChoice] = useState<IosPreferredChannel | null>(null);

  useEffect(() => {
    if (open) {
      setView(initialStep);
      setGuideIndex(0);
      setBusyChoice(null);
    }
  }, [open, initialStep]);

  if (!open) return null;

  const currentStep = GUIDE_STEPS[guideIndex] ?? GUIDE_STEPS[0];
  const StepIllustration = currentStep.Illustration;

  const handleSelectGmail = async () => {
    setBusyChoice('gmail');
    try {
      await onChooseChannel('gmail');
    } finally {
      setBusyChoice(null);
      onClose();
    }
  };

  const handleSelectPwaPush = async () => {
    setBusyChoice('pwa_push');
    try {
      await onChooseChannel('pwa_push');
      setView('guide');
      setGuideIndex(0);
    } finally {
      setBusyChoice(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ios-pwa-modal-title"
      data-testid="ios-pwa-choice-modal"
      className="safe-modal-backdrop fixed inset-0 z-50 flex h-[100dvh] w-full items-center justify-center overflow-hidden bg-black/80 backdrop-blur-sm"
    >
      <div className="safe-modal-panel flex w-full max-w-[390px] flex-col overflow-hidden rounded-2xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl">
        {/* Cabeçalho compacto */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-gold/10 text-mq-gold">
              <Smartphone size={16} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-semibold tracking-wider text-mq-gold uppercase">
                iPhone / iPad Detectado
              </p>
              <h2
                id="ios-pwa-modal-title"
                className="truncate font-display text-sm font-semibold text-mq-white"
              >
                {view === 'choice'
                  ? 'Escolha como receber avisos'
                  : `Instalar App · Passo ${currentStep.number} de 3`}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar guia do iPhone"
            data-testid="ios-pwa-close-btn"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/50 hover:text-mq-white"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        {/* Corpo zero-scroll */}
        {view === 'choice' ? (
          <div className="flex flex-1 flex-col justify-between gap-3 p-4">
            <p className="text-xs leading-relaxed text-mq-muted">
              No iPhone, as notificações Push funcionam quando o app está instalado na Tela de Início. Como prefere usar agora?
            </p>

            <div className="flex flex-col gap-2.5">
              {/* Opção 1: Instalar App + Push */}
              <button
                type="button"
                disabled={busyChoice !== null}
                onClick={() => void handleSelectPwaPush()}
                data-testid="ios-choose-pwa-push"
                className="flex w-full flex-col gap-1.5 rounded-xl border border-mq-gold bg-mq-gold/10 p-3.5 text-left transition-colors hover:bg-mq-gold/15 disabled:opacity-60"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-mq-gold">
                    <Bell size={14} aria-hidden="true" />
                    Instalar Aplicativo (Ativar Push)
                  </span>
                  <span className="inline-flex items-center gap-1 rounded bg-mq-gold px-1.5 py-0.5 text-[10px] font-bold text-mq-black">
                    <Sparkles size={10} aria-hidden="true" />
                    Recomendado
                  </span>
                </div>
                <p className="text-[11px] leading-snug text-mq-white/90">
                  {busyChoice === 'pwa_push'
                    ? 'Abrindo guia visual de instalação...'
                    : 'Veja o passo a passo ilustrado (3 toques) e receba alertas instantâneos na tela bloqueada + Gmail.'}
                </p>
              </button>

              {/* Opção 2: Apenas Gmail */}
              <button
                type="button"
                disabled={busyChoice !== null}
                onClick={() => void handleSelectGmail()}
                data-testid="ios-choose-gmail"
                className="flex w-full flex-col gap-1.5 rounded-xl border border-mq-border bg-mq-black p-3.5 text-left transition-colors hover:border-mq-gold/50 disabled:opacity-60"
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-mq-white">
                  <Mail size={14} className="text-mq-gold" aria-hidden="true" />
                  Usar apenas pelo Gmail
                </span>
                <p className="text-[11px] leading-snug text-mq-muted">
                  {busyChoice === 'gmail'
                    ? 'Salvando sua preferência...'
                    : 'Continue no Safari normalmente e receba confirmações, códigos e recibos direto no seu e-mail.'}
                </p>
              </button>
            </div>

            <p className="text-center text-[10px] text-mq-muted">
              Você pode instalar o aplicativo a qualquer momento na aba Conta.
            </p>
          </div>
        ) : (
          <div
            data-testid={`ios-guide-step-${currentStep.number}`}
            className="flex flex-1 flex-col justify-between gap-3 p-4"
          >
            {/* Indicadores de passo */}
            <div className="flex items-center justify-center gap-1.5">
              {GUIDE_STEPS.map((step, idx) => (
                <button
                  key={step.number}
                  type="button"
                  onClick={() => setGuideIndex(idx)}
                  aria-label={`Ir para passo ${step.number}`}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === guideIndex
                      ? 'w-7 bg-mq-gold'
                      : 'w-2 bg-mq-border hover:bg-mq-muted'
                  }`}
                />
              ))}
            </div>

            {/* Ilustração SVG dedicada */}
            <div className="flex items-center justify-center rounded-xl border border-mq-border bg-mq-black/80 px-3 py-2.5">
              <StepIllustration />
            </div>

            {/* Texto do passo */}
            <div className="text-center">
              <h3 className="font-display text-sm font-semibold text-mq-white">
                {currentStep.number}. {currentStep.title}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                {currentStep.description}
              </p>
            </div>

            {/* Navegação do carrossel */}
            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  if (guideIndex === 0) {
                    setView('choice');
                  } else {
                    setGuideIndex((prev) => Math.max(0, prev - 1));
                  }
                }}
                data-testid="ios-guide-prev-btn"
                className="inline-flex h-10 items-center justify-center gap-1 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/50"
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>{guideIndex === 0 ? 'Opções' : 'Anterior'}</span>
              </button>

              {guideIndex < GUIDE_STEPS.length - 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    setGuideIndex((prev) =>
                      Math.min(GUIDE_STEPS.length - 1, prev + 1),
                    )
                  }
                  data-testid="ios-guide-next-btn"
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                >
                  <span>Próximo passo</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  data-testid="ios-guide-finish-btn"
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                >
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>Entendi, vou instalar</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
