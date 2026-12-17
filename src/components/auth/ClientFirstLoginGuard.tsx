import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, Loader2, LogOut, RefreshCw, ShieldCheck } from 'lucide-react';
import { useMandatoryPushGate } from '../../hooks/useMandatoryPushGate';
import { getSupabaseClient } from '../../lib/supabase';
import {
  ConfirmAccessCodePage,
  type AccessCodeDeliveryMeta,
} from '../../pages/ConfirmAccessCodePage';
import {
  silentlySyncDevicePushSubscription,
  verifyDevicePushReady,
} from '../../services/pushService';
import type { UserRole } from '../../types/database';
import { getOrCreateDeviceFingerprint } from '../../utils/pushNotifications';
import {
  extractOtpFromSearch,
  peekPendingAccessCode,
} from '../../utils/accessCodeOtp';
import {
  resolveClientGateAfterRpc,
  resolveInitialClientGateState,
  type ClientAccessGateState,
} from '../../utils/authPushGatePolicy';
import { BrandLogo } from '../brand/BrandLogo';
import { PushPermissionGateCard } from './PushPermissionGateCard';

export interface ClientFirstLoginGuardProps {
  readonly userId: string;
  readonly userRole: UserRole;
  readonly userName: string;
  readonly userEmail?: string;
  /** Valor real vindo de `profiles.access_code_verified` já carregado na sessão. */
  readonly initialAccessCodeVerified?: boolean;
  readonly onAccessCodeVerified?: () => void;
  readonly onSignOut: () => Promise<void> | void;
  readonly onPhoneUpdated?: (newPhone: string) => void;
  readonly children: ReactNode;
}

interface AccessStatusRpcPayload {
  readonly ok?: boolean;
  readonly role?: string;
  readonly access_code_verified?: boolean;
  readonly email?: string | null;
  readonly device_push_registered?: boolean;
  readonly can_proceed_to_code_confirmation?: boolean;
  readonly device_fingerprint?: string | null;
}

function isPreviewAccessGateRequested(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false;
  return (
    new URLSearchParams(window.location.search).get('previewAccessGate') === '1'
  );
}

/**
 * Guarda de segurança fail-closed para entrada de Clientes:
 * - Equipe administrativa (`owner` / `admin`) usa fluxo 2FA próprio e entra direto.
 * - Cliente só acessa o painel se:
 *   1. As notificações Push estiverem ativas no dispositivo (validado uma vez por aparelho); E
 *   2. `profiles.access_code_verified === true` (ou confirmação validada em `/api/auth/verify-access-code`).
 * - NUNCA libera acesso em caso de erro de rede ou timeout (fail-closed).
 * - Quando `initialAccessCodeVerified` já foi lido do banco no login, transita em 0ms sem tela preta.
 */
