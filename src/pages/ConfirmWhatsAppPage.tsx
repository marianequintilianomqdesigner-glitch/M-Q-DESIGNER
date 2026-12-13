import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  ArrowRight,
  Check,
  Clock,
  Edit3,
  ExternalLink,
  Loader2,
  LogOut,
  MessageCircle,
  ShieldCheck,
  X,
} from 'lucide-react';
import { BrandLogo } from '../components/brand/BrandLogo';
import {
  requestWhatsappVerificationCode,
  updateUnverifiedWhatsappPhone,
  verifyWhatsappVerificationCode,
} from '../services/whatsappVerificationService';
import { toast } from '../utils/toastBus';
import { openExternalMessengerLink } from '../utils/whatsapp';
import {
  applyOtpBackspaceAt,
  applyOtpInputAt,
  computeRemainingExpiryLabel,
  EMPTY_OTP_DIGITS,
  formatCooldownLabel,
  formatPhoneDisplayBR,
  formatPhoneMaskInput,
  isOtpComplete,
  joinOtpDigits,
  OTP_LENGTH,
  type ClientWhatsappVerificationStatus,
  type WhatsappOtpDispatchMode,
} from '../utils/whatsappVerification';

export interface ConfirmWhatsAppPageProps {
  readonly userName: string;
  readonly initialStatus: ClientWhatsappVerificationStatus;
  readonly onVerified: (verifiedPhone?: string) => void;
  readonly onPhoneUpdated?: (newPhone: string) => void;
  readonly onSignOut: () => Promise<void> | void;
}

