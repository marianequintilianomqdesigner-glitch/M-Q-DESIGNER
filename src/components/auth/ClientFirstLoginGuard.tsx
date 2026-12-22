import { parseModerationStatusPayload, type ModerationNoticePayload } from '../../utils/moderationNotice';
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
  readonly onAccountModerated?: (notice: ModerationNoticePayload) => void;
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
 * - Cliente só acessa o painel após confirmação de `access_code_verified` (ou
 *   validação em `/api/auth/verify-access-code`). O Push é obrigatório quando
 *   suportado; sem Push ou no Safari iOS, o código pode ser recebido por Gmail.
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
  onAccountModerated,
  onSignOut,
  children,
}: ClientFirstLoginGuardProps) {
  const isStaff = userRole === 'owner' || userRole === 'admin';
  const client = getSupabaseClient();
  const isDevPreviewGate = !client && isPreviewAccessGateRequested();
  const pushGate = useMandatoryPushGate({ allowGmailFallback: true });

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

  const [syncingPushForCode, setSyncingPushForCode] = useState<boolean>(false);
  const [pushStepNotice, setPushStepNotice] = useState<string | null>(null);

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
        if (!pushGate.isGmailFallback) {
          const pushCheck = await verifyDevicePushReady(deviceFingerprint);
          if (isCancelled()) return;
          if (!pushCheck.ok || !pushCheck.pushRegistered) {
            autoDispatchedForUserRef.current = null;
            setPushStepNotice(
              pushCheck.error ??
                'Ative as notificações do Robô Push PWA e Gmail neste dispositivo antes de seguir para a confirmação do código.',
            );
            setGateState('needs_push');
            return;
          }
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
        if (
          !pushGate.isGmailFallback &&
          (statusPayload.can_proceed_to_code_confirmation !== true ||
            statusPayload.device_push_registered !== true)
        ) {
          autoDispatchedForUserRef.current = null;
          setPushStepNotice(
            'Ative as notificações do Robô Push PWA e Gmail neste dispositivo antes de seguir para a confirmação do código.',
          );
          setGateState('needs_push');
          return;
        }

        // Só navega para /confirmar-acesso DEPOIS de o banco confirmar Push registrado neste aparelho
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
            deviceFingerprint,
            device_fingerprint: deviceFingerprint,
            browserSupportsPush: !pushGate.isGmailFallback,
            pushSupported: !pushGate.isGmailFallback,
            isIosBrowser: pushGate.isIosSafari,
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
          moderation_status?: string;
          respectful_message?: string;
          reason?: string;
          violated_clause?: string | null;
          blocked_until?: string | null;
          remaining_days?: number | null;
        };

        if (isCancelled()) return;

        if (payload.alreadyVerified) {
          verifiedForUserRef.current = userId;
          onAccessCodeVerified?.();
          setGateState('verified');
          return;
        }

        if (res.status === 403 && payload.code === 'ACCOUNT_MODERATED') {
          const moderationNotice = parseModerationStatusPayload(payload);
          if (moderationNotice) {
            onAccountModerated?.(moderationNotice);
          }
          setDispatchError(
            payload.respectful_message ??
              payload.message ??
              payload.error ??
              'Sua conta está bloqueada no momento. Entre em contato com o atendimento do estúdio para esclarecimentos.',
          );
          setGateState('needs_code');
          return;
        }

        if (
          res.status === 412 ||
          payload.code === 'PUSH_NOT_ENABLED_ON_DEVICE'
        ) {
          autoDispatchedForUserRef.current = null;
          setPushStepNotice(
            payload.error ??
              'Ative as notificações do Robô Push PWA neste dispositivo antes de seguir para a confirmação do código.',
          );
          setGateState('needs_push');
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
    [
      onAccessCodeVerified,
      pushGate.isGmailFallback,
      pushGate.isIosSafari,
      userEmail,
      userId,
    ],
  );

  // Quando a cliente ativa o Push na tela 'needs_push', sincroniza no banco e revalida automaticamente
  const handleConfirmPushAndProceed = useCallback(async () => {
    if (syncingPushForCode) return;
    setSyncingPushForCode(true);
    setPushStepNotice(null);
    try {
      if (!pushGate.isReady) {
        const activated = await pushGate.activatePush();
        if (!activated) {
          setPushStepNotice(
            'Permissão de notificações ainda pendente neste dispositivo. Conclua a ativação para receber seu código.',
          );
          return;
        }
      }

      const synced = await silentlySyncDevicePushSubscription().catch(() => false);
      const fingerprint = getOrCreateDeviceFingerprint();
      const check = await verifyDevicePushReady(fingerprint);

      if (!synced && (!check.ok || !check.pushRegistered)) {
        setPushStepNotice(
          check.error ??
            'Não foi possível confirmar o registro do Push deste dispositivo no servidor. Toque novamente para tentar.',
        );
        return;
      }

      autoDispatchedForUserRef.current = null;
      setRecheckNonce((n) => n + 1);
    } finally {
      setSyncingPushForCode(false);
    }
  }, [pushGate, syncingPushForCode]);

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

    setGateState('checking');
    const checkingTimeout = window.setTimeout(() => {
      if (!cancelled) {
        // FAIL-CLOSED: timeout NUNCA libera o dashboard!
        setGateState((prev) =>
          prev === 'checking' ? 'verification_error' : prev,
        );
      }
    }, 7500);

    const runVerificationCheck = async () => {
      try {
        // Se o navegador já tem permissão granted, garante o registro em push_subscriptions ANTES de consultar a RPC
        if (
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          await Promise.race([
            silentlySyncDevicePushSubscription().catch(() => false),
            new Promise<void>((resolve) => window.setTimeout(resolve, 2500)),
          ]);
        }
        if (cancelled) return;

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

        let nextState = resolveClientGateAfterRpc({
          error: Boolean(error || !payload || payload.ok === false),
          role: payload?.role ?? null,
          accessCodeVerified: payload?.access_code_verified ?? null,
          devicePushRegistered: payload?.device_push_registered === true,
          canProceedToCodeConfirmation:
            payload?.can_proceed_to_code_confirmation === true,
          gmailFallback: pushGate.isGmailFallback,
        });

        // Se o navegador ainda não confirmou permissão granted, bloqueia em needs_push
        if (
          nextState === 'needs_code' &&
          !pushGate.isGmailFallback &&
          (typeof Notification === 'undefined' ||
            Notification.permission !== 'granted')
        ) {
          nextState = 'needs_push';
        }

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
    pushGate.isGmailFallback,
    recheckNonce,
    userEmail,
    userId,
  ]);

  // Se estiver parado em 'needs_push' e o card Push acabar de ficar pronto, dispara sincronização automática
  const prevPushReadyRef = useRef<boolean>(pushGate.isReady);
  useEffect(() => {
    const becameReady = !prevPushReadyRef.current && pushGate.isReady;
    prevPushReadyRef.current = pushGate.isReady;
    if (becameReady && gateState === 'needs_push') {
      void handleConfirmPushAndProceed();
    }
  }, [gateState, handleConfirmPushAndProceed, pushGate.isReady]);

  if (gateState === 'checking') {
    return (
      <div
        data-testid="access-gate-checking"
        className="safe-fullscreen flex h-[100dvh] w-full flex-col items-center justify-center gap-3 overflow-hidden bg-mq-black text-center text-mq-white"
      >
        <BrandLogo size="md" />
        <div className="flex items-center gap-2 text-xs font-medium text-mq-muted">
          <Loader2 size={15} className="animate-spin text-mq-gold" aria-hidden="true" />
          <span>Validando notificações e segurança do seu acesso...</span>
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

  if (gateState === 'needs_push') {
    const firstName = userName.trim().split(/\s+/)[0] || 'Cliente';
    return (
      <div
        data-testid="client-first-login-push-gate"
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
          <div className="w-full max-w-md space-y-4 rounded-xl border border-mq-gold/55 bg-mq-charcoal p-5 shadow-2xl">
            <div className="flex flex-col items-center text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/60 bg-mq-gold/15 text-mq-gold">
                <ShieldCheck size={24} aria-hidden="true" />
              </span>
              <h1 className="mt-3 font-display text-lg font-semibold leading-snug text-mq-white">
                Permita notificações no navegador para receber seu código
              </h1>
              <p className="mt-1.5 text-xs leading-relaxed text-mq-muted">
                Olá, <strong className="text-mq-white">{firstName}</strong>! Não precisa baixar nenhum aplicativo: basta permitir notificações direto no seu navegador (ou seguir pelo Gmail se preferir) para receber seu código de 6 dígitos de 1º acesso.
              </p>
            </div>

            {pushStepNotice && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-amber-400/50 bg-amber-950/35 px-3 py-2 text-xs leading-snug text-amber-200"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0 text-amber-300" aria-hidden="true" />
                <span>{pushStepNotice}</span>
              </div>
            )}

            <PushPermissionGateCard
              gate={pushGate}
              contextLabel="obrigatório antes de enviar o código"
            />

            <button
              type="button"
              data-testid="first-login-activate-push-cta"
              disabled={syncingPushForCode || pushGate.isRequesting}
              onClick={() => {
                void handleConfirmPushAndProceed();
              }}
              className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60 ${
                !pushGate.isReady ? 'ring-2 ring-[#D4AF55]/75 animate-pulse' : ''
              }`}
            >
              {syncingPushForCode || pushGate.isRequesting ? (
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              ) : (
                <ShieldCheck size={15} aria-hidden="true" />
              )}
              <span>
                {syncingPushForCode
                  ? 'Validando navegador e preparando código...'
                  : pushGate.isReady
                    ? 'Confirmar Navegador e Receber Código'
                    : 'Permitir Notificações no Navegador e Receber Código'}
              </span>
            </button>
          </div>
        </main>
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

  // Em sessão real de cliente, exige Push ativo quando suportado. O fallback
  // Gmail não substitui a verificação de acesso nem o OTP.
  if (
    !isStaff &&
    Boolean(client) &&
    !pushGate.isReady &&
    !pushGate.isGmailFallback
  ) {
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
