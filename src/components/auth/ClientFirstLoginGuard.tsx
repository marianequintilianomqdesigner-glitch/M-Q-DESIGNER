import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { getSupabaseClient } from '../../lib/supabase';
import { ConfirmWhatsAppPage } from '../../pages/ConfirmWhatsAppPage';
import { fetchMyWhatsappVerificationStatus } from '../../services/whatsappVerificationService';
import type { UserRole } from '../../types/database';
import { toast } from '../../utils/toastBus';
import {
  sanitizePostVerificationRedirect,
  type ClientWhatsappVerificationStatus,
} from '../../utils/whatsappVerification';

export interface ClientFirstLoginGuardProps {
  readonly userId: string;
  readonly userRole: UserRole;
  readonly userName: string;
  readonly onSignOut: () => Promise<void> | void;
  readonly onPhoneUpdated?: (newPhone: string) => void;
  readonly children: ReactNode;
}

const INTENDED_PATH_STORAGE_KEY = 'mq_post_whatsapp_verify_path';

/**
 * Guarda inteligente de primeiro login para contas `client`:
 * - Nunca bloqueia contas `owner` ou `admin`.
 * - Consulta `get_my_whatsapp_verification_status()` ao concluir o login.
 * - Se `requires_verification && !whatsapp_verified`, preserva o destino desejado
 *   e direciona suavemente para `/confirmar-whatsapp`.
 * - Escuta Supabase Realtime em `notification_events` para liberar automaticamente
 *   caso o administrador aprove manualmente enquanto a cliente está nesta tela.
 */
export function ClientFirstLoginGuard({
  userId,
  userRole,
  userName,
  onSignOut,
  onPhoneUpdated,
  children,
}: ClientFirstLoginGuardProps) {
  const isClient = userRole === 'client';
  const [checking, setChecking] = useState<boolean>(isClient);
  const [status, setStatus] = useState<ClientWhatsappVerificationStatus | null>(
    null,
  );
  const intendedPathRef = useRef<string>('/agendar');

  useEffect(() => {
    if (!isClient) {
      setChecking(false);
      setStatus(null);
      return;
    }

    let active = true;
    setChecking(true);

    // Preserva a rota de destino antes de exibir `/confirmar-whatsapp`
    if (typeof window !== 'undefined') {
      const currentFullPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (!window.location.pathname.startsWith('/confirmar-whatsapp')) {
        const safePath = sanitizePostVerificationRedirect(currentFullPath);
        intendedPathRef.current = safePath;
        try {
          window.sessionStorage.setItem(INTENDED_PATH_STORAGE_KEY, safePath);
        } catch {
          // Ignora indisponibilidade de sessionStorage
        }
      } else {
        try {
          const stored = window.sessionStorage.getItem(INTENDED_PATH_STORAGE_KEY);
          if (stored) {
            intendedPathRef.current = sanitizePostVerificationRedirect(stored);
          }
        } catch {
          // Mantém destino padrão
        }
      }
    }

    const loadStatus = async () => {
      try {
        const result = await fetchMyWhatsappVerificationStatus();
        if (!active) return;
        setStatus(result);

        if (
          result &&
          result.requiresVerification &&
          !result.whatsappVerified &&
          typeof window !== 'undefined' &&
          window.location.pathname !== '/confirmar-whatsapp'
        ) {
          const nextSearch = window.location.search;
          window.history.replaceState(
            {},
            '',
            `/confirmar-whatsapp${nextSearch}`,
          );
        }
      } finally {
        if (active) {
          setChecking(false);
        }
      }
    };

    void loadStatus();
    return () => {
      active = false;
    };
  }, [isClient, userId]);

  const needsVerification = Boolean(
    isClient &&
      status &&
      status.requiresVerification &&
      !status.whatsappVerified,
  );

  // Realtime: libera imediatamente caso o admin aprove manualmente no painel
  useEffect(() => {
    if (!needsVerification) return;
    const supabase = getSupabaseClient();
    if (!supabase) return;

    const channel = supabase
      .channel(`mq-whatsapp-verify-${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notification_events',
          filter: `recipient_user_id=eq.${userId}`,
        },
        (payload) => {
          const row = payload.new as Record<string, unknown> | null;
          if (row?.event_type === 'whatsapp_verification_completed') {
            toast.success(
              'Seu WhatsApp foi confirmado pelo estúdio! Bem-vinda.',
              { durationMs: 4500 },
            );
            handleUnlocked();
          }
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [needsVerification, userId]);

  const handleUnlocked = () => {
    setStatus((prev) =>
      prev
        ? {
            ...prev,
            whatsappVerified: true,
            whatsappVerifiedAt: new Date().toISOString(),
          }
        : prev,
    );

    if (typeof window !== 'undefined') {
      const target = sanitizePostVerificationRedirect(intendedPathRef.current);
      try {
        window.sessionStorage.removeItem(INTENDED_PATH_STORAGE_KEY);
      } catch {
        // Ignora
      }
      if (window.location.pathname.startsWith('/confirmar-whatsapp')) {
        window.history.replaceState({}, '', target);
      }
    }
  };

  if (!isClient) {
    return <>{children}</>;
  }

  if (checking) {
    return (
      <div className="flex h-[100dvh] w-full items-center justify-center bg-mq-black text-mq-white">
        <div className="flex flex-col items-center gap-3">
          <Loader2
            className="h-7 w-7 animate-spin text-mq-gold"
            aria-hidden="true"
          />
          <p className="text-xs tracking-wide text-mq-white/65">
            Verificando acesso da sua conta...
          </p>
        </div>
      </div>
    );
  }

  if (needsVerification && status) {
    return (
      <ConfirmWhatsAppPage
        userName={userName}
        initialStatus={status}
        onVerified={() => handleUnlocked()}
        onPhoneUpdated={onPhoneUpdated}
        onSignOut={onSignOut}
      />
    );
  }

  return <>{children}</>;
}
