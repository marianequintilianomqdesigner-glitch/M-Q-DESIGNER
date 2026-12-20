import { apiFetch } from '../lib/apiFetch';
import {
  buildAuthenticatedHeaders,
  notifyIfAdminUnauthorized,
} from '../utils/adminAuthHeaders';
import {
  parseBackupApiError,
  sanitizeNoAmpersand,
  type BackupFrequency,
  type BackupModuleId,
  type BackupOrigin,
} from '../utils/backupHelpers';

export const ADMIN_BACKUP_ENDPOINT = '/api/admin/backup';

export type { BackupFrequency, BackupModuleId, BackupOrigin };

export interface BackupSettings {
  readonly id?: number;
  readonly enabled: boolean;
  readonly frequency: BackupFrequency;
  readonly scheduled_time: string;
  readonly timezone: string;
  readonly day_of_week: number | null;
  readonly day_of_month: number | null;
  readonly retention_count: number;
  readonly notify_on_success: boolean;
  readonly notify_on_failure: boolean;
  readonly storage_provider?: string;
  readonly last_run_at: string | null;
  readonly next_run_at: string | null;
  readonly last_status: 'success' | 'error' | 'running' | null;
  readonly last_error: string | null;
  readonly updated_at?: string | null;
}

export interface BackupLogItem {
  readonly id?: string;
  readonly operation_type: 'backup' | 'restore';
  readonly origin: BackupOrigin;
  readonly status: 'running' | 'success' | 'error';
  readonly storage_provider?: string | null;
  readonly snapshot_id?: string | null;
  readonly file_name: string | null;
  readonly file_size_bytes?: number | null;
  readonly format_version?: number;
  readonly checksum_sha256?: string | null;
  readonly modules_included?: readonly string[] | null;
  readonly record_counts?: Readonly<Record<string, number>> | null;
  readonly total_records: number;
  readonly pre_restore_snapshot_id?: string | null;
  readonly error_message: string | null;
  readonly executed_by_email?: string | null;
  readonly created_at: string;
  readonly completed_at?: string | null;
}

export interface SupabaseVaultSummary {
  readonly storage_provider: 'supabase';
  readonly connected: boolean;
  readonly total_snapshots: number;
  readonly total_size_bytes: number;
}

export interface BackupStatusResponse {
  readonly ok: boolean;
  readonly settings: BackupSettings | null;
  readonly logs: readonly BackupLogItem[];
  readonly vault_summary: SupabaseVaultSummary;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly server_time: string;
  readonly format_version: number;
}

export interface VaultSnapshotIntegrity {
  readonly recognized: boolean;
  readonly hmac_signature_valid?: boolean;
  readonly checksum_valid?: boolean;
  readonly origin?: BackupOrigin;
  readonly created_at?: string;
  readonly created_by_email?: string;
  readonly modules_included?: readonly string[];
  readonly record_counts?: Readonly<Record<string, number>>;
  readonly total_records?: number;
  readonly code?: string;
  readonly message?: string;
}

export interface SupabaseVaultSnapshot {
  readonly snapshot_id: string;
  readonly file_name: string;
  readonly origin: BackupOrigin | 'unknown';
  readonly storage_provider: string;
  readonly created_at: string;
  readonly size_bytes: number;
  readonly total_records: number;
  readonly checksum_sha256?: string;
  readonly created_by_email?: string;
  readonly integrity: VaultSnapshotIntegrity;
}

export interface BackupEnvelopeSummary {
  readonly magic: string;
  readonly format_version: number;
  readonly app_id: string;
  readonly created_at: string;
  readonly timezone: string;
  readonly origin: BackupOrigin;
  readonly created_by_email: string;
  readonly modules_included: readonly string[];
  readonly record_counts: Readonly<Record<string, number>>;
  readonly total_records: number;
  readonly checksum_sha256: string;
  readonly hmac_signature_valid: boolean;
}

export interface BackupInspectResult {
  readonly ok: boolean;
  readonly recognized: boolean;
  readonly envelope?: BackupEnvelopeSummary;
  readonly code?: string;
  readonly message: string;
}

