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
  readonly drive_folder_name: string;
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
  readonly file_name: string | null;
  readonly drive_file_id: string | null;
  readonly drive_web_view_link?: string | null;
  readonly file_size_bytes?: number | null;
  readonly format_version?: number;
  readonly checksum_sha256?: string | null;
  readonly modules_included?: readonly string[] | null;
  readonly record_counts?: Readonly<Record<string, number>> | null;
  readonly total_records: number;
  readonly pre_restore_backup_file_id?: string | null;
  readonly error_message: string | null;
  readonly executed_by_email?: string | null;
  readonly created_at: string;
  readonly completed_at?: string | null;
}

export interface DriveConnectionStatus {
  readonly ok: boolean;
  readonly folderId: string;
  readonly folderName: string;
  readonly message: string;
}

export interface BackupStatusResponse {
  readonly ok: boolean;
  readonly settings: BackupSettings | null;
  readonly logs: readonly BackupLogItem[];
  readonly server_time: string;
  readonly drive: DriveConnectionStatus;
  readonly format_version: number;
}

export interface DriveBackupIntegrity {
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

export interface DriveBackupFile {
  readonly drive_file_id: string;
  readonly name: string;
  readonly created_time: string;
  readonly size_bytes: number;
  readonly origin: BackupOrigin | 'unknown';
  readonly web_view_link: string;
  readonly integrity: DriveBackupIntegrity;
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

export interface UploadedDriveFileSummary {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly createdTime: string;
  readonly modifiedTime?: string;
  readonly webViewLink: string;
  readonly origin: BackupOrigin | 'unknown';
  readonly checksumSha256: string;
}

export interface BackupRunNowResponse {
  readonly ok: boolean;
  readonly message: string;
  readonly file: UploadedDriveFileSummary;
  readonly envelope: BackupEnvelopeSummary;
}

export interface BackupListDriveResponse {
  readonly ok: boolean;
  readonly files: readonly DriveBackupFile[];
}

export interface BackupRestoreParams {
  readonly drive_file_id: string;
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
  readonly pre_restore_file: UploadedDriveFileSummary;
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

export async function getBackupStatus(
  adminSessionToken?: string | null,
): Promise<BackupStatusResponse> {
  const data = await postBackupAction<BackupStatusResponse>(
    { action: 'backup_status' },
    'Não foi possível consultar o status do sistema de backup.',
    adminSessionToken,
  );
  return {
    ...data,
    logs: Array.isArray(data.logs) ? data.logs : [],
  };
}

export async function runManualBackupToDrive(
  adminSessionToken?: string | null,
): Promise<BackupRunNowResponse> {
  return postBackupAction<BackupRunNowResponse>(
    { action: 'backup_run_now' },
    'Não foi possível gerar e enviar o backup para o Google Drive.',
    adminSessionToken,
  );
}

export async function listDriveBackups(
  adminSessionToken?: string | null,
): Promise<DriveBackupFile[]> {
  const data = await postBackupAction<BackupListDriveResponse>(
    { action: 'backup_list_drive' },
    'Não foi possível listar os arquivos de backup no Google Drive.',
    adminSessionToken,
  );
  return Array.isArray(data.files) ? [...data.files] : [];
}

export async function inspectDriveBackupFile(
  driveFileId: string,
  adminSessionToken?: string | null,
): Promise<BackupInspectResult> {
  const cleanId = driveFileId.trim();
  if (!cleanId) {
    throw new Error('Identificador do arquivo no Google Drive não informado.');
  }
  return postBackupAction<BackupInspectResult>(
    {
      action: 'backup_inspect_drive_file',
      drive_file_id: cleanId,
    },
    'Não foi possível inspecionar a integridade do arquivo no Google Drive.',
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

export async function downloadDriveBackupFile(
  driveFileId: string,
  fileName: string,
  adminSessionToken?: string | null,
): Promise<{ readonly fileName: string; readonly recognized: boolean }> {
  const cleanId = driveFileId.trim();
  if (!cleanId) {
    throw new Error('Identificador do arquivo no Google Drive não informado.');
  }

  let response: Response;
  try {
    const headers = await buildAuthenticatedHeaders(adminSessionToken, true);
    headers.Accept = 'application/octet-stream, application/json';
    response = await apiFetch(ADMIN_BACKUP_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'backup_download_drive_file',
        drive_file_id: cleanId,
      }),
    });
  } catch {
    throw new Error(
      'Sem conexão ao baixar o arquivo de backup do Google Drive.',
    );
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
      'Não foi possível baixar o arquivo de backup do Google Drive.',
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

export async function restoreDriveBackupFile(
  params: BackupRestoreParams,
  adminSessionToken?: string | null,
): Promise<BackupRestoreResponse> {
  return postBackupAction<BackupRestoreResponse>(
    {
      action: 'backup_restore_drive_file',
      drive_file_id: params.drive_file_id.trim(),
      modules: [...params.modules],
      confirmation_text: params.confirmation_text.trim(),
    },
    'Não foi possível concluir a restauração a partir do Google Drive.',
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
    'Não foi possível salvar a programação de backup automático.',
    adminSessionToken,
  );
}
