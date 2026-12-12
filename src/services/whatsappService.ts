import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import type { BusinessSettingsData, WhatsappMode } from '../utils/scheduling';
import {
  buildAdminCancelInstagram,
  buildAdminCancelWhatsapp,
  buildAdminPreRegisteredBookingWhatsapp,
  buildAdminRegisteredBookingWhatsapp,
  buildAdminRenewalRequireNewWhatsapp,
  buildAdminRenewalRescheduledWhatsapp,
  buildAdminRescheduleInstagram,
  buildAdminRescheduleWhatsapp,
  buildCancelInTimeWhatsapp,
  buildMissedDeadlineRebookWhatsapp,
  buildNewBookingWhatsapp,
  buildPreRegisteredInstagramMessage,
  buildRescheduleWhatsapp,
  buildSuspendedRenewalRequestWhatsapp,
  INSTAGRAM_DIRECT_URL,
  normalizeWhatsappPhone,
  resolveInstagramDirectHref,
  resolveStudioWhatsappPhone,
  STUDIO_OFFICIAL_WHATSAPP_DIGITS,
  type AdminCancelNotificationParams,
  type AdminPreRegisteredBookingWhatsappParams,
  type AdminRegisteredBookingWhatsappParams,
  type AdminRenewalRequireNewWhatsappParams,
  type AdminRenewalRescheduledWhatsappParams,
  type AdminRescheduleNotificationParams,
  type CancelInTimeWhatsappParams,
  type MissedDeadlineRebookWhatsappParams,
  type NewBookingWhatsappParams,
  type PreRegisteredInstagramMessageParams,
  type RescheduleWhatsappParams,
  type SuspendedRenewalRequestWhatsappParams,
  type WhatsappFlowType,
  type WhatsappMessageResult,
} from '../utils/whatsapp';

export interface WhatsappRuntimeConfig {
  readonly studioPhone: string;
  readonly lateToleranceMinutes: number;
  readonly whatsappMode: WhatsappMode;
}

export interface WhatsappDispatchResult extends WhatsappMessageResult {
  readonly mode: WhatsappMode;
  readonly dispatchedViaApi: boolean;
}

/**
 * Adaptador extensível para envio via WhatsApp Business.
 * - `wa_me_business` (gratuito): gera imediatamente `https://wa.me/{numero}?text=...` pronto para 1 toque.
 * - `cloud_api` (futuro): delega o disparo ao endpoint serverless `/api/whatsapp/dispatch`.
 */
export interface WhatsappAdapter {
  readonly mode: WhatsappMode;
  dispatch(
    prepared: WhatsappMessageResult,
    options?: { readonly authToken?: string | null },
  ): Promise<WhatsappDispatchResult>;
}

const waMeBusinessAdapter: WhatsappAdapter = {
  mode: 'wa_me_business',
  async dispatch(prepared) {
    return {
      ...prepared,
      mode: 'wa_me_business',
      dispatchedViaApi: false,
    };
  },
};

const cloudApiAdapter: WhatsappAdapter = {
  mode: 'cloud_api',
  async dispatch(prepared, options) {
    try {
      const headers = await buildAuthenticatedHeaders(options?.authToken, true);
      const response = await fetch('/api/whatsapp/dispatch', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({
          flow: prepared.flow,
          targetPhone: prepared.phoneDigits,
          message: prepared.message,
        }),
      });
      if (response.ok) {
        const data = (await response.json()) as {
          url?: string | null;
          dispatchedViaApi?: boolean;
          mode?: WhatsappMode;
        };
        return {
          ...prepared,
          url: data.url ?? prepared.url,
          mode: data.mode ?? 'cloud_api',
          dispatchedViaApi: Boolean(data.dispatchedViaApi),
        };
      }
    } catch {
      // Fallback seguro para wa.me caso a Cloud API ainda não esteja ativa
    }
    return {
      ...prepared,
      mode: 'wa_me_business',
      dispatchedViaApi: false,
    };
  },
};

