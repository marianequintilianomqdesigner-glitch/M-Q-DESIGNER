import { useEffect } from 'react';
import { useSmartQuery } from './useSmartQuery';
import { MQ_REALTIME_DOMAIN_EVENT } from './useSmartRealtimeSync';
import {
  MQ_CLIENT_EXPERIENCE_UPDATED_EVENT,
  fetchPublicClientExperienceConfig,
} from '../services/clientExperienceService';
import {
  DEFAULT_CLIENT_EXPERIENCE_CONFIG,
  type ClientExperienceConfig,
} from '../utils/clientExperienceConfig';

export const CLIENT_EXPERIENCE_CACHE_KEY = 'public:client-experience-config';

export function useClientExperienceConfig() {
  const query = useSmartQuery<ClientExperienceConfig>(
    CLIENT_EXPERIENCE_CACHE_KEY,
    fetchPublicClientExperienceConfig,
    {
      scope: 'public',
      realtimeTables: ['client_experience_config'],
      staleTimeMs: 10 * 60 * 1000,
    },
  );

  useEffect(() => {
    const onLocalUpdate = (event: Event) => {
      const custom = event as CustomEvent<{
        config?: ClientExperienceConfig | null;
      }>;
      if (custom.detail?.config) {
        query.mutateLocal(custom.detail.config);
      } else {
        void query.refetch({ force: true });
      }
    };

    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k.startsWith('public:client-experience') ||
            k.startsWith('client:loyalty'),
        )
      ) {
        void query.refetch({ force: true });
      }
    };

    window.addEventListener(MQ_CLIENT_EXPERIENCE_UPDATED_EVENT, onLocalUpdate);
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(
        MQ_CLIENT_EXPERIENCE_UPDATED_EVENT,
        onLocalUpdate,
      );
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [query.mutateLocal, query.refetch]);

  return {
    config: query.data ?? DEFAULT_CLIENT_EXPERIENCE_CONFIG,
    isInitialLoading: query.isInitialLoading,
    isRefreshing: query.isRefreshing,
    error: query.error,
    refetch: query.refetch,
    setConfig: query.mutateLocal,
  };
}
