import { useEffect, useMemo, useState } from 'react';
import { getSupabaseClient } from '../lib/supabase';
import {
  DEFAULT_SERVER_TIMEZONE,
  formatLiveServerClock,
  normalizeServerClockPayload,
  type LiveServerClockSnapshot,
} from '../utils/serverClock';

const RESYNC_AFTER_HIDDEN_MS = 15 * 60 * 1000;

interface SharedServerClockState {
  offsetMs: number;
  timezoneIana: string;
  syncedWithServer: boolean;
  lastSyncedAtMs: number;
}

const sharedState: SharedServerClockState = {
  offsetMs: 0,
  timezoneIana: DEFAULT_SERVER_TIMEZONE,
  syncedWithServer: false,
  lastSyncedAtMs: 0,
};

let inFlightSync: Promise<void> | null = null;
const stateListeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of stateListeners) {
    listener();
  }
}

/**
 * Inicializa imediatamente o relógio a partir do objeto `server_clock` retornado
 * por `get_fast_boot_context()`, evitando qualquer consulta extra no boot.
 */
export function seedServerClockFromBoot(rawClock: unknown): boolean {
  const normalized = normalizeServerClockPayload(rawClock);
  if (!normalized) return false;
  const now = Date.now();
  sharedState.offsetMs = normalized.server_epoch_ms - now;
  sharedState.timezoneIana = normalized.timezone_iana;
  sharedState.syncedWithServer = true;
  sharedState.lastSyncedAtMs = now;
  notifyListeners();
  return true;
}

/**
 * Sincroniza silenciosamente com `get_server_clock_context()` em segundo plano,
 * sem nunca bloquear o boot ou o Splash Screen.
 */
export async function syncServerClockInBackground(
  options: { readonly force?: boolean } = {},
): Promise<void> {
  if (!options.force && sharedState.syncedWithServer) {
    return;
  }
  if (inFlightSync) {
    return inFlightSync;
  }

  const client = getSupabaseClient();
  if (!client) {
    return;
  }

  inFlightSync = (async () => {
    try {
      const { data, error } = await client.rpc('get_server_clock_context');
      if (!error && data) {
        seedServerClockFromBoot(data);
      }
    } catch {
      // Mantém o relógio local em funcionamento sem interromper a interface
    } finally {
      inFlightSync = null;
    }
  })();

  return inFlightSync;
}

/**
 * Motor global de relógio ao vivo sincronizado com o servidor.
 * - Atualiza a cada 1 segundo localmente (`Date.now() + offsetMs`), zero chamadas repetidas ao banco.
 * - Recalcula automaticamente turno e saudação quando o horário virar de turno.
 * - Re-sincroniza silenciosamente se o aplicativo voltar do segundo plano após mais de 15 minutos.
 */
export function useServerClock(): LiveServerClockSnapshot {
  const [tickNowMs, setTickNowMs] = useState<number>(() => Date.now());
  const [, setSyncVersion] = useState<number>(0);

  useEffect(() => {
    const handleSyncChange = () => {
      setSyncVersion((prev) => prev + 1);
      setTickNowMs(Date.now());
    };

    stateListeners.add(handleSyncChange);

    if (!sharedState.syncedWithServer) {
      void syncServerClockInBackground();
    }

    const timer = window.setInterval(() => {
      setTickNowMs(Date.now());
    }, 1000);

    let hiddenSinceMs: number | null =
      document.visibilityState === 'hidden' ? Date.now() : null;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenSinceMs = Date.now();
        return;
      }
      setTickNowMs(Date.now());
      if (
        hiddenSinceMs !== null &&
        Date.now() - hiddenSinceMs > RESYNC_AFTER_HIDDEN_MS
      ) {
        void syncServerClockInBackground({ force: true });
      }
      hiddenSinceMs = null;
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      stateListeners.delete(handleSyncChange);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return useMemo(() => {
    const serverAdjustedEpochMs = tickNowMs + sharedState.offsetMs;
    return formatLiveServerClock(
      serverAdjustedEpochMs,
      sharedState.timezoneIana,
      sharedState.syncedWithServer,
    );
  }, [tickNowMs]);
}
