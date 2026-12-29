import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Laptop,
  Smartphone,
  X,
} from 'lucide-react';
import {
  readBrowserDevicePwaEnvironment,
  type HelpDeviceTab,
} from '../utils/devicePwaDetection';
import {
  clearCapturedDeferredPrompt,
  getCapturedDeferredPrompt,
  persistPwaInstallRecord,
} from '../utils/pwaRuntime';
import { toast } from '../utils/toastBus';

export interface PwaInstallHelpModalProps {
  readonly open: boolean;
  readonly onClose?: () => void;
  readonly initialTab?: HelpDeviceTab;
  readonly embedded?: boolean;
  readonly requirePushNotice?: boolean;
  readonly onInstallCompleted?: () => void;
}

export function IosStep1ShareSvg() {
  return (
    <svg
      viewBox="0 0 320 156"
      className="h-[132px] w-full max-w-[310px] sm:h-[146px]"
      role="img"
      aria-label="Ilustração do ícone Compartilhar destacado na barra inferior do Safari no iPhone"
    >
      <rect
        x="4"
        y="4"
        width="312"
        height="148"
        rx="18"
        fill="#141414"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />
      {/* Tela superior do site */}
      <rect x="18" y="16" width="284" height="66" rx="12" fill="#232323" />
      <circle cx="46" cy="49" r="16" fill="#141414" stroke="#D4AF55" strokeWidth="1.8" />
      <text
        x="46"
        y="53"
        textAnchor="middle"
        fill="#D4AF55"
        fontSize="11"
        fontWeight="700"
        fontFamily="Georgia, serif"
      >
        MQ
      </text>
      <rect x="74" y="37" width="144" height="8" rx="4" fill="#F7F7F5" opacity="0.9" />
      <rect x="74" y="52" width="96" height="6" rx="3" fill="#A3A3A0" opacity="0.6" />
      <rect x="234" y="39" width="54" height="20" rx="6" fill="#D4AF55" opacity="0.2" stroke="#D4AF55" strokeWidth="1" />
      <text
        x="261"
        y="52"
        textAnchor="middle"
        fill="#D4AF55"
        fontSize="8.5"
        fontWeight="700"
        fontFamily="system-ui, sans-serif"
      >
        Safari
      </text>

      {/* Barra inferior do Safari */}
      <rect x="18" y="92" width="284" height="48" rx="12" fill="#1F1F1D" stroke="#3A3A38" />
      <path d="M44 116 L53 109 M44 116 L53 123" stroke="#8F8F8B" strokeWidth="2.1" strokeLinecap="round" fill="none" />
      <path d="M96 109 L105 116 L96 123" stroke="#8F8F8B" strokeWidth="2.1" strokeLinecap="round" fill="none" />

      {/* Botão Compartilhar em destaque dourado */}
      <circle cx="160" cy="116" r="22" fill="#D4AF55" opacity="0.18" />
      <circle cx="160" cy="116" r="16.5" fill="#D4AF55" stroke="#F2D27A" strokeWidth="1.6" />
      <rect
        x="152"
        y="114"
        width="16"
        height="12"
        rx="2.4"
        fill="none"
        stroke="#141414"
        strokeWidth="2"
      />
      <path
        d="M160 119 V105 M155.5 109.5 L160 105 L164.5 109.5"
        stroke="#141414"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />

      {/* Favoritos e Abas */}
      <rect x="210" y="108" width="15" height="15" rx="3" fill="none" stroke="#8F8F8B" strokeWidth="1.7" />
      <rect x="260" y="110" width="13" height="13" rx="2.5" fill="none" stroke="#8F8F8B" strokeWidth="1.7" />
      <rect x="265" y="105" width="13" height="13" rx="2.5" fill="#1F1F1D" stroke="#8F8F8B" strokeWidth="1.7" />
    </svg>
  );
}

