import { useEffect, useState, type FormEvent } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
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

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);

    if (!isValidCpf(cpf)) {
      setErrorMessage('Informe seu CPF completo e válido para confirmação.');
      return;
    }
    if (!isValidPhone(phone)) {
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
    <div className="flex h-[100dvh] w-full flex-col items-center justify-center overflow-hidden bg-mq-black px-4 py-4 text-mq-white">
      <div className="flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl">
        <header className="flex shrink-0 flex-col items-center border-b border-mq-border bg-mq-black px-6 py-5 text-center">
          <BrandLogo size="lg" />
          <p className="mt-3 text-[11px] font-medium tracking-[0.22em] text-mq-gold uppercase">
            Ativação de Convite Administrativo
          </p>
          <h1 className="mt-1 text-xl font-semibold text-mq-white">
            Mariane Quintiliano
          </h1>
        </header>

        <div className="mq-scroll-isolated min-h-0 flex-1 px-6 py-5">
          {verifying && (
            <div className="py-10 text-center">
              <p className="text-sm text-mq-muted">
                Validando autenticidade e prazo do convite...
              </p>
            </div>
          )}

          {!verifying && blockReason && (
            <div className="space-y-4 py-4 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg border border-red-400/40 bg-red-950/30 text-red-300">
                <Lock size={22} aria-hidden="true" />
              </div>
              <h2 className="text-lg font-semibold text-mq-white">
                Convite Indisponível
              </h2>
              <p className="text-sm leading-relaxed text-mq-muted">
                {blockReason}
              </p>
              <button
                type="button"
                onClick={onNavigateToLogin}
                className="mt-2 inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-gold/60 px-5 text-sm font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
              >
                Ir para o acesso administrativo
              </button>
            </div>
          )}

          {!verifying && activated && (
            <div className="space-y-4 py-4 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg border border-mq-gold/60 bg-mq-gold/10 text-mq-gold">
                <CheckCircle2 size={24} aria-hidden="true" />
              </div>
              <h2 className="text-lg font-semibold text-mq-white">
                Conta Administrativa Ativada
              </h2>
              <p className="text-sm leading-relaxed text-mq-muted">
                Enviamos um código de confirmação para o seu e-mail. Confirme a
                mensagem antes de entrar: sem isso o acesso ao portal permanece
                bloqueado, mesmo com o convite já resgatado.
              </p>
              <p className="text-sm leading-relaxed text-mq-muted">
                Depois de confirmar, use seu e-mail, sua nova senha pessoal e o
                código 2FA enviado a cada acesso.
              </p>
              <button
                type="button"
                onClick={onNavigateToLogin}
                className="mt-2 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-gold px-6 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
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
              className="space-y-3.5"
            >
              {/* Dados pré-cadastrados pela proprietária */}
              <div className="rounded-lg border border-mq-border bg-mq-black p-3.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-mq-gold">
                  <ShieldCheck size={15} aria-hidden="true" />
                  <span>Dados pré-cadastrados pela proprietária</span>
                </div>
                <dl className="mt-2.5 space-y-1.5">
                  <div className="flex justify-between gap-2">
                    <dt className="text-mq-muted">Nome</dt>
                    <dd className="font-medium text-mq-white">
                      {invite.fullName}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-mq-muted">E-mail</dt>
                    <dd className="font-mono text-mq-white">{invite.email}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-mq-muted">CPF esperado</dt>
                    <dd className="font-mono text-mq-gold tabular-nums">
                      {invite.maskedCpf}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-mq-muted">Telefone esperado</dt>
                    <dd className="font-mono text-mq-white tabular-nums">
                      {invite.maskedPhone}
                    </dd>
                  </div>
                </dl>
              </div>

              {errorMessage && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2.5 text-xs text-red-200"
                >
                  <AlertCircle
                    size={15}
                    className="mt-0.5 shrink-0 text-red-300"
                    aria-hidden="true"
                  />
                  <span>{errorMessage}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                    className="mt-1 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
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
                    className="mt-1 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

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
                    className="h-11 w-full rounded-lg border border-mq-border bg-mq-black pr-11 pl-3.5 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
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
                  className="mt-1 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
              >
                {submitting
                  ? 'Ativando acesso...'
                  : 'Confirmar dados e ativar conta'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