export interface SavedVaultSnapshotSummary {
  readonly id: string;
  readonly file_name: string;
  readonly origin: BackupOrigin;
  readonly storage_provider: string;
  readonly file_size_bytes: number;
  readonly checksum_sha256: string;
  readonly total_records: number;
  readonly created_at: string;
  readonly created_by_email: string;
}

export interface BackupRunNowResponse {
  readonly ok: boolean;
  readonly message: string;
  readonly snapshot: SavedVaultSnapshotSummary;
  readonly envelope: BackupEnvelopeSummary;
}

export interface BackupListVaultResponse {
  readonly ok: boolean;
  readonly snapshots: readonly SupabaseVaultSnapshot[];
  readonly vault_summary?: SupabaseVaultSummary;
}

export interface BackupUploadAndValidateResponse {
  readonly ok: boolean;
  readonly recognized: boolean;
  readonly message: string;
  readonly snapshot: SupabaseVaultSnapshot;
  readonly envelope: BackupEnvelopeSummary;
}

export interface BackupRestoreParams {
  readonly snapshot_id: string;
  readonly modules: readonly BackupModuleId[];
  readonly confirmation_text: string;
}

export interface BackupRestoreResponse {
  readonly ok: boolean;
  readonly message: string;
  readonly restored_counts: Readonly<Record<string, number>>;
  readonly total_restored: number;
  readonly skipped_rows: number;
  readonly parent_rows_ensured: number;
  readonly pre_restore_snapshot: SavedVaultSnapshotSummary;
}

export interface BackupScheduleInput {
  readonly enabled: boolean;
  readonly frequency: BackupFrequency;
  readonly scheduled_time: string;
  readonly timezone: string;
  readonly day_of_week: number;
  readonly day_of_month: number;
  readonly retention_count: number;
  readonly notify_on_success: boolean;
  readonly notify_on_failure: boolean;
}

export interface BackupSaveScheduleResponse {
  readonly ok: boolean;
  readonly settings: BackupSettings | null;
}

export interface BackupDeleteSnapshotResponse {
  readonly ok: boolean;
  readonly deleted_snapshot_id: string;
  readonly message: string;
}

interface RawErrorPayload {
  readonly error?: string;
  readonly detail?: string;
  readonly message?: string;
  readonly code?: string;
}

