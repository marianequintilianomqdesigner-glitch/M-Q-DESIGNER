/**
 * Cliente nativo do Google Drive API v3 (fetch puro, sem googleapis) para o
 * sistema de backup .mqbackup. Autenticação SOMENTE via variáveis de ambiente:
 * - GOOGLE_DRIVE_CLIENT_ID + GOOGLE_DRIVE_CLIENT_SECRET + GOOGLE_DRIVE_REFRESH_TOKEN
 *   (OAuth do usuário — conta de serviço do Google Drive da dona do estúdio), ou
 * - GOOGLE_SERVICE_ACCOUNT_JSON (JSON da conta de serviço com client_email/private_key).
 *
 * A pasta de destino é GOOGLE_DRIVE_BACKUP_FOLDER_ID (padrão do sistema:
 * "Mariane_Quintiliano_Backups"); na ausência, o cliente localiza ou cria a pasta.
 */

import crypto from 'node:crypto';
import {
  MQ_BACKUP_APP_ID,
  MQ_BACKUP_EXTENSION,
  MQ_BACKUP_FORMAT_VERSION,
  type BackupOrigin,
} from './backupFormat.ts';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const DEFAULT_BACKUP_FOLDER_NAME = 'Mariane_Quintiliano_Backups';

interface TokenCache {
  accessToken: string;
  expiresAt: number;
}

let tokenCache: TokenCache | null = null;

function readServiceAccount(): { clientEmail: string; privateKey: string } | null {
  const raw = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      client_email?: string;
      private_key?: string;
    };
    if (parsed.client_email && parsed.private_key) {
      return { clientEmail: parsed.client_email, privateKey: parsed.private_key };
    }
  } catch {
    return null;
  }
  return null;
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

async function fetchServiceAccountToken(
  account: { clientEmail: string; privateKey: string },
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({
      iss: account.clientEmail,
      scope: DRIVE_SCOPE,
      aud: OAUTH_TOKEN_URL,
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  const assertion = `${header}.${claims}.${signer.sign(account.privateKey, 'base64url')}`;

  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!res.ok) {
    throw new Error(`Falha ao autenticar conta de serviço do Drive (${res.status}).`);
  }
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new Error('Resposta de autenticação do Drive sem access_token.');
  }
  return json.access_token;
}

async function fetchRefreshTokenToken(): Promise<string> {
  const clientId = (process.env.GOOGLE_DRIVE_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.GOOGLE_DRIVE_CLIENT_SECRET ?? '').trim();
  const refreshToken = (process.env.GOOGLE_DRIVE_REFRESH_TOKEN ?? '').trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Credenciais do Google Drive ausentes. Configure GOOGLE_DRIVE_CLIENT_ID, GOOGLE_DRIVE_CLIENT_SECRET e GOOGLE_DRIVE_REFRESH_TOKEN (ou GOOGLE_SERVICE_ACCOUNT_JSON).',
    );
  }
  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
  });
  if (!res.ok) {
    throw new Error(`Falha ao renovar token do Google Drive (${res.status}).`);
  }
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new Error('Resposta de refresh do Drive sem access_token.');
  }
  return json.access_token;
}

export async function getDriveAccessToken(): Promise<string> {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) {
    return tokenCache.accessToken;
  }
  const serviceAccount = readServiceAccount();
  const accessToken = serviceAccount
    ? await fetchServiceAccountToken(serviceAccount)
    : await fetchRefreshTokenToken();
  tokenCache = { accessToken, expiresAt: Date.now() + 50 * 60_000 };
  return accessToken;
}

async function driveFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getDriveAccessToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(`${DRIVE_API}${path}`, { ...init, headers });
}

