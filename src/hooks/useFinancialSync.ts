import { useEffect, useRef, useState } from 'react';
import { translateSupabaseError } from '../lib/safeSupabaseCall';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import {
  deletePreviewFinancialEntryState,
  getPreviewFinanceSnapshot,
  invalidateFinanceCaches,
  isFinancePreviewMode,
} from '../services/financeService';
import {
  buildCashOverviewFromRecords,
  normalizeCashOverview,
  normalizeDeleteFinancialEntryResult,
  type CashOverviewEntryType,
  type CashOverviewPayload,
  type DeleteFinancialEntrySuccess,
} from '../utils/financialSync';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../store/smartDataCache';
import { CASH_DELETE_INVALIDATION_KEYS } from '../utils/historyFinancialSync';
import { getLocalIsoDate } from '../utils/scheduling';

type FinancialRefreshListener = (payload?: CashOverviewPayload | null) => void;

const CASH_OVERVIEW_SMART_KEY = 'admin:cash:overview';
const CASH_OVERVIEW_REALTIME_TABLES = [
  'payments',
  'cash_transactions',
  'appointments',
] as const;

const listeners = new Set<FinancialRefreshListener>();
let sharedVersion = 0;

// Canal Supabase Realtime compartilhado (ref-counted) com debounce de 250ms
let activeRealtimeSubscribers = 0;
let financialRealtimeChannelSeq = 0;
let realtimeCleanup: (() => void) | null = null;
let realtimeDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function storeCashOverviewInSmartCache(overview: CashOverviewPayload): void {
  setSmartCache<CashOverviewPayload>(CASH_OVERVIEW_SMART_KEY, overview, {
    realtimeTables: CASH_OVERVIEW_REALTIME_TABLES,
    scope: 'user',
  });
}

function notifyAllListeners(overview?: CashOverviewPayload | null): void {
  sharedVersion += 1;
  const safeOverview = overview ? normalizeCashOverview(overview) : null;
  if (safeOverview) {
    storeCashOverviewInSmartCache(safeOverview);
  }
  for (const listener of listeners) {
    try {
      listener(safeOverview);
    } catch {
      // Isola falhas de assinantes individuais
    }
  }
}

/**
 * Dispara atualização reativa global para Caixa, Dashboard, Relatórios, CRM,
 * Metas, Agenda e Pendências, invalidando caches de consulta.
 */
export function triggerFinancialRefresh(
  updatedOverview?: CashOverviewPayload | null,
): void {
  const safeOverview = updatedOverview
    ? normalizeCashOverview(updatedOverview)
    : null;
  if (safeOverview) {
    storeCashOverviewInSmartCache(safeOverview);
  }
  invalidateFinanceCaches();
  notifyAllListeners(safeOverview);
}

export function subscribeFinancialRefresh(
  listener: FinancialRefreshListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function peekLatestCashOverview(): CashOverviewPayload | null {
  const cached = getSmartCacheEntry<CashOverviewPayload>(CASH_OVERVIEW_SMART_KEY);
  return cached?.data ? normalizeCashOverview(cached.data) : null;
}

function scheduleRealtimeRefresh(): void {
  if (realtimeDebounceTimer) {
    clearTimeout(realtimeDebounceTimer);
  }
  realtimeDebounceTimer = setTimeout(() => {
    realtimeDebounceTimer = null;
    triggerFinancialRefresh();
  }, 250);
}

function acquireFinancialRealtimeChannel(): () => void {
  activeRealtimeSubscribers += 1;

  if (activeRealtimeSubscribers === 1) {
    let cancelled = false;
    void (async () => {
      try {
        const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
        if (cancelled || !client) return;

        financialRealtimeChannelSeq += 1;
        const channelTopic = `mq-financial-sync-realtime-${financialRealtimeChannelSeq}`;
        const channel = client
          .channel(channelTopic)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'payments' },
            () => {
              scheduleRealtimeRefresh();
            },
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'cash_transactions' },
            () => {
              scheduleRealtimeRefresh();
            },
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'appointments' },
            () => {
              scheduleRealtimeRefresh();
            },
          )
          .subscribe();

        if (cancelled) {
          void client.removeChannel(channel);
          return;
        }

        realtimeCleanup = () => {
          try {
            void client.removeChannel(channel);
          } catch {
            // ignora falha de limpeza
          }
        };
      } catch (realtimeErr) {
        console.warn(
          '[useFinancialSync] Falha não bloqueante ao assinar canal Realtime:',
          realtimeErr,
        );
      }
    })();

    return () => {
      cancelled = true;
      activeRealtimeSubscribers = Math.max(0, activeRealtimeSubscribers - 1);
      if (activeRealtimeSubscribers === 0) {
        if (realtimeDebounceTimer) {
          clearTimeout(realtimeDebounceTimer);
          realtimeDebounceTimer = null;
        }
        realtimeCleanup?.();
        realtimeCleanup = null;
      }
    };
  }

  return () => {
    activeRealtimeSubscribers = Math.max(0, activeRealtimeSubscribers - 1);
    if (activeRealtimeSubscribers === 0) {
      if (realtimeDebounceTimer) {
        clearTimeout(realtimeDebounceTimer);
        realtimeDebounceTimer = null;
      }
      realtimeCleanup?.();
      realtimeCleanup = null;
    }
  };
}

