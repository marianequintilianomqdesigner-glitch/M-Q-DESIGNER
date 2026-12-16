import { getSupabaseClient } from '../lib/supabase';

export type BotHealthChannel = 'gmail_smtp' | 'push_pwa' | 'bot_queue';

export interface BotHealthChannelState {
  readonly channel: BotHealthChannel;
  readonly label: string;
  readonly consecutiveFailures: number;
  readonly lastFailureAt: string | null;
  readonly lastSuccessAt: string | null;
  readonly lastError: string | null;
  readonly alertActive: boolean;
  readonly lastAlertSentAt: string | null;
}

export interface OwnerBotHealthAlertSummary {
  readonly hasCriticalAlert: boolean;
  readonly activeAlerts: readonly BotHealthChannelState[];
  readonly channels: readonly BotHealthChannelState[];
}

export const BOT_HEALTH_CHANNEL_LABELS: Record<BotHealthChannel, string> = {
  gmail_smtp: 'Gmail SMTP',
  push_pwa: 'Push PWA',
  bot_queue: 'Fila do Robô',
};

const EMPTY_SUMMARY: OwnerBotHealthAlertSummary = {
  hasCriticalAlert: false,
  activeAlerts: [],
  channels: [],
};

let cachedSummary: {
  readonly data: OwnerBotHealthAlertSummary;
  readonly fetchedAt: number;
} | null = null;

const CACHE_TTL_MS = 45_000;

function isPreviewBotAlertEnabled(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('previewBotAlert') === '1';
  } catch {
    return false;
  }
}

function buildPreviewSummary(): OwnerBotHealthAlertSummary {
  const nowIso = new Date().toISOString();
  const gmail: BotHealthChannelState = {
    channel: 'gmail_smtp',
    label: BOT_HEALTH_CHANNEL_LABELS.gmail_smtp,
    consecutiveFailures: 3,
    lastFailureAt: nowIso,
    lastSuccessAt: null,
    lastError:
      'Autenticação SMTP recusada (535 BadCredentials) — verifique a Senha de App do Gmail na Vercel.',
    alertActive: true,
    lastAlertSentAt: nowIso,
  };
  const push: BotHealthChannelState = {
    channel: 'push_pwa',
    label: BOT_HEALTH_CHANNEL_LABELS.push_pwa,
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastSuccessAt: nowIso,
    lastError: null,
    alertActive: false,
    lastAlertSentAt: null,
  };
  const queue: BotHealthChannelState = {
    channel: 'bot_queue',
    label: BOT_HEALTH_CHANNEL_LABELS.bot_queue,
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastSuccessAt: nowIso,
    lastError: null,
    alertActive: false,
    lastAlertSentAt: null,
  };
  return {
    hasCriticalAlert: true,
    activeAlerts: [gmail],
    channels: [gmail, push, queue],
  };
}

function isBotChannel(value: unknown): value is BotHealthChannel {
  return value === 'gmail_smtp' || value === 'push_pwa' || value === 'bot_queue';
}

function normalizeHealthResponse(raw: unknown): OwnerBotHealthAlertSummary {
  if (!raw || typeof raw !== 'object') return EMPTY_SUMMARY;
  const obj = raw as Record<string, unknown>;
  const rawChannels = Array.isArray(obj.channels) ? obj.channels : [];
  const channels: BotHealthChannelState[] = [];

  for (const item of rawChannels) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (!isBotChannel(row.channel)) continue;
    channels.push({
      channel: row.channel,
      label: BOT_HEALTH_CHANNEL_LABELS[row.channel],
      consecutiveFailures: Number(row.consecutive_failures ?? 0) || 0,
      lastFailureAt:
        typeof row.last_failure_at === 'string' ? row.last_failure_at : null,
      lastSuccessAt:
        typeof row.last_success_at === 'string' ? row.last_success_at : null,
      lastError: typeof row.last_error === 'string' ? row.last_error : null,
      alertActive: row.alert_active === true,
      lastAlertSentAt:
        typeof row.last_alert_sent_at === 'string'
          ? row.last_alert_sent_at
          : null,
    });
  }

  const activeAlerts = channels.filter((c) => c.alertActive);
  return {
    hasCriticalAlert: obj.has_critical_alert === true || activeAlerts.length > 0,
    activeAlerts,
    channels,
  };
}

export function clearBotHealthAlertCache(): void {
  cachedSummary = null;
}

/**
 * Consulta a RPC `admin_get_bot_health_alerts()` para exibir alertas discretos
 * de falha crítica nos canais automáticos exclusivamente para a proprietária.
 */
export async function fetchOwnerBotHealthAlerts(
  options: { readonly force?: boolean } = {},
): Promise<OwnerBotHealthAlertSummary> {
  if (isPreviewBotAlertEnabled()) {
    return buildPreviewSummary();
  }

  if (
    !options.force &&
    cachedSummary &&
    Date.now() - cachedSummary.fetchedAt < CACHE_TTL_MS
  ) {
    return cachedSummary.data;
  }

  try {
    const supabase = await getSupabaseClient();
    if (!supabase) return EMPTY_SUMMARY;

    const { data, error } = await supabase.rpc('admin_get_bot_health_alerts');
    if (error || !data) {
      return cachedSummary?.data ?? EMPTY_SUMMARY;
    }

    const summary = normalizeHealthResponse(data);
    cachedSummary = { data: summary, fetchedAt: Date.now() };
    return summary;
  } catch {
    return cachedSummary?.data ?? EMPTY_SUMMARY;
  }
}
