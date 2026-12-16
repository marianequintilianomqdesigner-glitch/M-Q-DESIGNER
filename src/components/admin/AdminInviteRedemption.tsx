import { useEffect, useState, type FormEvent } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { useMandatoryPushGate } from '../../hooks/useMandatoryPushGate';
import { getSupabaseClient } from '../../lib/supabase';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidPhone,
  validatePasswordStrength,
} from '../../utils/validators';
import { PushPermissionGateCard } from '../auth/PushPermissionGateCard';
import { BrandLogo } from '../brand/BrandLogo';

interface VerifiedInviteData {
  readonly fullName: string;
  readonly email: string;
  readonly maskedCpf: string;
  readonly maskedPhone: string;
  readonly expiresAt: string;
}

interface AdminInviteRedemptionProps {
  readonly portalBasePath: string;
  readonly onNavigateToLogin: () => void;
}

export function AdminInviteRedemption({
  onNavigateToLogin,
}: AdminInviteRedemptionProps) {
  const [token] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('token')?.trim() ?? '';
  });

  const [verifying, setVerifying] = useState<boolean>(true);
  const [invite, setInvite] = useState<VerifiedInviteData | null>(null);
  const [blockReason, setBlockReason] = useState<string | null>(null);

  const [cpf, setCpf] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  const pushGate = useMandatoryPushGate();
  const [step, setStep] = useState<1 | 2>(1);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [activated, setActivated] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useAutoDismiss(errorMessage, () => setErrorMessage(null), 6000);

  useEffect(() => {
    let active = true;

    const verifyToken = async () => {
      if (!token) {
        setBlockReason(
          'Nenhum token de convite foi localizado na URL. Solicite um link válido à proprietária.',
        );
        setVerifying(false);
        return;
      }

      if (
        import.meta.env.DEV &&
        !getSupabaseClient() &&
        token === 'preview-admin-invite'
      ) {
        if (active) {
          setInvite({
            fullName: 'Beatriz Oliveira',
            email: 'beatriz.admin@mqdesigner.com',
            maskedCpf: '***.456.789-**',
            maskedPhone: '(69) 9****-4321',
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          });
          setVerifying(false);
        }
        return;
      }

      try {
        const response = await fetch(
          `/api/admin/verify-invite?token=${encodeURIComponent(token)}`,
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
          },
        );
        const data = (await response.json()) as {
          valid?: boolean;
          invitation?: VerifiedInviteData;
          error?: string;
        };

        if (!active) return;

        if (!response.ok || !data.valid || !data.invitation) {
          setBlockReason(
            data.error ??
              'Convite inválido ou expirado. Cadastros retroativos são bloqueados.',
          );
          return;
        }

        setInvite(data.invitation);
      } catch {
        if (active) {
          setBlockReason(
            'Não foi possível validar este convite junto ao servidor no momento.',
          );
        }
      } finally {
        if (active) {
          setVerifying(false);
        }
      }
    };

    void verifyToken();
    return () => {
      active = false;
    };
  }, [token]);

  const handleAdvanceStep = () => {
    setErrorMessage(null);
    if (!pushGate.guardAction()) {
      return;
    }
    if (!isValidCpf(cpf)) {
      setErrorMessage('Informe seu CPF completo e válido para confirmação.');
      return;
    }
    if (!isValidPhone(phone)) {
      setErrorMessage('Informe seu telefone completo para confirmação.');
      return;
    }
    setStep(2);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pushGate.guardAction()) {
      return;
    }
    if (step === 1) {
      handleAdvanceStep();
      return;
    }
    setErrorMessage(null);

    if (!isValidCpf(cpf)) {
      setStep(1);
      setErrorMessage('Informe seu CPF completo e válido para confirmação.');
      return;
    }
    if (!isValidPhone(phone)) {
      setStep(1);
      setErrorMessage('Informe seu telefone completo para confirmação.');
      return;
    }

    const pwdCheck = validatePasswordStrength(password);
    if (!pwdCheck.valid) {
      setErrorMessage(pwdCheck.reason ?? 'Senha pessoal inválida.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('A confirmação de senha não confere.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/admin/accept-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          cpf,
          phone,
          password,
        }),
      });

      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        setErrorMessage(
          data.error ?? 'Não foi possível concluir a ativação da conta.',
        );
        return;
      }

      setActivated(true);
    } catch {
      setErrorMessage(
        'Falha na comunicação com o servidor ao concluir o convite.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 flex h-[100dvh] max-h-[100dvh] w-full flex-col items-center justify-center overflow-hidden bg-mq-black p-3 text-mq-white sm:p-5">
      <div className="flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl">
        <header className="flex shrink-0 flex-col items-center border-b border-mq-border bg-mq-black px-4 py-3.5 text-center sm:px-6 sm:py-4">
          <BrandLogo size="md" className="!h-14 !w-14 sm:!h-16 sm:!w-16" />
          <p className="mt-2 text-[10px] font-medium tracking-[0.2em] text-mq-gold uppercase">
            Ativação de Convite Administrativo
          </p>
          <h1 className="mt-0.5 text-lg font-semibold text-mq-white sm:text-xl">
            Mariane Quintiliano
          </h1>
        </header>

        <div className="px-4 py-3.5 sm:px-6 sm:py-5">
          {verifying && (
            <div className="py-8 text-center">
              <p className="text-sm text-mq-muted">
                Validando autenticidade e prazo do convite...
              </p>
            </div>
          )}

          {!verifying && blockReason && (
            <div className="space-y-3 py-2 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg border border-red-400/40 bg-red-950/30 text-red-300">
                <Lock size={20} aria-hidden="true" />
              </div>
              <h2 className="text-base font-semibold text-mq-white sm:text-lg">
                Convite Indisponível
              </h2>
              <p className="text-xs leading-relaxed text-mq-muted sm:text-sm">
                {blockReason}
              </p>
              <button
                type="button"
                onClick={onNavigateToLogin}
                className="mt-1 inline-flex h-10 w-full items-center justify-center rounded-lg border border-mq-gold/60 px-5 text-sm font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap sm:h-11"
              >
                Ir para o acesso administrativo
              </button>
            </div>
          )}

          {!verifying && activated && (
            <div className="space-y-3 py-2 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg border border-mq-gold/60 bg-mq-gold/10 text-mq-gold">
                <CheckCircle2 size={22} aria-hidden="true" />
              </div>
              <h2 className="text-base font-semibold text-mq-white sm:text-lg">
                Conta Administrativa Ativada
              </h2>
              <p className="text-xs leading-relaxed text-mq-muted sm:text-sm">
                Confirme o e-mail enviado para liberar o acesso. Depois, entre
                com seu e-mail, nova senha e código 2FA.
              </p>
              <button
                type="button"
                onClick={onNavigateToLogin}
                className="mt-1 inline-flex h-10 w-full items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap sm:h-11"
              >
                Acessar Portal Administrativo
              </button>
            </div>
          )}

          {!verifying && !blockReason && !activated && invite && (
            <form
              onSubmit={(event) => {
                void handleSubmit(event);
              }}
              noValidate
              className="space-y-2 sm:space-y-2.5"
            >
              <PushPermissionGateCard
                gate={pushGate}
                contextLabel="obrigatório para ativar a conta"
              />

              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span className="text-mq-gold">
                  {step === 1
                    ? 'Passo 1 de 2 · Confirmar identidade'
                    : 'Passo 2 de 2 · Criar senha pessoal'}
                </span>
                <span className="text-mq-muted">{step}/2</span>
              </div>

              {errorMessage && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  <AlertCircle
                    size={14}
                    className="mt-0.5 shrink-0 text-red-300"
                    aria-hidden="true"
                  />
                  <span>{errorMessage}</span>
                </div>
              )}

              {step === 1 ? (
                <>
                  {/* Dados pré-cadastrados pela proprietária */}
                  <div className="rounded-lg border border-mq-border bg-mq-black p-2.5 text-[11px]">
                    <div className="flex items-center gap-1.5 font-semibold text-mq-gold">
                      <ShieldCheck size={14} aria-hidden="true" />
                      <span>Dados pré-cadastrados</span>
                    </div>
                    <dl className="mt-1.5 space-y-1">
                      <div className="flex justify-between gap-2">
                        <dt className="text-mq-muted">Nome</dt>
                        <dd className="truncate font-medium text-mq-white">
                          {invite.fullName}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-mq-muted">E-mail</dt>
                        <dd className="truncate font-mono text-mq-white">
                          {invite.email}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-mq-muted">CPF / Tel.</dt>
                        <dd className="font-mono text-mq-gold tabular-nums">
                          {invite.maskedCpf} · {invite.maskedPhone}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3">
                    <div>
                      <label
                        htmlFor="redeem-cpf"
                        className="block text-xs font-medium text-mq-white"
                      >
                        Confirme seu CPF
                      </label>
                      <input
                        id="redeem-cpf"
                        type="text"
                        inputMode="numeric"
                        required
                        value={cpf}
                        onChange={(event) => setCpf(formatCpf(event.target.value))}
                        placeholder="000.000.000-00"
                        className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white tabular-nums focus:border-mq-gold focus:outline-none sm:h-11"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="redeem-phone"
                        className="block text-xs font-medium text-mq-white"
                      >
                        Confirme seu telefone
                      </label>
                      <input
                        id="redeem-phone"
                        type="tel"
                        inputMode="tel"
                        required
                        value={phone}
                        onChange={(event) =>
                          setPhone(formatPhone(event.target.value))
                        }
                        placeholder="(69) 99999-9999"
                        className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white tabular-nums focus:border-mq-gold focus:outline-none sm:h-11"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleAdvanceStep}
                    className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap sm:h-11"
                  >
                    Continuar
                  </button>
                </>
              ) : (
                <>
                  <div>
                    <label
                      htmlFor="redeem-password"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Crie sua senha pessoal
                    </label>
                    <div className="relative mt-1">
                      <input
                        id="redeem-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="Mínimo 8 caracteres (letras e números)"
                        className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pr-10 pl-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none sm:h-11"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword ? 'Ocultar senha' : 'Mostrar senha'
                        }
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-mq-muted hover:text-mq-gold"
                      >
                        {showPassword ? (
                          <EyeOff size={15} aria-hidden="true" />
                        ) : (
                          <Eye size={15} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="redeem-confirm-password"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Confirmar senha pessoal
                    </label>
                    <input
                      id="redeem-confirm-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      placeholder="Repita a senha criada"
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none sm:h-11"
                    />
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMessage(null);
                        setStep(1);
                      }}
                      className="inline-flex h-10 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/60 sm:h-11"
                    >
                      Voltar
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="inline-flex h-10 flex-1 items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap sm:h-11"
                    >
                      {submitting ? 'Ativando acesso...' : 'Ativar conta'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
