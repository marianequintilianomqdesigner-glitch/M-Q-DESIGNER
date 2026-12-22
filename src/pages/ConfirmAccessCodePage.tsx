import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  LogOut,
  MailCheck,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { PushPermissionGateCard } from '../components/auth/PushPermissionGateCard';
import { BrandLogo } from '../components/brand/BrandLogo';
import { useMandatoryPushGate } from '../hooks/useMandatoryPushGate';
import { getSupabaseClient } from '../lib/supabase';
import {
  silentlySyncDevicePushSubscription,
  verifyDevicePushReady,
} from '../services/pushService';
import { getOrCreateDeviceFingerprint } from '../utils/pushNotifications';
import {
  clearPendingAccessCode,
  extractOtpFromBroadcastPayload,
  extractOtpFromSearch,
  MQ_OTP_BROADCAST_CHANNEL,
  normalizeSixDigitOtp,
  peekPendingAccessCode,
} from '../utils/accessCodeOtp';
import { getWelcomeLabel } from '../utils/genderLabels';
import { toast } from '../utils/toastBus';

export interface AccessCodeDeliveryMeta {
  readonly emailSent: boolean;
  readonly pushSent: number;
  readonly maskedEmail: string | null;
  readonly message: string | null;
}

export interface ConfirmAccessCodePageProps {
  readonly userId: string;
  readonly userName: string;
  readonly userEmail: string;
  readonly initialDispatching?: boolean;
  readonly initialDelivery?: AccessCodeDeliveryMeta | null;
  readonly initialError?: string | null;
  readonly previewMode?: boolean;
  readonly onVerified: () => void;
  readonly onSignOut: () => Promise<void> | void;
}