async function postBackupAction<T>(
  body: Record<string, unknown>,
  fallbackError: string,
  adminSessionToken?: string | null,
): Promise<T> {
  let response: Response;
  try {
    const headers = await buildAuthenticatedHeaders(adminSessionToken, true);
    response = await apiFetch(ADMIN_BACKUP_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(
      'Sem conexão com o servidor de backup. Verifique sua internet e tente novamente.',
    );
  }

  let parsed: (T & RawErrorPayload) | null = null;
  try {
    parsed = (await response.json()) as T & RawErrorPayload;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const message = parseBackupApiError(response.status, parsed, fallbackError);
    notifyIfAdminUnauthorized(response, message);
    throw new Error(message);
  }

  if (!parsed) {
    throw new Error(sanitizeNoAmpersand(fallbackError));
  }

  return parsed;
}

function normalizeVaultSnapshot(raw: Record<string, unknown>): SupabaseVaultSnapshot {
  const snapshotId = String(raw.snapshot_id ?? raw.id ?? '').trim();
  const fileName = String(raw.file_name ?? raw.name ?? 'backup.mqbackup');
  const originRaw = String(raw.origin ?? 'unknown');
  const origin: BackupOrigin | 'unknown' =
    originRaw === 'manual' ||
    originRaw === 'scheduled' ||
    originRaw === 'pre_restore' ||
    originRaw === 'imported'
      ? originRaw
      : 'unknown';
  const createdAt = String(raw.created_at ?? raw.created_time ?? '');
  const sizeBytes = Number(raw.size_bytes ?? raw.file_size_bytes ?? 0) || 0;
  const totalRecords = Number(raw.total_records ?? 0) || 0;
  const rawIntegrity =
    raw.integrity && typeof raw.integrity === 'object'
      ? (raw.integrity as VaultSnapshotIntegrity)
      : {
          recognized: raw.recognized !== false,
          hmac_signature_valid: raw.hmac_signature_valid !== false,
          checksum_valid: raw.checksum_valid !== false,
          origin: origin === 'unknown' ? undefined : origin,
          created_at: createdAt,
          total_records: totalRecords,
          modules_included: Array.isArray(raw.modules_included)
            ? (raw.modules_included as string[])
            : undefined,
          record_counts:
            raw.record_counts && typeof raw.record_counts === 'object'
              ? (raw.record_counts as Record<string, number>)
              : undefined,
        };

  return {
    snapshot_id: snapshotId,
    file_name: fileName,
    origin,
    storage_provider: String(raw.storage_provider ?? 'supabase'),
    created_at: createdAt,
    size_bytes: sizeBytes,
    total_records: totalRecords || rawIntegrity.total_records || 0,
    checksum_sha256:
      typeof raw.checksum_sha256 === 'string' ? raw.checksum_sha256 : undefined,
    created_by_email:
      typeof raw.created_by_email === 'string' ? raw.created_by_email : undefined,
    integrity: rawIntegrity,
  };
}

export async function getBackupStatus(
  adminSessionToken?: string | null,
): Promise<BackupStatusResponse> {
  const data = await postBackupAction<BackupStatusResponse>(
    { action: 'backup_status' },
    'Não foi possível consultar o status do Cofre de Backup no Supabase.',
    adminSessionToken,
  );
  const vaultSummary: SupabaseVaultSummary = data.vault_summary ?? {
    storage_provider: 'supabase',
    connected: true,
    total_snapshots: 0,
    total_size_bytes: 0,
  };
  return {
    ...data,
    logs: Array.isArray(data.logs) ? data.logs : [],
    vault_summary: vaultSummary,
    next_run_at: data.next_run_at ?? data.settings?.next_run_at ?? null,
    last_run_at: data.last_run_at ?? data.settings?.last_run_at ?? null,
  };
}

export async function runManualBackupToSupabase(
  adminSessionToken?: string | null,
): Promise<BackupRunNowResponse> {
  return postBackupAction<BackupRunNowResponse>(
    { action: 'backup_run_now' },
    'Não foi possível gerar e salvar o backup no banco de dados Supabase.',
    adminSessionToken,
  );
}

export async function listSupabaseBackups(
  adminSessionToken?: string | null,
): Promise<{
  readonly snapshots: SupabaseVaultSnapshot[];
  readonly vault_summary?: SupabaseVaultSummary;
}> {
  const data = await postBackupAction<
    BackupListVaultResponse & { readonly files?: readonly Record<string, unknown>[] }
  >(
    { action: 'backup_list_vault' },
    'Não foi possível listar os backups do Cofre no Supabase.',
    adminSessionToken,
  );
  const rawList = Array.isArray(data.snapshots)
    ? data.snapshots
    : Array.isArray(data.files)
      ? data.files
      : [];
  return {
    snapshots: rawList.map((entry) =>
      normalizeVaultSnapshot(entry as unknown as Record<string, unknown>),
    ),
    vault_summary: data.vault_summary,
  };
}

export async function inspectSupabaseBackup(
  snapshotId: string,
  adminSessionToken?: string | null,
): Promise<BackupInspectResult> {
  const cleanId = snapshotId.trim();
  if (!cleanId) {
    throw new Error('Identificador do snapshot no Supabase não informado.');
  }
  return postBackupAction<BackupInspectResult>(
    {
      action: 'backup_inspect_snapshot',
      snapshot_id: cleanId,
    },
    'Não foi possível inspecionar a integridade do snapshot no Supabase.',
    adminSessionToken,
  );
}

function extractFilenameFromHeader(
  headerValue: string | null,
  fallback: string,
): string {
  if (headerValue) {
    const match = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i.exec(headerValue);
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1].trim());
      } catch {
        return match[1].trim();
      }
    }
  }
  return fallback.endsWith('.mqbackup') ? fallback : `${fallback}.mqbackup`;
}

