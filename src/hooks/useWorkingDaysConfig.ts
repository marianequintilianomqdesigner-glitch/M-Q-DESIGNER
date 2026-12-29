import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchWorkingDaysConfig,
  peekCachedWorkingDaysConfig,
  saveWorkingDaysConfig,
  subscribeWorkingDaysConfig,
} from '../services/workingDaysService';
import {
  DEFAULT_WORKING_DAYS_CONFIG,
  type WorkingDayEntry,
  type WorkingDaysConfigData,
} from '../utils/workingDays';
import {
  formatPublicOperatingHoursSummary,
  formatWorkingDaysCompactSummary,
} from '../utils/workingDaysRules';

export interface UseWorkingDaysConfigResult {
  readonly config: WorkingDaysConfigData;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly compactSummary: string;
  readonly publicHoursSummary: string;
  readonly reload: (forceRefresh?: boolean) => Promise<WorkingDaysConfigData>;
  readonly saveDays: (days: readonly WorkingDayEntry[]) => Promise<WorkingDaysConfigData>;
}

/**
 * Hook centralizado para consumir e atualizar `working_days_config`
 * na Vitrine Pública, Portal do Cliente e Portal do Administrador.
 */
export function useWorkingDaysConfig(): UseWorkingDaysConfigResult {
  const initialCached = peekCachedWorkingDaysConfig();
  const [config, setConfig] = useState<WorkingDaysConfigData>(
    () => initialCached ?? DEFAULT_WORKING_DAYS_CONFIG,
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCached);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const loaded = await fetchWorkingDaysConfig({ forceRefresh });
      setConfig(loaded);
      return loaded;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar os Dias de Atendimento.';
      setError(msg);
      return peekCachedWorkingDaysConfig() ?? DEFAULT_WORKING_DAYS_CONFIG;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeWorkingDaysConfig((next) => {
      setConfig(next);
      setLoading(false);
    });
    void reload(false);
    return unsubscribe;
  }, [reload]);

  const saveDays = useCallback(async (days: readonly WorkingDayEntry[]) => {
    setSaving(true);
    setError(null);
    try {
      const saved = await saveWorkingDaysConfig(days);
      setConfig(saved);
      return saved;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar os Dias de Atendimento.';
      setError(msg);
      throw err;
    } finally {
      setSaving(false);
    }
  }, []);

  const compactSummary = useMemo(
    () => formatWorkingDaysCompactSummary(config),
    [config],
  );

  const publicHoursSummary = useMemo(
    () => formatPublicOperatingHoursSummary(config),
    [config],
  );

  return {
    config,
    loading,
    saving,
    error,
    compactSummary,
    publicHoursSummary,
    reload,
    saveDays,
  };
}
