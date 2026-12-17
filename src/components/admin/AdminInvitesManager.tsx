import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  UserPlus,
  XCircle,
} from 'lucide-react';
import {
  bootstrapSupabaseClient,
  getSupabaseClient,
  supabase,
} from '../../lib/supabase';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import type { InvitationStatus, UserRole } from '../../types/database';
import { extractApiErrorMessage, readApiJsonSafe } from '../../utils/apiError';
import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  stripDigits,
} from '../../utils/validators';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';

const ADMIN_INVITES_CACHE_KEY = 'admin:team:invites';

export interface AdminUserInfo {
  readonly id: string;
  readonly role: Extract<UserRole, 'owner' | 'admin'>;
  readonly fullName: string;
  readonly email: string;
}

interface InvitationItem {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly maskedCpf: string;
  readonly maskedPhone: string;
  readonly expiresAt: string;
  readonly status: InvitationStatus;
  readonly createdAt: string;
  readonly acceptedAt?: string | null;
}

interface AdminInvitesManagerProps {
  readonly admin: AdminUserInfo;
  readonly sessionToken: string | null;
}

const EXPIRATION_OPTIONS = [
  { hours: 24, label: '24 horas' },
  { hours: 48, label: '48 horas' },
  { hours: 72, label: '72 horas' },
] as const;

const STATUS_DISPLAY: Record<
  InvitationStatus,
  { readonly label: string; readonly className: string }
> = {
  pending: { label: 'Pendente', className: 'text-mq-gold' },
  accepted: { label: 'Aceito', className: 'text-emerald-400' },
  expired: { label: 'Expirado', className: 'text-mq-muted' },
  revoked: { label: 'Revogado', className: 'text-red-300' },
};

