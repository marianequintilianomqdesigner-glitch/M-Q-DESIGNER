import { useEffect, useRef } from 'react';
import { getSupabaseClient } from '../lib/supabase';
import {
  computeChangedDomainsFromVersions,
  invalidateSmartCache,
  invalidateSmartCacheByTable,
  mapVersionDomainsToCachePrefixes,
  setSmartCacheSessionScope,
} from '../store/smartDataCache';
import { resolveRealtimeSubscriptionsForRole } from '../utils/sessionIsolation';

const VISIBILITY_REVALIDATE_THRESHOLD_MS = 60_000;
const REALTIME_DEBOUNCE_MS = 350;

export const MQ_REALTIME_DOMAIN_EVENT = 'mq:realtime-domain-changed';

let smartSyncChannelSeq = 0;

export interface UseSmartRealtimeSyncOptions {
  readonly userId: string | null;
  readonly role?: string | null;
  readonly enabled?: boolean;
}

/**
 * Gerenciador global de sincronização inteligente do Cache:
 * 1. Mantém o escopo do cache isolado por `${role}:${userId}:` (limpando automaticamente ao trocar de conta ou papel).
 * 2. Assina 1 canal unificado Supabase Realtime estritamente filtrado pelo papel atual:
 *    - `owner` / `admin`: tabelas operacionais do estúdio.
 *    - `client`: SOMENTE registros do próprio `userId` + catálogo público (ZERO tabelas administrativas).
 *    - Sem `role` ou `userId`: ZERO canais abertos.
 * 3. Ao voltar para o app após mais de 60s em segundo plano, chama `get_app_data_versions()` uma única
 *    vez e revalida silenciosamente somente os domínios cuja assinatura mudou no banco.
 */
export function useSmartRealtimeSync({
  userId,
  role = null,
  enabled = true,
}: UseSmartRealtimeSyncOptions): void {
  const lastVersionsRef = useRef<Record<string, unknown> | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const pendingTablesRef = useRef<Set<string>>(new Set());
  const debounceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setSmartCacheSessionScope(
      enabled ? userId : null,
      enabled ? (role ?? null) : null,
    );
  }, [enabled, userId, role]);

  useEffect(() => {
    if (!enabled || !userId || !role) return;
    const subscriptions = resolveRealtimeSubscriptionsForRole(role, userId);
    if (subscriptions.length === 0) return;

    const client = getSupabaseClient();
    if (!client) return;

    let active = true;
    lastVersionsRef.current = null;

    const flushPendingTables = () => {
      debounceTimerRef.current = null;
      if (!active || pendingTablesRef.current.size === 0) return;
      const changedTables = Array.from(pendingTablesRef.current);
      pendingTablesRef.current.clear();

      const invalidatedKeys = new Set<string>();
      for (const table of changedTables) {
        for (const key of invalidateSmartCacheByTable(table)) {
          invalidatedKeys.add(key);
        }
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(MQ_REALTIME_DOMAIN_EVENT, {
            detail: {
              tables: changedTables,
              keys: Array.from(invalidatedKeys),
            },
          }),
        );
      }
    };

    const scheduleTableInvalidation = (table: string) => {
      pendingTablesRef.current.add(table);
      if (debounceTimerRef.current !== null) return;
      debounceTimerRef.current = window.setTimeout(
        flushPendingTables,
        REALTIME_DEBOUNCE_MS,
      );
    };

    // Baseline silenciosa de versões para comparação futura em visibilitychange
    const fetchVersionsSnapshot = async (applyDiff: boolean) => {
      try {
        const { data, error } = await client.rpc('get_app_data_versions');
        if (!active || error || !data || typeof data !== 'object') return;
        const nextVersions = data as Record<string, unknown>;
        if (applyDiff && lastVersionsRef.current) {
          const changedDomains = computeChangedDomainsFromVersions(
            lastVersionsRef.current,
            nextVersions,
          );
          if (changedDomains.length > 0) {
            const prefixes = mapVersionDomainsToCachePrefixes(changedDomains);
            const keys = invalidateSmartCache(prefixes, {
              backgroundRefresh: true,
            });
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent(MQ_REALTIME_DOMAIN_EVENT, {
                  detail: {
                    domains: changedDomains,
                    keys,
                  },
                }),
              );
            }
          }
        }
        lastVersionsRef.current = nextVersions;
      } catch {
        // Silencioso: nunca quebra a experiência se estiver offline
      }
    };

    const initialVersionTimer = window.setTimeout(() => {
      if (active) {
        void fetchVersionsSnapshot(false);
      }
    }, 1200);

    // Canal único Realtime estritamente segregado por papel e userId
    smartSyncChannelSeq += 1;
    const normalizedRole = role.trim().toLowerCase();
    const channelTopic = `mq-smart-sync-${normalizedRole}-${userId.slice(0, 12)}-${smartSyncChannelSeq}`;
    let channel: ReturnType<typeof client.channel> | null = null;
    try {
      let ch = client.channel(channelTopic);
      for (const spec of subscriptions) {
        const pgConfig = spec.filter
          ? {
              event: '*' as const,
              schema: 'public',
              table: spec.table,
              filter: spec.filter,
            }
          : {
              event: '*' as const,
              schema: 'public',
              table: spec.table,
            };
        ch = ch.on('postgres_changes', pgConfig, () => {
          scheduleTableInvalidation(spec.table);
        });
      }
      ch.subscribe();
      channel = ch;
    } catch (realtimeErr) {
      console.warn(
        '[useSmartRealtimeSync] Falha não bloqueante ao assinar canal Realtime:',
        realtimeErr,
      );
      channel = null;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        const hiddenAt = hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (
          hiddenAt !== null &&
          Date.now() - hiddenAt >= VISIBILITY_REVALIDATE_THRESHOLD_MS
        ) {
          void fetchVersionsSnapshot(true);
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      active = false;
      window.clearTimeout(initialVersionTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      pendingTablesRef.current.clear();
      if (channel) {
        try {
          void client.removeChannel(channel);
        } catch {
          // ignora falha de limpeza
        }
      }
    };
  }, [enabled, userId, role]);
}
