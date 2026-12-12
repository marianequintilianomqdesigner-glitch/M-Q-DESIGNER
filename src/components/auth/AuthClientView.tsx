import { useEffect, useState, type FormEvent } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  MailCheck,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import {
  CLIENT_PASSWORD_MIN_LENGTH,
  encodeClientPasswordForSupabase,
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  needsSupabasePasswordEnvelope,
  stripDigits,
  validateClientPassword,
} from '../../utils/validators';
import {
  formatDuration,
  formatPriceBRL,
  type PendingBookingIntent,
} from '../../utils/catalog';
import { BrandLogo } from '../brand/BrandLogo';
import {
  LegalDocumentsModal,
  type LegalDocumentTab,
} from '../legal/LegalDocumentsModal';
import { IdentityRestrictionCard } from './IdentityRestrictionCard';
import type { ActiveTermsVersion } from './TermsModal';
import {
  fetchLegalDocumentsBundle,
  type LegalDocumentsBundle,
} from '../../services/legalDocumentsService';
import {
  checkIdentityAccess,
  type IdentityAccessCheckResult,
} from '../../services/moderationService';

type ClientAuthMode = 'login' | 'signup' | 'verify' | 'reset';

interface FeedbackBanner {
  readonly type: 'error' | 'success' | 'info';
  readonly message: string;
}

interface AuthClientViewProps {
  readonly initialMode?: 'login' | 'signup';
  readonly isMobile: boolean;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly initialRestriction?: IdentityAccessCheckResult | null;
  readonly pendingBooking?: PendingBookingIntent | null;
  readonly backLabel?: string;
  readonly onBack?: () => void;
  readonly onAuthenticated: () => void;
}

async function persistDualLegalConsents(
  accessToken: string | undefined,
  userId: string | undefined,
  termsVersionId: string | null,
  lgpdDocumentId: string | null,
  privacyDocumentId: string | null,
): Promise<boolean> {
  if (accessToken) {
    try {
      const response = await fetch('/api/client/record-consent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          termsVersionId,
          lgpdDocumentId,
          privacyDocumentId,
          consentGiven: true,
        }),
      });
      if (response.ok) {
        return true;
      }
    } catch {
      // Prossegue para inserção direta via RLS autenticada
    }
  }

  if (supabase && userId) {
    const rows = [
      {
        user_id: userId,
        terms_version_id: termsVersionId,
        document_type: 'lgpd_terms',
        document_id: lgpdDocumentId,
        consent_given: true,
        ip_hash: null,
      },
      {
        user_id: userId,
        terms_version_id: termsVersionId,
        document_type: 'privacy_policy',
        document_id: privacyDocumentId,
        consent_given: true,
        ip_hash: null,
      },
    ];
    const { error } = await supabase.from('consent_records').insert(rows);
    if (!error) return true;
    const { error: legacyErr } = await supabase.from('consent_records').insert({
      user_id: userId,
      terms_version_id: termsVersionId,
      consent_given: true,
      ip_hash: null,
    });
    return !legacyErr;
  }

  return false;
}

