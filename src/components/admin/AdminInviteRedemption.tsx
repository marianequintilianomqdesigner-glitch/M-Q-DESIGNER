import { useEffect, useState, type FormEvent } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { useMandatoryPushGate } from '../../hooks/useMandatoryPushGate';
import { getSupabaseClient } from '../../lib/supabase';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  formatPhone,
  stripDigits,
  validatePasswordStrength,
} from '../../utils/validators';
import {
  ADMIN_PERMISSION_KEYS,
  ADMIN_PERMISSION_LABELS,
  normalizeAdminPermissions,
  type AdminPermissions,
} from '../../types/adminPermissions';
import { PushPermissionGateCard } from '../auth/PushPermissionGateCard';
import { BrandLogo } from '../brand/BrandLogo';

interface VerifiedInviteData {
  readonly code: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string | null;
  readonly accessLevel: string;
  readonly permissions: AdminPermissions;
  readonly expiresAt: string | null;
}

interface AdminInviteRedemptionProps {
  readonly portalBasePath: string;
  readonly onNavigateToLogin: () => void;
}

function formatExpiryPt(iso: string | null): string {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function AdminInviteRedemption({
  onNavigateToLogin,
}: AdminInviteRedemptionProps) {
  const [token] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('token')?.trim() ?? '';
  });

  const isDevPreview =
    token === 'preview-admin-invite' &&
    typeof window !== 'undefined' &&
    import.meta.env.DEV &&
    !getSupabaseClient();

  const [verifying, setVerifying] = useState<boolean>(true);
  const [invite, setInvite] = useState<VerifiedInviteData | null>(null);
  const [blockReason, setBlockReason] = useState<string | null>(null);

  const [phone, setPhone] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  const pushGate = useMandatoryPushGate();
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

      if (isDevPreview) {
        if (active) {
          setInvite({
            code: 'ADM-1001',
            name: 'Beatriz Oliveira',
            email: 'beatriz.admin@mqdesigner.com',
            phone: '69999994321',
            accessLevel: 'custom',
            permissions: normalizeAdminPermissions('custom', {
              dashboard: true,
              clients: true,
            }),
            expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
          });
          setVerifying(false);
        }
        return;
      }

      try {
        const response = await fetch(
          `/api/admin/admin_invite_validate?token=${encodeURIComponent(token)}`,
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
          },
        );
        const data = (await response.json()) as {
          valid?: boolean;
          invite?: {
            code?: string;
            name?: string;
            email?: string;
            phone?: string | null;
            accessLevel?: string;
            permissions?: AdminPermissions;
            expiresAt?: string | null;
          };
          error?: string;
        };

        if (!active) return;

        if (!response.ok || !data.valid || !data.invite) {
          setBlockReason(
            data.error ??
              'Este link de convite não é válido. Solicite um novo convite à proprietária.',
          );
          setVerifying(false);
          return;
        }

        const accessLevel = data.invite.accessLevel ?? 'custom';
        setInvite({
          code: data.invite.code ?? '',
          name: data.invite.name ?? '',
          email: data.invite.email ?? '',
          phone: data.invite.phone ?? null,
          accessLevel,
          permissions: normalizeAdminPermissions(
            accessLevel,
            data.invite.permissions ?? null,
          ),
          expiresAt: data.invite.expiresAt ?? null,
        });
        if (data.invite.phone) {
          setPhone(formatPhone(data.invite.phone));
        }
        setVerifying(false);
      } catch {
        if (active) {
          setBlockReason(
            'Não foi possível validar o convite agora. Verifique sua conexão e tente novamente em instantes.',
          );
          setVerifying(false);
        }
      }
    };

    void verifyToken();
    return () => {
      active = false;
    };
  }, [token, isDevPreview]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!invite) return;

    const pwdCheck = validatePasswordStrength(password);
    if (!pwdCheck.valid) {
      setErrorMessage(pwdCheck.reason ?? 'Senha pessoal inválida.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('As senhas não conferem. Confira e tente novamente.');
      return;
    }
    const phoneDigits = stripDigits(phone);
    if (phoneDigits && phoneDigits.length !== 10 && phoneDigits.length !== 11) {
      setErrorMessage('Telefone inválido. Inclua DDD ou DDI.');
      return;
    }
    if (!pushGate.guardAction()) {
      return;
    }

    if (isDevPreview) {
      setActivated(true);
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch('/api/admin/admin_invite_accept', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          token,
          password,
          phone: phoneDigits || null,
        }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
      };
      if (!response.ok || data.ok !== true) {
        throw new Error(
          data.error ?? 'Não foi possível concluir o cadastro administrativo.',
        );
      }
      setActivated(true);
    } catch (submitError) {
      setErrorMessage(
        submitError instanceof Error
          ? submitError.message
          : 'Não foi possível concluir o cadastro administrativo.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const accessSummary = invite
    ? invite.accessLevel === 'full'
      ? 'Acesso total a todos os módulos'
      : ADMIN_PERMISSION_KEYS.filter((key) => invite.permissions[key])
          .map((key) => ADMIN_PERMISSION_LABELS[key])
          .join(' · ') || 'Acesso personalizado'
    : '';

  return (
    <div className="fixed inset-0 flex h-[100dvh] max-h-[100dvh] w-full flex-col items-center justify-center overflow-hidden bg-mq-black p-3 text-mq-white sm:p-5">
      <div className="mq-scroll-isolated flex max-h-full w-full max-w-md flex-col overflow-y-auto rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl">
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
                Sua conta já está ativa com o e-mail confirmado. Faça login no
                portal administrativo com seu e-mail e sua nova senha.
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
              className="space-y-2.5 sm:space-y-3"
            >
              <div className="rounded-lg border border-mq-gold/50 bg-mq-black px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-xs font-bold text-mq-white">
                    <ShieldCheck size={14} className="text-mq-gold" aria-hidden="true" />
                    Convite {invite.code || 'ADM-——'}
                  </p>
                  {invite.expiresAt && (
                    <span className="text-[11px] text-mq-muted">
                      até {formatExpiryPt(invite.expiresAt)}
                    </span>
                  )}
                </div>
                <dl className="mt-2 space-y-1 text-xs">
                  <div className="flex justify-between gap-3">
                    <dt className="text-mq-muted">Nome</dt>
                    <dd className="truncate font-medium text-mq-white">{invite.name}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-mq-muted">E-mail</dt>
                    <dd className="truncate font-medium text-mq-white">{invite.email}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="shrink-0 text-mq-muted">Seu acesso</dt>
                    <dd className="truncate text-right font-medium text-mq-gold">{accessSummary}</dd>
                  </div>
                </dl>
                <p className="mt-2 text-[11px] leading-snug text-mq-muted">
                  Nenhum CPF é necessário neste passo. O e-mail acima já está
                  confirmado para você: basta criar sua senha pessoal.
                </p>
              </div>

              <PushPermissionGateCard
                gate={pushGate}
                contextLabel="obrigatório para ativar a conta"
              />

              {errorMessage && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  <AlertCircle size={14} className="shrink-0 text-red-300" aria-hidden="true" />
                  <span>{errorMessage}</span>
                </div>
              )}

              <div>
                <label htmlFor="invite-accept-phone" className="block text-xs font-medium text-mq-white">
                  Telefone (opcional)
                </label>
                <input
                  id="invite-accept-phone"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(event) => setPhone(formatPhone(event.target.value))}
                  placeholder="(69) 99999-9999"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="invite-accept-password" className="block text-xs font-medium text-mq-white">
                  Crie sua senha pessoal
                </label>
                <div className="relative mt-1">
                  <KeyRound
                    size={15}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="invite-accept-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="Mínimo 8 caracteres, letras e números"
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pr-10 pl-9 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute top-1/2 right-2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-mq-muted transition-colors hover:text-mq-gold"
                  >
                    {showPassword ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="invite-accept-confirm" className="block text-xs font-medium text-mq-white">
                  Confirme sua senha
                </label>
                <input
                  id="invite-accept-confirm"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Repita a senha criada"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="flex h-11 w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-bold whitespace-nowrap text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? 'Ativando conta...' : 'Ativar conta administrativa'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