export function resolveWhatsappAdapter(mode: WhatsappMode): WhatsappAdapter {
  return mode === 'cloud_api' ? cloudApiAdapter : waMeBusinessAdapter;
}

// Cache dinâmico em memória atualizado sempre que business_settings é carregado ou salvo pelo admin.
// Usa o WhatsApp Business oficial do estúdio ((69) 99362-6777) como fallback seguro.
let liveWhatsappConfig: WhatsappRuntimeConfig = {
  studioPhone: STUDIO_OFFICIAL_WHATSAPP_DIGITS,
  lateToleranceMinutes: 15,
  whatsappMode: 'wa_me_business',
};

const listeners = new Set<(config: WhatsappRuntimeConfig) => void>();

export function getLiveWhatsappConfig(): WhatsappRuntimeConfig {
  return liveWhatsappConfig;
}

export function syncLiveWhatsappConfig(
  settings: Partial<
    Pick<
      BusinessSettingsData,
      'phoneWhatsapp' | 'lateToleranceMinutes' | 'whatsappMode'
    >
  >,
): WhatsappRuntimeConfig {
  const next: WhatsappRuntimeConfig = {
    studioPhone:
      settings.phoneWhatsapp !== undefined
        ? resolveStudioWhatsappPhone(settings.phoneWhatsapp)
        : liveWhatsappConfig.studioPhone || STUDIO_OFFICIAL_WHATSAPP_DIGITS,
    lateToleranceMinutes:
      settings.lateToleranceMinutes !== undefined &&
      Number.isFinite(settings.lateToleranceMinutes)
        ? Math.max(0, Math.round(settings.lateToleranceMinutes))
        : liveWhatsappConfig.lateToleranceMinutes,
    whatsappMode:
      settings.whatsappMode === 'cloud_api' || settings.whatsappMode === 'wa_me_business'
        ? settings.whatsappMode
        : liveWhatsappConfig.whatsappMode,
  };

  liveWhatsappConfig = next;
  for (const listener of listeners) {
    listener(next);
  }
  return next;
}