export async function downloadSupabaseBackup(
  snapshotId: string,
  fileName: string,
  adminSessionToken?: string | null,
): Promise<{ readonly fileName: string; readonly recognized: boolean }> {
  const cleanId = snapshotId.trim();
  if (!cleanId) {
    throw new Error('Identificador do snapshot no Supabase não informado.');
  }

  let response: Response;
  try {
    const headers = await buildAuthenticatedHeaders(adminSessionToken, true);
    headers.Accept = 'application/octet-stream, application/json';
    response = await apiFetch(ADMIN_BACKUP_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'backup_download_snapshot',
        snapshot_id: cleanId,
      }),
    });
  } catch {
    throw new Error('Sem conexão ao baixar a cópia local do arquivo .mqbackup.');
  }

  if (!response.ok) {
    let parsed: RawErrorPayload | null = null;
    try {
      parsed = (await response.json()) as RawErrorPayload;
    } catch {
      parsed = null;
    }
    const message = parseBackupApiError(
      response.status,
      parsed,
      'Não foi possível baixar o arquivo de backup do Supabase.',
    );
    notifyIfAdminUnauthorized(response, message);
    throw new Error(message);
  }

  const blob = await response.blob();
  const resolvedName = extractFilenameFromHeader(
    response.headers.get('Content-Disposition'),
    fileName || 'backup.mqbackup',
  );
  const recognized = response.headers.get('X-MQ-Backup-Recognized') === 'true';

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const objectUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = resolvedName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => {
      window.URL.revokeObjectURL(objectUrl);
    }, 1500);
  }

  return { fileName: resolvedName, recognized };
}

export async function uploadAndValidateBackupFile(
  fileName: string,
  contentJson: string,
  adminSessionToken?: string | null,
): Promise<BackupUploadAndValidateResponse> {
  if (!contentJson.trim()) {
    throw new Error('O arquivo selecionado está vazio.');
  }
  return postBackupAction<BackupUploadAndValidateResponse>(
    {
      action: 'backup_upload_and_validate',
      file_name: fileName.trim() || 'backup_importado.mqbackup',
      content_json: contentJson,
    },
    'Não foi possível validar e importar o arquivo .mqbackup.',
    adminSessionToken,
  );
}

export async function restoreSupabaseBackup(
  params: BackupRestoreParams,
  adminSessionToken?: string | null,
): Promise<BackupRestoreResponse> {
  return postBackupAction<BackupRestoreResponse>(
    {
      action: 'backup_restore_snapshot',
      snapshot_id: params.snapshot_id.trim(),
      modules: [...params.modules],
      confirmation_text: params.confirmation_text.trim(),
    },
    'Não foi possível concluir a restauração a partir do Cofre Supabase.',
    adminSessionToken,
  );
}

export async function saveBackupSchedule(
  settings: BackupScheduleInput,
  adminSessionToken?: string | null,
): Promise<BackupSaveScheduleResponse> {
  return postBackupAction<BackupSaveScheduleResponse>(
    {
      action: 'backup_save_schedule',
      enabled: settings.enabled,
      frequency: settings.frequency,
      scheduled_time: settings.scheduled_time,
      timezone: settings.timezone,
      day_of_week: settings.day_of_week,
      day_of_month: settings.day_of_month,
      retention_count: settings.retention_count,
      notify_on_success: settings.notify_on_success,
      notify_on_failure: settings.notify_on_failure,
    },
    'Não foi possível salvar a programação de backup automático no Supabase.',
    adminSessionToken,
  );
}

export async function deleteSupabaseBackup(
  snapshotId: string,
  adminSessionToken?: string | null,
): Promise<BackupDeleteSnapshotResponse> {
  const cleanId = snapshotId.trim();
  if (!cleanId) {
    throw new Error('Identificador do snapshot não informado para exclusão.');
  }
  return postBackupAction<BackupDeleteSnapshotResponse>(
    {
      action: 'backup_delete_snapshot',
      snapshot_id: cleanId,
    },
    'Não foi possível excluir o snapshot do Cofre Supabase.',
    adminSessionToken,
  );
}
