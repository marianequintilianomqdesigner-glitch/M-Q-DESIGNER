/**
 * Cofre nativo de backups .mqbackup no Supabase (public.system_backup_snapshots).
 * Substitui integralmente o antigo cliente do Google Drive: o arquivo unico
 * proprietario (envelope assinado com SHA-256 + HMAC-SHA256) e gravado direto
 * no banco. Zero dependencias externas — somente supabaseAdmin.
 */

import { getSupabaseAdmin } from '../../../server/lib/supabaseAdmin.ts';
import type { Json } from '../../../src/types/database.ts';
import {
  serializeBackupFile,
  type BackupEnvelope,
  type BackupOrigin,
} from './backupFormat.ts';

export interface VaultSnapshotMeta {
  readonly id: string;
  readonly file_name: string;
  readonly origin: BackupOrigin;
  readonly format_version: number;
  readonly modules_included: unknown;
  readonly record_counts: unknown;
  readonly total_records: number;
  readonly file_size_bytes: number;
  readonly checksum_sha256: string;
  readonly created_by_email: string | null;
  readonly created_at: string;
}

export interface VaultSnapshotFull extends VaultSnapshotMeta {
  readonly magic: string;
  readonly app_id: string;
  readonly hmac_signature: string;
  readonly backup_envelope: BackupEnvelope;
}

/** Salva um envelope .mqbackup completo no cofre e devolve os metadados. */
export async function saveSnapshotToVault(options: {
  readonly envelope: BackupEnvelope;
  readonly fileName: string;
  readonly origin: BackupOrigin;
  readonly createdBy: string | null;
  readonly createdByEmail: string;
}): Promise<VaultSnapshotMeta> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    throw new Error('Serviço de banco de dados administrativo não configurado no servidor.');
  }
  const content = serializeBackupFile(options.envelope);
  const fileSize = Buffer.byteLength(content, 'utf8');
  const { data, error } = await supabaseAdmin
    .from('system_backup_snapshots')
    .insert({
      file_name: options.fileName,
      magic: options.envelope.magic,
      app_id: options.envelope.app_id,
      format_version: options.envelope.format_version,
      origin: options.origin,
      created_by: options.createdBy,
      created_by_email: options.createdByEmail,
      modules_included: options.envelope.modules_included as unknown as Json,
      record_counts: options.envelope.record_counts as unknown as Json,
      total_records: options.envelope.total_records,
      file_size_bytes: fileSize,
      checksum_sha256: options.envelope.checksum_sha256,
      hmac_signature: options.envelope.hmac_signature,
      backup_envelope: options.envelope as unknown as Json,
    })
    .select(
      'id, file_name, origin, format_version, modules_included, record_counts, total_records, file_size_bytes, checksum_sha256, created_by_email, created_at',
    )
    .single();
  if (error || !data) {
    throw new Error(`Não foi possível salvar o backup no Cofre Supabase: ${error?.message ?? 'erro desconhecido'}.`);
  }
  return data as unknown as VaultSnapshotMeta;
}

/** Carrega um snapshot completo (com envelope) pelo id. */
export async function loadSnapshotFromVault(snapshotId: string): Promise<VaultSnapshotFull | null> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return null;
  const { data, error } = await supabaseAdmin
    .from('system_backup_snapshots')
    .select('*')
    .eq('id', snapshotId)
    .maybeSingle();
  if (error || !data) return null;
  return data as unknown as VaultSnapshotFull;
}

/**
 * Retencao: apaga SOMENTE os snapshots 'scheduled' excedentes mais antigos.
 * Backups 'manual', 'pre_restore' e 'uploaded' NUNCA sao apagados.
 */
export async function deleteOldScheduledSnapshots(
  retentionCount: number,
): Promise<string[]> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return [];
  const keep = Math.max(1, Math.min(60, retentionCount || 15));
  const { data } = await supabaseAdmin
    .from('system_backup_snapshots')
    .select('id, file_name')
    .eq('origin', 'scheduled')
    .order('created_at', { ascending: false });
  const rows = (data ?? []) as Array<{ id: string; file_name: string }>;
  const excess = rows.slice(keep);
  const deleted: string[] = [];
  for (const row of excess) {
    const { error } = await supabaseAdmin.from('system_backup_snapshots').delete().eq('id', row.id);
    if (!error) deleted.push(row.file_name);
  }
  return deleted;
}

/** Resumo leve do cofre (status). */
export async function getVaultSummary(): Promise<{
  total_snapshots: number;
  total_size_bytes: number;
  storage_provider: string;
}> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return { total_snapshots: 0, total_size_bytes: 0, storage_provider: 'supabase' };
  }
  const { data } = await supabaseAdmin
    .from('system_backup_snapshots')
    .select('file_size_bytes');
  const rows = (data ?? []) as Array<{ file_size_bytes: number }>;
  return {
    total_snapshots: rows.length,
    total_size_bytes: rows.reduce((acc, r) => acc + (r.file_size_bytes ?? 0), 0),
    storage_provider: 'supabase',
  };
}
