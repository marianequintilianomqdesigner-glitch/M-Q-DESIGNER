import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CLIENT_PENDENCIES_CACHE_KEY,
  fetchClientPendenciesFast,
  type ClientPendenciesFastResult,
  type ClientPendencyFastItem,
} from '../services/clientPendenciesService';
import {
  getSmartCacheEntry,
  subscribeSmartCache,
} from '../store/smartDataCache';
import { MQ_REALTIME_DOMAIN_EVENT } from './useSmartRealtimeSync';

export interface UseClientPendenciesModalOptions {
  readonly enabled: boolean;
  readonly userId?: string | null;
}

export interface UseClientPendenciesModalResult {
  readonly data: ClientPendenciesFastResult | null;
  readonly modalItems: readonly ClientPendencyFastItem[];
  readonly openCount: number;
  readonly modalOpen: boolean;
  readonly openModal: () => void;
  readonly closeModal: () => void;
  readonly refresh: (options?: { readonly silent?: boolean }) => Promise<void>;
}

/**
 * Controla o Modal Automático de Pendências do Portal do Cliente.
 * - Busca `client_list_pendencies_fast()` ao entrar no portal, ao voltar foco/visibilidade,
 *   via Realtime e em verificação periódica leve (60s) para detectar o término do horário.
 * - Abre automaticamente sempre que `modalItems.length > 0`.
 * - Quando todos os itens são adiados ("Resolver depois" -> 24h no banco), `modalItems` fica vazio
 *   e o modal fecha, mantendo 100% dos itens visíveis na aba "Pendências".
 * - Após 24h, o banco devolve novamente os itens em `modal_items` e o modal volta a abrir.
 */
export function useClientPendenciesModal({
  enabled,
  userId = null,
}: UseClientPendenciesModalOptions): UseClientPendenciesModalResult {
  const [data, setData] = useState<ClientPendenciesFastResult | null>(() => {
    if (!enabled) return null;
    return (
      getSmartCacheEntry<ClientPendenciesFastResult>(
        CLIENT_PENDENCIES_CACHE_KEY,
      )?.data ?? null
    );
  });
  const [modalOpen, setModalOpen] = useState<boolean>(false);

  const inFlightRef = useRef<boolean>(false);
  const dismissedSignatureRef = useRef<string | null>(null);

  const applyResult = useCallback(
    (next: ClientPendenciesFastResult) => {
      setData(next);
      if (next.modalItems.length === 0) {
        dismissedSignatureRef.current = null;
        setModalOpen(false);
        return;
      }

      const signature = next.modalItems
        .map((item) => item.appointmentId)
        .sort()
        .join(',');

      if (dismissedSignatureRef.current !== signature) {
        setModalOpen(true);
      }
    },
    [],
  );

  const refresh = useCallback(async () => {
    if (!enabled || inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const next = await fetchClientPendenciesFast();
      applyResult(next);
    } catch {
      // Falha silenciosa não bloqueia a navegação da cliente
    } finally {
      inFlightRef.current = false;
    }
  }, [applyResult, enabled]);

  // Busca inicial ao autenticar como cliente e limpa ao sair
  useEffect(() => {
    if (!enabled) {
      setData(null);
      setModalOpen(false);
      dismissedSignatureRef.current = null;
      return;
    }

    const cached = getSmartCacheEntry<ClientPendenciesFastResult>(
      CLIENT_PENDENCIES_CACHE_KEY,
    )?.data;
    if (cached) {
      applyResult(cached);
    }

    void refresh();
  }, [applyResult, enabled, refresh, userId]);

  // Sincronização instantânea com o cache (quando a cliente resolve/exclui/adia na aba Pendências)
  useEffect(() => {
    if (!enabled) return;
    return subscribeSmartCache(CLIENT_PENDENCIES_CACHE_KEY, () => {
      const cached = getSmartCacheEntry<ClientPendenciesFastResult>(
        CLIENT_PENDENCIES_CACHE_KEY,
      )?.data;
      if (cached) {
        setData(cached);
        if (cached.modalItems.length === 0) {
          dismissedSignatureRef.current = null;
          setModalOpen(false);
        }
      }
    });
  }, [enabled]);

  // Re-verifica ao retornar foco/visibilidade, em eventos Realtime e em timer leve (60s)
  useEffect(() => {
    if (!enabled) return;

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh();
      }
    };
    const handleFocus = () => {
      void refresh();
    };
    const handleRealtimeDomain = (event: Event) => {
      const detail = (
        event as CustomEvent<{ readonly domains?: readonly string[] }>
      ).detail;
      const domains = detail?.domains ?? [];
      if (
        domains.length === 0 ||
        domains.includes('appointments') ||
        domains.includes('my_appointments') ||
        domains.includes('pendencies') ||
        domains.includes('client_pendencies')
      ) {
        void refresh();
      }
    };

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refresh();
      }
    }, 60_000);

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, handleRealtimeDomain);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener(
        MQ_REALTIME_DOMAIN_EVENT,
        handleRealtimeDomain,
      );
    };
  }, [enabled, refresh]);

  const openModal = useCallback(() => {
    dismissedSignatureRef.current = null;
    setModalOpen(true);
    void refresh();
  }, [refresh]);

  const closeModal = useCallback(() => {
    setModalOpen(false);
    const items = data?.modalItems ?? [];
    if (items.length > 0) {
      dismissedSignatureRef.current = items
        .map((item) => item.appointmentId)
        .sort()
        .join(',');
    }
  }, [data?.modalItems]);

  return {
    data,
    modalItems: data?.modalItems ?? [],
    openCount: data?.openCount ?? 0,
    modalOpen,
    openModal,
    closeModal,
    refresh,
  };
}