export function IosStep2AddToHomeSvg() {
  return (
    <svg
      viewBox="0 0 320 156"
      className="h-[132px] w-full max-w-[310px] sm:h-[146px]"
      role="img"
      aria-label="Ilustração do menu do iPhone destacando Adicionar à Tela de Início"
    >
      <rect
        x="4"
        y="4"
        width="312"
        height="148"
        rx="18"
        fill="#141414"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />
      {/* Alça do Share Sheet */}
      <rect x="138" y="13" width="44" height="4.5" rx="2.25" fill="#52524E" />

      {/* Item superior discreto */}
      <rect x="22" y="27" width="276" height="28" rx="9" fill="#232323" opacity="0.7" />
      <rect x="36" y="38" width="118" height="6" rx="3" fill="#8F8F8B" opacity="0.55" />

      {/* Item destacado: Adicionar à Tela de Início */}
      <rect
        x="18"
        y="64"
        width="284"
        height="46"
        rx="12"
        fill="#262216"
        stroke="#D4AF55"
        strokeWidth="2"
      />
      <text
        x="34"
        y="91"
        fill="#F7F7F5"
        fontSize="13"
        fontWeight="600"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Adicionar à Tela de Início
      </text>
      <rect x="260" y="74" width="26" height="26" rx="6" fill="#D4AF55" />
      <path
        d="M273 80 V94 M266 87 H280"
        stroke="#141414"
        strokeWidth="2.4"
        strokeLinecap="round"
      />

      {/* Item inferior discreto */}
      <rect x="22" y="118" width="276" height="24" rx="8" fill="#232323" opacity="0.5" />
      <rect x="36" y="127" width="94" height="5.5" rx="2.75" fill="#8F8F8B" opacity="0.5" />
    </svg>
  );
}

export function IosStep3ConfirmAddSvg() {
  return (
    <svg
      viewBox="0 0 320 156"
      className="h-[132px] w-full max-w-[310px] sm:h-[146px]"
      role="img"
      aria-label="Ilustração do canto superior direito destacando o botão Adicionar no iPhone"
    >
      <rect
        x="4"
        y="4"
        width="312"
        height="148"
        rx="18"
        fill="#141414"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />
      {/* Barra superior da tela de confirmação */}
      <rect x="16" y="16" width="288" height="40" rx="10" fill="#232323" />
      <text
        x="30"
        y="40"
        fill="#8F8F8B"
        fontSize="11"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Cancelar
      </text>
      <text
        x="146"
        y="40"
        textAnchor="middle"
        fill="#F7F7F5"
        fontSize="11"
        fontWeight="600"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Tela de Início
      </text>
      {/* Botão Adicionar destacado em dourado */}
      <rect
        x="218"
        y="22"
        width="78"
        height="28"
        rx="8"
        fill="#D4AF55"
        stroke="#F2D27A"
        strokeWidth="1.5"
      />
      <text
        x="257"
        y="40"
        textAnchor="middle"
        fill="#141414"
        fontSize="11.5"
        fontWeight="700"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Adicionar
      </text>

      {/* Prévia do atalho */}
      <rect
        x="24"
        y="72"
        width="272"
        height="64"
        rx="12"
        fill="#1F1F1D"
        stroke="#3A3A38"
      />
      <rect
        x="38"
        y="84"
        width="40"
        height="40"
        rx="10"
        fill="#141414"
        stroke="#D4AF55"
        strokeWidth="1.8"
      />
      <text
        x="58"
        y="108"
        textAnchor="middle"
        fill="#D4AF55"
        fontSize="13"
        fontWeight="700"
        fontFamily="Georgia, serif"
      >
        MQ
      </text>
      <text
        x="92"
        y="100"
        fill="#F7F7F5"
        fontSize="12"
        fontWeight="600"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        Mariane Quintiliano
      </text>
      <text
        x="92"
        y="117"
        fill="#A3A3A0"
        fontSize="9.5"
        fontFamily="system-ui, -apple-system, sans-serif"
      >
        marianemqnaildesigner.com.br
      </text>
    </svg>
  );
}

