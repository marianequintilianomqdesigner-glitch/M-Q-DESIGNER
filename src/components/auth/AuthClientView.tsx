import { useEffect, useState, type FormEvent } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  MailCheck,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  maskCpfDisplay,
  maskPhoneDisplay,
  stripDigits,
  validatePasswordStrength,
} from '../../utils/validators';
import {
  FALLBACK_LGPD_TERMS,
  TermsModal,
  type ActiveTermsVersion,
} from './TermsModal';

type ClientAuthMode = 'login' | 'signup' | 'verify' | 'reset';

interface ClientProfileSummary {
  readonly fullName: string;
  readonly email: string;
  readonly cpf: string;
  readonly phone: string;
}

interface FeedbackBanner {
  readonly type: 'error' | 'success' | 'info';
  readonly message: string;
}

async function persistLgpdConsent(
  accessToken: string | undefined,
  userId: string | undefined,
  termsVersionId: string | null,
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
          consentGiven: true,
        }),
      });
      if (response.ok) {
        return true;
      }
    } catch {
      // Continua para tentativa direta autenticada via RLS
    }
  }

  if (supabase && userId) {
    const { error } = await supabase.from('consent_records').insert({
      user_id: userId,
      terms_version_id: termsVersionId,
      consent_given: true,
      ip_hash: null,
    });
    return !error;
  }

  return false;
}

