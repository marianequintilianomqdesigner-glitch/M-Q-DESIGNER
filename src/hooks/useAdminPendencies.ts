import { useCallback, useEffect, useRef, useState } from 'react';
import { useFinancialSync } from './useFinancialSync';
import {
  subscribePendenciesUpdated,
  syncAndGetAdminPendencies,
} from '../services/pendenciesService';
import type { AdminPendenciesSummary } from '../utils/adminPendencies';
import { useAutoDismiss } from './useAutoDismiss';

export interface UseAdminPendenciesOptions {
  readonly enabled: boolean;
  readonly sessionToken?: string | null;
  readonly autoOpenModal?: boolean;
}

export interface UseAdminPendenciesResult {
  readonly summary: AdminPendenciesSummary | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly modalOpen: boolean;
  readonly focusedPendencyId: string | null;
  readonly snoozeToast: string | null;
  readonly setSnoozeToast: (msg: string | null) => void;
  readonly openModal: (pendencyId?: string | null) => void;
  readonly closeModal: () => void;
  readonly refresh: (options?: { readonly silent?: boolean }) => Promise<void>;
}

export function useAdminPendencies({
  enabled,
  sessionToken = null,
  autoOpenModal = true,
}: UseAdminPendenciesOptions): UseAdminPendenciesResult {
  const [summary, setSummary] = useState<AdminPendenciesSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [focusedPendencyId, setFocusedPendencyId] = useState<string | null>(null);
  const [snoozeToast, setSnoozeToast] = useState<string | null>(null);

  const dismissedAlertSignatureRef = useRef<string | null>(null);
  const inFlightRef = useRef<boolean>(false);

  useAutoDismiss(snoozeToast, () => setSnoozeToast(null), 5000);
  useAutoDismiss(error, () => setError(null), 6000);

  const refresh = useCallback(
    async (options: { readonly silent?: boolean } = {}) => {
      if (!enabled || inFlightRef.current) return;
      inFlightRef.current = true;
      if (!options.silent) setLoading(true);
      try {
        const next = await syncAndGetAdminPendencies(sessionToken);
        setSummary(next);
        setError(null);

        if (autoOpenModal && next.dueAlerts.length > 0) {
          const signature = next.dueAlerts
            .map((item) => item.id)
            .sort()
            .join(',');
          if (dismissedAlertSignatureRef.current !== signature) {
            setFocusedPendencyId(null);
            setModalOpen(true);
          }
        }
      } catch (err) {
        if (!options.silent) {
          setError(
            err instanceof Error
              ? err.message
              : 'Não foi possível verificar pendências administrativas.',
          );
        }
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    },
    [enabled, sessionToken, autoOpenModal],
  );

  // Dispara ao entrar no Admin e reseta memória ao sair
  useEffect(() => {
    if (!enabled) {
      setSummary(null);
      setModalOpen(false);
      setFocusedPendencyId(null);
      dismissedAlertSignatureRef.current = null;
      return;
    }
    void refresh();
  }, [enabled, refresh]);

  // Re-verifica ao retornar foco/visibilidade da aba e quando outra tela altera pendências
  useEffect(() => {
    if (!enabled) return;

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh({ silent: true });
      }
    };
    const handleFocus = () => {
      void refresh({ silent: true });
    };
    const handleRefreshEvent = () => {
      void refresh({ silent: true });
    };
    const handleOpenPendencyModalEvent = (event: Event) => {
      const customEvent = event as CustomEvent<{ pendencyId?: string | null }>;
      setFocusedPendencyId(customEvent.detail?.pendencyId ?? null);
      setModalOpen(true);
      void refresh({ silent: true });
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('mq:refresh-pendencies', handleRefreshEvent);
    window.addEventListener('mq:finance-updated', handleRefreshEvent);
    window.addEventListener(
      'mq:open-pendency-modal',
      handleOpenPendencyModalEvent,
    );
    document.addEventListener('visibilitychange', handleVisibility);
    const unsubscribe = subscribePendenciesUpdated(() => {
      void refresh({ silent: true });
    });

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('mq:refresh-pendencies', handleRefreshEvent);
      window.removeEventListener('mq:finance-updated', handleRefreshEvent);
      window.removeEventListener(
        'mq:open-pendency-modal',
        handleOpenPendencyModalEvent,
      );
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribe();
    };
  }, [enabled, refresh]);

  useFinancialSync({
    enabled,
    onRefresh: () => {
      void refresh({ silent: true });
    },
  });

  const openModal = useCallback((pendencyId?: string | null) => {
    setFocusedPendencyId(pendencyId ?? null);
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setFocusedPendencyId(null);
    if (summary && summary.dueAlerts.length > 0) {
      dismissedAlertSignatureRef.current = summary.dueAlerts
        .map((item) => item.id)
        .sort()
        .join(',');
    }
  }, [summary]);

  return {
    summary,
    loading,
    error,
    modalOpen,
    focusedPendencyId,
    snoozeToast,
    setSnoozeToast,
    openModal,
    closeModal,
    refresh,
  };
}