export function ConfirmWhatsAppPage({
  userName,
  initialStatus,
  onVerified,
  onPhoneUpdated,
  onSignOut,
}: ConfirmWhatsAppPageProps) {
  const [phone, setPhone] = useState<string>(initialStatus.phone);
  const [dispatchMode, setDispatchMode] = useState<WhatsappOtpDispatchMode>(
    initialStatus.dispatchMode,
  );
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(
    initialStatus.activeRequest?.cooldownSecondsRemaining ?? 0,
  );
  const [expiresAt, setExpiresAt] = useState<string | null>(
    initialStatus.activeRequest?.expiresAt ?? null,
  );
  const [whatsappRequestUrl, setWhatsappRequestUrl] = useState<string | null>(
    null,
  );
  const [codeRequested, setCodeRequested] = useState<boolean>(
    Boolean(initialStatus.activeRequest),
  );
  const [autoSentNotice, setAutoSentNotice] = useState<boolean>(
    initialStatus.dispatchMode !== 'free_assisted' &&
      Boolean(initialStatus.activeRequest),
  );

  // Passo 2: 6 caixas individuais do OTP
  const [otpDigits, setOtpDigits] = useState<string[]>([...EMPTY_OTP_DIGITS]);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  // Estados de loading local nos botões (zero salto de layout)
  const [requestingCode, setRequestingCode] = useState<boolean>(false);
  const [verifyingCode, setVerifyingCode] = useState<boolean>(false);
  const [signingOut, setSigningOut] = useState<boolean>(false);

  // Modal/drawer compacto para "Corrigir número"
  const [editingPhone, setEditingPhone] = useState<boolean>(false);
  const [phoneDraft, setPhoneDraft] = useState<string>(() =>
    formatPhoneDisplayBR(initialStatus.phone),
  );
  const [savingPhone, setSavingPhone] = useState<boolean>(false);

  // Tick de 1s para cronômetro regressivo de reenvio e validade do código
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    setPhone(initialStatus.phone);
    setDispatchMode(initialStatus.dispatchMode);
    if (initialStatus.activeRequest) {
      setCodeRequested(true);
      setExpiresAt(initialStatus.activeRequest.expiresAt);
      setCooldownSeconds(initialStatus.activeRequest.cooldownSecondsRemaining);
    }
  }, [initialStatus]);

  useEffect(() => {
    if (cooldownSeconds <= 0 && !expiresAt) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      setCooldownSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds > 0, expiresAt]);

  const expiryInfo = expiresAt
    ? computeRemainingExpiryLabel(expiresAt, nowMs)
    : null;
  const otpComplete = isOtpComplete(otpDigits);
  const firstName = userName.trim().split(/\s+/)[0] || 'Cliente';

  const focusBox = (index: number) => {
    window.requestAnimationFrame(() => {
      const target = inputRefs.current[index];
      if (target) {
        target.focus();
        target.select();
      }
    });
  };

  const handleRequestCode = async () => {
    if (requestingCode || cooldownSeconds > 0) return;
    setRequestingCode(true);
    try {
      const result = await requestWhatsappVerificationCode();
      if (!result.ok) {
        if (typeof result.cooldownSecondsRemaining === 'number') {
          setCooldownSeconds(result.cooldownSecondsRemaining);
        }
        toast.error(
          result.error ||
            'Não foi possível solicitar o código no WhatsApp Business.',
        );
        return;
      }

      if (result.alreadyVerified) {
        toast.success('WhatsApp Business confirmado! Bem-vinda ao estúdio.');
        onVerified(phone);
        return;
      }

      const mode = result.mode ?? dispatchMode;
      setDispatchMode(mode);
      setCodeRequested(true);
      setCooldownSeconds(result.cooldownSeconds ?? 60);
      setExpiresAt(result.expiresAt ?? null);
      setOtpDigits([...EMPTY_OTP_DIGITS]);

      if (mode === 'free_assisted' && result.whatsappRequestUrl) {
        setWhatsappRequestUrl(result.whatsappRequestUrl);
        setAutoSentNotice(false);
        openExternalMessengerLink(result.whatsappRequestUrl);
        toast.info(
          'Mensagem pronta! Envie no WhatsApp Business do estúdio e aguarde seu código de 6 dígitos.',
          { durationMs: 5000 },
        );
      } else {
        setWhatsappRequestUrl(null);
        setAutoSentNotice(true);
        toast.success(
          'Código de 6 dígitos enviado automaticamente para o seu WhatsApp cadastrado!',
          { durationMs: 5000 },
        );
      }

      focusBox(0);
    } finally {
      setRequestingCode(false);
    }
  };

  const handleOtpChange = (index: number, rawValue: string) => {
    const { digits, nextFocusIndex } = applyOtpInputAt(
      otpDigits,
      index,
      rawValue,
    );
    setOtpDigits(digits);
    if (rawValue.replace(/\D/g, '').length > 0 && nextFocusIndex !== index) {
      focusBox(nextFocusIndex);
    }
  };

  const handleOtpKeyDown = (
    index: number,
    event: KeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.key === 'Backspace') {
      event.preventDefault();
      const { digits, nextFocusIndex } = applyOtpBackspaceAt(otpDigits, index);
      setOtpDigits(digits);
      focusBox(nextFocusIndex);
      return;
    }
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      focusBox(index - 1);
      return;
    }
    if (event.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      event.preventDefault();
      focusBox(index + 1);
    }
  };

  const handleOtpPaste = (
    index: number,
    event: ClipboardEvent<HTMLInputElement>,
  ) => {
    event.preventDefault();
    const pasted = event.clipboardData.getData('text');
    if (!pasted) return;
    const { digits, nextFocusIndex } = applyOtpInputAt(
      otpDigits,
      index,
      pasted,
    );
    setOtpDigits(digits);
    focusBox(nextFocusIndex);
  };

  const handleVerifySubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!otpComplete || verifyingCode) return;

    setVerifyingCode(true);
    try {
      const code = joinOtpDigits(otpDigits);
      const result = await verifyWhatsappVerificationCode(code);
      if (!result.ok) {
        toast.error(
          result.error || 'Código incorreto. Confira os 6 dígitos enviados.',
        );
        if (result.code === 'EXPIRED' || result.code === 'LOCKED') {
          setOtpDigits([...EMPTY_OTP_DIGITS]);
        }
        return;
      }

      toast.success('WhatsApp Business confirmado! Bem-vinda ao estúdio.');
      onVerified(result.phone ?? phone);
    } finally {
      setVerifyingCode(false);
    }
  };

  const handleOpenEditPhone = () => {
    setPhoneDraft(formatPhoneDisplayBR(phone));
    setEditingPhone(true);
  };

  const handleSavePhone = async (event: FormEvent) => {
    event.preventDefault();
    if (savingPhone) return;
    setSavingPhone(true);
    try {
      const result = await updateUnverifiedWhatsappPhone(phoneDraft);
      if (!result.ok || !result.phone) {
        toast.error(
          result.error || 'Informe um número de WhatsApp válido com DDD.',
        );
        return;
      }

      setPhone(result.phone);
      onPhoneUpdated?.(result.phone);
      setEditingPhone(false);
      setCodeRequested(false);
      setExpiresAt(null);
      setWhatsappRequestUrl(null);
      setCooldownSeconds(0);
      setOtpDigits([...EMPTY_OTP_DIGITS]);
      toast.success(
        'Número atualizado! Agora solicite o código de confirmação para este WhatsApp.',
      );
    } finally {
      setSavingPhone(false);
    }
  };

  const handleSignOutClick = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-mq-black text-mq-white">
      <div className="mq-scroll-isolated flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-5 sm:px-6 sm:py-8">
        <div className="w-full max-w-[440px] rounded-2xl border border-mq-gold/25 bg-mq-charcoal px-5 py-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)] sm:px-7 sm:py-7">
          {/* Cabeçalho com logo oficial e indicador discreto de etapa */}
          <div className="flex flex-col items-center text-center">
            <BrandLogo size="lg" className="shadow-[0_0_24px_rgba(212,175,85,0.2)]" />
            <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-mq-gold">
              Etapa final do seu primeiro acesso
            </p>
            <h1 className="mt-1.5 font-display text-2xl font-semibold tracking-tight text-mq-white sm:text-[26px]">
              Confirmar WhatsApp Business
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-mq-white/75">
              Olá, <span className="font-medium text-mq-white">{firstName}</span>.
              Confirme o seu WhatsApp para proteger sua conta e receber avisos dos
              seus agendamentos.
            </p>
          </div>

          {/* Número cadastrado + ação discreta "Corrigir número" */}
          <div className="mt-5 rounded-xl border border-mq-white/10 bg-mq-black/75 px-3.5 py-3 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-medium uppercase tracking-wider text-mq-white/55 sm:text-[11px]">
                  WhatsApp cadastrado
                </p>
                <p className="mt-0.5 whitespace-nowrap text-[15px] font-semibold tabular-nums text-mq-white sm:text-base">
                  {formatPhoneDisplayBR(phone)}
                </p>
              </div>
              <button
                type="button"
                onClick={handleOpenEditPhone}
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-mq-white/15 bg-mq-charcoal px-2.5 py-1.5 text-[11px] font-medium text-mq-gold transition-colors hover:border-mq-gold/50 hover:bg-mq-gold/10 sm:min-h-[38px] sm:px-3 sm:text-xs"
              >
                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                Corrigir número
              </button>
            </div>
          </div>

          {/* Passo 1 — Solicitar Código */}
          <div className="mt-5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold uppercase tracking-wider text-mq-white/70">
                1. Solicitar código
              </span>
              {expiryInfo && codeRequested && (
                <span
                  className={`inline-flex items-center gap-1 tabular-nums ${
                    expiryInfo.expired ? 'text-amber-300' : 'text-mq-gold'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  {expiryInfo.label}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleRequestCode()}
              disabled={requestingCode || cooldownSeconds > 0}
              className="flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl bg-mq-gold px-4 py-3 text-sm font-semibold text-mq-black shadow-[0_8px_24px_rgba(212,175,85,0.22)] transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {requestingCode ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Preparando solicitação...
                </>
              ) : cooldownSeconds > 0 ? (
                <>
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  <span className="tabular-nums">
                    {formatCooldownLabel(cooldownSeconds)}
                  </span>
                </>
              ) : (
                <>
                  <MessageCircle className="h-4 w-4" aria-hidden="true" />
                  {codeRequested
                    ? 'Reenviar código no WhatsApp Business'
                    : 'Solicitar código no WhatsApp Business'}
                </>
              )}
            </button>

            {/* Aviso contextual após solicitação */}
            {codeRequested && dispatchMode === 'free_assisted' && (
              <div className="mt-3 rounded-xl border border-mq-gold/30 bg-mq-gold/10 px-3.5 py-3 text-xs leading-relaxed text-mq-white/90">
                <p>
                  Mensagem pronta para o estúdio! Assim que receber o código de
                  6 dígitos no seu WhatsApp Business, digite abaixo.
                </p>
                {whatsappRequestUrl && (
                  <a
                    href={whatsappRequestUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2.5 inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-mq-gold/45 bg-mq-black/70 px-3 py-2 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/15"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    Abrir WhatsApp Business do Estúdio
                  </a>
                )}
              </div>
            )}

            {codeRequested && autoSentNotice && (
              <div className="mt-3 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-200">
                Código enviado automaticamente para o seu WhatsApp cadastrado.
                Digite os 6 dígitos recebidos abaixo.
              </div>
            )}
          </div>

          {/* Passo 2 — Digitar Código de 6 Dígitos */}
          <form onSubmit={(e) => void handleVerifySubmit(e)} className="mt-5">
            <div className="mb-2.5 flex items-center justify-between text-xs">
              <label
                htmlFor="mq-otp-box-0"
                className="font-semibold uppercase tracking-wider text-mq-white/70"
              >
                2. Digitar código de 6 dígitos
              </label>
              <span className="text-[11px] text-mq-white/50">
                Cole ou digite os números
              </span>
            </div>

            <div className="grid grid-cols-6 gap-2 sm:gap-2.5">
              {otpDigits.map((digit, index) => (
                <input
                  key={index}
                  id={`mq-otp-box-${index}`}
                  ref={(el) => {
                    inputRefs.current[index] = el;
                  }}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete={index === 0 ? 'one-time-code' : 'off'}
                  maxLength={OTP_LENGTH}
                  value={digit}
                  aria-label={`Dígito ${index + 1} de 6`}
                  onChange={(e) => handleOtpChange(index, e.target.value)}
                  onKeyDown={(e) => handleOtpKeyDown(index, e)}
                  onPaste={(e) => handleOtpPaste(index, e)}
                  onFocus={(e) => e.currentTarget.select()}
                  className="h-12 w-full rounded-xl border border-mq-white/15 bg-mq-black text-center text-xl font-semibold tabular-nums text-mq-white outline-none transition-colors focus:border-mq-gold focus:ring-2 focus:ring-mq-gold/30 sm:h-13 sm:text-2xl"
                />
              ))}
            </div>

            <button
              type="submit"
              disabled={!otpComplete || verifyingCode}
              className="mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-mq-gold/40 bg-mq-black px-4 py-3 text-sm font-semibold text-mq-gold transition-all hover:border-mq-gold hover:bg-mq-gold hover:text-mq-black disabled:cursor-not-allowed disabled:border-mq-white/10 disabled:bg-mq-black/50 disabled:text-mq-white/35"
            >
              {verifyingCode ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Validando código...
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  Confirmar e Entrar
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </>
              )}
            </button>
          </form>

          {/* Rodapé discreto para trocar de conta */}
          <div className="mt-5 flex items-center justify-center border-t border-mq-white/10 pt-4">
            <button
              type="button"
              onClick={() => void handleSignOutClick()}
              disabled={signingOut}
              className="inline-flex min-h-[40px] items-center gap-1.5 px-3 text-xs font-medium text-mq-white/60 transition-colors hover:text-mq-white disabled:opacity-50"
            >
              {signingOut ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Sair da conta
            </button>
          </div>
        </div>
      </div>

      {/* Modal compacto para corrigir número sem mexer no layout */}
      {editingPhone && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="mq-edit-whatsapp-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm rounded-2xl border border-mq-gold/30 bg-mq-charcoal p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="mq-edit-whatsapp-title"
                  className="font-display text-lg font-semibold text-mq-white"
                >
                  Corrigir número do WhatsApp
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-mq-white/70">
                  Informe o número com DDD que você utiliza no WhatsApp Business.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPhone(false)}
                aria-label="Fechar"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-mq-white/60 hover:bg-mq-white/10 hover:text-mq-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSavePhone(e)} className="mt-4">
              <label
                htmlFor="mq-edit-whatsapp-input"
                className="block text-xs font-medium text-mq-white/80"
              >
                WhatsApp com DDD
              </label>
              <input
                id="mq-edit-whatsapp-input"
                type="tel"
                inputMode="tel"
                autoFocus
                value={phoneDraft}
                onChange={(e) =>
                  setPhoneDraft(formatPhoneMaskInput(e.target.value))
                }
                placeholder="(69) 99999-9999"
                className="mt-1.5 min-h-[46px] w-full rounded-xl border border-mq-white/15 bg-mq-black px-3.5 text-sm font-medium tabular-nums text-mq-white outline-none focus:border-mq-gold focus:ring-2 focus:ring-mq-gold/30"
              />

              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingPhone(false)}
                  className="min-h-[42px] rounded-xl border border-mq-white/15 px-3.5 text-xs font-medium text-mq-white/80 hover:bg-mq-white/10"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingPhone || phoneDraft.replace(/\D/g, '').length < 10}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingPhone ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Salvar número
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