export function IosStep4OpenAndAllowSvg() {
  return (
    <svg
      viewBox="0 0 320 156"
      className="h-[132px] w-full max-w-[310px] sm:h-[146px]"
      role="img"
      aria-label="Ilustração da Tela de Início do iPhone com ícone Mariane Quintiliano e aviso para Permitir Notificações"
    >
      <rect
        x="4"
        y="4"
        width="312"
        height="148"
        rx="18"
        fill="#141414"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />

      {/* Grade da Tela de Início à esquerda */}
      <rect x="24" y="22" width="38" height="38" rx="10" fill="#252525" />
      <rect x="74" y="22" width="38" height="38" rx="10" fill="#252525" />
      <rect x="24" y="74" width="38" height="38" rx="10" fill="#252525" />

      {/* Ícone oficial do aplicativo em destaque */}
      <rect
        x="71"
        y="71"
        width="44"
        height="44"
        rx="12"
        fill="#1C1C1C"
        stroke="#D4AF55"
        strokeWidth="2.2"
      />
      <text
        x="93"
        y="98"
        textAnchor="middle"
        fill="#D4AF55"
        fontSize="14"
        fontWeight="700"
        fontFamily="Georgia, serif"
      >
        MQ
      </text>
      <circle cx="111" cy="74" r="8.5" fill="#D4AF55" stroke="#141414" strokeWidth="1.8" />
      <text
        x="111"
        y="77.5"
        textAnchor="middle"
        fill="#141414"
        fontSize="9"
        fontWeight="700"
        fontFamily="system-ui, sans-serif"
      >
        1
      </text>
      <text
        x="93"
        y="129"
        textAnchor="middle"
        fill="#F7F7F5"
        fontSize="9"
        fontWeight="600"
        fontFamily="system-ui, sans-serif"
      >
        Mariane
      </text>

      {/* Balão de permissão de notificações à direita */}
      <rect
        x="136"
        y="24"
        width="166"
        height="108"
        rx="14"
        fill="#242422"
        stroke="#D4AF55"
        strokeWidth="1.6"
      />
      <circle cx="158" cy="46" r="10" fill="#D4AF55" opacity="0.2" />
      <path
        d="M158 40 C155.4 40 153.8 41.8 153.8 44.2 V47 L152.2 48.6 H163.8 L162.2 47 V44.2 C162.2 41.8 160.6 40 158 40 Z"
        fill="#D4AF55"
      />
      <text
        x="174"
        y="45"
        fill="#F7F7F5"
        fontSize="10"
        fontWeight="700"
        fontFamily="system-ui, sans-serif"
      >
        Ativar Notificações
      </text>
      <text
        x="174"
        y="58"
        fill="#A3A3A0"
        fontSize="8.5"
        fontFamily="system-ui, sans-serif"
      >
        Alertas de agenda e código
      </text>
      <rect x="148" y="88" width="64" height="28" rx="7" fill="#181818" stroke="#3A3A38" />
      <text
        x="180"
        y="105"
        textAnchor="middle"
        fill="#8F8F8B"
        fontSize="9"
        fontFamily="system-ui, sans-serif"
      >
        Depois
      </text>
      <rect x="220" y="88" width="70" height="28" rx="7" fill="#D4AF55" />
      <text
        x="255"
        y="105"
        textAnchor="middle"
        fill="#141414"
        fontSize="9.5"
        fontWeight="700"
        fontFamily="system-ui, sans-serif"
      >
        Permitir
      </text>
    </svg>
  );
}