export function AuthClientView() {
  const [mode, setMode] = useState<ClientAuthMode>('signup');
  const [session, setSession] = useState<Session | null>(null);
  const [profileSummary, setProfileSummary] =
    useState<ClientProfileSummary | null>(null);

  // Estado dos Termos LGPD vigentes
  const [terms, setTerms] = useState<ActiveTermsVersion>(FALLBACK_LGPD_TERMS);
  const [termsLoading, setTermsLoading] = useState<boolean>(false);
  const [isTermsModalOpen, setIsTermsModalOpen] = useState<boolean>(false);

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
  const [cpfTouched, setCpfTouched] = useState<boolean>(false);

  // Campos de Verificação de E-mail (código OTP de 6 dígitos)
  const [verifyEmail, setVerifyEmail] = useState<string>('');
  const [otpCode, setOtpCode] = useState<string>('');
  const [pendingConsentRecorded, setPendingConsentRecorded] =
    useState<boolean>(false);

  // Campos de Recuperação de Senha
  const [resetEmail, setResetEmail] = useState<string>('');

  // Feedback e carregamento
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);

  // Carrega a versão vigente dos termos (terms_versions onde is_current = true)
  useEffect(() => {
    const client = supabase;
    if (!client) return;
    let active = true;

    const loadCurrentTerms = async () => {
      setTermsLoading(true);
      try {
        const { data, error } = await client
          .from('terms_versions')
          .select('id, version, content, published_at')
          .eq('is_current', true)
          .order('published_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (active && !error && data) {
          setTerms({
            id: data.id,
            version: data.version,
            content: data.content,
            publishedAt: data.published_at,
          });
        }
      } finally {
        if (active) {
          setTermsLoading(false);
        }
      }
    };

    void loadCurrentTerms();
    return () => {
      active = false;
    };
  }, []);

  // Sincroniza sessão ativa do cliente no Supabase Auth
  useEffect(() => {
    const client = supabase;
    if (!client) return;
    let active = true;

    const hydrateProfile = async (currentSession: Session | null) => {
      if (!active) return;
      setSession(currentSession);
      if (!currentSession?.user) {
        setProfileSummary(null);
        return;
      }

      const meta = currentSession.user.user_metadata ?? {};
      const fallbackSummary: ClientProfileSummary = {
        fullName:
          typeof meta.full_name === 'string' && meta.full_name.trim()
            ? meta.full_name
            : 'Cliente M&Q',
        email: currentSession.user.email ?? '',
        cpf: typeof meta.cpf === 'string' ? meta.cpf : '',
        phone: typeof meta.phone === 'string' ? meta.phone : '',
      };

      const { data: profile } = await client
        .from('profiles')
        .select('full_name, email, cpf, phone')
        .eq('id', currentSession.user.id)
        .maybeSingle();

      if (!active) return;
      if (profile) {
        setProfileSummary({
          fullName: profile.full_name,
          email: profile.email,
          cpf: profile.cpf,
          phone: profile.phone,
        });
      } else {
        setProfileSummary(fallbackSummary);
      }
    };

    void client.auth.getSession().then(({ data }) => {
      void hydrateProfile(data.session);
    });

    const { data: subscription } = client.auth.onAuthStateChange(
      (_event, nextSession) => {
        void hydrateProfile(nextSession);
      },
    );

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  const cpfDigitsCount = stripDigits(cpf).length;
  const cpfHasError =
    (cpfTouched && cpfDigitsCount > 0 && !isValidCpf(cpf)) ||
    (cpfDigitsCount === 11 && !isValidCpf(cpf));

  const switchMode = (nextMode: ClientAuthMode) => {
    setMode(nextMode);
    setFeedback(null);
  };

  const handleLoginSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    const normalizedEmail = loginEmail.trim().toLowerCase();
    if (!isValidEmail(normalizedEmail)) {
      setFeedback({ type: 'error', message: 'Informe um e-mail válido.' });
      return;
    }
    if (loginPassword.length < 6) {
      setFeedback({ type: 'error', message: 'Informe sua senha de acesso.' });
      return;
    }
    if (!supabase) {
      setFeedback({
        type: 'info',
        message:
          'Conexão com o Supabase ainda não configurada neste ambiente. Defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY para autenticar.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password: loginPassword,
      });

      if (error) {
        setFeedback({
          type: 'error',
          message:
            error.message.toLowerCase().includes('email not confirmed')
              ? 'Seu e-mail ainda não foi confirmado. Insira o código recebido no seu e-mail.'
              : 'E-mail ou senha incorretos. Verifique seus dados e tente novamente.',
        });
        if (error.message.toLowerCase().includes('email not confirmed')) {
          setVerifyEmail(normalizedEmail);
          setMode('verify');
        }
        return;
      }

      setFeedback({
        type: 'success',
        message: 'Acesso realizado com sucesso.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignupSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);
    setCpfTouched(true);

    const trimmedName = fullName.trim();
    const normalizedEmail = signupEmail.trim().toLowerCase();

    if (trimmedName.length < 3) {
      setFeedback({
        type: 'error',
        message: 'Informe seu nome completo (mínimo de 3 caracteres).',
      });
      return;
    }

    if (!isValidCpf(cpf)) {
      setFeedback({
        type: 'error',
        message:
          'CPF inválido. Verifique os 11 dígitos e os dígitos verificadores para prosseguir.',
      });
      return;
    }

    if (!isValidPhone(phone)) {
      setFeedback({
        type: 'error',
        message: 'Informe um telefone válido com DDD ou código internacional.',
      });
      return;
    }

    if (!isValidEmail(normalizedEmail)) {
      setFeedback({
        type: 'error',
        message: 'Informe um endereço de e-mail válido.',
      });
      return;
    }

    const pwdValidation = validatePasswordStrength(signupPassword);
    if (!pwdValidation.valid) {
      setFeedback({
        type: 'error',
        message: pwdValidation.reason ?? 'Senha inválida.',
      });
      return;
    }

    if (!lgpdAccepted) {
      setFeedback({
        type: 'error',
        message:
          'O consentimento LGPD é obrigatório. Leia e aceite os termos para concluir o cadastro.',
      });
      return;
    }

    if (!supabase) {
      setFeedback({
        type: 'info',
        message:
          'Dados validados com sucesso (CPF, telefone e aceite LGPD conferidos). Conecte o Supabase no .env para criar a conta e disparar o código por e-mail.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const normalizedCpf = formatCpf(stripDigits(cpf));
      const normalizedPhone = formatPhone(phone);

      const { data, error } = await supabase.auth.signUp({
        email: normalizedEmail,
        password: signupPassword,
        options: {
          data: {
            full_name: trimmedName,
            cpf: normalizedCpf,
            phone: normalizedPhone,
            terms_version_id: terms.id,
            lgpd_consent_version: terms.version,
            lgpd_consented_at: new Date().toISOString(),
          },
        },
      });

      if (error) {
        setFeedback({
          type: 'error',
          message:
            'Não foi possível concluir o cadastro. Verifique se o e-mail, CPF ou telefone já está em uso.',
        });
        return;
      }

      let recorded = false;
      if (data.session?.access_token && data.user?.id) {
        recorded = await persistLgpdConsent(
          data.session.access_token,
          data.user.id,
          terms.id,
        );
      }
      setPendingConsentRecorded(recorded);
      setVerifyEmail(normalizedEmail);
      setOtpCode('');
      setMode('verify');
      setFeedback({
        type: 'success',
        message:
          'Cadastro iniciado! Enviamos um código de confirmação para o seu e-mail via Gmail SMTP.',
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
    if (cleanCode.length !== 6) {
      setFeedback({
        type: 'error',
        message: 'Digite o código de confirmação de 6 dígitos recebido por e-mail.',
      });
      return;
    }
    if (!supabase) {
      setFeedback({
        type: 'info',
        message:
          'Conecte as variáveis públicas do Supabase para validar o código de confirmação.',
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

      if (!pendingConsentRecorded && data.session?.access_token && data.user?.id) {
        await persistLgpdConsent(
          data.session.access_token,
          data.user.id,
          terms.id,
        );
        setPendingConsentRecorded(true);
      }

      setFeedback({
        type: 'success',
        message: 'Conta confirmada e consentimento LGPD registrado com sucesso.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    setFeedback(null);
    if (!supabase || !isValidEmail(verifyEmail)) {
      setFeedback({
        type: 'info',
        message: 'Informe um e-mail válido com o Supabase configurado para reenviar.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: verifyEmail.trim().toLowerCase(),
      });
      if (error) {
        setFeedback({
          type: 'error',
          message: 'Aguarde 60 segundos antes de solicitar um novo código.',
        });
        return;
      }
      setFeedback({
        type: 'success',
        message: 'Novo código de confirmação enviado para o seu e-mail.',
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
        message:
          'Configure o Supabase para disparar o e-mail de redefinição de senha.',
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
          'Se o e-mail estiver cadastrado, enviamos um link de redefinição com validade de 1 hora.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
    setSession(null);
    setProfileSummary(null);
    setMode('login');
    setFeedback(null);
  };

  // Estado autenticado da cliente
  if (session && profileSummary) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border px-4 py-4 lg:px-6 lg:py-5">
          <div className="min-w-0">
            <p className="text-xs font-medium tracking-wider text-mq-gold">
              Área da Cliente · LGPD Ativa
            </p>
            <h1 className="mt-1 truncate text-2xl font-semibold text-mq-white lg:text-3xl">
              {profileSummary.fullName}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => {
              void handleSignOut();
            }}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-4 text-sm font-medium text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap shrink-0"
          >
            <LogOut size={16} aria-hidden="true" />
            <span>Sair</span>
          </button>
        </div>

        <div className="mq-scroll-isolated min-h-0 flex-1 px-4 py-4 lg:px-6 lg:py-6">
          <div className="mx-auto grid max-w-4xl grid-cols-1 gap-4 lg:grid-cols-12">
            <section className="rounded-xl border border-mq-border bg-mq-charcoal p-5 lg:col-span-7">
              <div className="flex items-center gap-2 border-b border-mq-border pb-3">
                <UserCheck size={18} className="text-mq-gold" aria-hidden="true" />
                <h2 className="text-lg font-semibold text-mq-white">
                  Dados Cadastrais Protegidos
                </h2>
              </div>

              <dl className="mt-4 divide-y divide-mq-border text-sm">
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-mq-muted">Nome completo</dt>
                  <dd className="text-right font-medium text-mq-white">
                    {profileSummary.fullName}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-mq-muted">E-mail</dt>
                  <dd className="text-right font-mono text-xs text-mq-white">
                    {profileSummary.email}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-mq-muted">CPF</dt>
                  <dd className="text-right font-mono text-xs text-mq-gold tabular-nums">
                    {profileSummary.cpf ? maskCpfDisplay(profileSummary.cpf) : 'Registrado'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-mq-muted">Telefone</dt>
                  <dd className="text-right font-mono text-xs text-mq-white tabular-nums">
                    {profileSummary.phone
                      ? maskPhoneDisplay(profileSummary.phone)
                      : 'Registrado'}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="rounded-xl border border-mq-border bg-mq-charcoal p-5 lg:col-span-5">
              <div className="flex items-center gap-2 border-b border-mq-border pb-3">
                <ShieldCheck size={18} className="text-mq-gold" aria-hidden="true" />
                <h2 className="text-lg font-semibold text-mq-white">
                  Privacidade LGPD
                </h2>
              </div>
              <p className="mt-4 text-sm leading-relaxed text-mq-muted">
                Seu consentimento está vinculado à versão vigente dos termos do
                estúdio ({terms.version}). Seus dados pessoais permanecem
                protegidos por políticas de isolamento por titular.
              </p>
              <button
                type="button"
                onClick={() => setIsTermsModalOpen(true)}
                className="mt-5 inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-mq-gold/50 px-4 text-sm font-medium text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
              >
                Consultar termos vigentes
              </button>
            </section>
          </div>
        </div>

        <TermsModal
          isOpen={isTermsModalOpen}
          terms={terms}
          loading={termsLoading}
          onClose={() => setIsTermsModalOpen(false)}
          onAccept={() => setLgpdAccepted(true)}
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Cabeçalho fixo do módulo de autenticação */}
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-mq-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between lg:px-6 lg:py-4">
        <div className="min-w-0">
          <p className="text-[11px] font-medium tracking-wider text-mq-gold">
            Acesso da Cliente · Proteção LGPD
          </p>
          <h1 className="mt-0.5 text-lg font-semibold text-mq-white sm:text-xl lg:text-2xl">
            {mode === 'login' && 'Entrar na sua conta'}
            {mode === 'signup' && 'Criar conta exclusiva'}
            {mode === 'verify' && 'Confirmar código por e-mail'}
            {mode === 'reset' && 'Recuperar senha'}
          </h1>
        </div>

        {(mode === 'login' || mode === 'signup') && (
          <div
            role="tablist"
            aria-label="Alternar entre login e cadastro"
            className="grid shrink-0 grid-cols-2 rounded-lg border border-mq-border bg-mq-black p-1 sm:flex sm:items-center"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => switchMode('login')}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 ${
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
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 ${
                mode === 'signup'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Novo Cadastro
            </button>
          </div>
        )}
      </div>

      {/* Área principal com isolamento estrito de scroll interno */}
      <div className="mq-scroll-isolated min-h-0 flex-1 px-4 py-3 lg:px-6 lg:py-5">
        <div className="mx-auto grid max-w-5xl grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          {/* Painel editorial lateral (visível no desktop para equilíbrio visual em 1440x900) */}
          <aside className="hidden flex-col justify-between rounded-xl border border-mq-border bg-mq-charcoal p-6 lg:col-span-5 lg:flex">
            <div>
              <p className="text-xs font-medium tracking-wider text-mq-gold">
                Mariane Quintiliano · Nail Designer
              </p>
              <h2 className="mt-2 text-2xl font-semibold text-mq-white">
                Seu espaço reservado para agendamentos e cuidados
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-mq-muted">
                O cadastro único valida seu CPF e protege seus dados conforme a
                Lei Geral de Proteção de Dados, garantindo confirmações seguras
                e atendimento personalizado.
              </p>

              <dl className="mt-6 space-y-4 border-t border-mq-border pt-5 text-sm">
                <div>
                  <dt className="font-semibold text-mq-white">
                    Validação oficial de CPF
                  </dt>
                  <dd className="mt-0.5 text-xs leading-relaxed text-mq-muted">
                    Conferência matemática dos dígitos verificadores para evitar
                    cadastros duplicados ou inconsistentes.
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold text-mq-white">
                    Consentimento LGPD versionado
                  </dt>
                  <dd className="mt-0.5 text-xs leading-relaxed text-mq-muted">
                    Aceite vinculado à versão vigente ({terms.version}) com
                    registro auditável de data e hora.
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold text-mq-white">
                    Confirmação via e-mail autenticado
                  </dt>
                  <dd className="mt-0.5 text-xs leading-relaxed text-mq-muted">
                    Código numérico de 6 dígitos enviado diretamente para a sua
                    caixa de entrada.
                  </dd>
                </div>
              </dl>
            </div>

            <button
              type="button"
              onClick={() => setIsTermsModalOpen(true)}
              className="mt-6 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-mq-gold/40 px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
            >
              <ShieldCheck size={15} aria-hidden="true" />
              <span>Ler Termos LGPD ({terms.version})</span>
            </button>
          </aside>

          {/* Cartão ativo do formulário */}
          <section className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5 lg:col-span-7 lg:p-6">
            {feedback && (
              <div
                role="alert"
                className={`mb-3.5 flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed ${
                  feedback.type === 'error'
                    ? 'border-red-400/50 bg-red-950/40 text-red-200'
                    : feedback.type === 'success'
                      ? 'border-mq-gold/60 bg-mq-gold/10 text-mq-white'
                      : 'border-mq-border bg-mq-black text-mq-white/90'
                }`}
              >
                {feedback.type === 'error' ? (
                  <AlertCircle
                    size={16}
                    className="mt-0.5 shrink-0 text-red-300"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckCircle2
                    size={16}
                    className="mt-0.5 shrink-0 text-mq-gold"
                    aria-hidden="true"
                  />
                )}
                <span>{feedback.message}</span>
              </div>
            )}

            {/* FORMULÁRIO: NOVO CADASTRO */}
            {mode === 'signup' && (
              <form
                onSubmit={(event) => {
                  void handleSignupSubmit(event);
                }}
                noValidate
                className="space-y-3"
              >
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
                    placeholder="Ex.: Ana Clara Souza"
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
                      onChange={(event) => setCpf(formatCpf(event.target.value))}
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
                      Telefone (Nacional ou +DDI)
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
                        placeholder="Mín. 8 caracteres (letras e números)"
                        className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pr-11 pl-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:h-11"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setShowSignupPassword((prev) => !prev)
                        }
                        aria-label={
                          showSignupPassword ? 'Ocultar senha' : 'Mostrar senha'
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
                  </div>
                </div>

                {/* Consentimento LGPD obrigatório */}
                <div className="rounded-lg border border-mq-border bg-mq-black p-3">
                  <div className="flex items-start gap-2.5">
                    <input
                      id="client-lgpd-consent"
                      type="checkbox"
                      checked={lgpdAccepted}
                      onChange={(event) => setLgpdAccepted(event.target.checked)}
                      className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[#D4AF55]"
                    />
                    <p className="min-w-0 text-left text-xs leading-relaxed text-mq-white/90">
                      <label
                        htmlFor="client-lgpd-consent"
                        className="cursor-pointer"
                      >
                        Li e aceito os{' '}
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsTermsModalOpen(true)}
                        className="inline text-left font-semibold text-mq-gold underline underline-offset-2 hover:opacity-85"
                      >
                        Termos de Uso e Política de Privacidade LGPD ({terms.version})
                      </button>
                      , autorizando o tratamento dos meus dados para gestão de
                      agendamentos.
                    </p>
                  </div>
                </div>

                <div className="flex flex-col-reverse gap-2 pt-0.5 sm:flex-row sm:items-center sm:justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      setVerifyEmail(signupEmail);
                      switchMode('verify');
                    }}
                    className="min-h-[36px] text-center text-xs font-medium text-mq-muted underline-offset-4 hover:text-mq-gold hover:underline sm:min-h-[44px] sm:text-left"
                  >
                    Já recebi um código de confirmação
                  </button>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap shrink-0 sm:w-auto"
                  >
                    {submitting ? 'Cadastrando...' : 'Criar conta e receber código'}
                  </button>
                </div>
              </form>
            )}

            {/* FORMULÁRIO: LOGIN */}
            {mode === 'login' && (
              <form
                onSubmit={(event) => {
                  void handleLoginSubmit(event);
                }}
                noValidate
                className="space-y-4"
              >
                <div>
                  <label
                    htmlFor="client-login-email"
                    className="block text-xs font-medium text-mq-white"
                  >
                    E-mail cadastrado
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
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="client-login-password"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Senha
                  </label>
                  <div className="relative mt-1.5">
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

                <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:items-center sm:justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      setResetEmail(loginEmail);
                      switchMode('reset');
                    }}
                    className="min-h-[44px] text-left text-xs font-medium text-mq-muted underline-offset-4 hover:text-mq-gold hover:underline"
                  >
                    Esqueci minha senha
                  </button>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {submitting ? 'Entrando...' : 'Entrar'}
                  </button>
                </div>
              </form>
            )}

            {/* TELA LIMPA: CÓDIGO DE CONFIRMAÇÃO POR E-MAIL */}
            {mode === 'verify' && (
              <form
                onSubmit={(event) => {
                  void handleVerifyOtpSubmit(event);
                }}
                noValidate
                className="space-y-4"
              >
                <div className="flex items-start gap-3 rounded-lg border border-mq-border bg-mq-black p-4">
                  <MailCheck
                    size={20}
                    className="mt-0.5 shrink-0 text-mq-gold"
                    aria-hidden="true"
                  />
                  <div className="text-xs leading-relaxed text-mq-muted">
                    <p className="font-semibold text-mq-white">
                      Confirmação enviada via Gmail SMTP
                    </p>
                    <p className="mt-1">
                      Digite o código numérico de 6 dígitos enviado para o seu
                      e-mail para concluir a ativação do cadastro.
                    </p>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="client-verify-email"
                    className="block text-xs font-medium text-mq-white"
                  >
                    E-mail do cadastro
                  </label>
                  <input
                    id="client-verify-email"
                    type="email"
                    required
                    value={verifyEmail}
                    onChange={(event) => setVerifyEmail(event.target.value)}
                    placeholder="voce@exemplo.com"
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="client-verify-code"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Código de confirmação (6 dígitos)
                  </label>
                  <input
                    id="client-verify-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={otpCode}
                    onChange={(event) =>
                      setOtpCode(stripDigits(event.target.value).slice(0, 6))
                    }
                    placeholder="000000"
                    className="mt-1.5 h-12 w-full rounded-lg border border-mq-gold/60 bg-mq-black px-4 text-center font-mono text-xl font-semibold tracking-[0.45em] text-mq-gold tabular-nums placeholder:text-mq-muted/40 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => switchMode('signup')}
                      className="min-h-[44px] text-xs font-medium text-mq-muted hover:text-mq-white"
                    >
                      Voltar
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        void handleResendOtp();
                      }}
                      className="min-h-[44px] text-xs font-medium text-mq-gold hover:underline"
                    >
                      Reenviar código
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {submitting ? 'Confirmando...' : 'Confirmar cadastro'}
                  </button>
                </div>
              </form>
            )}

            {/* TELA: RECUPERAÇÃO DE SENHA */}
            {mode === 'reset' && (
              <form
                onSubmit={(event) => {
                  void handleResetPasswordSubmit(event);
                }}
                noValidate
                className="space-y-4"
              >
                <div className="flex items-start gap-3 rounded-lg border border-mq-border bg-mq-black p-4">
                  <KeyRound
                    size={20}
                    className="mt-0.5 shrink-0 text-mq-gold"
                    aria-hidden="true"
                  />
                  <p className="text-xs leading-relaxed text-mq-muted">
                    Informe o e-mail vinculado à sua conta. Enviaremos um link
                    de uso único com validade de 1 hora para criar sua nova
                    senha.
                  </p>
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
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:items-center sm:justify-between">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="min-h-[44px] text-left text-xs font-medium text-mq-muted hover:text-mq-white"
                  >
                    Voltar ao login
                  </button>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {submitting ? 'Enviando...' : 'Enviar link de recuperação'}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      </div>

      <TermsModal
        isOpen={isTermsModalOpen}
        terms={terms}
        loading={termsLoading}
        onClose={() => setIsTermsModalOpen(false)}
        onAccept={() => setLgpdAccepted(true)}
      />
    </div>
  );
}
