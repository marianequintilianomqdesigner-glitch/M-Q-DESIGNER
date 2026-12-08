import { useEffect, useRef } from 'react';
import { syncOverdueAppointments } from '../services/appointmentsService';

interface UseSyncOverdueOptions {
  readonly enabled?: boolean;
  readonly sessionToken?: string | null;
  readonly intervalMs?: number;
  readonly onSynced?: (suspendedCount: number) => void;
}

/**
 * Sincronização gratuita e automática de atrasos (`sync_overdue_appointments`).
 * - Executa ao montar a tela (Dashboard/Agenda Admin ou "Meus Agendamentos" Cliente).
 * - Reexecuta a cada 60 segundos enquanto a aba estiver visível (`document.visibilityState === 'visible'`).
 * - Reexecuta ao retornar à aba após ficar em segundo plano.
 */
export function useSyncOverdueAppointments({
  enabled = true,
  sessionToken = null,
  intervalMs = 60_000,
  onSynced,
}: UseSyncOverdueOptions = {}): void {
  const onSyncedRef = useRef(onSynced);
  onSyncedRef.current = onSynced;
  const lastRunRef = useRef<number>(0);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let inFlight = false;

    const runSync = async (force = false) => {
      if (cancelled || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible' && !force) {
        return;
      }
      const now = Date.now();
      if (!force && now - lastRunRef.current < 15_000) {
        return;
      }

      inFlight = true;
      lastRunRef.current = now;
      try {
        const result = await syncOverdueAppointments(sessionToken);
        if (!cancelled && result.suspendedCount > 0) {
          onSyncedRef.current?.(result.suspendedCount);
        }
      } catch {
        // Falha silenciosa: a sincronização voltará a tentar no próximo ciclo
      } finally {
        inFlight = false;
      }
    };

    const initialTimer = window.setTimeout(() => {
      void runSync(true);
    }, 1500);

    const timer = window.setInterval(() => {
      void runSync(false);
    }, intervalMs);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runSync(false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, sessionToken, intervalMs]);
}