function AndroidInstallSvg() {
  return (
    <svg
      viewBox="0 0 320 140"
      className="h-[124px] w-full max-w-[300px]"
      role="img"
      aria-label="Ilustração do menu do Chrome Android para Instalar aplicativo"
    >
      <rect
        x="4"
        y="4"
        width="312"
        height="132"
        rx="16"
        fill="#141414"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />
      {/* Barra superior do Chrome */}
      <rect x="18" y="16" width="284" height="34" rx="9" fill="#232323" />
      <rect x="30" y="29" width="166" height="8" rx="4" fill="#3A3A38" />
      <circle cx="282" cy="33" r="13" fill="#D4AF55" opacity="0.22" stroke="#D4AF55" strokeWidth="1.4" />
      <circle cx="282" cy="27" r="1.8" fill="#D4AF55" />
      <circle cx="282" cy="33" r="1.8" fill="#D4AF55" />
      <circle cx="282" cy="39" r="1.8" fill="#D4AF55" />

      {/* Menu suspenso */}
      <rect
        x="96"
        y="58"
        width="202"
        height="64"
        rx="10"
        fill="#242422"
        stroke="#D4AF55"
        strokeWidth="1.6"
      />
      <rect x="112" y="74" width="20" height="20" rx="5" fill="#D4AF55" />
      <path d="M122 79 V89 M118 85 L122 89 L126 85" stroke="#141414" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <text
        x="142"
        y="88"
        fill="#F7F7F5"
        fontSize="11.5"
        fontWeight="700"
        fontFamily="system-ui, sans-serif"
      >
        Instalar aplicativo
      </text>
      <text
        x="142"
        y="104"
        fill="#A3A3A0"
        fontSize="9"
        fontFamily="system-ui, sans-serif"
      >
        Ícone na tela inicial e Push real
      </text>
    </svg>
  );
}

function DesktopInstallSvg() {
  return (
    <svg
      viewBox="0 0 320 140"
      className="h-[124px] w-full max-w-[300px]"
      role="img"
      aria-label="Ilustração da barra de endereço no computador destacando o ícone Instalar e Notificações"
    >
      <rect
        x="4"
        y="4"
        width="312"
        height="132"
        rx="16"
        fill="#141414"
        stroke="#3A3A38"
        strokeWidth="1.5"
      />
      {/* Barra de endereço Desktop */}
      <rect x="16" y="18" width="288" height="36" rx="10" fill="#232323" />
      <circle cx="34" cy="36" r="5" fill="#D4AF55" opacity="0.85" />
      <text
        x="48"
        y="40"
        fill="#F7F7F5"
        fontSize="10"
        fontFamily="system-ui, sans-serif"
      >
        marianemqnaildesigner.com.br
      </text>
      {/* Ícone de instalar destacado */}
      <rect x="254" y="24" width="40" height="24" rx="7" fill="#D4AF55" />
      <path
        d="M274 30 V40 M270 36 L274 40 L278 36"
        stroke="#141414"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />

      {/* Aviso de permissão */}
      <rect x="28" y="68" width="264" height="52" rx="10" fill="#1F1F1D" stroke="#3A3A38" />
      <text
        x="44"
        y="90"
        fill="#F7F7F5"
        fontSize="11"
        fontWeight="600"
        fontFamily="system-ui, sans-serif"
      >
        Instale no Chrome ou Edge e clique em Permitir
      </text>
      <text
        x="44"
        y="106"
        fill="#A3A3A0"
        fontSize="9.5"
        fontFamily="system-ui, sans-serif"
      >
        Notificações funcionam direto no computador
      </text>
    </svg>
  );
}

export const IPHONE_SAFARI_STEPS = [
  {
    number: 1,
    title: 'Toque no ícone Compartilhar na barra do Safari',
    description:
      'Na barra inferior do Safari no seu iPhone, toque no botão quadrado com a seta apontando para cima.',
    Illustration: IosStep1ShareSvg,
  },
  {
    number: 2,
    title: 'Role para baixo e toque em Adicionar à Tela de Início',
    description:
      'No menu que abrir, deslize para baixo até encontrar o ícone quadrado com sinal de mais (+) e toque nele.',
    Illustration: IosStep2AddToHomeSvg,
  },
  {
    number: 3,
    title: 'Toque em Adicionar no canto superior direito',
    description:
      'Confirme o nome Mariane Quintiliano e toque no botão dourado Adicionar no topo direito da tela.',
    Illustration: IosStep3ConfirmAddSvg,
  },
  {
    number: 4,
    title: 'Abra pelo ícone na Tela de Início e permita notificações',
    description:
      'Feche o Safari, toque no ícone Mariane Quintiliano na Tela de Início do iPhone e toque em Permitir Notificações.',
    Illustration: IosStep4OpenAndAllowSvg,
  },
] as const;