export function subscribeLiveWhatsappConfig(
  listener: (config: WhatsappRuntimeConfig) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function resolveStudioPhone(explicitPhone?: string | null): string {
  return resolveStudioWhatsappPhone(
    explicitPhone && normalizeWhatsappPhone(explicitPhone)
      ? explicitPhone
      : liveWhatsappConfig.studioPhone,
  );
}

function resolveToleranceMinutes(explicitMinutes?: number): number {
  if (typeof explicitMinutes === 'number' && Number.isFinite(explicitMinutes)) {
    return Math.max(0, Math.round(explicitMinutes));
  }
  return liveWhatsappConfig.lateToleranceMinutes;
}

/**
 * Serviço centralizado de templates e disparo do WhatsApp Business.
 * Lê sempre `business_settings.phone_whatsapp` e `late_tolerance_minutes` em tempo real.
 */
export const whatsappService = {
  getConfig: getLiveWhatsappConfig,
  syncConfig: syncLiveWhatsappConfig,
  subscribe: subscribeLiveWhatsappConfig,

  buildNewBooking(params: NewBookingWhatsappParams): WhatsappMessageResult {
    return {
      ...buildNewBookingWhatsapp({
        ...params,
        studioPhone: resolveStudioPhone(params.studioPhone),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildCancelInTime(params: CancelInTimeWhatsappParams): WhatsappMessageResult {
    return {
      ...buildCancelInTimeWhatsapp({
        ...params,
        studioPhone: resolveStudioPhone(params.studioPhone),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildReschedule(params: RescheduleWhatsappParams): WhatsappMessageResult {
    return {
      ...buildRescheduleWhatsapp({
        ...params,
        studioPhone: resolveStudioPhone(params.studioPhone),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildMissedDeadlineRebook(
    params: MissedDeadlineRebookWhatsappParams,
  ): WhatsappMessageResult {
    return {
      ...buildMissedDeadlineRebookWhatsapp({
        ...params,
        studioPhone: resolveStudioPhone(params.studioPhone),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildSuspendedRenewalRequest(
    params: SuspendedRenewalRequestWhatsappParams,
  ): WhatsappMessageResult {
    return {
      ...buildSuspendedRenewalRequestWhatsapp({
        ...params,
        studioPhone: resolveStudioPhone(params.studioPhone),
        lateToleranceMinutes: resolveToleranceMinutes(params.lateToleranceMinutes),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildAdminRenewalRescheduled(
    params: AdminRenewalRescheduledWhatsappParams,
  ): WhatsappMessageResult {
    return {
      ...buildAdminRenewalRescheduledWhatsapp({
        ...params,
        lateToleranceMinutes: resolveToleranceMinutes(params.lateToleranceMinutes),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildAdminRenewalRequireNew(
    params: AdminRenewalRequireNewWhatsappParams,
  ): WhatsappMessageResult {
    return {
      ...buildAdminRenewalRequireNewWhatsapp(params),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildAdminPreRegisteredBooking(
    params: Omit<AdminPreRegisteredBookingWhatsappParams, 'lateToleranceMinutes'> & {
      readonly lateToleranceMinutes?: number;
    },
  ): WhatsappMessageResult {
    return {
      ...buildAdminPreRegisteredBookingWhatsapp({
        ...params,
        lateToleranceMinutes: resolveToleranceMinutes(params.lateToleranceMinutes),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildAdminRegisteredBooking(
    params: Omit<AdminRegisteredBookingWhatsappParams, 'lateToleranceMinutes'> & {
      readonly lateToleranceMinutes?: number;
    },
  ): WhatsappMessageResult {
    return {
      ...buildAdminRegisteredBookingWhatsapp({
        ...params,
        lateToleranceMinutes: resolveToleranceMinutes(params.lateToleranceMinutes),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildPreRegisteredInstagramMessage(
    params: Omit<PreRegisteredInstagramMessageParams, 'lateToleranceMinutes'> & {
      readonly lateToleranceMinutes?: number;
    },
  ): WhatsappMessageResult {
    return buildPreRegisteredInstagramMessage({
      ...params,
      lateToleranceMinutes: resolveToleranceMinutes(params.lateToleranceMinutes),
    });
  },

  buildAdminRescheduleWhatsapp(
    params: Omit<AdminRescheduleNotificationParams, 'lateToleranceMinutes'> & {
      readonly lateToleranceMinutes?: number;
    },
  ): WhatsappMessageResult {
    return {
      ...buildAdminRescheduleWhatsapp({
        ...params,
        lateToleranceMinutes: resolveToleranceMinutes(params.lateToleranceMinutes),
      }),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildAdminRescheduleInstagram(
    params: Omit<AdminRescheduleNotificationParams, 'lateToleranceMinutes'> & {
      readonly lateToleranceMinutes?: number;
    },
  ): WhatsappMessageResult {
    return buildAdminRescheduleInstagram({
      ...params,
      lateToleranceMinutes: resolveToleranceMinutes(params.lateToleranceMinutes),
    });
  },

  buildAdminCancelWhatsapp(
    params: AdminCancelNotificationParams,
  ): WhatsappMessageResult {
    return {
      ...buildAdminCancelWhatsapp(params),
      mode: liveWhatsappConfig.whatsappMode,
    };
  },

  buildAdminCancelInstagram(
    params: AdminCancelNotificationParams,
  ): WhatsappMessageResult {
    return buildAdminCancelInstagram(params);
  },

  async dispatch(
    prepared: WhatsappMessageResult,
    options?: {
      readonly mode?: WhatsappMode;
      readonly authToken?: string | null;
    },
  ): Promise<WhatsappDispatchResult> {
    const mode = options?.mode ?? liveWhatsappConfig.whatsappMode;
    const adapter = resolveWhatsappAdapter(mode);
    return adapter.dispatch(prepared, options);
  },
};

export { INSTAGRAM_DIRECT_URL, resolveInstagramDirectHref };
export type { WhatsappFlowType, WhatsappMessageResult };
