import { useEffect, useState, type FormEvent } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  Instagram,
  Lock,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { getSupabaseClient } from '../../lib/supabase';
import { extractApiErrorMessage, readApiJsonSafe } from '../../utils/apiError';
import { formatPriceBRL } from '../../utils/catalog';
import {
  formatDateBR,
  getLocalIsoDate,
  type PreRegistrationContactChannel,
} from '../../utils/scheduling';
import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  stripDigits,
  validateClientPassword,
} from '../../utils/validators';
import { BrandLogo } from '../brand/BrandLogo';
import {
  LegalDocumentsModal,
  type LegalDocumentTab,
} from '../legal/LegalDocumentsModal';
import { IdentityRestrictionCard } from './IdentityRestrictionCard';
import {
  FALLBACK_LGPD_TERMS,
  type ActiveTermsVersion,
} from './TermsModal';
import {
  fetchLegalDocumentsBundle,
  type LegalDocumentsBundle,
} from '../../services/legalDocumentsService';
import {
  checkIdentityAccess,
  type IdentityAccessCheckResult,
} from '../../services/moderationService';

interface PreRegistrationAppointmentSummary {
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly price: number;
  readonly bookingCode: string;
}

interface PreRegistrationPayload {
  readonly firstName: string;
  readonly phone: string | null;
  readonly contactChannel: PreRegistrationContactChannel;
  readonly expiresAt: string;
  readonly appointment: PreRegistrationAppointmentSummary | null;
}

interface PreRegistrationCompleteScreenProps {
  readonly terms?: ActiveTermsVersion;
  readonly termsLoading?: boolean;
  readonly onExitToHome: (target?: '/#entrar' | '/') => void;
}

const BLOCKED_LINK_MESSAGE =
  'Este link de cadastro já foi utilizado ou expirou e não está mais disponível.';