function formatDateTimePt(iso: string): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function AdminInvitesManager({
  admin,
  sessionToken,
}: AdminInvitesManagerProps) {
  const [mobilePane, setMobilePane] = useState<'create' | 'list'>('create');
  const [fullName, setFullName] = useState<string>('');
  const [cpf, setCpf] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [expiresInHours, setExpiresInHours] = useState<number>(24);
  const [cpfTouched, setCpfTouched] = useState<boolean>(false);

  const initialCachedInvites = getSmartCacheEntry<InvitationItem[]>(
    ADMIN_INVITES_CACHE_KEY,
  );
  const [invitations, setInvitations] = useState<InvitationItem[]>(
    () => initialCachedInvites?.data ?? [],
  );
  const [loadingList, setLoadingList] = useState<boolean>(
    () => !initialCachedInvites && admin.role === 'owner',
  );
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success' | 'info';
    readonly message: string;
  } | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));

  const resolveAuthHeaders = useCallback(async (): Promise<
    Record<string, string>
  > => {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (sessionToken) {
      headers.Authorization = `Bearer ${sessionToken}`;
      return headers;
    }
    const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
    if (client) {
      const { data } = await client.auth.getSession();
      let accessToken = data.session?.access_token ?? null;
      const expiresAt = data.session?.expires_at ?? 0;
      const nowSec = Math.floor(Date.now() / 1000);
      if (accessToken && expiresAt > 0 && expiresAt - nowSec < 60) {
        const refreshed = await client.auth.refreshSession().catch(() => null);
        if (refreshed?.data.session?.access_token) {
          accessToken = refreshed.data.session.access_token;
        }
      }
      if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
      }
    }
    return headers;
  }, [sessionToken]);

  const loadInvitations = useCallback(async (silent = false) => {
    if (admin.role !== 'owner') return;
    if (!sessionToken && !supabase) {
      setInvitations([]);
      setLoadingList(false);
      return;
    }
    if (!silent) setLoadingList(true);
    try {
      const headers = await resolveAuthHeaders();
      const response = await fetch('/api/admin/invites', {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      });
      const data = (await response.json()) as {
        invitations?: InvitationItem[];
        error?: string;
      };
      if (response.ok && Array.isArray(data.invitations)) {
        setInvitations(data.invitations);
        setSmartCache(ADMIN_INVITES_CACHE_KEY, data.invitations);
      }
    } finally {
      setLoadingList(false);
    }
  }, [admin.role, resolveAuthHeaders, sessionToken]);

  useEffect(() => {
    const cached = getSmartCacheEntry<InvitationItem[]>(ADMIN_INVITES_CACHE_KEY);
    if (cached && !cached.stale) {
      setLoadingList(false);
      return;
    }
    void loadInvitations(Boolean(cached));
  }, [loadInvitations]);

  if (admin.role !== 'owner') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4 lg:p-6">
        <div className="w-full max-w-lg rounded-xl border border-mq-gold/40 bg-mq-charcoal p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg border border-mq-gold/40 bg-mq-black text-mq-gold">
            <ShieldAlert size={22} aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-xl font-semibold text-mq-white">
            Acesso Exclusivo da Proprietária
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-mq-muted">
            O módulo de emissão e revogação de convites administrativos é
            restrito exclusivamente ao perfil de proprietária.
          </p>
        </div>
      </div>
    );
  }

  const cpfDigitsCount = stripDigits(cpf).length;
  const cpfHasError =
    (cpfTouched && cpfDigitsCount > 0 && !isValidCpf(cpf)) ||
    (cpfDigitsCount === 11 && !isValidCpf(cpf));

  const handleCreateInvite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);
    setCpfTouched(true);

    if (fullName.trim().length < 3) {
      setFeedback({
        type: 'error',
        message: 'Informe o nome completo da nova colaboradora.',
      });
      return;
    }
    if (!isValidCpf(cpf)) {
      setFeedback({
        type: 'error',
        message: 'CPF inválido. Confira os dígitos verificadores.',
      });
      return;
    }
    if (!isValidEmail(email)) {
      setFeedback({
        type: 'error',
        message: 'Informe um e-mail válido para envio do convite.',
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

    setSubmitting(true);
    try {
      const authHeaders = await resolveAuthHeaders();
      const response = await fetch('/api/admin/create-invite', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: fullName.trim(),
          cpf,
          email: email.trim().toLowerCase(),
          phone,
          expiresInHours,
        }),
      });

      const data = await readApiJsonSafe<{
        ok?: boolean;
        emailSent?: boolean;
        warning?: string;
        error?: unknown;
      }>(response);

      if (!response.ok || !data?.ok) {
        setFeedback({
          type: 'error',
          message: extractApiErrorMessage(
            data,
            'Não foi possível criar o convite administrativo.',
          ),
        });
        return;
      }

      setFullName('');
      setCpf('');
      setEmail('');
      setPhone('');
      setCpfTouched(false);

      setFeedback({
        type: data.warning ? 'info' : 'success',
        message:
          data.warning ??
          `Convite exclusivo enviado com validade de ${expiresInHours}h via Gmail SMTP.`,
      });

      await loadInvitations();
    } catch {
      setFeedback({
        type: 'error',
        message: 'Erro de comunicação com o servidor ao criar o convite.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeInvite = async (invitationId: string) => {
    setRevokingId(invitationId);
    setFeedback(null);
    try {
      const authHeaders = await resolveAuthHeaders();
      const response = await fetch('/api/admin/revoke-invite', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ invitationId }),
      });

      const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(
        response,
      );
      if (!response.ok || !data?.ok) {
        setFeedback({
          type: 'error',
          message: extractApiErrorMessage(
            data,
            'Não foi possível revogar o convite.',
          ),
        });
        return;
      }

      setFeedback({
        type: 'success',
        message: 'Convite revogado com sucesso.',
      });
      await loadInvitations();
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:p-4 lg:p-5">
      {/* Alternador Mobile para preservar 100dvh sem scroll */}
      <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2 lg:hidden">
        <div
          role="tablist"
          aria-label="Seções de convites"
          className="flex flex-1 rounded-lg border border-mq-border bg-mq-charcoal p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'create'}
            onClick={() => setMobilePane('create')}
            className={`h-9 flex-1 rounded-md px-3 text-xs font-semibold whitespace-nowrap ${
              mobilePane === 'create'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted'
            }`}
          >
            Novo Convite
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'list'}
            onClick={() => setMobilePane('list')}
            className={`h-9 flex-1 rounded-md px-3 text-xs font-semibold whitespace-nowrap ${
              mobilePane === 'list'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted'
            }`}
          >
            Convites ({invitations.length})
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden lg:grid-cols-12">
        {/* Formulário de Emissão de Convite */}
        <section
          className={`min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal lg:col-span-5 lg:flex ${
            mobilePane === 'create' ? 'flex' : 'hidden'
          }`}
        >
          <header className="flex shrink-0 items-center gap-2.5 border-b border-mq-border px-4 py-3">
            <UserPlus size={16} className="text-mq-gold" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-mq-white lg:text-base">
                Convidar Nova Administradora
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                Link exclusivo assinado com expiração programada.
              </p>
            </div>
          </header>

          <form
            onSubmit={(event) => {
              void handleCreateInvite(event);
            }}
            noValidate
            className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden px-4 py-3"
          >
            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2.5 pr-0.5">
              {feedback && (
                <div
                  role="alert"
                  className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${
                    feedback.type === 'error'
                      ? 'border-red-400/50 bg-red-950/40 text-red-200'
                      : feedback.type === 'success'
                        ? 'border-mq-gold/60 bg-mq-gold/10 text-mq-white'
                        : 'border-mq-border bg-mq-black text-mq-white/90'
                  }`}
                >
                  {feedback.type === 'error' ? (
                    <AlertCircle
                      size={14}
                      className="shrink-0 text-red-300"
                      aria-hidden="true"
                    />
                  ) : (
                    <CheckCircle2
                      size={14}
                      className="shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate">{feedback.message}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="invite-fullname"
                  className="block text-xs font-medium text-mq-white"
                >
                  Nome completo da colaboradora
                </label>
                <input
                  id="invite-fullname"
                  type="text"
                  required
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  placeholder="Nome e sobrenome"
                  className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none lg:h-10 lg:text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="invite-cpf"
                    className="block text-xs font-medium text-mq-white"
                  >
                    CPF
                  </label>
                  <input
                    id="invite-cpf"
                    type="text"
                    inputMode="numeric"
                    required
                    value={cpf}
                    onChange={(event) => setCpf(formatCpf(event.target.value))}
                    onBlur={() => setCpfTouched(true)}
                    placeholder="000.000.000-00"
                    aria-invalid={cpfHasError}
                    className={`mt-1 h-9 w-full rounded-lg border bg-mq-black px-2.5 font-mono text-xs text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:outline-none lg:h-10 lg:px-3 ${
                      cpfHasError
                        ? 'border-red-400'
                        : 'border-mq-border focus:border-mq-gold'
                    }`}
                  />
                  {cpfHasError && (
                    <p className="mt-0.5 text-[10px] text-red-300">
                      CPF inválido.
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="invite-phone"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Telefone
                  </label>
                  <input
                    id="invite-phone"
                    type="tel"
                    inputMode="tel"
                    required
                    value={phone}
                    onChange={(event) =>
                      setPhone(formatPhone(event.target.value))
                    }
                    placeholder="(69) 99999-9999"
                    className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none lg:h-10 lg:px-3"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="invite-email"
                  className="block text-xs font-medium text-mq-white"
                >
                  E-mail corporativo
                </label>
                <input
                  id="invite-email"
                  type="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="colaboradora@estudio.com"
                  className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none lg:h-10 lg:text-sm"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-mq-white">
                  Validade do convite
                </span>
                <div className="mt-1 grid grid-cols-3 gap-1.5">
                  {EXPIRATION_OPTIONS.map((opt) => {
                    const selected = expiresInHours === opt.hours;
                    return (
                      <button
                        key={opt.hours}
                        type="button"
                        onClick={() => setExpiresInHours(opt.hours)}
                        className={`inline-flex h-9 items-center justify-center gap-1 rounded-lg border text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                          selected
                            ? 'border-mq-gold bg-mq-gold text-mq-black'
                            : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                        }`}
                      >
                        <Clock size={12} aria-hidden="true" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-10 w-full shrink-0 items-center justify-center rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 disabled:opacity-60 whitespace-nowrap lg:text-sm"
            >
              {submitting ? 'Enviando convite...' : 'Gerar e enviar convite'}
            </button>
          </form>
        </section>

        {/* Lista de Convites Emitidos com rolagem interna isolada */}
        <section
          className={`min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal lg:col-span-7 lg:flex ${
            mobilePane === 'list' ? 'flex' : 'hidden'
          }`}
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border px-4 py-3">
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-mq-white lg:text-base">
                Histórico de Convites Temporários
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                Convites vencidos são bloqueados automaticamente.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void loadInvitations();
              }}
              disabled={loadingList}
              aria-label="Atualizar lista de convites"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold"
            >
              <RefreshCw
                size={14}
                className={loadingList ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
          </header>

          <div className="mq-scroll-isolated min-h-0 flex-1 divide-y divide-mq-border px-4">
            {loadingList && invitations.length === 0 ? (
              <div className="flex h-full min-h-[140px] items-center justify-center">
                <p className="text-sm text-mq-muted">Carregando convites...</p>
              </div>
            ) : invitations.length === 0 ? (
              <div className="flex h-full min-h-[140px] items-center justify-center">
                <p className="text-center text-xs text-mq-muted">
                  Nenhum convite administrativo emitido até o momento.
                </p>
              </div>
            ) : (
              invitations.map((item) => {
                const statusInfo = STATUS_DISPLAY[item.status];
                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-center gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex items-baseline gap-2.5">
                        <p className="truncate text-sm font-semibold text-mq-white">
                          {item.fullName}
                        </p>
                        <span
                          className={`shrink-0 text-xs font-semibold ${statusInfo.className}`}
                        >
                          {statusInfo.label}
                        </span>
                      </div>
                      <p className="truncate font-mono text-xs text-mq-muted">
                        {item.email}
                      </p>
                      <p className="truncate font-mono text-[11px] text-mq-muted tabular-nums">
                        CPF {item.maskedCpf} · Tel {item.maskedPhone} · Expira:{' '}
                        {formatDateTimePt(item.expiresAt)}
                      </p>
                    </div>

                    {item.status === 'pending' && (
                      <button
                        type="button"
                        disabled={revokingId === item.id}
                        onClick={() => {
                          void handleRevokeInvite(item.id);
                        }}
                        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-red-400/40 px-3 text-xs font-semibold text-red-200 transition-colors duration-150 hover:bg-red-950/50 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <XCircle size={13} aria-hidden="true" />
                        <span>
                          {revokingId === item.id ? 'Revogando...' : 'Revogar'}
                        </span>
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
