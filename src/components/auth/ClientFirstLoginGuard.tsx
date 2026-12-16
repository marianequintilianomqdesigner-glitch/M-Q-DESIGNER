import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getSupabaseClient } from '../../lib/supabase';
import {
  ConfirmAccessCodePage,
  type AccessCodeDeliveryMeta,
} from '../../pages/ConfirmAccessCodePage';
import { silentlySyncDevicePushSubscription } from '../../services/pushService';
import type { UserRole } from '../../types/database';
import {
  extractOtpFromSearch,
  peekPendingAccessCode,
} from '../../utils/accessCodeOtp';

export interface ClientFirstLoginGuardProps {
  readonly userId: string;
  readonly userRole: UserRole;
  readonly userName: string;
  readonly userEmail?: string;
  readonly onSignOut: () => Promise<void> | void;
  readonly onPhoneUpdated?: (newPhone: string) => void;
  readonly children: ReactNode;
}

type GateState = 'checking' | 'verified' | 'needs_code';

interface AccessStatusRpcPayload {
  readonly ok?: boolean;
  readonly role?: string;
  readonly access_code_verified?: boolean;
  readonly email?: string | null;
}

function isPreviewAccessGateRequested(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('previewAccessGate') === '1';
}

/**
 * Guarda inteligente de 1º login da cliente:
 * - Equipe administrativa (`owner` / `admin`) entra direto sem bloqueio.
 * - Cliente já verificada (`profiles.access_code_verified = true`) entra direto sem pedir código novamente.
 * - Cliente no 1º login (`access_code_verified = false`):
 *   1. Vincula silenciosamente o Push do aparelho se já permitido;
 *   2. Dispara automaticamente `POST /api/auth/send-access-code` (validade exata de 1 hora, Push + Gmail);
 *   3. Exibe a tela dedicada `/confirmar-acesso` com auto-detecção e entrada automática.
 */
export function ClientFirstLoginGuard({
  userId,
  userRole,
  userName,
  userEmail = '',
  onSignOut,
  children,
}: ClientFirstLoginGuardProps) {
  const isStaff = userRole === 'owner' || userRole === 'admin';
  const client = getSupabaseClient();
  const isDevPreviewGate = !client && isPreviewAccessGateRequested();

  const [gateState, setGateState] = useState<GateState>(() => {
    if (isStaff) return 'verified';
    if (!client) return isDevPreviewGate ? 'needs_code' : 'verified';
    return 'checking';
  });
  const [dispatchingCode, setDispatchingCode] = useState<boolean>(false);
  const [deliveryMeta, setDeliveryMeta] = useState<AccessCodeDeliveryMeta | null>(
    null,
  );
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [resolvedEmail, setResolvedEmail] = useState<string>(userEmail);

  const autoDispatchedForUserRef = useRef<string | null>(null);

  useEffect(() => {
    setResolvedEmail(userEmail);
  }, [userEmail]);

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

    let cancelled = false;
    const checkingSafetyTimer = window.setTimeout(() => {
      if (!cancelled) {
        setGateState((prev) => (prev === 'checking' ? 'verified' : prev));
      }
    }, 4500);

    const runVerificationCheck = async () => {
      try {
        // 1. Consulta ultra-rápida via RPC oficial do banco (sem bloquear esperando Service Worker)
        const { data, error } = await activeClient.rpc(
          'get_my_access_verification_status',
        );

        if (cancelled) return;
        window.clearTimeout(checkingSafetyTimer);

        // Se a RPC ainda não estiver disponível em algum ambiente legado, não trava o app
        if (error || !data || typeof data !== 'object') {
          setGateState('verified');
          return;
        }

        const status = data as AccessStatusRpcPayload;
        if (status.email && typeof status.email === 'string') {
          setResolvedEmail(status.email);
        }

        if (
          status.role === 'owner' ||
          status.role === 'admin' ||
          status.access_code_verified === true
        ) {
          setGateState('verified');
          // Sincroniza Push silenciosamente em segundo plano sem atrasar a abertura do app
          if (
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted'
          ) {
            void silentlySyncDevicePushSubscription().catch(() => false);
          }
          return;
        }

        // Vincula silenciosamente a inscrição Push do dispositivo ANTES de disparar o código de 1º login
        if (
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          await silentlySyncDevicePushSubscription().catch(() => false);
        }

        // 3. Primeiro login ainda pendente -> abre /confirmar-acesso
        setGateState('needs_code');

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

        // Se já existe um código na URL (veio do clique no Gmail/Push) ou capturado antes do login,
        // evita gerar um novo código que invalidaria o que está sendo confirmado agora!
        if (existingUrlCode?.code || pendingCode) {
          return;
        }

        // Dispara automaticamente 1 vez por sessão/usuário
        if (autoDispatchedForUserRef.current === userId) {
          return;
        }
        autoDispatchedForUserRef.current = userId;
        setDispatchingCode(true);
        setDispatchError(null);

        try {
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
              email: status.email || userEmail,
              purpose: 'first_login',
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
          };

          if (cancelled) return;

          if (payload.alreadyVerified) {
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
          if (!cancelled) {
            setDispatchError(
              'Falha de conexão ao enviar o código. Toque em "Reenviar código".',
            );
          }
        } finally {
          if (!cancelled) {
            setDispatchingCode(false);
          }
        }
      } catch {
        if (!cancelled) {
          setGateState('verified');
        }
      }
    };

    void runVerificationCheck();
    return () => {
      cancelled = true;
      window.clearTimeout(checkingSafetyTimer);
    };
  }, [isStaff, userId, userEmail]);

  if (gateState === 'checking') {
    return <div className="h-full w-full overflow-hidden bg-mq-black" />;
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
          if (
            typeof window !== 'undefined' &&
            window.location.pathname.startsWith('/confirmar-acesso')
          ) {
            const search = isDevPreviewGate
              ? '?previewRole=client'
              : '';
            window.history.replaceState(null, '', `/${search}`);
          }
          setGateState('verified');
        }}
        onSignOut={onSignOut}
      />
    );
  }

  return <>{children}</>;
}