export function PwaInstallHelpModal({
  open,
  onClose,
  initialTab,
  embedded = false,
  requirePushNotice = false,
  onInstallCompleted,
}: PwaInstallHelpModalProps) {
  const [hasNativePrompt, setHasNativePrompt] = useState<boolean>(() =>
    Boolean(getCapturedDeferredPrompt()),
  );
  const deviceEnv = useMemo(
    () => readBrowserDevicePwaEnvironment(hasNativePrompt),
    [hasNativePrompt],
  );

  const [activeTab, setActiveTab] = useState<HelpDeviceTab>(
    () => initialTab ?? deviceEnv.recommendedHelpTab,
  );
  const [iosStepIndex, setIosStepIndex] = useState(0);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [installingNative, setInstallingNative] = useState(false);

  useEffect(() => {
    if (!open && !embedded) return;
    setHasNativePrompt(Boolean(getCapturedDeferredPrompt()));
    setActiveTab(initialTab ?? readBrowserDevicePwaEnvironment().recommendedHelpTab);
    setIosStepIndex(0);
    setCopiedUrl(false);
  }, [open, embedded, initialTab]);

  useEffect(() => {
    if (!open || embedded) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, embedded, onClose]);

  if (!open && !embedded) return null;

  const currentIosStep = IPHONE_SAFARI_STEPS[iosStepIndex] ?? IPHONE_SAFARI_STEPS[0];
  const CurrentIosIllustration = currentIosStep.Illustration;

  const handleCopySafariLink = async () => {
    const url =
      typeof window !== 'undefined'
        ? window.location.origin + window.location.pathname
        : 'https://www.marianemqnaildesigner.com.br';
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const input = document.createElement('input');
        input.value = url;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setCopiedUrl(true);
      toast.success('Link copiado! Agora cole no Safari do seu iPhone.');
      window.setTimeout(() => setCopiedUrl(false), 3000);
    } catch {
      toast.info('Copie o endereço do site e abra no Safari do iPhone.');
    }
  };

  const handleNativeInstall = async () => {
    const promptEvent = getCapturedDeferredPrompt();
    if (!promptEvent || installingNative) return;
    setInstallingNative(true);
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === 'accepted') {
        persistPwaInstallRecord(new Date().toISOString(), 'native');
        clearCapturedDeferredPrompt();
        setHasNativePrompt(false);
        toast.success('Aplicativo instalado com sucesso!');
        onInstallCompleted?.();
      } else {
        clearCapturedDeferredPrompt();
        setHasNativePrompt(false);
      }
    } catch {
      clearCapturedDeferredPrompt();
      setHasNativePrompt(false);
    } finally {
      setInstallingNative(false);
    }
  };

  const innerContent = (
    <div
      data-testid="pwa-install-help-panel"
      className={`flex w-full flex-col overflow-hidden rounded-2xl border border-mq-gold/55 bg-mq-charcoal text-mq-white shadow-2xl ${
        embedded ? 'max-w-full' : 'safe-modal-panel max-w-[440px]'
      }`}
    >
      {/* Cabeçalho */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
            <Smartphone size={16} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-semibold tracking-wider text-mq-gold uppercase">
              {deviceEnv.isIOS
                ? 'iPhone / iPad Detectado'
                : deviceEnv.isAndroid
                  ? 'Android Detectado'
                  : 'Guia de Instalação do App'}
            </p>
            <h2
              id="pwa-help-modal-title"
              className="truncate font-display text-base font-semibold text-mq-white"
            >
              Como Instalar e Ativar Notificações
            </h2>
          </div>
        </div>

        {!embedded && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar guia de instalação do aplicativo"
            data-testid="pwa-help-close-btn"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </header>

      {/* Abas por dispositivo com auto-seleção inteligente */}
      <div
        role="tablist"
        aria-label="Selecionar tipo de aparelho"
        className="grid shrink-0 grid-cols-3 gap-1 border-b border-mq-border bg-mq-black/75 p-1.5"
      >
        {(
          [
            { id: 'iphone', label: 'iPhone (Safari)', Icon: Smartphone },
            { id: 'android', label: 'Android (Chrome)', Icon: Download },
            { id: 'desktop', label: 'Computador', Icon: Laptop },
          ] as const
        ).map(({ id, label, Icon }) => {
          const selected = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`pwa-help-tab-${id}`}
              onClick={() => setActiveTab(id)}
              className={`inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                selected
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:bg-mq-charcoal hover:text-mq-white'
              }`}
            >
              <Icon size={12} aria-hidden="true" />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </div>

      {/* Corpo com scroll seguro */}
      <div className="mq-scroll-isolated flex-1 space-y-3 p-4">
        {requirePushNotice && activeTab === 'iphone' && (
          <div className="flex items-start gap-2 rounded-xl border border-mq-gold/45 bg-mq-gold/10 px-3 py-2.5 text-[11px] leading-snug text-mq-white">
            <BellRing size={14} className="mt-0.5 shrink-0 text-mq-gold" aria-hidden="true" />
            <span>
              No iPhone, a Apple só libera notificações Push quando você adiciona o
              aplicativo à Tela de Início pelo Safari e abre pelo ícone instalado.
            </span>
          </div>
        )}

        {activeTab === 'iphone' && (
          <div className="space-y-3" data-testid="pwa-help-iphone-content">
            {/* Aviso dedicado quando aberto dentro do Chrome/Instagram/WhatsApp no iPhone */}
            {deviceEnv.isIOSChromeOrInApp && (
              <div
                role="alert"
                data-testid="ios-inapp-safari-warning"
                className="space-y-2 rounded-xl border border-amber-400/60 bg-amber-950/35 p-3 text-xs text-amber-100"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    size={15}
                    className="mt-0.5 shrink-0 text-amber-300"
                    aria-hidden="true"
                  />
                  <p className="leading-snug">
                    Detectamos que você abriu pelo{' '}
                    <strong className="text-white">
                      {deviceEnv.inAppBrowserName}
                    </strong>
                    . No iPhone, abra este link no{' '}
                    <strong className="text-mq-gold">Safari</strong> para adicionar
                    o aplicativo à Tela de Início.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="ios-copy-safari-link-btn"
                  onClick={() => {
                    void handleCopySafariLink();
                  }}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                >
                  {copiedUrl ? (
                    <>
                      <Check size={14} aria-hidden="true" />
                      <span>Link copiado! Cole no Safari</span>
                    </>
                  ) : (
                    <>
                      <Copy size={14} aria-hidden="true" />
                      <span>Copiar link para abrir no Safari</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Indicador visual dos 4 passos */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-mq-gold">
                Passo {currentIosStep.number} de {IPHONE_SAFARI_STEPS.length}
              </span>
              <div className="flex items-center gap-1.5">
                {IPHONE_SAFARI_STEPS.map((step, idx) => (
                  <button
                    key={step.number}
                    type="button"
                    onClick={() => setIosStepIndex(idx)}
                    aria-label={`Ir para passo ${step.number}`}
                    className={`h-2 rounded-full transition-all ${
                      idx === iosStepIndex
                        ? 'w-7 bg-mq-gold'
                        : 'w-2 bg-mq-border hover:bg-mq-muted'
                    }`}
                  />
                ))}
              </div>
            </div>

            {/* Desenho SVG ilustrativo */}
            <div
              data-testid={`ios-help-step-${currentIosStep.number}`}
              className="flex items-center justify-center rounded-xl border border-mq-border bg-mq-black/90 px-3 py-2.5"
            >
              <CurrentIosIllustration />
            </div>

            {/* Título e explicação clara */}
            <div className="text-center">
              <h3 className="font-display text-base font-semibold leading-snug text-mq-white">
                {currentIosStep.number}. {currentIosStep.title}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                {currentIosStep.description}
              </p>
            </div>

            {/* Navegação dos 4 passos */}
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <button
                type="button"
                disabled={iosStepIndex === 0}
                onClick={() => setIosStepIndex((prev) => Math.max(0, prev - 1))}
                data-testid="ios-help-prev-btn"
                className="inline-flex h-10 items-center justify-center gap-1 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/55 disabled:opacity-40"
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>Anterior</span>
              </button>

              {iosStepIndex < IPHONE_SAFARI_STEPS.length - 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    setIosStepIndex((prev) =>
                      Math.min(IPHONE_SAFARI_STEPS.length - 1, prev + 1),
                    )
                  }
                  data-testid="ios-help-next-btn"
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                >
                  <span>Próximo passo</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (onClose) {
                      onClose();
                    } else {
                      setIosStepIndex(0);
                    }
                  }}
                  data-testid="ios-help-done-btn"
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                >
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>{embedded ? 'Ver passo 1 novamente' : 'Entendi, vou instalar'}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {activeTab === 'android' && (
          <div className="space-y-3" data-testid="pwa-help-android-content">
            {hasNativePrompt && (
              <button
                type="button"
                disabled={installingNative}
                data-testid="android-direct-install-btn"
                onClick={() => {
                  void handleNativeInstall();
                }}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                <Download size={15} aria-hidden="true" />
                <span>
                  {installingNative
                    ? 'Abrindo instalador...'
                    : 'Instalar Aplicativo Agora'}
                </span>
              </button>
            )}

            <div className="flex items-center justify-center rounded-xl border border-mq-border bg-mq-black/90 px-3 py-2.5">
              <AndroidInstallSvg />
            </div>

            <ol className="space-y-2 text-xs text-mq-white/90">
              <li className="rounded-lg border border-mq-border bg-mq-black/75 px-3 py-2">
                <strong className="text-mq-gold">1.</strong> Abra o aplicativo no{' '}
                <strong>Google Chrome</strong> no seu celular Android.
              </li>
              <li className="rounded-lg border border-mq-border bg-mq-black/75 px-3 py-2">
                <strong className="text-mq-gold">2.</strong> Toque nos{' '}
                <strong>três pontinhos (⋮)</strong> no canto superior direito e
                selecione <strong>Instalar aplicativo</strong>.
              </li>
              <li className="rounded-lg border border-mq-border bg-mq-black/75 px-3 py-2">
                <strong className="text-mq-gold">3.</strong> Confirme em{' '}
                <strong>Instalar</strong> e toque em{' '}
                <strong>Permitir Notificações</strong> ao entrar.
              </li>
            </ol>
          </div>
        )}

        {activeTab === 'desktop' && (
          <div className="space-y-3" data-testid="pwa-help-desktop-content">
            {hasNativePrompt && (
              <button
                type="button"
                disabled={installingNative}
                data-testid="desktop-direct-install-btn"
                onClick={() => {
                  void handleNativeInstall();
                }}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                <Download size={15} aria-hidden="true" />
                <span>
                  {installingNative
                    ? 'Abrindo instalador...'
                    : 'Instalar Aplicativo no Computador'}
                </span>
              </button>
            )}

            <div className="flex items-center justify-center rounded-xl border border-mq-border bg-mq-black/90 px-3 py-2.5">
              <DesktopInstallSvg />
            </div>

            <ol className="space-y-2 text-xs text-mq-white/90">
              <li className="rounded-lg border border-mq-border bg-mq-black/75 px-3 py-2">
                <strong className="text-mq-gold">1.</strong> No Chrome ou Edge,
                clique no ícone de <strong>Instalar</strong> no canto direito da
                barra de endereços.
              </li>
              <li className="rounded-lg border border-mq-border bg-mq-black/75 px-3 py-2">
                <strong className="text-mq-gold">2.</strong> Para receber alertas
                de agenda em tempo real, clique em{' '}
                <strong>Permitir Notificações Agora</strong> ao entrar na sua conta.
              </li>
              <li className="rounded-lg border border-mq-border bg-mq-black/75 px-3 py-2">
                <strong className="text-mq-gold">3.</strong> Se já bloqueou antes,
                clique no <strong>cadeado</strong> ao lado do endereço do site e
                altere Notificações para <strong>Permitir</strong>.
              </li>
            </ol>
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) {
    return innerContent;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-help-modal-title"
      data-testid="pwa-install-help-modal"
      className="safe-modal-backdrop fixed inset-0 z-50 flex h-[100dvh] w-full items-center justify-center overflow-hidden bg-black/85"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose?.();
        }
      }}
    >
      {innerContent}
    </div>
  );
}