export function AuthClientView({
  initialMode = 'login',
  isMobile,
  terms,
  termsLoading,
  initialRestriction = null,
  pendingBooking = null,
  backLabel = 'Voltar à vitrine',
  onBack,
  onAuthenticated,
}: AuthClientViewProps) {
  const [mode, setMode] = useState<ClientAuthMode>(initialMode);
  const [mobileSignupStep, setMobileSignupStep] = useState<1 | 2>(1);
  const [legalModalOpen, setLegalModalOpen] = useState<boolean>(false);
  const [legalModalTab, setLegalModalTab] = useState<LegalDocumentTab>('lgpd');
  const [legalBundle, setLegalBundle] = useState<LegalDocumentsBundle | null>(
    null,
  );
  const [identityRestriction, setIdentityRestriction] =
    useState<IdentityAccessCheckResult | null>(initialRestriction);

  // Campos de Login
  const [loginEmail, setLoginEmail] = useState<string>('');
  const [loginPassword, setLoginPassword] = useState<string>('');
  const [showLoginPassword, setShowLoginPassword] = useState<boolean>(false);

  // Campos de Cadastro
  const [fullName, setFullName] = useState<string>('');
  const [cpf, setCpf] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [signupEmail, setSignupEmail] = useState<string>('');
  const [signupPassword, setSignupPassword] = useState<string>('');
  const [showSignupPassword, setShowSignupPassword] = useState<boolean>(false);
  const [lgpdAccepted, setLgpdAccepted] = useState<boolean>(false);
  const [privacyAccepted, setPrivacyAccepted] = useState<boolean>(false);
  const [cpfTouched, setCpfTouched] = useState<boolean>(false);

  // Verificação de E-mail (código OTP de 6 dígitos)
  const [verifyEmail, setVerifyEmail] = useState<string>('');
  const [otpCode, setOtpCode] = useState<string>('');
  const [pendingConsentRecorded, setPendingConsentRecorded] =
    useState<boolean>(false);

  // Recuperação de Senha
  const [resetEmail, setResetEmail] = useState<string>('');

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));

  useEffect(() => {
    void fetchLegalDocumentsBundle()
      .then((bundle) => setLegalBundle(bundle))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setIdentityRestriction(initialRestriction);
  }, [initialRestriction]);

  useEffect(() => {
    setMode(initialMode);
    setMobileSignupStep(1);
    setFeedback(null);
  }, [initialMode]);

  const cpfDigitsCount = stripDigits(cpf).length;
  const cpfHasError =
    (cpfTouched && cpfDigitsCount > 0 && !isValidCpf(cpf)) ||
    (cpfDigitsCount === 11 && !isValidCpf(cpf));

  const switchMode = (nextMode: ClientAuthMode) => {
    setMode(nextMode);
    setMobileSignupStep(1);
    setFeedback(null);
    setIdentityRestriction(null);
  };

  const openLegalDoc = (tab: LegalDocumentTab) => {
    setLegalModalTab(tab);
    setLegalModalOpen(true);
  };

  const handleLoginSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    const normalizedEmail = loginEmail.trim().toLowerCase();
    if (!isValidEmail(normalizedEmail)) {
      setFeedback({ type: 'error', message: 'Informe um e-mail válido.' });
      return;
    }
    if (loginPassword.length < CLIENT_PASSWORD_MIN_LENGTH) {
      setFeedback({
        type: 'error',
        message: `Informe sua senha de acesso (mínimo ${CLIENT_PASSWORD_MIN_LENGTH} caracteres).`,
      });
      return;
    }
    if (!supabase) {
      setFeedback({
        type: 'info',
        message: 'Serviço de autenticação indisponível no momento.',
      });
      return;
    }

    setSubmitting(true);
    setIdentityRestriction(null);
    try {
      const accessCheck = await checkIdentityAccess({
        mode: 'login',
        email: normalizedEmail,
      });
      if (!accessCheck.allowed) {
        setIdentityRestriction(accessCheck);
        return;
      }

      const authPassword = encodeClientPasswordForSupabase(loginPassword);
      let { error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password: authPassword,
      });

      // Fallback silencioso para contas legadas criadas manualmente no Auth sem envelope
      if (
        error &&
        !error.message.toLowerCase().includes('email not confirmed') &&
        needsSupabasePasswordEnvelope(loginPassword) &&
        loginPassword.length >= 6
      ) {
        const fallbackAttempt = await supabase.auth.signInWithPassword({
          email: normalizedEmail,
          password: loginPassword,
        });
        error = fallbackAttempt.error;
      }

      if (error) {
        if (error.message.toLowerCase().includes('email not confirmed')) {
          setVerifyEmail(normalizedEmail);
          setMode('verify');
          setFeedback({
            type: 'info',
            message:
              'Seu e-mail ainda não foi confirmado. Digite o código recebido.',
          });
          return;
        }
        setFeedback({
          type: 'error',
          message: 'E-mail ou senha incorretos. Verifique seus dados.',
        });
        return;
      }

      onAuthenticated();
    } finally {
      setSubmitting(false);
    }
  };

  const validatePersonalStep = (): boolean => {
    setCpfTouched(true);
    if (fullName.trim().length < 3) {
      setFeedback({
        type: 'error',
        message: 'Informe seu nome completo (mínimo de 3 caracteres).',
      });
      return false;
    }
    if (!isValidCpf(cpf)) {
      setFeedback({
        type: 'error',
        message:
          'CPF inválido. Verifique os 11 dígitos e os dígitos verificadores.',
      });
      return false;
    }
    if (!isValidPhone(phone)) {
      setFeedback({
        type: 'error',
        message: 'Informe um telefone válido com DDD ou código internacional.',
      });
      return false;
    }
    return true;
  };

  const handleNextSignupStep = () => {
    setFeedback(null);
    if (validatePersonalStep()) {
      setMobileSignupStep(2);
    }
  };

  const handleSignupSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    if (isMobile && mobileSignupStep === 1) {
      handleNextSignupStep();
      return;
    }

    if (!validatePersonalStep()) {
      if (isMobile) setMobileSignupStep(1);
      return;
    }

    const normalizedEmail = signupEmail.trim().toLowerCase();
    if (!isValidEmail(normalizedEmail)) {
      setFeedback({
        type: 'error',
        message: 'Informe um endereço de e-mail válido.',
      });
      return;
    }

    const pwdValidation = validateClientPassword(signupPassword);
    if (!pwdValidation.valid) {
      setFeedback({
        type: 'error',
        message: pwdValidation.reason ?? 'Senha inválida.',
      });
      return;
    }

    if (!lgpdAccepted || !privacyAccepted) {
      setFeedback({
        type: 'error',
        message:
          'Aceite o Termo de Consentimento LGPD e a Política de Privacidade para concluir o cadastro.',
      });
      return;
    }

    if (!supabase) {
      setFeedback({
        type: 'info',
        message:
          'Dados validados com sucesso. Serviço de cadastro indisponível no momento.',
      });
      return;
    }

    setSubmitting(true);
    setIdentityRestriction(null);
    try {
      const normalizedCpf = formatCpf(stripDigits(cpf));
      const normalizedPhone = formatPhone(phone);

      const accessCheck = await checkIdentityAccess({
        mode: 'signup',
        email: normalizedEmail,
        cpf: normalizedCpf,
        phone: normalizedPhone,
      });
      if (!accessCheck.allowed) {
        setIdentityRestriction(accessCheck);
        return;
      }

      // Cadastro executado no servidor (/api/client/signup): persiste consentimento duplo
      // (LGPD + Política de Privacidade) e valida restrições de identidade.
      const signupResponse = await fetch('/api/client/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: fullName.trim(),
          cpf: normalizedCpf,
          phone: normalizedPhone,
          email: normalizedEmail,
          password: signupPassword,
          termsVersionId: terms.id,
          lgpdAccepted: true,
          privacyAccepted: true,
          lgpdDocumentId: legalBundle?.lgpdDocument.id ?? null,
          privacyDocumentId: legalBundle?.privacyDocument.id ?? null,
        }),
      });

      const signupData = (await signupResponse.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        code?: string;
        restriction?: IdentityAccessCheckResult;
        consentRecorded?: boolean;
        emailConfirmationSent?: boolean;
        emailConfirmationRequired?: boolean;
      };

      if (signupData.restriction && signupData.restriction.allowed === false) {
        setIdentityRestriction(signupData.restriction);
        return;
      }

      if (!signupResponse.ok || !signupData.ok) {
        setFeedback({
          type: 'error',
          message:
            signupData.error ??
            'Não foi possível concluir o cadastro. Verifique se o e-mail, CPF ou telefone já está em uso.',
        });
        return;
      }

      setPendingConsentRecorded(Boolean(signupData.consentRecorded));
      setVerifyEmail(normalizedEmail);
      setOtpCode('');
      setLoginEmail(normalizedEmail);
      setLoginPassword('');
      setMode('verify');
      setFeedback({
        type: 'success',
        message:
          signupData.emailConfirmationSent === false
            ? 'Conta criada! O envio do e-mail falhou agora — toque em "Reenviar código" em alguns instantes.'
            : `Conta criada! Enviamos um código de confirmação para ${normalizedEmail}. Informe o código abaixo para ativar seu acesso.`,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtpSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    const cleanCode = stripDigits(otpCode);
    if (!isValidEmail(verifyEmail)) {
      setFeedback({
        type: 'error',
        message: 'Informe o e-mail utilizado no cadastro.',
      });
      return;
    }
    if (cleanCode.length < 6 || cleanCode.length > 10) {
      setFeedback({
        type: 'error',
        message: 'Digite o código numérico recebido no seu e-mail.',
      });
      return;
    }
    if (!supabase) {
      setFeedback({
        type: 'info',
        message: 'Serviço de confirmação indisponível no momento.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        email: verifyEmail.trim().toLowerCase(),
        token: cleanCode,
        type: 'signup',
      });

      if (error) {
        setFeedback({
          type: 'error',
          message:
            'Código inválido ou expirado. Confira seu e-mail ou solicite o reenvio.',
        });
        return;
      }

      if (
        !pendingConsentRecorded &&
        data.session?.access_token &&
        data.user?.id
      ) {
        await persistDualLegalConsents(
          data.session.access_token,
          data.user.id,
          terms.id,
          legalBundle?.lgpdDocument.id ?? null,
          legalBundle?.privacyDocument.id ?? null,
        );
        setPendingConsentRecorded(true);
      }

      onAuthenticated();
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    setFeedback(null);
    if (!supabase || !isValidEmail(verifyEmail)) {
      setFeedback({
        type: 'info',
        message: 'Informe um e-mail válido para solicitar o reenvio.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/client/resend-confirmation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: verifyEmail.trim().toLowerCase() }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };

      if (!response.ok || !data.ok) {
        setFeedback({
          type: 'error',
          message:
            data.error ??
            'Não foi possível reenviar agora. Aguarde alguns instantes e tente novamente.',
        });
        return;
      }

      setFeedback({
        type: 'success',
        message:
          data.message ?? 'Reenviamos o código de confirmação para o seu e-mail.',
      });
    } catch {
      setFeedback({
        type: 'error',
        message: 'Falha de conexão ao reenviar o código. Tente novamente.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetPasswordSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setFeedback(null);

    const normalized = resetEmail.trim().toLowerCase();
    if (!isValidEmail(normalized)) {
      setFeedback({
        type: 'error',
        message: 'Informe o e-mail cadastrado para recuperar sua senha.',
      });
      return;
    }

    if (!supabase) {
      setFeedback({
        type: 'info',
        message: 'Serviço de recuperação indisponível no momento.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(normalized, {
        redirectTo: window.location.origin,
      });

      if (error) {
        setFeedback({
          type: 'error',
          message: 'Não foi possível enviar o link de recuperação no momento.',
        });
        return;
      }

      setFeedback({
        type: 'success',
        message:
          'Se o e-mail estiver cadastrado, enviamos um link válido por 1 hora.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const cardWidthClass =
    mode === 'signup' && !isMobile ? 'max-w-xl' : 'max-w-md';

  return (
    <div
      data-testid="client-auth-screen"
      className="flex h-dvh w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {onBack && (
        <header className="flex h-[52px] shrink-0 items-center justify-between px-4 sm:px-6">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg px-2 text-xs font-medium text-mq-muted transition-colors duration-150 hover:text-mq-gold whitespace-nowrap shrink-0"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>{backLabel}</span>
          </button>
        </header>
      )}

      {/* Área central perfeitamente enquadrada em 100dvh sem qualquer rolagem */}
      <main
        className={`flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4 ${
          onBack ? 'pb-5' : 'py-4'
        }`}
      >
        <div
          className={`w-full ${cardWidthClass} rounded-xl border border-mq-gold/45 bg-mq-charcoal px-5 py-4 shadow-2xl sm:px-7 sm:py-5`}
        >
          {/* Identidade oficial da marca */}
          <div className="flex flex-col items-center text-center">
            <BrandLogo size={pendingBooking && isMobile ? 'md' : 'lg'} />
            <h1 className="mt-2.5 text-xl font-semibold text-mq-white sm:text-2xl">
              {mode === 'login' && 'Acesse sua conta'}
              {mode === 'signup' && 'Criar conta'}
              {mode === 'verify' && 'Confirmar e-mail'}
              {mode === 'reset' && 'Recuperar senha'}
            </h1>
          </div>

          {/* Intenção de agendamento preservada ao redirecionar da Vitrine Pública */}
          {pendingBooking && (mode === 'login' || mode === 'signup') && (
            <div
              data-testid="preserved-booking-banner"
              className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-mq-gold/45 bg-mq-black px-3.5 py-2.5 text-left"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-mq-gold">
                  Continuar agendamento
                </p>
                <p className="truncate text-xs font-semibold text-mq-white">
                  {pendingBooking.serviceName}
                </p>
              </div>
              <div className="shrink-0 text-right font-mono text-[11px] tabular-nums">
                <p className="font-semibold text-mq-gold">
                  {formatPriceBRL(pendingBooking.price)}
                </p>
                <p className="text-mq-muted">
                  {formatDuration(pendingBooking.durationMinutes)}
                </p>
              </div>
            </div>
          )}

          {/* Alternador Entrar / Criar Conta */}
          {(mode === 'login' || mode === 'signup') && (
            <div
              role="tablist"
              aria-label="Alternar entre entrar e criar conta"
              className="mt-4 grid grid-cols-2 rounded-lg border border-mq-border bg-mq-black p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                onClick={() => switchMode('login')}
                className={`min-h-[38px] rounded-md px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                Entrar
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signup'}
                onClick={() => switchMode('signup')}
                className={`min-h-[38px] rounded-md px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                  mode === 'signup'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                Criar conta
              </button>
            </div>
          )}

          {/* Aviso de restrição inteligente (Bloqueio / Banimento / Conta existente) */}
          {identityRestriction && !identityRestriction.allowed && (
            <div className="mt-3.5">
              <IdentityRestrictionCard
                restriction={identityRestriction}
                onSwitchToLogin={() => {
                  setLoginEmail(signupEmail || loginEmail);
                  switchMode('login');
                }}
                onDismiss={() => setIdentityRestriction(null)}
              />
            </div>
          )}

          {/* Feedback de erro/sucesso */}
          {feedback && (
            <div
              role="alert"
              className={`mt-3.5 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs leading-snug ${
                feedback.type === 'error'
                  ? 'border-red-400/50 bg-red-950/40 text-red-200'
                  : feedback.type === 'success'
                    ? 'border-mq-gold/60 bg-mq-gold/10 text-mq-white'
                    : 'border-mq-border bg-mq-black text-mq-white/90'
              }`}
            >
              {feedback.type === 'error' ? (
                <AlertCircle
                  size={15}
                  className="mt-0.5 shrink-0 text-red-300"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2
                  size={15}
                  className="mt-0.5 shrink-0 text-mq-gold"
                  aria-hidden="true"
                />
              )}
              <span>{feedback.message}</span>
            </div>
          )}

          {/* TELA: LOGIN */}
          {mode === 'login' && (
            <form
              onSubmit={(event) => {
                void handleLoginSubmit(event);
              }}
              noValidate
              className="mt-4 space-y-3.5"
            >
              <div>
                <label
                  htmlFor="client-login-email"
                  className="block text-xs font-medium text-mq-white"
                >
                  E-mail
                </label>
                <input
                  id="client-login-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={loginEmail}
                  onChange={(event) => setLoginEmail(event.target.value)}
                  placeholder="voce@exemplo.com"
                  className="mt-1 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="client-login-password"
                  className="block text-xs font-medium text-mq-white"
                >
                  Senha
                </label>
                <div className="relative mt-1">
                  <input
                    id="client-login-password"
                    name="password"
                    type={showLoginPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={loginPassword}
                    onChange={(event) => setLoginPassword(event.target.value)}
                    placeholder="Digite sua senha"
                    className="h-11 w-full rounded-lg border border-mq-border bg-mq-black pr-11 pl-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    aria-label={
                      showLoginPassword ? 'Ocultar senha' : 'Mostrar senha'
                    }
                    className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-mq-muted hover:text-mq-gold"
                  >
                    {showLoginPassword ? (
                      <EyeOff size={16} aria-hidden="true" />
                    ) : (
                      <Eye size={16} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
              >
                {submitting ? 'Entrando...' : 'Entrar'}
              </button>

              <div className="flex items-center justify-between pt-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setResetEmail(loginEmail);
                    switchMode('reset');
                  }}
                  className="min-h-[36px] font-medium text-mq-muted hover:text-mq-gold"
                >
                  Esqueci minha senha
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVerifyEmail(loginEmail);
                    switchMode('verify');
                  }}
                  className="min-h-[36px] font-medium text-mq-gold hover:underline"
                >
                  Tenho um código
                </button>
              </div>
            </form>
          )}

          {/* TELA: CRIAR CONTA (2 passos no mobile, grade compacta no desktop — zero scroll) */}
          {mode === 'signup' && (
            <form
              onSubmit={(event) => {
                void handleSignupSubmit(event);
              }}
              noValidate
              className="mt-3.5 space-y-3"
            >
              {isMobile && (
                <div className="flex items-center justify-between text-[11px] font-medium text-mq-muted">
                  <span>
                    {mobileSignupStep === 1
                      ? 'Passo 1 de 2 · Dados pessoais'
                      : 'Passo 2 de 2 · Acesso e LGPD'}
                  </span>
                  <span className="font-mono text-mq-gold tabular-nums">
                    {mobileSignupStep}/2
                  </span>
                </div>
              )}

              {/* Passo 1 (Mobile) ou Bloco Superior (Desktop) */}
              {(!isMobile || mobileSignupStep === 1) && (
                <>
                  <div>
                    <label
                      htmlFor="client-fullname"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Nome completo
                    </label>
                    <input
                      id="client-fullname"
                      name="fullName"
                      type="text"
                      autoComplete="name"
                      required
                      value={fullName}
                      onChange={(event) => setFullName(event.target.value)}
                      placeholder="Seu nome completo"
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="client-cpf"
                        className="block text-xs font-medium text-mq-white"
                      >
                        CPF
                      </label>
                      <input
                        id="client-cpf"
                        name="cpf"
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        required
                        value={cpf}
                        onChange={(event) =>
                          setCpf(formatCpf(event.target.value))
                        }
                        onBlur={() => setCpfTouched(true)}
                        placeholder="000.000.000-00"
                        aria-invalid={cpfHasError}
                        className={`mt-1 h-10 w-full rounded-lg border bg-mq-black px-3.5 font-mono text-sm text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:outline-none sm:h-11 ${
                          cpfHasError
                            ? 'border-red-400 focus:border-red-400'
                            : 'border-mq-border focus:border-mq-gold'
                        }`}
                      />
                      {cpfHasError && (
                        <p className="mt-1 text-[11px] text-red-300">
                          CPF inválido pelos dígitos verificadores.
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="client-phone"
                        className="block text-xs font-medium text-mq-white"
                      >
                        Telefone
                      </label>
                      <input
                        id="client-phone"
                        name="phone"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        required
                        value={phone}
                        onChange={(event) =>
                          setPhone(formatPhone(event.target.value))
                        }
                        placeholder="(69) 99999-9999 ou +55..."
                        className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 font-mono text-sm text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
                      />
                    </div>
                  </div>
                </>
              )}

              {/* Passo 2 (Mobile) ou Bloco Inferior (Desktop) */}
              {(!isMobile || mobileSignupStep === 2) && (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="client-signup-email"
                        className="block text-xs font-medium text-mq-white"
                      >
                        E-mail
                      </label>
                      <input
                        id="client-signup-email"
                        name="email"
                        type="email"
                        autoComplete="email"
                        required
                        value={signupEmail}
                        onChange={(event) => setSignupEmail(event.target.value)}
                        placeholder="voce@exemplo.com"
                        className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="client-signup-password"
                        className="block text-xs font-medium text-mq-white"
                      >
                        Senha pessoal
                      </label>
                      <div className="relative mt-1">
                        <input
                          id="client-signup-password"
                          name="password"
                          type={showSignupPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          required
                          value={signupPassword}
                          onChange={(event) =>
                            setSignupPassword(event.target.value)
                          }
                          placeholder="Mín. 4 caracteres (letras ou números)"
                          className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pr-11 pl-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setShowSignupPassword((prev) => !prev)
                          }
                          aria-label={
                            showSignupPassword
                              ? 'Ocultar senha'
                              : 'Mostrar senha'
                          }
                          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-mq-muted hover:text-mq-gold"
                        >
                          {showSignupPassword ? (
                            <EyeOff size={16} aria-hidden="true" />
                          ) : (
                            <Eye size={16} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      <p className="mt-1 text-[11px] leading-tight text-mq-muted">
                        Mínimo 4 caracteres — pode ser só números, só letras ou misto.
                      </p>
                    </div>
                  </div>

                  {/* Duplo Aceite Obrigatório: Termo LGPD + Política de Privacidade */}
                  <div className="space-y-2 rounded-lg border border-mq-border bg-mq-black p-3">
                    <div className="flex items-start gap-2.5">
                      <input
                        id="client-lgpd-consent"
                        data-testid="signup-lgpd-checkbox"
                        type="checkbox"
                        checked={lgpdAccepted}
                        onChange={(event) =>
                          setLgpdAccepted(event.target.checked)
                        }
                        className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[#D4AF55]"
                      />
                      <p className="min-w-0 text-left text-xs leading-snug text-mq-white/90">
                        <label
                          htmlFor="client-lgpd-consent"
                          className="cursor-pointer"
                        >
                          Li e aceito o{' '}
                        </label>
                        <button
                          type="button"
                          data-testid="signup-open-lgpd-btn"
                          onClick={() => openLegalDoc('lgpd')}
                          className="inline text-left font-semibold text-mq-gold underline underline-offset-2 hover:opacity-85"
                        >
                          Termo de Consentimento da LGPD
                        </button>
                        .
                      </p>
                    </div>

                    <div className="flex items-start gap-2.5 border-t border-mq-border/60 pt-2">
                      <input
                        id="client-privacy-consent"
                        data-testid="signup-privacy-checkbox"
                        type="checkbox"
                        checked={privacyAccepted}
                        onChange={(event) =>
                          setPrivacyAccepted(event.target.checked)
                        }
                        className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[#D4AF55]"
                      />
                      <p className="min-w-0 text-left text-xs leading-snug text-mq-white/90">
                        <label
                          htmlFor="client-privacy-consent"
                          className="cursor-pointer"
                        >
                          Li e aceito a{' '}
                        </label>
                        <button
                          type="button"
                          data-testid="signup-open-privacy-btn"
                          onClick={() => openLegalDoc('privacy')}
                          className="inline text-left font-semibold text-mq-gold underline underline-offset-2 hover:opacity-85"
                        >
                          Política de Privacidade e Termos de Uso
                        </button>
                        .
                      </p>
                    </div>
                  </div>
                </>
              )}

              {/* Ações de submissão */}
              {isMobile && mobileSignupStep === 1 ? (
                <button
                  type="button"
                  onClick={handleNextSignupStep}
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
                >
                  Continuar
                </button>
              ) : (
                <div className="flex items-center gap-2.5 pt-0.5">
                  {isMobile && (
                    <button
                      type="button"
                      onClick={() => {
                        setFeedback(null);
                        setMobileSignupStep(1);
                      }}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/50 whitespace-nowrap shrink-0"
                    >
                      Voltar
                    </button>
                  )}

                  <button
                    type="submit"
                    data-testid="signup-submit-btn"
                    disabled={submitting || !lgpdAccepted || !privacyAccepted}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                  >
                    {submitting ? 'Cadastrando...' : 'Criar conta'}
                  </button>
                </div>
              )}
            </form>
          )}

          {/* TELA: VERIFICAR CÓDIGO DE E-MAIL */}
          {mode === 'verify' && (
            <form
              onSubmit={(event) => {
                void handleVerifyOtpSubmit(event);
              }}
              noValidate
              className="mt-4 space-y-3.5"
            >
              <div className="flex items-start gap-2.5 rounded-lg border border-mq-border bg-mq-black p-3 text-xs leading-relaxed text-mq-muted">
                <MailCheck
                  size={17}
                  className="mt-0.5 shrink-0 text-mq-gold"
                  aria-hidden="true"
                />
                <span>
                  Digite o código numérico enviado para o seu e-mail. Sem essa
                  confirmação o acesso permanece bloqueado.
                </span>
              </div>

              <div>
                <label
                  htmlFor="client-verify-email"
                  className="block text-xs font-medium text-mq-white"
                >
                  E-mail
                </label>
                <input
                  id="client-verify-email"
                  type="email"
                  required
                  value={verifyEmail}
                  onChange={(event) => setVerifyEmail(event.target.value)}
                  placeholder="voce@exemplo.com"
                  className="mt-1 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="client-verify-code"
                  className="block text-xs font-medium text-mq-white"
                >
                  Código de confirmação
                </label>
                <input
                  id="client-verify-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  required
                  value={otpCode}
                  onChange={(event) =>
                    setOtpCode(stripDigits(event.target.value).slice(0, 10))
                  }
                  placeholder="000000"
                  className="mt-1 h-12 w-full rounded-lg border border-mq-gold/60 bg-mq-black px-4 text-center font-mono text-xl font-semibold tracking-[0.45em] text-mq-gold tabular-nums focus:border-mq-gold focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
              >
                {submitting ? 'Confirmando...' : 'Confirmar código'}
              </button>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="min-h-[36px] text-mq-muted hover:text-mq-white"
                >
                  Voltar ao login
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    void handleResendOtp();
                  }}
                  className="min-h-[36px] font-medium text-mq-gold hover:underline"
                >
                  Reenviar código
                </button>
              </div>
            </form>
          )}

          {/* TELA: RECUPERAR SENHA */}
          {mode === 'reset' && (
            <form
              onSubmit={(event) => {
                void handleResetPasswordSubmit(event);
              }}
              noValidate
              className="mt-4 space-y-3.5"
            >
              <div className="flex items-start gap-2.5 rounded-lg border border-mq-border bg-mq-black p-3 text-xs leading-relaxed text-mq-muted">
                <KeyRound
                  size={17}
                  className="mt-0.5 shrink-0 text-mq-gold"
                  aria-hidden="true"
                />
                <span>
                  Informe seu e-mail cadastrado para receber o link de
                  redefinição de senha.
                </span>
              </div>

              <div>
                <label
                  htmlFor="client-reset-email"
                  className="block text-xs font-medium text-mq-white"
                >
                  E-mail cadastrado
                </label>
                <input
                  id="client-reset-email"
                  type="email"
                  required
                  value={resetEmail}
                  onChange={(event) => setResetEmail(event.target.value)}
                  placeholder="voce@exemplo.com"
                  className="mt-1 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
              >
                {submitting ? 'Enviando...' : 'Enviar link de recuperação'}
              </button>

              <div className="text-center">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="min-h-[36px] text-xs font-medium text-mq-muted hover:text-mq-gold"
                >
                  Voltar ao login
                </button>
              </div>
            </form>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-mq-border/60 pt-2.5 text-[11px] text-mq-muted">
            <button
              type="button"
              onClick={() => openLegalDoc('lgpd')}
              className="hover:text-mq-gold hover:underline"
            >
              Termos LGPD
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => openLegalDoc('privacy')}
              className="hover:text-mq-gold hover:underline"
            >
              Política de Privacidade
            </button>
          </div>
        </div>
      </main>

      <LegalDocumentsModal
        isOpen={legalModalOpen}
        initialTab={legalModalTab}
        legacyTerms={terms}
        legacyLoading={termsLoading}
        onClose={() => setLegalModalOpen(false)}
        onAcceptCurrentTab={(tab) => {
          if (tab === 'lgpd') setLgpdAccepted(true);
          if (tab === 'privacy') setPrivacyAccepted(true);
        }}
      />
    </div>
  );
}
