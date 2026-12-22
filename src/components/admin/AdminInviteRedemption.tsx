import { useEffect, useState, type FormEvent } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { useMandatoryPushGate } from '../../hooks/useMandatoryPushGate';
import { bootstrapSupabaseClient, getSupabaseClient } from '../../lib/supabase';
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
  ADMIN_PERMISSION_LABELS,
  getEnabledPermissionModules,
  normalizeAdminPermissions,
  type AdminPermissions,
} from '../../utils/adminPermissions';
import {
  acceptPublicAdminInvite,
  validatePublicAdminInviteToken,
} from '../../services/adminTeamService';
import {
  getAdminRoleLabel,
  getWelcomeLabel,
} from '../../utils/genderLabels';
import { PushPermissionGateCard } from '../auth/PushPermissionGateCard';
import { BrandLogo } from '../brand/BrandLogo';

/** Contrato de rotas públicas de validação e aceite do convite administrativo. */
const PUBLIC_ADMIN_INVITE_ENDPOINTS = {
  validate: '/api/admin/admin_invite_validate',
  accept: '/api/admin/admin_invite_accept',
} as const;
void PUBLIC_ADMIN_INVITE_ENDPOINTS;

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
  readonly onNavigateToLogin: (prefillEmail?: string) => void;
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

  const [fullName, setFullName] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  const pushGate = useMandatoryPushGate();
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [activated, setActivated] = useState<boolean>(false);
  const [autoSignedIn, setAutoSignedIn] = useState<boolean>(false);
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
          const previewParams = new URLSearchParams(window.location.search);
          const previewName =
            previewParams.get('previewName')?.trim() || 'Beatriz Oliveira';
          const previewEmail =
            previewParams.get('previewEmail')?.trim() ||
            `${previewName.toLowerCase().split(/\s+/)[0] || 'equipe'}.admin@mqdesigner.com`;
          const mockInvite: VerifiedInviteData = {
            code: 'ADM-1001',
            name: previewName,
            email: previewEmail,
            phone: '69999994321',
            accessLevel: 'custom',
            permissions: normalizeAdminPermissions('custom', {
              dashboard: true,
              appointments: true,
              clients: true,
            }),
            expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
          };
          setInvite(mockInvite);
          setFullName(mockInvite.name);
          setPhone(formatPhone(mockInvite.phone ?? ''));
          setVerifying(false);
        }
        return;
      }

      try {
        const result = await validatePublicAdminInviteToken(token);
        if (!active) return;

        if (!result.valid || !result.invite) {
          setBlockReason(
            result.error ??
              'Este link de convite não é válido. Solicite um novo convite à proprietária.',
          );
          setVerifying(false);
          return;
        }

        setInvite(result.invite);
        setFullName(result.invite.name);
        if (result.invite.phone) {
          setPhone(formatPhone(result.invite.phone));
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

    const trimmedName = fullName.trim() || invite.name;
    if (trimmedName.length < 3) {
      setErrorMessage('Informe seu nome completo para concluir a ativação.');
      return;
    }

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
      await acceptPublicAdminInvite({
        token,
        password,
        phone: phoneDigits || null,
        fullName: trimmedName,
      });

      // Tenta autenticação direta via Supabase Auth para entrar já logado respeitando as permissões
      let signedInDirectly = false;
      try {
        const sbClient =
          getSupabaseClient() ?? (await bootstrapSupabaseClient());
        if (sbClient) {
          const { error: signInError } = await sbClient.auth.signInWithPassword(
            {
              email: invite.email.trim().toLowerCase(),
              password,
            },
          );
          if (!signInError) {
            signedInDirectly = true;
          }
        }
      } catch {
        // Fallback suave para tela de login do administrador
      }

      setAutoSignedIn(signedInDirectly);
      setActivated(true);
      if (signedInDirectly && typeof window !== 'undefined') {
        window.setTimeout(() => {
          window.location.assign('/');
        }, 1200);
      }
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

  const unlockedModules = invite
    ? getEnabledPermissionModules(invite.permissions)
    : [];
  const resolvedInviteName = (fullName.trim() || invite?.name || '').trim();
  const inviteWelcome = getWelcomeLabel(resolvedInviteName);
  const inviteRoleLabel = getAdminRoleLabel('admin', resolvedInviteName);
  const firstInviteName = resolvedInviteName.split(/\s+/)[0] || '';

  return (
    <div
      data-testid="admin-invite-redemption-screen"
      className="fixed inset-0 flex h-[100dvh] max-h-[100dvh] w-full flex-col items-center justify-center overflow-hidden bg-mq-black px-3 pt-[calc(var(--safe-top)+12px)] pb-[calc(var(--safe-bottom)+12px)] text-mq-white sm:p-5"
    >
      <div className="mq-scroll-isolated flex max-h-full w-full max-w-md flex-col overflow-y-auto rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl">
        <header className="flex shrink-0 flex-col items-center border-b border-mq-border bg-mq-black px-4 py-3.5 text-center sm:px-6 sm:py-4">
          <BrandLogo size="md" className="!h-14 !w-14 sm:!h-16 sm:!w-16" />
          <p
            data-testid="invite-redemption-role-heading"
            className="mt-2 text-[10px] font-medium tracking-[0.2em] text-mq-gold uppercase"
          >
            {invite && firstInviteName
              ? `${inviteWelcome}, ${firstInviteName} · ${inviteRoleLabel}`
              : 'Ativação de Convite Administrativo'}
          </p>
          <h1 className="mt-0.5 text-lg font-semibold text-mq-white sm:text-xl">
            Mariane Quintiliano
          </h1>
        </header>

        <div className="px-4 py-3.5 sm:px-6 sm:py-5">
          {verifying && (
            <div className="space-y-3 py-4" aria-busy="true">
              <div className="h-24 animate-pulse rounded-lg border border-mq-border bg-mq-black/80" />
              <div className="h-10 animate-pulse rounded-lg border border-mq-border bg-mq-black/70" />
              <div className="h-10 animate-pulse rounded-lg border border-mq-border bg-mq-black/70" />
              <p className="text-center text-xs text-mq-muted">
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
                onClick={() => onNavigateToLogin()}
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
                {autoSignedIn
                  ? 'Acesso validado com sucesso. Redirecionando para o painel administrativo conforme seus módulos liberados...'
                  : 'Sua conta já está ativa com o e-mail confirmado. Acesse o painel administrativo com seu e-mail e sua nova senha.'}
              </p>
              <button
                type="button"
                onClick={() => {
                  if (autoSignedIn && typeof window !== 'undefined') {
                    window.location.assign('/');
                    return;
                  }
                  onNavigateToLogin(invite?.email);
                }}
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
                    <ShieldCheck
                      size={14}
                      className="text-mq-gold"
                      aria-hidden="true"
                    />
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
                    <dt className="text-mq-muted">E-mail oficial</dt>
                    <dd className="truncate font-medium text-mq-white">
                      {invite.email}
                    </dd>
                  </div>
                </dl>

                <div className="mt-2.5 border-t border-mq-border pt-2">
                  <p className="text-[11px] font-medium text-mq-muted">
                    Acessos liberados
                  </p>
                  {invite.accessLevel === 'full' ? (
                    <span className="mt-1 inline-flex rounded-md border border-mq-gold/55 bg-mq-gold/15 px-2 py-0.5 text-[11px] font-semibold text-mq-gold">
                      Acesso total a todos os módulos
                    </span>
                  ) : (
                    <div
                      data-testid="invite-unlocked-modules"
                      className="mt-1.5 flex flex-wrap gap-1"
                    >
                      {unlockedModules.map((mod) => (
                        <span
                          key={mod.key}
                          className="rounded border border-mq-gold/40 bg-mq-charcoal px-2 py-0.5 text-[10.5px] font-medium text-mq-white"
                        >
                          {ADMIN_PERMISSION_LABELS[mod.key]}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <p className="mt-2 text-[11px] leading-snug text-mq-muted">
                  Nenhum CPF é necessário neste passo. O e-mail acima já está
                  confirmado para você: basta confirmar seus dados e criar sua
                  senha pessoal.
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
                  <AlertCircle
                    size={14}
                    className="shrink-0 text-red-300"
                    aria-hidden="true"
                  />
                  <span>{errorMessage}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="invite-accept-fullname"
                  className="block text-xs font-medium text-mq-white"
                >
                  Confirme seu nome completo
                </label>
                <input
                  id="invite-accept-fullname"
                  type="text"
                  required
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  placeholder="Nome e sobrenome"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="invite-accept-phone"
                  className="block text-xs font-medium text-mq-white"
                >
                  Telefone (opcional)
                </label>
                <input
                  id="invite-accept-phone"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(event) =>
                    setPhone(formatPhone(event.target.value))
                  }
                  placeholder="(69) 99999-9999"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="invite-accept-password"
                  className="block text-xs font-medium text-mq-white"
                >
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
                  htmlFor="invite-accept-confirm"
                  className="block text-xs font-medium text-mq-white"
                >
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
                aria-label="Ativar conta administrativa"
                className="flex h-11 w-full items-center justify-center rounded-lg bg-mq-gold px-5 text-sm font-bold whitespace-nowrap text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting
                  ? 'Ativando conta...'
                  : `Ativar conta de ${inviteRoleLabel}`}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