/**
 * Fonte Única de Dados Financeiros do Caixa e Extrato Geral:
 * Chama exclusivamente a RPC `admin_get_cash_overview(p_start_date, p_end_date)`.
 */
export async function fetchCashOverviewRpc(options?: {
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  readonly sessionToken?: string | null;
}): Promise<CashOverviewPayload> {
  const startDate = options?.startDate ?? null;
  const endDate = options?.endDate ?? null;

  if (isFinancePreviewMode(options?.sessionToken)) {
    const snap = getPreviewFinanceSnapshot();
    const overview = normalizeCashOverview(
      buildCashOverviewFromRecords({
        payments: snap.payments,
        transactions: snap.transactions,
        appointments: snap.appointments,
        todayIso: getLocalIsoDate(new Date()),
        startDate,
        endDate,
      }),
    );
    storeCashOverviewInSmartCache(overview);
    return overview;
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data, error } = await (
    client.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message?: string } | null }>
  )('admin_get_cash_overview', {
    p_start_date: startDate,
    p_end_date: endDate,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível carregar o panorama do caixa.',
      ),
    );
  }

  const normalized = normalizeCashOverview(data);
  storeCashOverviewInSmartCache(normalized);
  return normalized;
}

/**
 * Exclusão atômica sincronizada no Extrato Geral do Caixa:
 * Chama exclusivamente `supabase.rpc('admin_delete_financial_entry', ...)`.
 * Jamais executa `.from('payments').delete()` ou `.from('cash_transactions').delete()`.
 */
export async function deleteFinancialEntryRpc(input: {
  readonly entryType: CashOverviewEntryType;
  readonly entryId: string;
  readonly reason?: string | null;
  readonly sessionToken?: string | null;
}): Promise<DeleteFinancialEntrySuccess> {
  const trimmedReason =
    typeof input.reason === 'string' && input.reason.trim().length > 0
      ? input.reason.trim().slice(0, 300)
      : 'Excluído pelo administrador no Extrato Geral';

  if (isFinancePreviewMode(input.sessionToken)) {
    const deleted = deletePreviewFinancialEntryState(
      input.entryType,
      input.entryId,
    );
    const snap = getPreviewFinanceSnapshot();
    const updatedOverview = normalizeCashOverview(
      buildCashOverviewFromRecords({
        payments: snap.payments,
        transactions: snap.transactions,
        appointments: snap.appointments,
        todayIso: getLocalIsoDate(new Date()),
        startDate: null,
        endDate: null,
      }),
    );
    const result: DeleteFinancialEntrySuccess = {
      deleted: true,
      entry_type: input.entryType,
      entry_id: input.entryId,
      removed_amount: deleted.removedAmount,
      appointment_id: deleted.appointmentId,
      appointment_payment_status: deleted.appointmentPaymentStatus,
      updated_overview: updatedOverview,
    };
    triggerFinancialRefresh(updatedOverview);
    return result;
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data, error } = await (
    client.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message?: string } | null }>
  )('admin_delete_financial_entry', {
    p_entry_type: input.entryType,
    p_entry_id: input.entryId,
    p_reason: trimmedReason,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível excluir o lançamento financeiro.',
      ),
    );
  }

  const parsed = normalizeDeleteFinancialEntryResult(data);
  if (!parsed) {
    throw new Error(
      'Resposta inesperada ao excluir o lançamento financeiro. Tente novamente.',
    );
  }

  invalidateSmartCache([...CASH_DELETE_INVALIDATION_KEYS], {
    backgroundRefresh: true,
  });
  triggerFinancialRefresh(parsed.updated_overview);
  return parsed;
}

/**
 * Hook reativo consumido por Caixa, Dashboard, Relatórios, CRM, Metas e Agenda/Pendências.
 * Combina o barramento local (`triggerFinancialRefresh`) + Supabase Realtime (250ms debounce)
 * nas tabelas `payments` e `cash_transactions`.
 */
export function useFinancialSync(options?: {
  readonly enabled?: boolean;
  readonly onRefresh?: (updatedOverview?: CashOverviewPayload | null) => void;
}) {
  const enabled = options?.enabled !== false;
  const onRefreshRef = useRef(options?.onRefresh);
  onRefreshRef.current = options?.onRefresh;

  const [version, setVersion] = useState<number>(sharedVersion);
  const [latestOverview, setLatestOverview] =
    useState<CashOverviewPayload | null>(() => peekLatestCashOverview());

  useEffect(() => {
    if (!enabled) return;

    const unsubscribeBus = subscribeFinancialRefresh((overview) => {
      setVersion(sharedVersion);
      if (overview) {
        setLatestOverview(overview);
      }
      onRefreshRef.current?.(overview ?? null);
    });

    const releaseRealtime = acquireFinancialRealtimeChannel();

    return () => {
      unsubscribeBus();
      releaseRealtime();
    };
  }, [enabled]);

  return {
    version,
    latestOverview,
    triggerFinancialRefresh,
  };
}