async function driveJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await driveFetch(path, init);
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Google Drive API ${res.status}: ${detail.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

interface DriveFile {
  id: string;
  name: string;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  webViewLink?: string;
  appProperties?: Record<string, string>;
  mimeType?: string;
}

export interface BackupDriveFile {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly createdTime: string;
  readonly modifiedTime: string;
  readonly webViewLink: string;
  readonly origin: BackupOrigin | 'unknown';
  readonly checksumSha256: string;
  readonly appProperties: Record<string, string>;
}

function toBackupDriveFile(file: DriveFile): BackupDriveFile {
  const app = file.appProperties ?? {};
  const originRaw = app.mq_origin ?? '';
  const origin: BackupOrigin | 'unknown' =
    originRaw === 'manual' || originRaw === 'scheduled' || originRaw === 'pre_restore'
      ? originRaw
      : 'unknown';
  return {
    id: file.id,
    name: file.name,
    sizeBytes: Number(file.size ?? 0),
    createdTime: file.createdTime ?? '',
    modifiedTime: file.modifiedTime ?? '',
    webViewLink: file.webViewLink ?? '',
    origin,
    checksumSha256: app.mq_checksum_sha256 ?? '',
    appProperties: app,
  };
}

/** Localiza (ou cria) a pasta de backups do sistema. */
export async function resolveBackupFolderId(): Promise<string> {
  const configured = (process.env.GOOGLE_DRIVE_BACKUP_FOLDER_ID ?? '').trim();
  if (configured) return configured;

  const query = [
    `name = '${DEFAULT_BACKUP_FOLDER_NAME}'`,
    "mimeType = 'application/vnd.google-apps.folder'",
    'trashed = false',
  ].join(' and ');
  const found = await driveJson<{ files?: DriveFile[] }>(
    `/files?q=${encodeURIComponent(query)}&fields=files(id,name)&pageSize=1`,
  );
  const existing = found.files?.[0];
  if (existing?.id) return existing.id;

  const created = await driveJson<DriveFile>('/files?fields=id,name', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: DEFAULT_BACKUP_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!created.id) {
    throw new Error('Não foi possível criar a pasta de backups no Google Drive.');
  }
  return created.id;
}

export async function testDriveConnection(): Promise<{
  ok: boolean;
  folderId: string;
  folderName: string;
  message: string;
}> {
  try {
    const folderId = await resolveBackupFolderId();
    const info = await driveJson<DriveFile>(
      `/files/${encodeURIComponent(folderId)}?fields=id,name,trashed`,
    );
    return {
      ok: Boolean(info.id) && info.name !== undefined,
      folderId,
      folderName: info.name ?? DEFAULT_BACKUP_FOLDER_NAME,
      message: 'Conexão com o Google Drive confirmada.',
    };
  } catch (error) {
    return {
      ok: false,
      folderId: '',
      folderName: '',
      message: error instanceof Error ? error.message : 'Falha desconhecida no Google Drive.',
    };
  }
}

/** Envia um arquivo .mqbackup (multipart metadata + conteúdo) com appProperties. */
export async function uploadBackupFileToDrive(options: {
  readonly fileName: string;
  readonly content: string;
  readonly origin: BackupOrigin;
  readonly checksumSha256: string;
}): Promise<BackupDriveFile> {
  const folderId = await resolveBackupFolderId();
  const metadata = {
    name: options.fileName,
    parents: [folderId],
    appProperties: {
      mq_system_backup: 'true',
      mq_app: MQ_BACKUP_APP_ID,
      mq_format_version: String(MQ_BACKUP_FORMAT_VERSION),
      mq_origin: options.origin,
      mq_checksum_sha256: options.checksumSha256,
    },
  };

  const boundary = `mqbackup-${crypto.randomBytes(12).toString('hex')}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/octet-stream',
    '',
    options.content,
    `--${boundary}--`,
    '',
  ].join('\n');

  const token = await getDriveAccessToken();
  const res = await fetch(`${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,size,createdTime,modifiedTime,webViewLink,appProperties`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Falha no upload do backup para o Drive (${res.status}): ${detail.slice(0, 300)}`);
  }
  return toBackupDriveFile((await res.json()) as DriveFile);
}

/** Lista SOMENTE os arquivos .mqbackup reconhecidos do sistema (appProperties). */
export async function listSystemBackupFilesInDrive(): Promise<BackupDriveFile[]> {
  const folderId = await resolveBackupFolderId();
  const query = [
    `'${folderId}' in parents`,
    'trashed = false',
    `name contains '${MQ_BACKUP_EXTENSION}'`,
  ].join(' and ');
  const listed = await driveJson<{ files?: DriveFile[] }>(
    `/files?q=${encodeURIComponent(query)}&fields=files(id,name,size,createdTime,modifiedTime,webViewLink,appProperties)&orderBy=createdTime desc&pageSize=100`,
  );
  return (listed.files ?? [])
    .filter((file) => (file.appProperties ?? {}).mq_system_backup === 'true')
    .map(toBackupDriveFile);
}

export async function downloadBackupFileFromDrive(fileId: string): Promise<string> {
  const res = await driveFetch(`/files/${encodeURIComponent(fileId)}?alt=media`);
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Falha ao baixar arquivo do Drive (${res.status}): ${detail.slice(0, 300)}`);
  }
  return res.text();
}

export async function deleteBackupFileInDrive(fileId: string): Promise<void> {
  const res = await driveFetch(`/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
  });
  if (!res.ok && res.status !== 404) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Falha ao excluir backup do Drive (${res.status}): ${detail.slice(0, 300)}`);
  }
}

/**
 * Retenção: mantém apenas os N backups AGENDADOS mais recentes e apaga os
 * excedentes mais antigos. SOMENTE arquivos com mq_origin='scheduled' — backups
 * manuais e pre_restore NUNCA são apagados por retenção.
 */
export async function deleteOldScheduledBackupsInDrive(retentionCount: number): Promise<{
  kept: number;
  deleted: string[];
}> {
  const limit = Math.max(3, Math.min(100, Math.trunc(retentionCount) || 15));
  const files = await listSystemBackupFilesInDrive();
  const scheduled = files.filter((file) => file.origin === 'scheduled');
  const sorted = [...scheduled].sort((a, b) =>
    a.createdTime < b.createdTime ? 1 : a.createdTime > b.createdTime ? -1 : 0,
  );
  const excess = sorted.slice(limit);
  const deleted: string[] = [];
  for (const file of excess) {
    await deleteBackupFileInDrive(file.id);
    deleted.push(file.name);
  }
  return { kept: Math.min(sorted.length, limit), deleted };
}
