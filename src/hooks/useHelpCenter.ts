import { useCallback } from 'react';
import { useSmartQuery } from './useSmartQuery';
import { fetchHelpCenterTopics } from '../services/helpCenterService';
import type { HelpCenterPayload, HelpCenterScope } from '../utils/helpCenter';

const HELP_CENTER_STALE_TIME_MS = 10 * 60 * 1000;

export function useHelpCenter(scope: HelpCenterScope, enabled = true) {
  const fetcher = useCallback(
    () => fetchHelpCenterTopics(scope),
    [scope],
  );

  return useSmartQuery<HelpCenterPayload>(
    `help-center:${scope}`,
    fetcher,
    {
      enabled,
      scope: scope === 'login' ? 'public' : 'user',
      staleTimeMs: HELP_CENTER_STALE_TIME_MS,
      realtimeTables: ['help_center_topics', 'client_experience_config'],
    },
  );
}