export function PreRegistrationCompleteScreen({
  terms = FALLBACK_LGPD_TERMS,
  termsLoading = false,
  onExitToHome,
}: PreRegistrationCompleteScreenProps) {
  const [token] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('token')?.trim() ?? '';
  });

  const [status, setStatus] = useState<'validating' | 'blocked' | 'ready' | 'completed'>(
    'validating',
  );
  const [blockedMessage, setBlockedMessage] = useState<string>(BLOCKED_LINK_MESSAGE);
  const [preReg, setPreReg] = useState<PreRegistrationPayload | null>(null);

  // Campos do formulário de conclusão de cadastro
  const [fullName, setFullName] = useState<string>('');
  const [cpf, setCpf] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [consentGiven, setConsentGiven] = useState<boolean>(false);
  const [privacyAccepted, setPrivacyAccepted] = useState<boolean>(false);
  const [legalModalOpen, setLegalModalOpen] = useState<boolean>(false);
  const [legalModalTab, setLegalModalTab] = useState<LegalDocumentTab>('lgpd');
  const [legalBundle, setLegalBundle] = useState<LegalDocumentsBundle | null>(
    null,
  );
  const [identityRestriction, setIdentityRestriction] =
    useState<IdentityAccessCheckResult | null>(null);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [completedMessage, setCompletedMessage] = useState<string>('');
  const [migrationStats, setMigrationStats] = useState<{
    readonly appointments: number;
    readonly payments: number;
  } | null>(null);

  useAutoDismiss(errorMsg, () => setErrorMsg(null), 6000);

  useEffect(() => {
    void fetchLegalDocumentsBundle()
      .then((bundle) => setLegalBundle(bundle))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;

    const validateToken = async () => {
      if (!token) {
        if (active) {
          setBlockedMessage(BLOCKED_LINK_MESSAGE);
          setStatus('blocked');
        }
        return;
      }

      // Modo preview local sem Supabase configurado permite validar WhatsApp, Instagram e bloqueado
      const isLocalPreview = import.meta.env.DEV && !getSupabaseClient();
      if (isLocalPreview) {
        if (token === 'preview-valid-token' || token === 'preview-instagram-token') {
          const isInstagram = token === 'preview-instagram-token';
          const mockData: PreRegistrationPayload = {
            firstName: isInstagram ? 'Larissa' : 'Fernanda',
            phone: isInstagram ? null : '(69) 99876-5432',
            contactChannel: isInstagram ? 'instagram' : 'whatsapp',
            expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
            appointment: {
              serviceName: 'Alongamento em Gel Moldado',
              scheduledDate: getLocalIsoDate(),
              startTime: isInstagram ? '15:30' : '14:00',
              endTime: isInstagram ? '17:30' : '16:00',
              price: 180,
              bookingCode: isInstagram ? 'MQ-261209-IG001' : 'MQ-261208-PRE001',
            },
          };
          if (active) {
            setPreReg(mockData);
            setFullName(`${mockData.firstName} `);
            setPhone(formatPhone(mockData.phone ?? ''));
            setStatus('ready');
          }
        } else if (active) {
          setBlockedMessage(BLOCKED_LINK_MESSAGE);
          setStatus('blocked');
        }
        return;
      }

      try {
        const response = await fetch(
          `/api/pre-registration/validate?token=${encodeURIComponent(token)}`,
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
          },
        );
        const data = await readApiJsonSafe<{
          valid?: boolean;
          contact_channel?: string;
          preRegistration?: {
            firstName?: string;
            first_name?: string;
            phone?: string | null;
            contactChannel?: string;
            contact_channel?: string;
            expiresAt?: string;
            appointment?: PreRegistrationAppointmentSummary | null;
          };
          error?: unknown;
        }>(response);

        if (!active) return;

        if (!response.ok || !data?.valid || !data.preRegistration) {
          setBlockedMessage(extractApiErrorMessage(data, BLOCKED_LINK_MESSAGE));
          setStatus('blocked');
          return;
        }

        const rawChannel =
          data.preRegistration.contactChannel ??
          data.preRegistration.contact_channel ??
          data.contact_channel;
        const resolvedChannel: PreRegistrationContactChannel =
          rawChannel === 'instagram' ? 'instagram' : 'whatsapp';
        const resolvedPayload: PreRegistrationPayload = {
          firstName:
            data.preRegistration.firstName ??
            data.preRegistration.first_name ??
            'Cliente',
          phone: data.preRegistration.phone ?? null,
          contactChannel: resolvedChannel,
          expiresAt: data.preRegistration.expiresAt ?? '',
          appointment: data.preRegistration.appointment ?? null,
        };

        setPreReg(resolvedPayload);
        setFullName(`${resolvedPayload.firstName} `);
        setPhone(formatPhone(resolvedPayload.phone ?? ''));
        setStatus('ready');
      } catch {
        if (active) {
          setBlockedMessage(BLOCKED_LINK_MESSAGE);
          setStatus('blocked');
        }
      }
    };

    void validateToken();
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);

    const cleanName = fullName.trim();
    const cpfDigits = stripDigits(cpf);
    const phoneDigits = stripDigits(phone);
    const cleanEmail = email.trim().toLowerCase();

    if (cleanName.split(/\s+/).filter(Boolean).length < 2 || cleanName.length < 5) {
      setErrorMsg('Informe seu nome completo (nome e sobrenome).');
      return;
    }
    if (!isValidCpf(cpfDigits)) {
      setErrorMsg('CPF inválido. Verifique os 11 dígitos informados.');
      return;
    }
    if (!isValidPhone(phoneDigits)) {
      setErrorMsg('Informe um telefone/WhatsApp válido com DDD.');
      return;
    }
    if (!isValidEmail(cleanEmail)) {
      setErrorMsg('Informe um endereço de e-mail válido.');
      return;
    }

    const passCheck = validateClientPassword(password);
    if (!passCheck.valid) {
      setErrorMsg(
        passCheck.reason ??
          'A senha deve ter no mínimo 4 caracteres (pode ser só números, só letras ou combinados).',
      );
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('A confirmação de senha não confere.');
      return;
    }
    if (!consentGiven || !privacyAccepted) {
      setErrorMsg(
        'Aceite o Termo de Consentimento LGPD e a Política de Privacidade para concluir o cadastro.',
      );
      return;
    }

    setSubmitting(true);
    setIdentityRestriction(null);
    try {
      const isLocalPreview = import.meta.env.DEV && !getSupabaseClient();
      if (isLocalPreview) {
        setCompletedMessage(
          'Cadastro concluído com sucesso! Enviamos um e-mail de confirmação para sua caixa de entrada. Após confirmar, faça login para visualizar seus agendamentos.',
        );
        setStatus('completed');
        return;
      }

      const accessCheck = await checkIdentityAccess({
        mode: 'signup',
        email: cleanEmail,
        cpf: cpfDigits,
        phone: phoneDigits,
      });
      if (!accessCheck.allowed) {
        setIdentityRestriction(accessCheck);
        return;
      }

      const response = await fetch('/api/pre-registration/complete', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          token,
          fullName: cleanName,
          cpf: cpfDigits,
          phone: phoneDigits,
          email: cleanEmail,
          password,
          termsVersionId: terms.id,
          consentGiven: true,
          privacyAccepted: true,
          lgpdDocumentId: legalBundle?.lgpdDocument.id ?? null,
          privacyDocumentId: legalBundle?.privacyDocument.id ?? null,
        }),
      });

      const data = await readApiJsonSafe<{
        ok?: boolean;
        message?: string;
        restriction?: IdentityAccessCheckResult;
        migratedAppointments?: number;
        migratedPayments?: number;
        error?: unknown;
      }>(response);

      if (data?.restriction && data.restriction.allowed === false) {
        setIdentityRestriction(data.restriction);
        return;
      }

      if (response.status === 410) {
        setBlockedMessage(extractApiErrorMessage(data, BLOCKED_LINK_MESSAGE));
        setStatus('blocked');
        return;
      }

      if (!response.ok || !data?.ok) {
        setErrorMsg(
          extractApiErrorMessage(
            data,
            'Não foi possível concluir seu cadastro agora. Tente novamente.',
          ),
        );
        return;
      }

      setMigrationStats({
        appointments: Number(data.migratedAppointments ?? 0),
        payments: Number(data.migratedPayments ?? 0),
      });
      setCompletedMessage(
        data.message ??
          'Cadastro concluído com sucesso! Confirme seu e-mail para acessar seus agendamentos.',
      );
      setStatus('completed');
    } catch {
      setErrorMsg('Falha de comunicação com o servidor. Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="pre-registration-screen"
      className="flex h-dvh w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Cabeçalho compacto fixo */}
      <header className="flex h-[56px] shrink-0 items-center justify-between border-b border-mq-border bg-mq-charcoal px-4 lg:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <BrandLogo size="sm" />
          <span className="truncate font-display text-base font-semibold tracking-wide text-mq-white sm:text-lg">
            Mariane Quintiliano
          </span>
        </div>

        <button
          type="button"
          onClick={() => onExitToHome('/')}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-medium text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          <span>Início</span>
        </button>
      </header>

      {/* Conteúdo central em 100dvh sem scroll global */}
      <main className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3 sm:p-5">
        {status === 'validating' && (
          <div
            data-testid="pre-reg-validating"
            className="flex w-full max-w-md flex-col items-center rounded-xl border border-mq-border bg-mq-charcoal px-6 py-10 text-center"
          >
            <BrandLogo size="md" />
            <p className="mt-4 text-sm font-medium text-mq-white">
              Validando seu link exclusivo de cadastro...
            </p>
            <p className="mt-1 text-xs text-mq-muted">
              Aguarde um instante enquanto verificamos a segurança do convite.
            </p>
          </div>
        )}

        {status === 'blocked' && (
          <div
            data-testid="pre-reg-blocked"
            className="flex w-full max-w-md flex-col items-center rounded-xl border border-red-400/45 bg-mq-charcoal px-6 py-8 text-center shadow-2xl"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full border border-red-400/50 bg-red-950/40 text-red-300">
              <ShieldAlert size={22} aria-hidden="true" />
            </span>
            <h1 className="mt-4 font-display text-xl font-semibold text-mq-white">
              Link Indisponível
            </h1>
            <p
              data-testid="pre-reg-blocked-message"
              className="mt-2.5 text-sm leading-relaxed text-red-200"
            >
              {blockedMessage}
            </p>
            <p className="mt-2 text-xs text-mq-muted">
              Se você já concluiu seu cadastro, acesse normalmente pela tela de login.
              Caso precise de um novo convite, solicite ao estúdio pelo WhatsApp.
            </p>
            <div className="mt-6 flex w-full flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => onExitToHome('/#entrar')}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
              >
                Ir para o Login
              </button>
              <button
                type="button"
                onClick={() => onExitToHome('/')}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/55"
              >
                Ver Vitrine
              </button>
            </div>
          </div>
        )}

        {status === 'completed' && (
          <div
            data-testid="pre-reg-completed"
            className="flex w-full max-w-md flex-col items-center rounded-xl border border-mq-gold/55 bg-mq-charcoal px-6 py-8 text-center shadow-2xl"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
              <CheckCircle2 size={24} aria-hidden="true" />
            </span>
            <h1 className="mt-4 font-display text-2xl font-semibold text-mq-white">
              Cadastro Concluído
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-mq-white/90">
              {completedMessage}
            </p>
            {migrationStats &&
              (migrationStats.appointments > 0 || migrationStats.payments > 0) && (
                <div
                  data-testid="pre-reg-migration-summary"
                  className="mt-3 w-full rounded-lg border border-mq-gold/35 bg-mq-black px-3 py-2 text-xs text-mq-gold"
                >
                  Histórico migrado para sua conta:{' '}
                  <strong className="font-mono tabular-nums">
                    {migrationStats.appointments}
                  </strong>{' '}
                  {migrationStats.appointments === 1
                    ? 'agendamento'
                    : 'agendamentos'}
                  {migrationStats.payments > 0 && (
                    <>
                      {' · '}
                      <strong className="font-mono tabular-nums">
                        {migrationStats.payments}
                      </strong>{' '}
                      {migrationStats.payments === 1
                        ? 'registro financeiro'
                        : 'registros financeiros'}
                    </>
                  )}
                </div>
              )}
            <p className="mt-2 text-xs text-mq-muted">
              Seu pré-cadastro temporário foi encerrado automaticamente e todo o seu
              histórico já está unificado na sua conta oficial.
            </p>
            <button
              type="button"
              onClick={() => onExitToHome('/#entrar')}
              className="mt-6 inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
            >
              Ir para a tela de Login
            </button>
          </div>
        )}

        {status === 'ready' && preReg && (
          <div
            data-testid="pre-reg-form-card"
            className="flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl"
          >
            <div className="shrink-0 border-b border-mq-border bg-mq-black px-5 py-4">
              <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                <Sparkles size={12} aria-hidden="true" />
                Conclusão de Cadastro Exclusivo
              </p>
              <h1 className="mt-1 font-display text-xl font-semibold text-mq-white">
                Olá, {preReg.firstName}! Complete seu perfil
              </h1>
              <p className="mt-0.5 text-xs text-mq-muted">
                Finalize seus dados para acessar seus agendamentos, horários e histórico.
              </p>

              {preReg.contactChannel === 'instagram' && (
                <div
                  data-testid="pre-reg-instagram-notice"
                  className="mt-2.5 flex items-start gap-2 rounded-lg border border-mq-gold/45 bg-mq-gold/10 px-3 py-2 text-[11px] leading-relaxed text-mq-white/95"
                >
                  <Instagram
                    size={14}
                    className="mt-0.5 shrink-0 text-mq-gold"
                    aria-hidden="true"
                  />
                  <span>
                    Pré-cadastro iniciado pelo <strong className="text-mq-gold">Instagram</strong>. Informe seu número de WhatsApp abaixo para ativar sua conta e receber lembretes.
                  </span>
                </div>
              )}

              {preReg.appointment && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-gold/35 bg-mq-charcoal px-3 py-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <CalendarClock
                      size={14}
                      className="shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                    <span className="truncate font-semibold text-mq-white">
                      {preReg.appointment.serviceName}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-mq-gold tabular-nums">
                    {formatDateBR(preReg.appointment.scheduledDate)} ·{' '}
                    {preReg.appointment.startTime} ·{' '}
                    {formatPriceBRL(preReg.appointment.price)}
                  </span>
                </div>
              )}
            </div>

            <form
              onSubmit={(event) => {
                void handleSubmit(event);
              }}
              noValidate
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 px-5 py-4">
                {identityRestriction && !identityRestriction.allowed && (
                  <IdentityRestrictionCard
                    restriction={identityRestriction}
                    onSwitchToLogin={() => onExitToHome('/#entrar')}
                    onDismiss={() => setIdentityRestriction(null)}
                  />
                )}

                {errorMsg && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                  >
                    <AlertCircle
                      size={14}
                      className="mt-0.5 shrink-0 text-red-300"
                      aria-hidden="true"
                    />
                    <span>{errorMsg}</span>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="prereg-fullname"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Nome completo
                  </label>
                  <input
                    id="prereg-fullname"
                    type="text"
                    required
                    value={fullName}
                    onChange={(event) => setFullName(event.target.value)}
                    placeholder="Nome e sobrenome"
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="prereg-cpf"
                      className="block text-xs font-medium text-mq-white"
                    >
                      CPF
                    </label>
                    <input
                      id="prereg-cpf"
                      type="text"
                      inputMode="numeric"
                      required
                      value={cpf}
                      onChange={(event) => setCpf(formatCpf(event.target.value))}
                      placeholder="000.000.000-00"
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none tabular-nums"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <label
                        htmlFor="prereg-phone"
                        className="block text-xs font-medium text-mq-white"
                      >
                        WhatsApp / Telefone
                      </label>
                      {preReg.contactChannel === 'instagram' && (
                        <span className="text-[10px] font-semibold text-mq-gold">
                          Obrigatório
                        </span>
                      )}
                    </div>
                    <input
                      id="prereg-phone"
                      data-testid="pre-reg-complete-phone-input"
                      type="tel"
                      inputMode="tel"
                      required
                      value={phone}
                      onChange={(event) => setPhone(formatPhone(event.target.value))}
                      placeholder="(00) 90000-0000"
                      className={`mt-1 h-10 w-full rounded-lg border bg-mq-black px-3 font-mono text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none tabular-nums ${
                        preReg.contactChannel === 'instagram' && !phone
                          ? 'border-mq-gold/65'
                          : 'border-mq-border'
                      }`}
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="prereg-email"
                    className="block text-xs font-medium text-mq-white"
                  >
                    E-mail
                  </label>
                  <input
                    id="prereg-email"
                    type="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="voce@email.com"
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="prereg-password"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Criar senha
                    </label>
                    <div className="relative mt-1">
                      <input
                        id="prereg-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="Mín. 4 caracteres (letras ou números)"
                        className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pr-9 pl-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-mq-muted hover:text-mq-gold"
                      >
                        {showPassword ? (
                          <EyeOff size={14} aria-hidden="true" />
                        ) : (
                          <Eye size={14} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    <p className="mt-1 text-[11px] leading-tight text-mq-muted">
                      Mínimo 4 caracteres — só números, só letras ou combinados.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="prereg-confirm-password"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Confirmar senha
                    </label>
                    <input
                      id="prereg-confirm-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      placeholder="Repita a senha"
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-2 rounded-lg border border-mq-border bg-mq-black p-3">
                  <div className="flex items-start gap-2.5">
                    <input
                      id="prereg-consent"
                      data-testid="prereg-lgpd-checkbox"
                      type="checkbox"
                      checked={consentGiven}
                      onChange={(event) => setConsentGiven(event.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#D4AF55]"
                    />
                    <div className="text-[11px] leading-relaxed text-mq-muted">
                      <label htmlFor="prereg-consent" className="cursor-pointer">
                        Li e aceito o{' '}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setLegalModalTab('lgpd');
                          setLegalModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1 font-semibold text-mq-gold underline underline-offset-2 hover:opacity-85"
                      >
                        <FileText size={11} aria-hidden="true" />
                        <span>Termo de Consentimento da LGPD</span>
                      </button>
                      .
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5 border-t border-mq-border/60 pt-2">
                    <input
                      id="prereg-privacy-consent"
                      data-testid="prereg-privacy-checkbox"
                      type="checkbox"
                      checked={privacyAccepted}
                      onChange={(event) => setPrivacyAccepted(event.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#D4AF55]"
                    />
                    <div className="text-[11px] leading-relaxed text-mq-muted">
                      <label
                        htmlFor="prereg-privacy-consent"
                        className="cursor-pointer"
                      >
                        Li e aceito a{' '}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setLegalModalTab('privacy');
                          setLegalModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1 font-semibold text-mq-gold underline underline-offset-2 hover:opacity-85"
                      >
                        <FileText size={11} aria-hidden="true" />
                        <span>Política de Privacidade e Termos de Uso</span>
                      </button>
                      .
                    </div>
                  </div>
                </div>
              </div>

              <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-mq-border bg-mq-black px-5 py-3">
                <span className="inline-flex items-center gap-1 text-[11px] text-mq-muted">
                  <Lock size={12} className="text-mq-gold" aria-hidden="true" />
                  Link de uso único
                </span>

                <button
                  type="submit"
                  disabled={submitting || !consentGiven || !privacyAccepted}
                  data-testid="pre-reg-submit-btn"
                  className="inline-flex min-h-[42px] items-center justify-center rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? 'Concluindo cadastro...' : 'Concluir cadastro'}
                </button>
              </footer>
            </form>
          </div>
        )}
      </main>

      <LegalDocumentsModal
        isOpen={legalModalOpen}
        initialTab={legalModalTab}
        legacyTerms={terms}
        legacyLoading={termsLoading}
        onClose={() => setLegalModalOpen(false)}
        onAcceptCurrentTab={(tab) => {
          if (tab === 'lgpd') setConsentGiven(true);
          if (tab === 'privacy') setPrivacyAccepted(true);
        }}
      />
    </div>
  );
}
