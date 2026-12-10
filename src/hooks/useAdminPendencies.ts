import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchAdminPendencies,
  resolveAdminServicePendency,
  settleAdminDeferredPayment,
  snoozeAdminPendency,
  type DeferredPaymentSettleResult,
  type PendencyResolutionResult,
} from '../services/financeService';
import type { PaymentMethod, PaymentType } from '../types/database';
import type {
  AdminPendenciesSummary,
  AdminPendencyItem,
  UpcomingDeferredPaymentItem,
} from '../utils/crmFinance';

export type DirectPendencyTarget =
  | { readonly kind: 'pendency'; readonly item: AdminPendencyItem }
  | { readonly kind: 'upcoming'; readonly item: UpcomingDeferredPaymentItem };

export interface UseAdminPendenciesOptions {
  readonly enabled: boolean;
  readonly sessionToken?: string | null;
  readonly onDataChanged?: () => void;
}

export const SNOOZE_SUCCESS_MESSAGE =
  'Adiado! Se não for resolvido, voltará a aparecer em 24 horas.';

const EMPTY_SUMMARY: AdminPendenciesSummary = {
  timezone: 'America/Manaus',
  generatedAt: '',
  dueAlerts: [],
  allOpenPendencies: [],
  upcomingDeferredPayments: [],
  totals: {
    dueAlertsCount: 0,
    totalOpenCount: 0,
    totalPendingAmount: 0,
  },
};

export function useAdminPendencies({
  enabled,
  sessionToken = null,
  onDataChanged,
}: UseAdminPendenciesOptions) {
  const [summary, setSummary] = useState<AdminPendenciesSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState<boolean>(false);
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [directTarget, setDirectTarget] = useState<DirectPendencyTarget | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const lastSyncAtRef = useRef<number>(0);
  const previousDueCountRef = useRef<number>(0);
  const hasAutoOpenedOnceRef = useRef<boolean>(false);

  const refreshPendencies = useCallback(
    async (options?: { readonly force?: boolean; readonly openIfDue?: boolean }) => {
      if (!enabled) return;
      const nowMs = Date.now();
      if (!options?.force && nowMs - lastSyncAtRef.current < 4500) {
        return;
      }
      lastSyncAtRef.current = nowMs;
      setLoading(true);
      setErrorMessage(null);
      try {
        const next = await fetchAdminPendencies(sessionToken);
        setSummary(next);
        const dueCount = next.dueAlerts.length;
        const shouldOpen =
          dueCount > 0 &&
          (!hasAutoOpenedOnceRef.current ||
            options?.openIfDue ||
            dueCount > previousDueCountRef.current);
        if (shouldOpen) {
          setDirectTarget(null);
          setModalOpen(true);
          hasAutoOpenedOnceRef.current = true;
        }
        previousDueCountRef.current = dueCount;
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar as pendências do estúdio.',
        );
      } finally {
        setLoading(false);
      }
    },
    [enabled, sessionToken],
  );

  // Sincroniza ao entrar no painel admin
  useEffect(() => {
    if (!enabled) {
      hasAutoOpenedOnceRef.current = false;
      previousDueCountRef.current = 0;
      setModalOpen(false);
      setDirectTarget(null);
      setSummary(EMPTY_SUMMARY);
      return;
    }
    void refreshPendencies({ force: true, openIfDue: true });
  }, [enabled, refreshPendencies]);

  // Sincroniza ao retornar foco para a aba/janela
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const handleFocusOrVisibility = () => {
      if (document.visibilityState === 'hidden') return;
      void refreshPendencies({ openIfDue: true });
    };
    window.addEventListener('focus', handleFocusOrVisibility);
    document.addEventListener('visibilitychange', handleFocusOrVisibility);
    return () => {
      window.removeEventListener('focus', handleFocusOrVisibility);
      document.removeEventListener('visibilitychange', handleFocusOrVisibility);
    };
  }, [enabled, refreshPendencies]);

  // Auto-dispensa toast após 5s
  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const openAlertsModal = useCallback(() => {
    setDirectTarget(null);
    setModalOpen(true);
  }, []);

  const openDirectTarget = useCallback((target: DirectPendencyTarget) => {
    setDirectTarget(target);
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setDirectTarget(null);
  }, []);

  const handleSnooze = useCallback(
    async (pendencyId: string, hours = 24) => {
      await snoozeAdminPendency(pendencyId, hours, sessionToken);
      const next = await fetchAdminPendencies(sessionToken);
      setSummary(next);
      previousDueCountRef.current = next.dueAlerts.length;
      setToastMessage(SNOOZE_SUCCESS_MESSAGE);
      onDataChanged?.();
      if (directTarget || next.dueAlerts.length === 0) {
        setModalOpen(false);
        setDirectTarget(null);
      }
    },
    [directTarget, onDataChanged, sessionToken],
  );

  const handleResolveService = useCallback(
    async (input: {
      readonly appointmentId: string;
      readonly finalStatus: 'completed' | 'no_show' | 'cancelled_by_admin';
      readonly paymentMode: 'pay_now' | 'pay_later' | 'none';
      readonly paymentMethod?: PaymentMethod | null;
      readonly paymentType?: PaymentType;
      readonly amountPaid?: number | null;
      readonly dueDate?: string | null;
      readonly notes?: string | null;
    }): Promise<PendencyResolutionResult> => {
      const result = await resolveAdminServicePendency(input, sessionToken);
      const next = await fetchAdminPendencies(sessionToken);
      setSummary(next);
      previousDueCountRef.current = next.dueAlerts.length;
      onDataChanged?.();
      return result;
    },
    [onDataChanged, sessionToken],
  );

  const handleSettleDeferred = useCallback(
    async (input: {
      readonly paymentId: string;
      readonly action: 'pay' | 'reschedule_date';
      readonly paymentMethod?: PaymentMethod | null;
      readonly amountPaid?: number | null;
      readonly newDueDate?: string | null;
      readonly notes?: string | null;
    }): Promise<DeferredPaymentSettleResult> => {
      const result = await settleAdminDeferredPayment(input, sessionToken);
      const next = await fetchAdminPendencies(sessionToken);
      setSummary(next);
      previousDueCountRef.current = next.dueAlerts.length;
      onDataChanged?.();
      return result;
    },
    [onDataChanged, sessionToken],
  );

  return {
    summary,
    loading,
    modalOpen,
    setModalOpen,
    directTarget,
    openAlertsModal,
    openDirectTarget,
    closeModal,
    toastMessage,
    setToastMessage,
    errorMessage,
    refreshPendencies,
    handleSnooze,
    handleResolveService,
    handleSettleDeferred,
  };
}
