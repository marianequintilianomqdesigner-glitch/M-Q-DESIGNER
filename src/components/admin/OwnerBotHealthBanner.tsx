import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, RefreshCw } from 'lucide-react';
import {
  fetchOwnerBotHealthAlerts,
  type OwnerBotHealthAlertSummary,
} from '../../services/botHealthService';

interface OwnerBotHealthBannerProps {
  readonly userRole?: string | null;
  readonly showOpenDiagnosticsCta?: boolean;
  readonly onOpenBotDiagnostics?: () => void;
}

/**
 * Banner discreto e de alta prioridade exibido exclusivamente para a proprietária (`owner`)
 * quando algum canal automático (Gmail SMTP, Push PWA ou Fila do Robô) acumula falhas críticas.
 */
export function OwnerBotHealthBanner({
  userRole = null,
  showOpenDiagnosticsCta = true,
  onOpenBotDiagnostics,
}: OwnerBotHealthBannerProps) {
  const isOwner = userRole === 'owner';
  const [summary, setSummary] = useState<OwnerBotHealthAlertSummary | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadAlerts = useCallback(
    async (force = false) => {
      if (!isOwner) return;
      if (force) setRefreshing(true);
      try {
        const result = await fetchOwnerBotHealthAlerts({ force });
        setSummary(result);
      } finally {
        setRefreshing(false);
      }
    },
    [isOwner],
  );

  useEffect(() => {
    if (!isOwner) return;
    void loadAlerts(false);
  }, [isOwner, loadAlerts]);

  if (!isOwner || !summary || !summary.hasCriticalAlert) {
    return null;
  }

  const primaryAlert = summary.activeAlerts[0];
  if (!primaryAlert) return null;

  const affectedLabels = summary.activeAlerts
    .map((item) => item.label)
    .join(' e ');

  return (
    <div
      role="alert"
      data-testid="owner-bot-health-banner"
      className="flex shrink-0 flex-col gap-2 rounded-xl border border-amber-400/50 bg-amber-950/35 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-400/45 bg-amber-500/15 text-amber-300">
          <AlertTriangle size={14} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-semibold leading-snug text-amber-100">
            Alerta de saúde do Robô · {affectedLabels}
            <span className="ml-1.5 font-mono text-[11px] font-normal text-amber-300">
              ({primaryAlert.consecutiveFailures}{' '}
              {primaryAlert.consecutiveFailures === 1
                ? 'falha seguida'
                : 'falhas seguidas'}
              )
            </span>
          </p>
          {primaryAlert.lastError && (
            <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-amber-200/85">
              {primaryAlert.lastError}
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
        {showOpenDiagnosticsCta && onOpenBotDiagnostics ? (
          <button
            type="button"
            data-testid="owner-bot-health-open-btn"
            onClick={onOpenBotDiagnostics}
            className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
          >
            <span>Abrir Diagnóstico do Robô</span>
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            data-testid="owner-bot-health-refresh-btn"
            disabled={refreshing}
            onClick={() => void loadAlerts(true)}
            className="inline-flex min-h-[32px] items-center justify-center gap-1.5 rounded-lg border border-amber-400/45 bg-mq-black/70 px-2.5 text-[11px] font-semibold text-amber-200 transition-colors hover:border-amber-300 disabled:opacity-55 whitespace-nowrap"
          >
            <RefreshCw
              size={12}
              className={refreshing ? 'animate-spin' : ''}
              aria-hidden="true"
            />
            <span>{refreshing ? 'Verificando...' : 'Revalidar'}</span>
          </button>
        )}
      </div>
    </div>
  );
}
