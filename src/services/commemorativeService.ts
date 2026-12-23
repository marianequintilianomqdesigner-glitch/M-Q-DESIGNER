import { getSupabaseClient } from '../lib/supabase';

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
  readonly dismissed_count?: number;
  readonly is_currently_running?: boolean;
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

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function mapDisplay(row: Record<string, unknown>): CommemorativeCampaignDisplay {
  return {
    id: asString(row.id),
    title: asString(row.title),
    message: asString(row.message),
    holiday_key: asString(row.holiday_key) || 'personalizado',
    video_preset_id: asString(row.video_preset_id) || 'natal_ano_novo_gala',
    custom_video_url: asNullableString(row.custom_video_url),
    starts_at: asString(row.starts_at),
    ends_at: asString(row.ends_at),
  };
}

export async function fetchActiveCommemorativeCampaign(): Promise<CommemorativeCampaignDisplay | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data, error } = await client.rpc(
    'client_get_active_commemorative_campaign',
  );
  if (error || !data || typeof data !== 'object') return null;
  const payload = data as Record<string, unknown>;
  if (payload.has_campaign !== true) return null;
  const campaign = asRecord(payload.campaign);
  if (!campaign.id) return null;
  return mapDisplay(campaign);
}

export async function dismissCommemorativeCampaign(
  campaignId: string,
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !campaignId) return false;
  const { error } = await client.rpc('client_dismiss_commemorative_campaign', {
    p_campaign_id: campaignId,
  });
  return !error;
}

export async function adminListCommemorativeCampaigns(): Promise<CommemorativeCampaignAdmin[]> {
  const client = getSupabaseClient();
  if (!client) return [];
  const { data, error } = await client.rpc(
    'admin_list_commemorative_campaigns',
  );
  if (error || !data || typeof data !== 'object') {
    throw new Error(error?.message || 'Não foi possível carregar as campanhas.');
  }
  const items = Array.isArray((data as Record<string, unknown>).items)
    ? ((data as Record<string, unknown>).items as Record<string, unknown>[])
    : [];
  return items.map((row) => ({
    id: asString(row.id),
    slug: asNullableString(row.slug),
    title: asString(row.title),
    message: asString(row.message),
    holiday_key: asString(row.holiday_key) || 'personalizado',
    video_preset_id: asString(row.video_preset_id) || 'natal_ano_novo_gala',
    custom_video_url: asNullableString(row.custom_video_url),
    custom_video_storage_path: asNullableString(
      row.custom_video_storage_path,
    ),
    starts_at: asString(row.starts_at),
    ends_at: asString(row.ends_at),
    is_active: row.is_active === true,
    priority: typeof row.priority === 'number' ? row.priority : 10,
    repeat_yearly: row.repeat_yearly === true,
    dismissed_count:
      typeof row.dismissed_count === 'number' ? row.dismissed_count : 0,
    is_currently_running: row.is_currently_running === true,
  }));
}

export interface CommemorativeUpsertInput {
  readonly id?: string | null;
  readonly title?: string | null;
  readonly message?: string | null;
  readonly holidayKey?: string | null;
  readonly videoPresetId?: string | null;
  readonly customVideoUrl?: string | null;
  readonly customVideoStoragePath?: string | null;
  readonly startsAt?: string | null;
  readonly endsAt?: string | null;
  readonly isActive?: boolean | null;
  readonly priority?: number | null;
  readonly repeatYearly?: boolean | null;
  readonly resetDismissals?: boolean | null;
}

export async function adminUpsertCommemorativeCampaign(
  input: CommemorativeUpsertInput,
): Promise<void> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase indisponível no momento.');
  const { error } = await client.rpc('admin_upsert_commemorative_campaign', {
    p_id: input.id ?? null,
    p_title: input.title ?? null,
    p_message: input.message ?? null,
    p_holiday_key: input.holidayKey ?? 'personalizado',
    p_video_preset_id: input.videoPresetId ?? 'natal_ano_novo_gala',
    p_custom_video_url:
      input.customVideoUrl === undefined ? null : input.customVideoUrl,
    p_custom_video_storage_path:
      input.customVideoStoragePath === undefined
        ? null
        : input.customVideoStoragePath,
    p_starts_at: input.startsAt ?? null,
    p_ends_at: input.endsAt ?? null,
    p_is_active: input.isActive ?? true,
    p_priority: input.priority ?? 10,
    p_repeat_yearly: input.repeatYearly ?? false,
    p_reset_dismissals: input.resetDismissals ?? false,
  });
  if (error) {
    throw new Error(error.message || 'Não foi possível salvar a campanha.');
  }
}

export async function adminDeleteCommemorativeCampaign(
  campaignId: string,
): Promise<void> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase indisponível no momento.');
  const { error } = await client.rpc('admin_delete_commemorative_campaign', {
    p_campaign_id: campaignId,
  });
  if (error) {
    throw new Error(error.message || 'Não foi possível excluir a campanha.');
  }
}

export async function uploadCommemorativeVideo(
  file: File,
): Promise<{ readonly path: string; readonly url: string }> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase indisponível no momento.');
  const safeName = file.name
    .replace(/[^\w.\-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const path = `videos/${Date.now()}-${safeName || 'video'}`;
  const { error } = await client.storage
    .from('commemorative-videos')
    .upload(path, file, {
      contentType: file.type || 'video/mp4',
      upsert: false,
    });
  if (error) {
    throw new Error(error.message || 'Falha no envio do vídeo.');
  }
  const { data } = client.storage
    .from('commemorative-videos')
    .getPublicUrl(path);
  return { path, url: data.publicUrl };
}