export function ClientFirstLoginGuard({
  userId,
  userRole,
  userName,
  userEmail = '',
  initialAccessCodeVerified,
  onAccessCodeVerified,
  onSignOut,
  children,
}: ClientFirstLoginGuardProps) {
  const isStaff = userRole === 'owner' || userRole === 'admin';
  const client = getSupabaseClient();
  const isDevPreviewGate = !client && isPreviewAccessGateRequested();
  const pushGate = useMandatoryPushGate();

  const [gateState, setGateState] = useState<ClientAccessGateState>(() =>
    resolveInitialClientGateState({
      isStaff,
      hasSupabaseClient: Boolean(client),
      isDevPreviewGate,
      initialAccessCodeVerified,
    }),
  );
  const [dispatchingCode, setDispatchingCode] = useState<boolean>(false);
  const [deliveryMeta, setDeliveryMeta] = useState<AccessCodeDeliveryMeta | null>(
    null,
  );
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [resolvedEmail, setResolvedEmail] = useState<string>(userEmail);
  const [recheckNonce, setRecheckNonce] = useState<number>(0);

  const autoDispatchedForUserRef = useRef<string | null>(null);
  const verifiedForUserRef = useRef<string | null>(
    initialAccessCodeVerified === true ? userId : null,
  );

  useEffect(() => {
    setResolvedEmail(userEmail);
  }, [userEmail]);

  const dispatchFirstLoginCodeOnce = useCallback(
    async (targetEmail: string, isCancelled: () => boolean) => {
      const activeClient = getSupabaseClient();
      if (!activeClient) return;

      const existingUrlCode =
        typeof window !== 'undefined'
          ? extractOtpFromSearch(window.location.search)
          : null;
      const pendingCode = peekPendingAccessCode();

      if (
        typeof window !== 'undefined' &&
        !window.location.pathname.startsWith('/confirmar-acesso')
      ) {
        window.history.replaceState(null, '', '/confirmar-acesso');
      }

      // Evita gerar novo código se já existe um código vindo do link do Gmail/Push
      if (existingUrlCode?.code || pendingCode) {
        return;
      }

      if (autoDispatchedForUserRef.current === userId) {
        return;
      }
      autoDispatchedForUserRef.current = userId;
      setDispatchingCode(true);
      setDispatchError(null);

      try {
        // Garante que a inscrição Push deste aparelho esteja gravada no banco antes da checagem.
        if (
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          await silentlySyncDevicePushSubscription().catch(() => false);
        }
        if (isCancelled()) return;

        const deviceFingerprint = getOrCreateDeviceFingerprint();
        const pushCheck = await verifyDevicePushReady(deviceFingerprint);
        if (isCancelled()) return;
        if (!pushCheck.ok || !pushCheck.pushRegistered) {
          autoDispatchedForUserRef.current = null;
          setDispatchError(
            pushCheck.error ??
              'Ative as notificações Push neste aparelho para liberar o envio do código de acesso.',
          );
          return;
        }

        const { data: statusData, error: statusError } =
          await activeClient.rpc('get_my_access_verification_status', {
            p_device_fingerprint: deviceFingerprint,
          });
        if (isCancelled()) return;

        const statusPayload =
          !statusError && statusData && typeof statusData === 'object'
            ? (statusData as AccessStatusRpcPayload)
            : null;
        if (!statusPayload || statusPayload.ok !== true) {
          autoDispatchedForUserRef.current = null;
          setDispatchError(
            'Não foi possível validar a verificação do seu acesso agora. Tente novamente.',
          );
          return;
        }
        if (statusPayload.email && typeof statusPayload.email === 'string') {
          setResolvedEmail(statusPayload.email);
        }
        if (statusPayload.access_code_verified === true) {
          verifiedForUserRef.current = userId;
          onAccessCodeVerified?.();
          setGateState('verified');
          return;
        }
        if (statusPayload.can_proceed_to_code_confirmation !== true) {
          autoDispatchedForUserRef.current = null;
          setDispatchError(
            'Ative as notificações Push neste aparelho para liberar o envio do código de acesso.',
          );
          return;
        }

        const { data: sessionData } = await activeClient.auth.getSession();
        const accessToken = sessionData.session?.access_token ?? null;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (accessToken) {
          headers.Authorization = `Bearer ${accessToken}`;
        }

        const res = await fetch('/api/auth/send-access-code', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({
            email: targetEmail || userEmail,
            purpose: 'first_login',
            device_fingerprint: deviceFingerprint,
          }),
        });

        const payload = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          alreadyVerified?: boolean;
          emailSent?: boolean;
          pushSent?: number;
          maskedEmail?: string;
          message?: string;
          error?: string;
          code?: string;
        };

        if (isCancelled()) return;

        if (payload.alreadyVerified) {
          verifiedForUserRef.current = userId;
          onAccessCodeVerified?.();
          setGateState('verified');
          return;
        }

        if (!res.ok || !payload.ok) {
          setDispatchError(
            payload.error ??
              'Não foi possível enviar o código automaticamente agora. Toque em "Reenviar código".',
          );
        } else {
          setDeliveryMeta({
            emailSent: Boolean(payload.emailSent),
            pushSent: Number(payload.pushSent ?? 0),
            maskedEmail: payload.maskedEmail ?? null,
            message: payload.message ?? null,
          });
        }
      } catch {
        if (!isCancelled()) {
          setDispatchError(
            'Falha de conexão ao enviar o código. Toque em "Reenviar código".',
          );
        }
      } finally {
        if (!isCancelled()) {
          setDispatchingCode(false);
        }
      }
    },
    [onAccessCodeVerified, userEmail, userId],
  );

  useEffect(() => {
    if (isStaff) {
      setGateState('verified');
      return;
    }

    const activeClient = getSupabaseClient();
    if (!activeClient) {
      setGateState(isPreviewAccessGateRequested() ? 'needs_code' : 'verified');
      return;
    }

    if (
      verifiedForUserRef.current === userId ||
      initialAccessCodeVerified === true
    ) {
      verifiedForUserRef.current = userId;
      setGateState('verified');
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        void silentlySyncDevicePushSubscription().catch(() => false);
      }
      return;
    }

    let cancelled = false;

    // Caso o perfil já tenha confirmado que o 1º acesso está pendente (`false`),
    // abre a tela de código imediatamente em 0ms sem fazer RPC redundante nem tela preta!
    if (initialAccessCodeVerified === false && recheckNonce === 0) {
      setGateState('needs_code');
      void dispatchFirstLoginCodeOnce(userEmail, () => cancelled);
      return () => {
        cancelled = true;
      };
    }

    // Fallback seguro (quando `initialAccessCodeVerified` veio indefinido ou usuário clicou em tentar novamente)
    setGateState('checking');
    const checkingTimeout = window.setTimeout(() => {
      if (!cancelled) {
        // FAIL-CLOSED: timeout NUNCA libera o dashboard!
        setGateState((prev) =>
          prev === 'checking' ? 'verification_error' : prev,
        );
      }
    }, 6000);

    const runVerificationCheck = async () => {
      try {
        const deviceFingerprint = getOrCreateDeviceFingerprint();
        const { data, error } = await activeClient.rpc(
          'get_my_access_verification_status',
          { p_device_fingerprint: deviceFingerprint },
        );

        if (cancelled) return;
        window.clearTimeout(checkingTimeout);

        const payload =
          !error && data && typeof data === 'object'
            ? (data as AccessStatusRpcPayload)
            : null;

        if (payload?.email && typeof payload.email === 'string') {
          setResolvedEmail(payload.email);
        }

        const nextState = resolveClientGateAfterRpc({
          error: Boolean(error || !payload),
          role: payload?.role ?? null,
          accessCodeVerified: payload?.access_code_verified ?? null,
        });

        if (nextState === 'verified') {
          verifiedForUserRef.current = userId;
          onAccessCodeVerified?.();
          setGateState('verified');
          if (
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted'
          ) {
            void silentlySyncDevicePushSubscription().catch(() => false);
          }
          return;
        }

        setGateState(nextState);
        if (nextState === 'needs_code') {
          void dispatchFirstLoginCodeOnce(
            payload?.email || userEmail,
            () => cancelled,
          );
        }
      } catch {
        if (!cancelled) {
          window.clearTimeout(checkingTimeout);
          // FAIL-CLOSED: exceção NUNCA libera o dashboard!
          setGateState('verification_error');
        }
      }
    };

    void runVerificationCheck();
    return () => {
      cancelled = true;
      window.clearTimeout(checkingTimeout);
    };
  }, [
    dispatchFirstLoginCodeOnce,
    initialAccessCodeVerified,
    isStaff,
    onAccessCodeVerified,
    recheckNonce,
    userEmail,
    userId,
  ]);

  if (gateState === 'checking') {
    return (
      <div
        data-testid="access-gate-checking"
        className="safe-fullscreen flex h-[100dvh] w-full flex-col items-center justify-center gap-3 overflow-hidden bg-mq-black text-center text-mq-white"
      >
        <BrandLogo size="md" />
        <div className="flex items-center gap-2 text-xs font-medium text-mq-muted">
          <Loader2 size={15} className="animate-spin text-mq-gold" aria-hidden="true" />
          <span>Validando segurança do seu acesso...</span>
        </div>
      </div>
    );
  }

  if (gateState === 'verification_error') {
    return (
      <div
        data-testid="access-gate-error"
        className="safe-fullscreen flex h-[100dvh] w-full flex-col items-center justify-center overflow-hidden bg-mq-black text-mq-white"
      >
        <div className="w-full max-w-sm rounded-xl border border-mq-gold/50 bg-mq-charcoal p-5 text-center shadow-2xl">
          <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-amber-400/50 bg-amber-950/40 text-amber-300">
            <AlertCircle size={20} aria-hidden="true" />
          </span>
          <h1 className="mt-3 font-display text-lg font-semibold text-mq-white">
            Não foi possível validar o acesso
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-mq-muted">
            Por segurança, o painel só é liberado após confirmar a verificação da
            sua conta com o servidor.
          </p>
          <div className="mt-4 space-y-2">
            <button
              type="button"
              onClick={() => setRecheckNonce((n) => n + 1)}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Tentar novamente</span>
            </button>
            <button
              type="button"
              onClick={() => {
                void onSignOut();
              }}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-white"
            >
              <LogOut size={14} aria-hidden="true" />
              <span>Sair da conta</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (gateState === 'needs_code') {
    return (
      <ConfirmAccessCodePage
        userId={userId}
        userName={userName}
        userEmail={resolvedEmail || userEmail}
        initialDispatching={dispatchingCode}
        initialDelivery={deliveryMeta}
        initialError={dispatchError}
        previewMode={isDevPreviewGate}
        onVerified={() => {
          verifiedForUserRef.current = userId;
          if (
            typeof window !== 'undefined' &&
            window.location.pathname.startsWith('/confirmar-acesso')
          ) {
            const search = isDevPreviewGate ? '?previewRole=client' : '';
            window.history.replaceState(null, '', `/${search}`);
          }
          onAccessCodeVerified?.();
          setGateState('verified');
        }}
        onSignOut={onSignOut}
      />
    );
  }

  // Bloqueio adicional de segurança: em sessão real de cliente, só monta o painel se o Push estiver ativo neste aparelho
  if (!isStaff && Boolean(client) && !pushGate.isReady) {
    return (
      <div
        data-testid="client-push-mandatory-gate"
        className="flex h-[100dvh] max-h-[100dvh] w-full flex-col overflow-hidden bg-mq-black pb-[var(--safe-bottom)] text-mq-white"
      >
        <div aria-hidden="true" className="safe-top-strip" />
        <header className="flex min-h-12 shrink-0 items-center justify-between border-b border-mq-border bg-mq-charcoal px-4 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <BrandLogo size="sm" />
            <span className="truncate font-display text-sm font-semibold text-mq-white sm:text-base">
              Mariane Quintiliano
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              void onSignOut();
            }}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
          >
            <LogOut size={13} aria-hidden="true" />
            <span>Sair</span>
          </button>
        </header>
        <main className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
          <div className="w-full max-w-md space-y-4 rounded-xl border border-mq-gold/50 bg-mq-charcoal p-5 shadow-2xl">
            <div className="flex flex-col items-center text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-full border border-mq-gold/55 bg-mq-gold/15 text-mq-gold">
                <ShieldCheck size={22} aria-hidden="true" />
              </span>
              <h1 className="mt-2.5 font-display text-lg font-semibold text-mq-white">
                Ative as Notificações neste Aparelho
              </h1>
              <p className="mt-1 text-xs leading-snug text-mq-muted">
                Para garantir que você receba confirmações, lembretes e avisos da
                sua agenda, ative o Push uma única vez neste dispositivo.
              </p>
            </div>
            <PushPermissionGateCard
              gate={pushGate}
              contextLabel="obrigatório para liberar o painel"
            />
          </div>
        </main>
      </div>
    );
  }

  return <>{children}</>;
}
