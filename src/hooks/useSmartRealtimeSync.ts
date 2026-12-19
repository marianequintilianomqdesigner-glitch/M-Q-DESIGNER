import { useEffect, useRef } from 'react';
import { getSupabaseClient } from '../lib/supabase';
import {
  computeChangedDomainsFromVersions,
  invalidateSmartCache,
  invalidateSmartCacheByTable,
  mapVersionDomainsToCachePrefixes,
  setSmartCacheUserScope,
} from '../store/smartDataCache';

const REALTIME_MONITORED_TABLES = [
  'appointments',
  'payments',
  'cash_transactions',
  'admin_pendencies',
  'appointment_renewal_requests',
  'services',
  'profiles',
  'pre_registered_clients',
  'direct_messages',
  'direct_conversations',
  'notification_events',
  'waitlist_entries',
  'bot_health_state',
  'gmail_push_bot_queue',
  'client_experience_config',
  'loyalty_transactions',
  'reviews',
  'inventory_items',
  'business_goals',
] as const;

const VISIBILITY_REVALIDATE_THRESHOLD_MS = 60_000;
const REALTIME_DEBOUNCE_MS = 350;

export const MQ_REALTIME_DOMAIN_EVENT = 'mq:realtime-domain-changed';

let smartSyncChannelSeq = 0;

export interface UseSmartRealtimeSyncOptions {
  readonly userId: string | null;
  readonly enabled?: boolean;
}

/**
 * Gerenciador global de sincronização inteligente do Cache:
 * 1. Mantém o escopo do cache isolado pelo `userId` atual (limpando automaticamente ao trocar de conta).
 * 2. Assina 1 canal unificado Supabase Realtime nas 14 tabelas habilitadas pela migration 20261217000000
 *    e invalida silenciosamente apenas os domínios impactados (sem limpar telas nem exibir skeleton).
 * 3. Ao voltar para o app após mais de 60s em segundo plano, chama `get_app_data_versions()` uma única
 *    vez e revalida silenciosamente somente os domínios cuja assinatura mudou no banco.
 */
export function useSmartRealtimeSync({
  userId,
  enabled = true,
}: UseSmartRealtimeSyncOptions): void {
  const lastVersionsRef = useRef<Record<string, unknown> | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const pendingTablesRef = useRef<Set<string>>(new Set());
  const debounceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setSmartCacheUserScope(enabled ? userId : null);
  }, [enabled, userId]);

  useEffect(() => {
    if (!enabled || !userId) return;
    const client = getSupabaseClient();
    if (!client) return;

    let active = true;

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

    // Canal único Realtime para todas as tabelas ativas (tópico monotônico evita colisão)
    smartSyncChannelSeq += 1;
    const channelTopic = `mq-smart-sync-${userId.slice(0, 12)}-${smartSyncChannelSeq}`;
    let channel: ReturnType<typeof client.channel> | null = null;
    try {
      let ch = client.channel(channelTopic);
      for (const table of REALTIME_MONITORED_TABLES) {
        ch = ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table },
          () => {
            scheduleTableInvalidation(table);
          },
        );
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
  }, [enabled, userId]);
}
