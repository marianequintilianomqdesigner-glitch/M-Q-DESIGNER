import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../store/smartDataCache';

export const COMMEMORATIVE_CAMPAIGN_CACHE_KEY = 'commemorative_campaign';
export const ADMIN_COMMEMORATIVE_CAMPAIGNS_CACHE_KEY =
  'admin:commemorative-campaigns';
export const MAX_COMMEMORATIVE_VIDEO_BYTES = 15 * 1024 * 1024;

export interface CommemorativeCampaignAdmin {
  readonly id: string;
  readonly slug: string | null;
  readonly title: string;
  readonly message: string;
  readonly holiday_key: string;
  readonly video_preset_id: string;
  readonly custom_video_url: string | null;
  readonly custom_video_storage_path: string | null;
  readonly starts_at: string;
  readonly ends_at: string;
  readonly is_active: boolean;
  readonly priority: number;
  readonly repeat_yearly: boolean;
  readonly dismissed_count: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CommemorativeCampaignDisplay {
  readonly id: string;
  readonly title: string;
  readonly message: string;
  readonly holiday_key: string;
  readonly video_preset_id: string;
  readonly custom_video_url: string | null;
  readonly starts_at: string;
  readonly ends_at: string;
}

export type CommemorativeCampaignLifecycleStatus =
  | 'active_now'
  | 'scheduled'
  | 'ended'
  | 'inactive';

export function resolveCampaignLifecycleStatus(
  campaign: Pick<CommemorativeCampaignAdmin, 'is_active' | 'starts_at' | 'ends_at'>,
  referenceDate: Date = new Date(),
): CommemorativeCampaignLifecycleStatus {
  if (!campaign.is_active) return 'inactive';
  const nowMs = referenceDate.getTime();
  const startMs = Date.parse(campaign.starts_at);
  const endMs = Date.parse(campaign.ends_at);
  if (!Number.isNaN(startMs) && nowMs < startMs) return 'scheduled';
  if (!Number.isNaN(endMs) && nowMs > endMs) return 'ended';
  return 'active_now';
}

function buildDevPreviewCampaigns(): CommemorativeCampaignAdmin[] {
  const now = new Date();
  const year = now.getFullYear();
  const activeStart = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const activeEnd = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
  return [
    {
      id: 'preview-natal-ano-novo',
      slug: 'natal-e-ano-novo-gala',
      title: 'Feliz Natal e um Próspero Ano Novo!',
      message:
        'Que esta época mágica traga paz, luz, realizações e momentos inesquecíveis. Obrigada por confiar no estúdio Mariane Quintiliano durante todo o ano!',
      holiday_key: 'natal_ano_novo',
      video_preset_id: 'natal_ano_novo_gala',
      custom_video_url: null,
      custom_video_storage_path: null,
      starts_at: activeStart,
      ends_at: activeEnd,
      is_active: true,
      priority: 100,
      repeat_yearly: true,
      dismissed_count: 4,
      created_at: activeStart,
      updated_at: activeStart,
    },
    {
      id: 'preview-dia-da-mulher',
      slug: 'dia-da-mulher-luxo',
      title: 'Feliz Dia Internacional da Mulher!',
      message:
        'Celebramos sua força, elegância e singularidade todos os dias. Você merece um momento especial de cuidado e beleza no estúdio Mariane Quintiliano.',
      holiday_key: 'dia_da_mulher',
      video_preset_id: 'dia_da_mulher_luxo',
      custom_video_url: null,
      custom_video_storage_path: null,
      starts_at: `${year + 1}-03-06T00:00:00.000Z`,
      ends_at: `${year + 1}-03-09T23:59:59.000Z`,
      is_active: true,
      priority: 85,
      repeat_yearly: true,
      dismissed_count: 0,
      created_at: activeStart,
      updated_at: activeStart,
    },
    {
      id: 'preview-dia-das-maes',
      slug: 'dia-das-maes-carinho',
      title: 'Feliz Dia das Mães!',
      message:
        'Uma homenagem cheia de carinho a todas as mães que inspiram amor e cuidado todos os dias.',
      holiday_key: 'dia_das_maes',
      video_preset_id: 'dia_das_maes_carinho',
      custom_video_url: null,
      custom_video_storage_path: null,
      starts_at: `${year + 1}-05-07T00:00:00.000Z`,
      ends_at: `${year + 1}-05-12T23:59:59.000Z`,
      is_active: false,
      priority: 80,
      repeat_yearly: true,
      dismissed_count: 0,
      created_at: activeStart,
      updated_at: activeStart,
    },
  ];
}

let devPreviewCampaigns: CommemorativeCampaignAdmin[] | null = null;
const devDismissedCampaignIds = new Set<string>();

function ensureDevPreviewCampaigns(): CommemorativeCampaignAdmin[] {
  if (!devPreviewCampaigns) {
    devPreviewCampaigns = buildDevPreviewCampaigns();
  }
  return devPreviewCampaigns;
}

async function resolveClient() {
  const existing = getSupabaseClient();
  if (existing) return existing;
  return bootstrapSupabaseClient();
}

function mapDisplay(row: Record<string, unknown>): CommemorativeCampaignDisplay {
  return {
    id: String(row.id ?? ''),
    title: String(row.title ?? ''),
    message: String(row.message ?? ''),
    holiday_key: String(row.holiday_key ?? 'custom'),
    video_preset_id: String(row.video_preset_id ?? 'natal_ano_novo_gala'),
    custom_video_url:
      typeof row.custom_video_url === 'string' && row.custom_video_url.trim()
        ? row.custom_video_url
        : null,
    starts_at: String(row.starts_at ?? ''),
    ends_at: String(row.ends_at ?? ''),
  };
}

export async function fetchActiveCommemorativeCampaign(options?: {
  readonly force?: boolean;
}): Promise<CommemorativeCampaignDisplay | null> {
  if (!options?.force) {
    const cached = getSmartCacheEntry<CommemorativeCampaignDisplay | null>(
      COMMEMORATIVE_CAMPAIGN_CACHE_KEY,
    );
    if (cached && !cached.stale) {
      return cached.data;
    }
  }

  const client = await resolveClient();
  if (!client) {
    if (!import.meta.env.DEV) return null;
    const active = ensureDevPreviewCampaigns()
      .filter(
        (c) =>
          resolveCampaignLifecycleStatus(c) === 'active_now' &&
          !devDismissedCampaignIds.has(c.id),
      )
      .sort((a, b) => b.priority - a.priority)[0];
    const display: CommemorativeCampaignDisplay | null = active
      ? {
          id: active.id,
          title: active.title,
          message: active.message,
          holiday_key: active.holiday_key,
          video_preset_id: active.video_preset_id,
          custom_video_url: active.custom_video_url,
          starts_at: active.starts_at,
          ends_at: active.ends_at,
        }
      : null;
    setSmartCache(COMMEMORATIVE_CAMPAIGN_CACHE_KEY, display, { scope: 'user' });
    return display;
  }

  const { data, error } = await client.rpc(
    'client_get_active_commemorative_campaign',
  );
  if (error || !data || typeof data !== 'object') return null;
  const raw = data as { has_campaign?: boolean; campaign?: Record<string, unknown> | null };
  const resolved =
    raw.has_campaign && raw.campaign && typeof raw.campaign === 'object'
      ? mapDisplay(raw.campaign)
      : null;
  setSmartCache(COMMEMORATIVE_CAMPAIGN_CACHE_KEY, resolved, { scope: 'user' });
  return resolved;
}

export async function dismissCommemorativeCampaign(
  campaignId: string,
): Promise<boolean> {
  const client = await resolveClient();
  if (!client) {
    if (import.meta.env.DEV) {
      devDismissedCampaignIds.add(campaignId);
      invalidateSmartCache([COMMEMORATIVE_CAMPAIGN_CACHE_KEY]);
      return true;
    }
    return false;
  }
  const { error } = await client.rpc('client_dismiss_commemorative_campaign', {
    p_campaign_id: campaignId,
  });
  invalidateSmartCache([COMMEMORATIVE_CAMPAIGN_CACHE_KEY]);
  return !error;
}

export async function adminListCommemorativeCampaigns(): Promise<
  CommemorativeCampaignAdmin[]
> {
  const client = await resolveClient();
  if (!client) {
    if (import.meta.env.DEV) {
      return [...ensureDevPreviewCampaigns()].sort(
        (a, b) => b.priority - a.priority,
      );
    }
    return [];
  }
  const { data, error } = await client.rpc('admin_list_commemorative_campaigns');
  if (error || !data || typeof data !== 'object') {
    throw new Error('Não foi possível carregar as apresentações comemorativas.');
  }
  const raw = data as { items?: unknown };
  if (!Array.isArray(raw.items)) return [];
  const list = raw.items.map((item) => {
    const r = item as Record<string, unknown>;
    return {
      id: String(r.id ?? ''),
      slug: typeof r.slug === 'string' ? r.slug : null,
      title: String(r.title ?? ''),
      message: String(r.message ?? ''),
      holiday_key: String(r.holiday_key ?? 'custom'),
      video_preset_id: String(r.video_preset_id ?? 'natal_ano_novo_gala'),
      custom_video_url:
        typeof r.custom_video_url === 'string' && r.custom_video_url.trim()
          ? r.custom_video_url
          : null,
      custom_video_storage_path:
        typeof r.custom_video_storage_path === 'string'
          ? r.custom_video_storage_path
          : null,
      starts_at: String(r.starts_at ?? ''),
      ends_at: String(r.ends_at ?? ''),
      is_active: Boolean(r.is_active),
      priority: Number(r.priority ?? 50),
      repeat_yearly: Boolean(r.repeat_yearly),
      dismissed_count: Number(r.dismissed_count ?? 0),
      created_at: String(r.created_at ?? ''),
      updated_at: String(r.updated_at ?? ''),
    };
  });
  setSmartCache(ADMIN_COMMEMORATIVE_CAMPAIGNS_CACHE_KEY, list, {
    scope: 'user',
  });
  return list;
}

export interface CommemorativeUpsertInput {
  readonly id?: string | null;
  readonly title: string;
  readonly message: string;
  readonly holidayKey: string;
  readonly videoPresetId: string;
  readonly customVideoUrl?: string | null;
  readonly customVideoStoragePath?: string | null;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly isActive: boolean;
  readonly priority: number;
  readonly repeatYearly: boolean;
  readonly resetDismissals?: boolean;
}

export async function adminUpsertCommemorativeCampaign(
  input: CommemorativeUpsertInput,
): Promise<string> {
  const client = await resolveClient();
  if (!client) {
    if (import.meta.env.DEV) {
      const list = ensureDevPreviewCampaigns();
      const nowIso = new Date().toISOString();
      const targetId = input.id || `preview-campaign-${Date.now()}`;
      const existingIdx = list.findIndex((c) => c.id === targetId);
      if (input.resetDismissals) {
        devDismissedCampaignIds.delete(targetId);
      }
      const nextItem: CommemorativeCampaignAdmin = {
        id: targetId,
        slug: existingIdx >= 0 ? list[existingIdx].slug : null,
        title: input.title,
        message: input.message,
        holiday_key: input.holidayKey,
        video_preset_id: input.videoPresetId,
        custom_video_url: input.customVideoUrl ?? null,
        custom_video_storage_path: input.customVideoStoragePath ?? null,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        is_active: input.isActive,
        priority: input.priority,
        repeat_yearly: input.repeatYearly,
        dismissed_count:
          input.resetDismissals
            ? 0
            : existingIdx >= 0
              ? list[existingIdx].dismissed_count
              : 0,
        created_at: existingIdx >= 0 ? list[existingIdx].created_at : nowIso,
        updated_at: nowIso,
      };
      if (existingIdx >= 0) {
        list[existingIdx] = nextItem;
      } else {
        list.unshift(nextItem);
      }
      invalidateSmartCache([
        ADMIN_COMMEMORATIVE_CAMPAIGNS_CACHE_KEY,
        COMMEMORATIVE_CAMPAIGN_CACHE_KEY,
      ]);
      return targetId;
    }
    throw new Error('Conexão com o banco indisponível.');
  }
  const { data, error } = await client.rpc(
    'admin_upsert_commemorative_campaign',
    {
      p_id: input.id ?? null,
      p_title: input.title,
      p_message: input.message,
      p_holiday_key: input.holidayKey,
      p_video_preset_id: input.videoPresetId,
      p_custom_video_url: input.customVideoUrl ?? null,
      p_custom_video_storage_path: input.customVideoStoragePath ?? null,
      p_starts_at: input.startsAt,
      p_ends_at: input.endsAt,
      p_is_active: input.isActive,
      p_priority: input.priority,
      p_repeat_yearly: input.repeatYearly,
      p_reset_dismissals: Boolean(input.resetDismissals),
    },
  );
  if (error || !data || typeof data !== 'object') {
    throw new Error(
      error?.message || 'Não foi possível salvar a apresentação comemorativa.',
    );
  }
  invalidateSmartCache([
    ADMIN_COMMEMORATIVE_CAMPAIGNS_CACHE_KEY,
    COMMEMORATIVE_CAMPAIGN_CACHE_KEY,
  ]);
  const raw = data as { id?: string };
  return String(raw.id ?? '');
}

export async function adminDeleteCommemorativeCampaign(
  campaignId: string,
): Promise<void> {
  const client = await resolveClient();
  if (!client) {
    if (import.meta.env.DEV) {
      devPreviewCampaigns = ensureDevPreviewCampaigns().filter(
        (c) => c.id !== campaignId,
      );
      invalidateSmartCache([
        ADMIN_COMMEMORATIVE_CAMPAIGNS_CACHE_KEY,
        COMMEMORATIVE_CAMPAIGN_CACHE_KEY,
      ]);
      return;
    }
    throw new Error('Conexão com o banco indisponível.');
  }
  const { error } = await client.rpc('admin_delete_commemorative_campaign', {
    p_campaign_id: campaignId,
  });
  if (error) {
    throw new Error(error.message || 'Não foi possível excluir a campanha.');
  }
  invalidateSmartCache([
    ADMIN_COMMEMORATIVE_CAMPAIGNS_CACHE_KEY,
    COMMEMORATIVE_CAMPAIGN_CACHE_KEY,
  ]);
}

export async function uploadCommemorativeVideo(
  file: File,
): Promise<{ readonly url: string; readonly storagePath: string }> {
  const lowerName = file.name.toLowerCase();
  const validType =
    file.type === 'video/mp4' ||
    file.type === 'video/webm' ||
    lowerName.endsWith('.mp4') ||
    lowerName.endsWith('.webm');
  if (!validType) {
    throw new Error('Envie um vídeo no formato MP4 ou WebM.');
  }
  if (file.size > MAX_COMMEMORATIVE_VIDEO_BYTES) {
    throw new Error('O vídeo deve ter no máximo 15 MB.');
  }

  const client = await resolveClient();
  if (!client) {
    if (import.meta.env.DEV) {
      const previewUrl = URL.createObjectURL(file);
      return {
        url: previewUrl,
        storagePath: `preview-uploads/${Date.now()}-${file.name}`,
      };
    }
    throw new Error('Conexão com o servidor indisponível para upload.');
  }

  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const storagePath = `admin-uploads/${Date.now()}-${safeName}`;

  const { error: uploadError } = await client.storage
    .from('commemorative-videos')
    .upload(storagePath, file, {
      contentType: file.type || 'video/mp4',
      upsert: true,
    });

  if (uploadError) {
    throw new Error(uploadError.message || 'Falha ao enviar o vídeo.');
  }

  const { data } = client.storage
    .from('commemorative-videos')
    .getPublicUrl(storagePath);

  return { url: data.publicUrl, storagePath };
}
