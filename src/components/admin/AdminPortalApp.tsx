import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { isValidEmail, stripDigits } from '../../utils/validators';
import { BrandLogo } from '../brand/BrandLogo';
import { AdminInviteRedemption } from './AdminInviteRedemption';
import { AdminInvitesManager, type AdminUserInfo } from './AdminInvitesManager';
import { AdminServicesManager } from './AdminServicesManager';

export type AdminPortalSubroute =
  | 'login'
  | 'servicos'
  | 'convites'
  | 'aceitar-convite';

interface AdminPortalAppProps {
  readonly initialSubroute: AdminPortalSubroute;
}

type AdminAuthStep = 'credentials' | 'otp' | 'forgot';

function derivePortalBasePath(pathname: string): string {
  const cleaned = pathname.replace(/\/+$/, '');
  if (cleaned.endsWith('/aceitar-convite')) {
    return cleaned.slice(0, -'/aceitar-convite'.length) || '/';
  }
  if (cleaned.endsWith('/convites')) {
    return cleaned.slice(0, -'/convites'.length) || '/';
  }
  if (cleaned.endsWith('/servicos')) {
    return cleaned.slice(0, -'/servicos'.length) || '/';
  }
  return cleaned || '/';
}

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function AdminPortalApp({ initialSubroute }: AdminPortalAppProps) {
  const [subroute, setSubroute] =
    useState<AdminPortalSubroute>(initialSubroute);

  const portalBasePath = useMemo(() => {
    if (typeof window === 'undefined') return '/';
    return derivePortalBasePath(window.location.pathname);
  }, []);

  // Aplica dinamicamente <meta name="robots" content="noindex, nofollow" />
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Portal Administrativo — Mariane Quintiliano';

    let robotsMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="robots"]',
    );
    const created = !robotsMeta;
    const previousContent = robotsMeta?.getAttribute('content') ?? null;

    if (!robotsMeta) {
      robotsMeta = document.createElement('meta');
      robotsMeta.name = 'robots';
      document.head.appendChild(robotsMeta);
    }
    robotsMeta.content = 'noindex, nofollow';

    return () => {
      document.title = previousTitle;
      if (created && robotsMeta) {
        robotsMeta.remove();
      } else if (robotsMeta && previousContent !== null) {
        robotsMeta.content = previousContent;
      }
    };
  }, []);

  // Sessão administrativa autenticada (mantida estritamente em memória + cookie HttpOnly)
  const [adminUser, setAdminUser] = useState<AdminUserInfo | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<string | null>(null);
  const [checkingSession, setCheckingSession] = useState<boolean>(
    initialSubroute !== 'aceitar-convite',
  );

  // Estado do fluxo 2FA
  const [authStep, setAuthStep] = useState<AdminAuthStep>('credentials');
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  const [verificationId, setVerificationId] = useState<string>('');
  const [otpCode, setOtpCode] = useState<string>('');
  const [secondsLeft, setSecondsLeft] = useState<number>(600);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number>(3);
  const [otpLocked, setOtpLocked] = useState<boolean>(false);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success' | 'info';
    readonly message: string;
  } | null>(null);

  // Tenta restaurar sessão ativa via Cookie HttpOnly
  useEffect(() => {
    if (subroute === 'aceitar-convite') {
      setCheckingSession(false);
      return;
    }

    let active = true;
    const restoreSession = async () => {
      try {
        const response = await fetch('/api/admin/session', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        if (!active) return;

        if (response.ok) {
          const data = (await response.json()) as {
            authenticated?: boolean;
            admin?: AdminUserInfo;
            expiresAt?: string;
          };
          if (data.authenticated && data.admin) {
            setAdminUser(data.admin);
            setSessionExpiresAt(data.expiresAt ?? null);
          }
        }
      } finally {
        if (active) {
          setCheckingSession(false);
        }
      }
    };

    void restoreSession();
    return () => {
      active = false;
    };
  }, [subroute]);

  // Contagem regressiva de 10 minutos na tela 2FA com bloqueio automático ao zerar
  useEffect(() => {
    if (authStep !== 'otp') return;
    if (secondsLeft <= 0) {
      setOtpLocked(true);
      return;
    }

    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          setOtpLocked(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [authStep, secondsLeft]);

  const navigateAdminSubroute = (next: AdminPortalSubroute) => {
    setSubroute(next);
    if (typeof window !== 'undefined') {
      const targetPath =
        next === 'login' ? portalBasePath : `${portalBasePath}/${next}`;
      window.history.replaceState(null, '', targetPath);
    }
  };

  if (subroute === 'aceitar-convite') {
    return (
      <AdminInviteRedemption
        portalBasePath={portalBasePath}
        onNavigateToLogin={() => navigateAdminSubroute('login')}
      />
    );
  }

  const handleCredentialsSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setFeedback(null);

    const normalizedEmail = email.trim().toLowerCase();
    if (!isValidEmail(normalizedEmail) || password.length < 6) {
      setFeedback({
        type: 'error',
        message: 'Informe e-mail e senha válidos para continuar.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/admin/send-login-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail, password }),
      });

      const data = (await response.json()) as {
        ok?: boolean;
        verificationId?: string;
        expiresInSeconds?: number;
        sessionToken?: string;
        expiresAt?: string;
        verifiedAdmin?: AdminUserInfo;
        admin?: AdminUserInfo;
        twoFactorSkipped?: boolean;
        error?: string;
      };

      // Quando o envio de e-mail ainda não está configurado no servidor, a
      // sessão já verificada é liberada e entra direto no portal.
      if (response.ok && data.ok && data.admin) {
        setSessionToken(data.sessionToken ?? null);
        setSessionExpiresAt(data.expiresAt ?? null);
        setAdminUser(data.admin);
        setPassword('');
        setOtpCode('');
        setFeedback({
          type: 'info',
          message:
            'Acesso liberado. A confirmação por código será exigida novamente assim que o envio de e-mails for configurado no servidor.',
        });
        return;
      }

      if (!response.ok || !data.ok || !data.verificationId) {
        setFeedback({
          type: 'error',
          message:
            data.error ??
            'Não foi possível iniciar a verificação em duas etapas.',
        });
        return;
      }

      setVerificationId(data.verificationId);
      setOtpCode('');
      setSecondsLeft(data.expiresInSeconds ?? 600);
      setAttemptsRemaining(3);
      setOtpLocked(false);
      setAuthStep('otp');
      setFeedback({
        type: 'success',
        message:
          'Código de 6 dígitos enviado para o seu e-mail via Gmail SMTP.',
      });
    } catch {
      setFeedback({
        type: 'error',
        message: 'Falha na comunicação com o servidor de autenticação.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtpSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    if (otpLocked || secondsLeft <= 0) {
      setFeedback({
        type: 'error',
        message:
          'Código bloqueado ou expirado. Volte e solicite um novo código.',
      });
      return;
    }

    const cleanCode = stripDigits(otpCode);
    if (cleanCode.length !== 6) {
      setFeedback({
        type: 'error',
        message: 'Digite os 6 dígitos numéricos recebidos no seu e-mail.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/admin/verify-login-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          verificationId,
          code: cleanCode,
        }),
      });

      const data = (await response.json()) as {
        ok?: boolean;
        sessionToken?: string;
        expiresAt?: string;
        admin?: AdminUserInfo;
        attemptsRemaining?: number;
        locked?: boolean;
        expired?: boolean;
        error?: string;
      };

      if (!response.ok || !data.ok || !data.admin) {
        if (typeof data.attemptsRemaining === 'number') {
          setAttemptsRemaining(data.attemptsRemaining);
        }
        if (data.locked || data.expired) {
          setOtpLocked(true);
        }
        setFeedback({
          type: 'error',
          message: data.error ?? 'Código inválido. Tente novamente.',
        });
        return;
      }

      setSessionToken(data.sessionToken ?? null);
      setSessionExpiresAt(data.expiresAt ?? null);
      setAdminUser(data.admin);
      setPassword('');
      setOtpCode('');
      setFeedback(null);
    } catch {
      setFeedback({
        type: 'error',
        message: 'Erro de comunicação ao validar o código 2FA.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    const normalized = email.trim().toLowerCase();
    if (!isValidEmail(normalized)) {
      setFeedback({
        type: 'error',
        message: 'Informe seu e-mail administrativo cadastrado.',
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
      await supabase.auth.resetPasswordForEmail(normalized, {
        redirectTo: `${window.location.origin}${portalBasePath}`,
      });
      setFeedback({
        type: 'success',
        message:
          'Se a conta administrativa existir, enviamos um link de redefinição com validade de 1 hora.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/admin/session', {
        method: 'DELETE',
        credentials: 'same-origin',
      });
    } finally {
      setAdminUser(null);
      setSessionToken(null);
      setSessionExpiresAt(null);
      setAuthStep('credentials');
      setFeedback(null);
    }
  };

  // Tela Autenticada do Portal Administrativo (100dvh sem scroll global)
  if (adminUser) {
    const isOwner = adminUser.role === 'owner';
    const showServices = subroute === 'servicos';
    const showInvites = subroute === 'convites';

    return (
      <div className="flex h-dvh w-full flex-col overflow-hidden bg-mq-black text-mq-white">
        <header className="flex h-[60px] shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-charcoal px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <BrandLogo size="sm" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-mq-white">
                Portal Administrativo
              </p>
              <p className="truncate text-[11px] text-mq-gold">
                {adminUser.fullName} · {isOwner ? 'Proprietária' : 'Administradora'}
              </p>
            </div>
          </div>

          <nav
            aria-label="Navegação administrativa"
            className="flex shrink-0 items-center gap-2"
          >
            <button
              type="button"
              onClick={() => navigateAdminSubroute('login')}
              className={`min-h-[40px] rounded-lg px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 ${
                !showInvites && !showServices
                  ? 'bg-mq-gold text-mq-black'
                  : 'border border-mq-border text-mq-muted hover:text-mq-white'
              }`}
            >
              Visão Geral
            </button>

            <button
              type="button"
              onClick={() => navigateAdminSubroute('servicos')}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 ${
                showServices
                  ? 'bg-mq-gold text-mq-black'
                  : 'border border-mq-border text-mq-muted hover:text-mq-white'
              }`}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>Serviços</span>
            </button>

            {isOwner && (
              <button
                type="button"
                onClick={() => navigateAdminSubroute('convites')}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 ${
                  showInvites
                    ? 'bg-mq-gold text-mq-black'
                    : 'border border-mq-border text-mq-muted hover:text-mq-white'
                }`}
              >
                <Users size={14} aria-hidden="true" />
                <span>Convites</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                void handleLogout();
              }}
              aria-label="Encerrar sessão administrativa"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-medium text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap shrink-0"
            >
              <LogOut size={14} aria-hidden="true" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          </nav>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {showServices ? (
            <AdminServicesManager sessionToken={sessionToken} />
          ) : showInvites ? (
            <AdminInvitesManager
              admin={adminUser}
              sessionToken={sessionToken}
            />
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center p-4 lg:p-6">
              <div className="w-full max-w-2xl rounded-xl border border-mq-border bg-mq-charcoal p-6 lg:p-8">
                <div className="flex items-center gap-3 border-b border-mq-border pb-4">
                  <ShieldCheck
                    size={22}
                    className="text-mq-gold"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-xs font-medium tracking-wider text-mq-gold">
                      Sessão 2FA Verificada
                    </p>
                    <h1 className="text-xl font-semibold text-mq-white">
                      Bem-vinda, {adminUser.fullName}
                    </h1>
                  </div>
                </div>

                <dl className="mt-5 divide-y divide-mq-border text-sm">
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-mq-muted">Perfil de acesso</dt>
                    <dd className="font-mono text-xs text-mq-gold uppercase">
                      {adminUser.role}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-mq-muted">E-mail autenticado</dt>
                    <dd className="font-mono text-xs text-mq-white">
                      {adminUser.email}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-mq-muted">Expiração da sessão</dt>
                    <dd className="font-mono text-xs text-mq-white tabular-nums">
                      {sessionExpiresAt
                        ? new Date(sessionExpiresAt).toLocaleTimeString(
                            'pt-BR',
                            { hour: '2-digit', minute: '2-digit' },
                          )
                        : 'Curta duração'}
                    </dd>
                  </div>
                </dl>

                <div className="mt-6 flex flex-wrap justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => navigateAdminSubroute('servicos')}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
                  >
                    <Sparkles size={16} aria-hidden="true" />
                    <span>Gerenciar Serviços</span>
                  </button>

                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => navigateAdminSubroute('convites')}
                      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-mq-gold/60 px-5 text-sm font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
                    >
                      <Users size={16} aria-hidden="true" />
                      <span>Gerenciar Convites</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    );
  }

  // Tela Minimalista de Entrada e 2FA (Sem qualquer menção a cadastro público)
  return (
    <div
      data-testid="admin-portal-login"
      className="flex h-dvh w-full flex-col items-center justify-center overflow-hidden bg-mq-black px-4 py-4 text-mq-white"
    >
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl">
        {/* Identidade Executiva Preto e Dourado com logotipo oficial */}
        <header className="flex flex-col items-center border-b border-mq-border bg-mq-black px-6 py-5 text-center sm:py-6">
          <BrandLogo size="lg" />
          <h1 className="mt-3 text-xl font-semibold text-mq-white">
            {authStep === 'credentials' && 'Acesso Administrativo'}
            {authStep === 'otp' && 'Verificação em Duas Etapas'}
            {authStep === 'forgot' && 'Redefinição de Credencial'}
          </h1>
        </header>

        <div className="px-6 py-6">
          {checkingSession ? (
            <p className="py-6 text-center text-sm text-mq-muted">
              Verificando sessão...
            </p>
          ) : (
            <>
              {feedback && (
                <div
                  role="alert"
                  className={`mb-4 flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-xs leading-relaxed ${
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

              {/* ETAPA 1: E-MAIL E SENHA APENAS */}
              {authStep === 'credentials' && (
                <form
                  onSubmit={(event) => {
                    void handleCredentialsSubmit(event);
                  }}
                  noValidate
                  className="space-y-4"
                >
                  <div>
                    <label
                      htmlFor="admin-email"
                      className="block text-xs font-medium text-mq-white"
                    >
                      E-mail
                    </label>
                    <input
                      id="admin-email"
                      name="email"
                      type="email"
                      autoComplete="username"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="admin@estudio.com"
                      className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-password"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Senha
                    </label>
                    <div className="relative mt-1.5">
                      <input
                        id="admin-password"
                        name="password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        required
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="Digite sua senha"
                        className="h-11 w-full rounded-lg border border-mq-border bg-mq-black pr-11 pl-3.5 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword ? 'Ocultar senha' : 'Mostrar senha'
                        }
                        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-mq-muted hover:text-mq-gold"
                      >
                        {showPassword ? (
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
                    className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
                  >
                    {submitting ? 'Validando credenciais...' : 'Entrar'}
                  </button>

                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setFeedback(null);
                        setAuthStep('forgot');
                      }}
                      className="min-h-[40px] text-xs font-medium text-mq-muted transition-colors hover:text-mq-gold"
                    >
                      Esqueci minha senha
                    </button>
                  </div>
                </form>
              )}

              {/* ETAPA 2: CÓDIGO 2FA DE 6 DÍGITOS + CONTAGEM REGRESSIVA DE 10 MINUTOS */}
              {authStep === 'otp' && (
                <form
                  onSubmit={(event) => {
                    void handleVerifyOtpSubmit(event);
                  }}
                  noValidate
                  className="space-y-4"
                >
                  <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-4 py-3">
                    <div className="flex items-center gap-2 text-xs text-mq-muted">
                      <Clock
                        size={15}
                        className={
                          secondsLeft <= 60 ? 'text-red-300' : 'text-mq-gold'
                        }
                        aria-hidden="true"
                      />
                      <span>Expira em</span>
                    </div>
                    <span
                      className={`font-mono text-base font-semibold tabular-nums ${
                        secondsLeft <= 60 ? 'text-red-300' : 'text-mq-gold'
                      }`}
                    >
                      {formatCountdown(secondsLeft)}
                    </span>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-2fa-code"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Código de 6 dígitos enviado para {email}
                    </label>
                    <input
                      id="admin-2fa-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      disabled={otpLocked || secondsLeft <= 0}
                      value={otpCode}
                      onChange={(event) =>
                        setOtpCode(stripDigits(event.target.value).slice(0, 6))
                      }
                      placeholder="000000"
                      className="mt-1.5 h-12 w-full rounded-lg border border-mq-gold/60 bg-mq-black px-4 text-center font-mono text-2xl font-semibold tracking-[0.45em] text-mq-gold tabular-nums placeholder:text-mq-muted/40 focus:border-mq-gold focus:outline-none disabled:opacity-45"
                    />
                    <p className="mt-1.5 flex items-center justify-between text-[11px] text-mq-muted tabular-nums">
                      <span>
                        {secondsLeft <= 0
                          ? 'Tempo esgotado — acesso bloqueado.'
                          : `Tentativas restantes: ${attemptsRemaining} de 3`}
                      </span>
                    </p>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting || otpLocked || secondsLeft <= 0}
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-45 whitespace-nowrap"
                  >
                    {submitting
                      ? 'Validando código...'
                      : otpLocked || secondsLeft <= 0
                        ? 'Código expirado ou bloqueado'
                        : 'Confirmar código 2FA'}
                  </button>

                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setFeedback(null);
                        setOtpCode('');
                        setOtpLocked(false);
                        setAuthStep('credentials');
                      }}
                      className="min-h-[40px] text-xs font-medium text-mq-muted transition-colors hover:text-mq-gold"
                    >
                      Voltar e solicitar novo código
                    </button>
                  </div>
                </form>
              )}

              {/* RECUPERAÇÃO DE SENHA ADMINISTRATIVA */}
              {authStep === 'forgot' && (
                <form
                  onSubmit={(event) => {
                    void handleForgotSubmit(event);
                  }}
                  noValidate
                  className="space-y-4"
                >
                  <div className="flex items-start gap-2.5 rounded-lg border border-mq-border bg-mq-black p-3.5 text-xs leading-relaxed text-mq-muted">
                    <KeyRound
                      size={16}
                      className="mt-0.5 shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                    <span>
                      Informe seu e-mail corporativo para receber o link único
                      de redefinição de senha.
                    </span>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-forgot-email"
                      className="block text-xs font-medium text-mq-white"
                    >
                      E-mail
                    </label>
                    <input
                      id="admin-forgot-email"
                      type="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="admin@estudio.com"
                      className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
                  >
                    {submitting ? 'Enviando...' : 'Enviar link de redefinição'}
                  </button>

                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setFeedback(null);
                        setAuthStep('credentials');
                      }}
                      className="min-h-[40px] text-xs font-medium text-mq-muted hover:text-mq-gold"
                    >
                      Voltar ao acesso
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
