import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabaseClient } from '../lib/supabase';
import { triggerBotWorker } from '../services/gmailPushBotService';
import {
  subscribePendenciesUpdated,
  syncAndGetAdminPendencies,
} from '../services/pendenciesService';
import type { AdminPendenciesSummary } from '../utils/adminPendencies';
import {
  COPYRIGHT_CONTRACT_SIGNED_EVENT,
  removeCopyrightPendencyFromSummary,
} from '../utils/copyrightContract';
import { useAutoDismiss } from './useAutoDismiss';
import { useFinancialSync } from './useFinancialSync';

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
  readonly showSnoozedInModal: boolean;
  readonly focusedPendencyId: string | null;
  readonly totalOpenCount: number;
  readonly visibleNowCount: number;
  readonly snoozeToast: string | null;
  readonly setSnoozeToast: (msg: string | null) => void;
  readonly openModal: (
    pendencyId?: string | null,
    options?: { readonly includeSnoozed?: boolean },
  ) => void;
  readonly closeModal: (options?: {
    readonly preservePendingAlert?: boolean;
  }) => void;
  readonly refresh: (options?: {
    readonly silent?: boolean;
    readonly includeSnoozed?: boolean;
  }) => Promise<void>;
}

let adminPendenciesChannelSeq = 0;