export function ConfirmAccessCodePage({
  userId,
  userName,
  userEmail,
  initialDispatching = false,
  initialDelivery = null,
  initialError = null,
  previewMode = false,
  onVerified,
  onSignOut,
}: ConfirmAccessCodePageProps) {
  const pushGate = useMandatoryPushGate({ allowGmailFallback: true });
  const [code, setCode] = useState<string>('');
  const [verifying, setVerifying] = useState<boolean>(false);
  const [resending, setResending] = useState<boolean>(false);
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [delivery, setDelivery] = useState<AccessCodeDeliveryMeta | null>(
    initialDelivery,
  );

  const verifyingRef = useRef<boolean>(false);
  const verifiedRef = useRef<boolean>(false);

  useEffect(() => {
    if (initialDelivery) {
      setDelivery(initialDelivery);
    }
  }, [initialDelivery]);

  useEffect(() => {
    if (initialError) {
      setErrorMessage(initialError);
    }
  }, [initialError]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return undefined;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const verifyCodeNow = useCallback(
    async (rawCode: string, source: 'auto' | 'manual') => {
      if (verifyingRef.current || verifiedRef.current) return;
      if (!previewMode && !pushGate.guardAction()) {
        return;
      }
      const cleanCode = normalizeSixDigitOtp(rawCode);
      if (!cleanCode) {
        if (source === 'manual') {
          setErrorMessage('Digite o código numérico de 6 dígitos recebido.');
        }
        return;
      }

      verifyingRef.current = true;
      setVerifying(true);
      setErrorMessage(null);
      setCode(cleanCode);

      try {
        if (previewMode) {
          await new Promise((resolve) => window.setTimeout(resolve, 180));
          verifiedRef.current = true;
          clearPendingAccessCode();
          const welcome = getWelcomeLabel(userName);
          toast.success(
            source === 'auto'
              ? `Código confirmado automaticamente! ${welcome}!`
              : `Código confirmado com sucesso! ${welcome}!`,
          );
          onVerified();
          return;
        }

        const client = getSupabaseClient();
        const sessionRes = client ? await client.auth.getSession() : null;
        const accessToken = sessionRes?.data?.session?.access_token ?? null;

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (accessToken) {
          headers.Authorization = `Bearer ${accessToken}`;
        }

        const response = await fetch('/api/auth/verify-access-code', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({
            email: userEmail,
            code: cleanCode,
            purpose: 'first_login',
          }),
        });

        const data = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          verified?: boolean;
          error?: string;
          message?: string;
        };

        if (!response.ok || !data.ok) {
          const errMsg =
            data.error ??
            'Código inválido ou expirado. Tente novamente ou solicite um novo código.';
          setErrorMessage(errMsg);
          toast.error(errMsg);
          return;
        }

        verifiedRef.current = true;
        clearPendingAccessCode();
        const welcome = getWelcomeLabel(userName);
        toast.success(
          source === 'auto'
            ? `Código confirmado automaticamente! ${welcome}!`
            : data.message ?? `Código confirmado com sucesso! ${welcome}!`,
        );
        onVerified();
      } catch {
        const msg =
          'Não foi possível validar o código agora. Verifique sua conexão e tente novamente.';
        setErrorMessage(msg);
        toast.error(msg);
      } finally {
        verifyingRef.current = false;
        setVerifying(false);
      }
    },
    [onVerified, previewMode, pushGate, userEmail, userName],
  );

  // 1. Auto-detecção via URL (?code=123456&auto=1) ou sessionStorage capturado antes do login
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const fromQuery = extractOtpFromSearch(window.location.search);
    if (fromQuery?.code) {
      setCode(fromQuery.code);
      if (fromQuery.auto) {
        void verifyCodeNow(fromQuery.code, 'auto');
      }
      return;
    }

    const fromStorage = peekPendingAccessCode();
    if (fromStorage) {
      setCode(fromStorage);
      void verifyCodeNow(fromStorage, 'auto');
    }
  }, [verifyCodeNow]);

  // 2. Auto-detecção via BroadcastChannel('mq-otp-channel') (Push recebido em tempo real pelo SW)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
      return undefined;
    }

    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(MQ_OTP_BROADCAST_CHANNEL);
      channel.onmessage = (event: MessageEvent) => {
        const detected = extractOtpFromBroadcastPayload(event.data, userId);
        if (detected) {
          setCode(detected);
          void verifyCodeNow(detected, 'auto');
        }
      };
    } catch {
      // Navegador sem suporte a BroadcastChannel usa apenas SW message + query
    }

    return () => {
      try {
        channel?.close();
      } catch {
        // Silencioso
      }
    };
  }, [userId, verifyCodeNow]);

  // 3. Auto-detecção via navigator.serviceWorker postMessage (clique na notificação ou push ativo)
  useEffect(() => {
    if (
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !navigator.serviceWorker
    ) {
      return undefined;
    }

    const handleSwMessage = (event: MessageEvent) => {
      const detected = extractOtpFromBroadcastPayload(event.data, userId);
      if (detected) {
        setCode(detected);
        void verifyCodeNow(detected, 'auto');
      }
    };

    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [userId, verifyCodeNow]);

  const handleManualSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void verifyCodeNow(code, 'manual');
  };

  const handleResendCode = async () => {
    if (resending || cooldownSeconds > 0) return;
    setResending(true);
    setErrorMessage(null);

    try {
      if (previewMode) {
        await new Promise((resolve) => window.setTimeout(resolve, 260));
        setCooldownSeconds(30);
        setDelivery({
          emailSent: true,
          pushSent: 1,
          maskedEmail: userEmail,
          message:
            'Novo código de 6 dígitos enviado por Push e para o seu Gmail (válido por 1 hora).',
        });
        toast.success('Novo código enviado por Push e Gmail (válido por 1 hora).');
        return;
      }

      // Garante a inscrição Push deste aparelho antes de liberar novo código.
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        await silentlySyncDevicePushSubscription().catch(() => false);
      }

      const deviceFingerprint = getOrCreateDeviceFingerprint();
      if (!pushGate.isGmailFallback) {
        const pushCheck = await verifyDevicePushReady(deviceFingerprint);
        if (!pushCheck.ok || !pushCheck.pushRegistered) {
          const msg =
            pushCheck.error ??
            'Ative as notificações Push neste aparelho para solicitar um novo código.';
          setErrorMessage(msg);
          toast.error(msg);
          return;
        }
      }

      const client = getSupabaseClient();
      const sessionRes = client ? await client.auth.getSession() : null;
      const accessToken = sessionRes?.data?.session?.access_token ?? null;

      if (client) {
        const { data: statusData, error: statusError } = await client.rpc(
          'get_my_access_verification_status',
          { p_device_fingerprint: deviceFingerprint },
        );
        const statusPayload =
          !statusError && statusData && typeof statusData === 'object'
            ? (statusData as {
                ok?: boolean;
                access_code_verified?: boolean;
                can_proceed_to_code_confirmation?: boolean;
              })
            : null;
        if (!statusPayload || statusPayload.ok !== true) {
          const msg =
            'Não foi possível validar a verificação do seu acesso agora. Tente novamente.';
          setErrorMessage(msg);
          toast.error(msg);
          return;
        }
        if (statusPayload.access_code_verified === true) {
          toast.success(`Seu acesso já está confirmado! ${getWelcomeLabel(userName)}!`);
          onVerified();
          return;
        }
        if (
          !pushGate.isGmailFallback &&
          statusPayload.can_proceed_to_code_confirmation !== true
        ) {
          const msg =
            'Ative as notificações Push neste aparelho para solicitar um novo código.';
          setErrorMessage(msg);
          toast.error(msg);
          return;
        }
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
      }

      const response = await fetch('/api/auth/send-access-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({
          email: userEmail,
          purpose: 'first_login',
          deviceFingerprint,
          device_fingerprint: deviceFingerprint,
          pushSupported: !pushGate.isGmailFallback,
          isIosBrowser: pushGate.isIosSafari,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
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

      if (data.alreadyVerified) {
        toast.success(`Seu acesso já está confirmado! ${getWelcomeLabel(userName)}!`);
        onVerified();
        return;
      }

      if (response.status === 403 && data.code === 'ACCOUNT_MODERATED') {
        const msg =
          data.respectful_message ??
          data.message ??
          data.error ??
          'Sua conta está bloqueada no momento. Entre em contato com o atendimento do estúdio para esclarecimentos.';
        setErrorMessage(msg);
        toast.error(msg);
        return;
      }

      if (!response.ok || !data.ok) {
        const msg =
          data.error ?? 'Não foi possível reenviar o código agora. Tente em instantes.';
        setErrorMessage(msg);
        toast.error(msg);
        return;
      }

      setCooldownSeconds(30);
      setDelivery({
        emailSent: Boolean(data.emailSent),
        pushSent: Number(data.pushSent ?? 0),
        maskedEmail: data.maskedEmail ?? null,
        message: data.message ?? null,
      });
      toast.success(
        data.message ??
          'Novo código de 6 dígitos enviado por Push e Gmail (válido por 1 hora).',
      );
    } catch {
      const msg = 'Falha de conexão ao reenviar o código. Tente novamente.';
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setResending(false);
    }
  };

  const firstName = userName.trim().split(/\s+/)[0] || 'Cliente';

  return (
    <div
      data-testid="confirm-access-code-screen"
      className="fixed inset-0 flex h-[100dvh] max-h-[100dvh] w-full flex-col overflow-hidden bg-mq-black text-mq-white"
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
          data-testid="confirm-access-signout-btn"
          onClick={() => {
            void onSignOut();
          }}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
        >
          <LogOut size={13} aria-hidden="true" />
          <span>Sair</span>
        </button>
      </header>

      <main className="flex min-h-0 flex-1 items-center justify-center overflow-hidden px-3 pt-3 pb-[calc(var(--safe-bottom)+12px)] sm:p-5">
        <div
          data-testid="confirm-access-code-card"
          className="w-full max-w-md overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal p-4 shadow-2xl sm:p-6"
        >
          <div className="flex flex-col items-center text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full border border-mq-gold/55 bg-mq-gold/15 text-mq-gold">
              <ShieldCheck size={22} aria-hidden="true" />
            </span>
            <h1 className="mt-2.5 font-display text-lg font-semibold leading-tight text-mq-white sm:text-xl">
              Confirmação de 1º Acesso
            </h1>
            <p className="mt-1 text-xs leading-snug text-mq-muted">
              Olá, <strong className="text-mq-white">{firstName}</strong>! Enviamos
              um código de 6 dígitos{' '}
              {pushGate.isGmailFallback
                ? 'para o seu Gmail'
                : 'por Push e para o seu Gmail'}
              .
            </p>
          </div>

          {!previewMode && !pushGate.isReady && !pushGate.isGmailFallback ? (
            <div
              data-testid="confirm-access-push-blocker"
              className="mt-4 space-y-3"
            >
              <div className="rounded-lg border border-mq-gold/45 bg-mq-black/80 px-3 py-2.5 text-center text-xs leading-relaxed text-mq-muted">
                Antes de digitar ou solicitar seu código de 6 dígitos, ative as
                notificações do <strong className="text-mq-white">Robô Push PWA e Gmail</strong>{' '}
                neste dispositivo.
              </div>
              <PushPermissionGateCard
                gate={pushGate}
                contextLabel="obrigatório antes de confirmar o código"
              />
            </div>
          ) : (
            <>
              {/* Status de envio automático e preenchimento automático */}
              <div className="mt-3 rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs">
                <div className="flex items-center gap-2 text-mq-white/95">
                  {initialDispatching ? (
                    <Loader2
                      size={14}
                      className="shrink-0 animate-spin text-mq-gold"
                      aria-hidden="true"
                    />
                  ) : (
                    <MailCheck
                      size={14}
                      className="shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                  )}
                  <span className="leading-snug">
                    {initialDispatching
                      ? pushGate.isGmailFallback
                        ? 'Enviando seu código automaticamente para o Gmail...'
                        : 'Enviando seu código automaticamente via Push e Gmail...'
                      : delivery?.message ??
                        'Aguardando detecção automática do Push ou clique no botão dourado do seu Gmail.'}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-mq-border/60 pt-1.5 text-[11px] text-mq-muted">
                  <span className="inline-flex items-center gap-1 text-mq-gold">
                    <Clock size={11} aria-hidden="true" />
                    <span>Validade: 1 hora</span>
                  </span>
                  <span className="truncate font-mono text-[10px]">
                    {delivery?.maskedEmail || userEmail}
                  </span>
                </div>
              </div>

              {errorMessage && (
                <div
                  role="alert"
                  data-testid="confirm-access-error"
                  className="mt-2.5 flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs leading-snug text-red-200"
                >
                  <AlertCircle
                    size={14}
                    className="mt-0.5 shrink-0 text-red-300"
                    aria-hidden="true"
                  />
                  <span>{errorMessage}</span>
                </div>
              )}

              <form onSubmit={handleManualSubmit} noValidate className="mt-3 space-y-3">
                <div>
                  <label
                    htmlFor="confirm-access-otp-input"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Código de 6 dígitos
                  </label>
                  <input
                    id="confirm-access-otp-input"
                    data-testid="confirm-access-otp-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    onChange={(event) => {
                      const digits = event.target.value.replace(/\D/g, '').slice(0, 6);
                      setCode(digits);
                      setErrorMessage(null);
                    }}
                    placeholder="000000"
                    className="mt-1.5 h-12 w-full rounded-lg border border-mq-gold/65 bg-mq-black px-4 text-center font-mono text-2xl font-bold tracking-[0.45em] text-mq-gold tabular-nums placeholder:text-mq-muted/40 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  data-testid="confirm-access-submit-btn"
                  disabled={verifying || code.length !== 6}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {verifying ? (
                    <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 size={16} aria-hidden="true" />
                  )}
                  <span>
                    {verifying ? 'Confirmando acesso...' : 'Confirmar e Entrar'}
                  </span>
                </button>
              </form>

              {!previewMode &&
                (pushGate.isGmailFallback ? (
                  <p className="mt-2.5 text-xs text-mq-muted">
                    Push não disponível neste navegador. Utilize o código
                    recebido por Gmail.
                  </p>
                ) : (
                  <div className="mt-2.5">
                    <PushPermissionGateCard
                      gate={pushGate}
                      contextLabel="obrigatório antes de confirmar o código"
                    />
                  </div>
                ))}
            </>
          )}

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-mq-border/70 pt-2.5 text-xs">
            <button
              type="button"
              data-testid="confirm-access-resend-btn"
              disabled={resending || cooldownSeconds > 0}
              onClick={() => {
                void handleResendCode();
              }}
              className="inline-flex items-center gap-1.5 font-semibold text-mq-gold transition-opacity hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              {resending ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )}
              <span>
                {resending
                  ? 'Reenviando...'
                  : cooldownSeconds > 0
                    ? `Reenviar em ${cooldownSeconds}s`
                    : 'Reenviar código'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                void onSignOut();
              }}
              className="font-medium text-mq-muted hover:text-mq-white"
            >
              Voltar ao login
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