export function useAdminPendencies({
  enabled,
  sessionToken = null,
  autoOpenModal = true,
}: UseAdminPendenciesOptions): UseAdminPendenciesResult {
  const [summary, setSummary] = useState<AdminPendenciesSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [showSnoozedInModal, setShowSnoozedInModal] = useState<boolean>(false);
  const [focusedPendencyId, setFocusedPendencyId] = useState<string | null>(null);
  const [snoozeToast, setSnoozeToast] = useState<string | null>(null);

  const dismissedAlertSignatureRef = useRef<string | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const pendingRefreshRef = useRef<{
    readonly silent?: boolean;
    readonly includeSnoozed?: boolean;
  } | null>(null);
  const showSnoozedRef = useRef<boolean>(false);

  useAutoDismiss(snoozeToast, () => setSnoozeToast(null), 5000);
  useAutoDismiss(error, () => setError(null), 6000);

  const refresh = useCallback(
    async (
      options: {
        readonly silent?: boolean;
        readonly includeSnoozed?: boolean;
      } = {},
    ) => {
      if (!enabled) return;
      if (inFlightRef.current) {
        // Não descartar o refresh: enfileira uma nova busca logo após a atual terminar
        // para garantir que a resolução recém-gravada no banco reflita imediatamente na tela.
        const prev = pendingRefreshRef.current;
        pendingRefreshRef.current = {
          silent: prev ? Boolean(prev.silent && options.silent) : options.silent,
          includeSnoozed:
            options.includeSnoozed ?? prev?.includeSnoozed ?? showSnoozedRef.current,
        };
        return;
      }
      inFlightRef.current = true;
      if (!options.silent) setLoading(true);
      const includeSnoozed =
        options.includeSnoozed ?? true;

      try {
        const next = await syncAndGetAdminPendencies(sessionToken, {
          includeSnoozed,
        });
        setSummary(next);
        setError(null);

        if (next.hasQueuedBotEvents) {
          triggerBotWorker(sessionToken ?? null, 15);
        }

        const modalList = next.modalItems ?? next.dueAlerts;
        const visibleCount = next.visibleNowCount ?? modalList.length;
        const shouldOpen =
          next.shouldOpenModal ?? (modalList.length > 0 || visibleCount > 0);
        if (modalList.length === 0 || visibleCount === 0) {
          dismissedAlertSignatureRef.current = null;
        }
        if (autoOpenModal && shouldOpen && modalList.length > 0) {
          const signature = modalList
            .map((item) => item.id)
            .sort()
            .join(',');
          if (dismissedAlertSignatureRef.current !== signature) {
            setFocusedPendencyId(null);
            showSnoozedRef.current = false;
            setShowSnoozedInModal(false);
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
        const queued = pendingRefreshRef.current;
        if (queued) {
          pendingRefreshRef.current = null;
          void refresh(queued);
        }
      }
    },
    [enabled, sessionToken, autoOpenModal],
  );

  // Dispara ao entrar no Admin e reseta memória ao sair
  useEffect(() => {
    if (!enabled) {
      setSummary(null);
      setModalOpen(false);
      setShowSnoozedInModal(false);
      showSnoozedRef.current = false;
      setFocusedPendencyId(null);
      dismissedAlertSignatureRef.current = null;
      return;
    }
    void refresh({ includeSnoozed: true });
  }, [enabled, refresh]);

  // Verificação periódica leve (60s) enquanto a aba estiver visível para abrir o modal
  // automaticamente assim que o horário final de um atendimento passar.
  useEffect(() => {
    if (!enabled) return;
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refresh({ silent: true, includeSnoozed: true });
      }
    }, 60_000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [enabled, refresh]);

  // Realtime em admin_pendencies, appointments, appointment_renewal_requests e payments
  useEffect(() => {
    if (!enabled) return;
    const client = getSupabaseClient();
    if (!client) return;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void refresh({ silent: true });
      }, 450);
    };

    // Novo tópico único a cada execução do effect evita colisão mesmo se a
    // remoção assíncrona do canal anterior (`removeChannel`) ainda estiver em curso.
    adminPendenciesChannelSeq += 1;
    const channelTopic = `mq-admin-pendencies-realtime-${adminPendenciesChannelSeq}`;
    let channel: ReturnType<typeof client.channel> | null = null;
    try {
      channel = client
        .channel(channelTopic)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'admin_pendencies' },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'appointments' },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'appointment_renewal_requests' },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'payments' },
          scheduleRefresh,
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'copyright_contracts' },
          scheduleRefresh,
        )
        .subscribe();
    } catch (realtimeErr) {
      console.warn(
        '[useAdminPendencies] Falha não bloqueante ao assinar canal Realtime:',
        realtimeErr,
      );
      channel = null;
    }

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      if (channel) {
        try {
          void client.removeChannel(channel);
        } catch {
          // ignora erro de limpeza de canal
        }
      }
    };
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
      const customEvent = event as CustomEvent<{
        pendencyId?: string | null;
        includeSnoozed?: boolean;
      }>;
      const includeSnoozed = customEvent.detail?.includeSnoozed ?? true;
      showSnoozedRef.current = includeSnoozed;
      setShowSnoozedInModal(includeSnoozed);
      setFocusedPendencyId(customEvent.detail?.pendencyId ?? null);
      setModalOpen(true);
      void refresh({ silent: true, includeSnoozed });
    };

    const handleCopyrightSigned = () => {
      setSummary((prev) => {
        const next = removeCopyrightPendencyFromSummary(prev);
        if (next && (next.modalItems ?? next.dueAlerts).length === 0) {
          setModalOpen(false);
        }
        return next;
      });
      void refresh({ silent: true, includeSnoozed: true });
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('mq:refresh-pendencies', handleRefreshEvent);
    window.addEventListener('mq:finance-updated', handleRefreshEvent);
    window.addEventListener(
      COPYRIGHT_CONTRACT_SIGNED_EVENT,
      handleCopyrightSigned,
    );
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
        COPYRIGHT_CONTRACT_SIGNED_EVENT,
        handleCopyrightSigned,
      );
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

  const openModal = useCallback(
    (
      pendencyId?: string | null,
      options: { readonly includeSnoozed?: boolean } = {},
    ) => {
      const includeSnoozed = options.includeSnoozed ?? true;
      showSnoozedRef.current = includeSnoozed;
      setShowSnoozedInModal(includeSnoozed);
      setFocusedPendencyId(pendencyId ?? null);
      setModalOpen(true);
      void refresh({ silent: true, includeSnoozed });
    },
    [refresh],
  );

  const closeModal = useCallback(
    (options?: { readonly preservePendingAlert?: boolean }) => {
      setModalOpen(false);
      setFocusedPendencyId(null);
      showSnoozedRef.current = false;
      setShowSnoozedInModal(false);
      if (options?.preservePendingAlert) {
        return;
      }
      const modalItems = summary?.modalItems ?? summary?.dueAlerts ?? [];
      if (summary && modalItems.length > 0) {
        dismissedAlertSignatureRef.current = modalItems
          .map((item) => item.id)
          .sort()
          .join(',');
      }
    },
    [summary],
  );

  const totalOpenCount =
    summary?.totalOpen ?? summary?.allPendencies.length ?? 0;
  const visibleNowCount =
    summary?.visibleNowCount ?? summary?.dueAlerts.length ?? 0;

  return {
    summary,
    loading,
    error,
    modalOpen,
    showSnoozedInModal,
    focusedPendencyId,
    totalOpenCount,
    visibleNowCount,
    snoozeToast,
    setSnoozeToast,
    openModal,
    closeModal,
    refresh,
  };
}
