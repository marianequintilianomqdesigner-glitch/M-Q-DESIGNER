/**
 * Execução do backup agendado (.mqbackup → Google Drive) com retenção seletiva,
 * recálculo de next_run_at e notificações administrativas.
 *
 * Gatos de segurança: saída imediata quando desabilitado ou não vencido;
 * trava anti-dupla-execução por last_status='running'; retenção apaga SOMENTE
 * excedentes agendados mais antigos (manuais e pre_restore intocáveis).
 */

import {
  buildBackupEnvelope,
  buildBackupFileName,
  serializeBackupFile,
  type BackupOrigin,
} from './backupFormat.ts';
import {
  deleteOldScheduledBackupsInDrive,
  uploadBackupFileToDrive,
} from './driveClient.ts';
import { getSupabaseAdmin } from '../../../server/lib/supabaseAdmin.ts';
import type { Database, Json } from '../../../src/types/database.ts';

export interface ScheduledBackupOutcome {
  readonly ran: boolean;
  readonly reason?: string;
  readonly success?: boolean;
  readonly fileName?: string;
  readonly driveFileId?: string;
  readonly totalRecords?: number;
  readonly retentionDeleted?: string[];
  readonly error?: string;
}

interface BackupSettingsRow {
  id: number;
  enabled: boolean;
  frequency: string;
  scheduled_time: string;
  timezone: string;
  day_of_week: number | null;
  day_of_month: number | null;
  retention_count: number;
  notify_on_success: boolean;
  notify_on_failure: boolean;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
}

async function notifyBackupResult(options: {
  readonly success: boolean;
  readonly settings: BackupSettingsRow;
  readonly fileName: string;
  readonly totalRecords: number;
  readonly origin: BackupOrigin;
  readonly errorText?: string;
}): Promise<void> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return;

  const { data: owner } = await supabaseAdmin
    .from('profiles')
    .select('id, email, full_name')
    .eq('role', 'owner')
    .eq('is_active', true)
    .maybeSingle();
  const recipientId = owner?.id ?? null;
  const recipientEmail = owner?.email ?? '';
  const recipientName = owner?.full_name ?? 'Estúdio';

  const flow = options.success ? 'system_backup_success' : 'system_backup_failure';
  const subject = options.success
    ? 'Backup automático concluído com sucesso'
    : 'Falha no backup automático do sistema';
  const line = options.success
    ? `O backup ${options.fileName} foi gerado (${options.totalRecords} registros) e enviado ao Google Drive.`
    : `O backup automático falhou: ${options.errorText ?? 'erro desconhecido'}. Verifique o painel de Backup e Restauração.`;
  const title = options.success ? 'Backup automático concluído' : 'Falha no backup automático';
  const severity = options.success ? 'success' : 'danger';

  try {
    await supabaseAdmin.rpc('enqueue_gmail_push_bot_event', {
      p_bot_flow: flow,
      p_target_scope: 'admin_only',
      p_recipient_user_id: recipientId,
      p_recipient_email: recipientEmail,
      p_recipient_name: recipientName,
      p_subject: subject,
      p_email_body_text: line,
      p_email_body_html: `<p>${line}</p>`,
      p_push_title: title,
      p_push_body: line,
      p_push_category: 'system',
      p_action_url: '/admin',
      p_payload: {
        origin: options.origin,
        file_name: options.fileName,
        total_records: options.totalRecords,
      },
      p_dedupe_key: `system_backup:${options.origin}:${options.fileName}`,
    });
  } catch {
    // notificação nunca derruba o backup
  }

  try {
    await supabaseAdmin.from('notification_events').insert({
      recipient_role: 'admin',
      recipient_user_id: recipientId,
      event_type: flow,
      title,
      message: line,
      metadata: {
        origin: options.origin,
        file_name: options.fileName,
        total_records: options.totalRecords,
      },
      category: 'system',
      severity,
      summary_short: options.success ? 'Backup concluído' : 'Backup falhou',
      origin: 'system_scheduler',
      deduplication_key: `system_backup:${options.origin}:${options.fileName}`,
    });
  } catch {
    // idem
  }
}

async function markSettings(
  patch: Database['public']['Tables']['system_backup_settings']['Update'],
): Promise<void> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return;
  await supabaseAdmin.from('system_backup_settings').update(patch).eq('id', 1);
}

async function computeNextRun(
  settings: BackupSettingsRow,
  from: Date,
): Promise<string | null> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return null;
  const { data } = await supabaseAdmin.rpc('compute_next_backup_run_at', {
    p_frequency: settings.frequency,
    p_scheduled_time: settings.scheduled_time,
    p_timezone: settings.timezone,
    p_day_of_week: settings.day_of_week ?? 0,
    p_day_of_month: settings.day_of_month ?? 1,
    p_from: from.toISOString(),
  });
  return typeof data === 'string' ? data : null;
}

async function logBackupOperation(entry: {
  readonly operation_type: 'backup' | 'restore';
  readonly origin: BackupOrigin;
  readonly status: 'running' | 'success' | 'error';
  readonly file_name?: string;
  readonly drive_file_id?: string;
  readonly drive_web_view_link?: string;
  readonly file_size_bytes?: number;
  readonly checksum_sha256?: string;
  readonly modules_included?: unknown;
  readonly record_counts?: Record<string, number>;
  readonly total_records?: number;
  readonly error_message?: string;
  readonly executed_by?: string | null;
  readonly executed_by_email?: string;
}): Promise<void> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return;
  await supabaseAdmin.from('system_backup_logs').insert({
    operation_type: entry.operation_type,
    origin: entry.origin,
    status: entry.status,
    file_name: entry.file_name ?? null,
    drive_file_id: entry.drive_file_id ?? null,
    drive_web_view_link: entry.drive_web_view_link ?? null,
    file_size_bytes: entry.file_size_bytes ?? null,
    checksum_sha256: entry.checksum_sha256 ?? null,
    modules_included: (entry.modules_included ?? []) as Json,
    record_counts: (entry.record_counts ?? {}) as Json,
    total_records: entry.total_records ?? 0,
    error_message: entry.error_message ?? null,
    executed_by: entry.executed_by ?? null,
    executed_by_email: entry.executed_by_email ?? 'system_scheduler',
    completed_at: new Date().toISOString(),
  });
}

/**
 * Rotina principal do backup agendado. Também usada pelo endpoint de cron da
 * Vercel e pelo reforço pg_cron/pg_net (ambos autenticados com CRON_SECRET).
 */
export async function runScheduledSystemBackup(): Promise<ScheduledBackupOutcome> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return { ran: false, reason: 'supabase_admin_unavailable' };
  }

  const { data: settingsRow } = await supabaseAdmin
    .from('system_backup_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  const settings = settingsRow as BackupSettingsRow | null;
  if (!settings) {
    return { ran: false, reason: 'settings_missing' };
  }
  if (!settings.enabled) {
    return { ran: false, reason: 'disabled' };
  }

  const now = new Date();
  if (settings.next_run_at && new Date(settings.next_run_at) > new Date(now.getTime() + 120_000)) {
    return { ran: false, reason: 'not_due' };
  }

  // trava anti-dupla-execução (cron Vercel + reforço pg_cron podem coincidir)
  const staleGate = new Date(now.getTime() - 30 * 60_000).toISOString();
  const { data: claimed } = await supabaseAdmin
    .from('system_backup_settings')
    .update({ last_status: 'running', last_run_at: now.toISOString() })
    .eq('id', 1)
    .or(`last_status.is.null,last_status.neq.running,last_run_at.lt.${staleGate}`)
    .select('id');
  if (!claimed || claimed.length === 0) {
    return { ran: false, reason: 'already_running' };
  }

  try {
    const { data: snapshot, error: snapErr } = await supabaseAdmin.rpc(
      'admin_export_system_backup_snapshot',
      { p_modules: null },
    );
    if (snapErr || !snapshot || !(snapshot as { data?: unknown }).data) {
      throw new Error(snapErr?.message ?? 'Falha ao gerar o snapshot do banco.');
    }

    const envelope = buildBackupEnvelope({
      snapshot: snapshot as {
        data: Record<string, unknown[]>;
        modules_included?: unknown;
      },
      origin: 'scheduled',
      createdByEmail: 'system_scheduler',
    });
    const fileName = buildBackupFileName('scheduled', now);
    const content = serializeBackupFile(envelope);

    const uploaded = await uploadBackupFileToDrive({
      fileName,
      content,
      origin: 'scheduled',
      checksumSha256: envelope.checksum_sha256,
    });

    const retention = await deleteOldScheduledBackupsInDrive(settings.retention_count);
    const nextRun = await computeNextRun(settings, new Date());

    await markSettings({
      last_status: 'success',
      last_error: null,
      next_run_at: nextRun,
    });
    await logBackupOperation({
      operation_type: 'backup',
      origin: 'scheduled',
      status: 'success',
      file_name: fileName,
      drive_file_id: uploaded.id,
      drive_web_view_link: uploaded.webViewLink,
      file_size_bytes: uploaded.sizeBytes,
      checksum_sha256: envelope.checksum_sha256,
      modules_included: envelope.modules_included,
      record_counts: envelope.record_counts,
      total_records: envelope.total_records,
      executed_by_email: 'system_scheduler',
    });

    if (settings.notify_on_success) {
      await notifyBackupResult({
        success: true,
        settings,
        fileName,
        totalRecords: envelope.total_records,
        origin: 'scheduled',
      });
    }

    return {
      ran: true,
      success: true,
      fileName,
      driveFileId: uploaded.id,
      totalRecords: envelope.total_records,
      retentionDeleted: retention.deleted,
    };
  } catch (error) {
    const errorText = error instanceof Error ? error.message : 'erro desconhecido';
    const nextRun = await computeNextRun(settings, new Date());
    await markSettings({
      last_status: 'error',
      last_error: errorText.slice(0, 500),
      next_run_at: nextRun,
    });
    await logBackupOperation({
      operation_type: 'backup',
      origin: 'scheduled',
      status: 'error',
      error_message: errorText.slice(0, 500),
      executed_by_email: 'system_scheduler',
    });
    if (settings.notify_on_failure) {
      await notifyBackupResult({
        success: false,
        settings,
        fileName: '',
        totalRecords: 0,
        origin: 'scheduled',
        errorText: errorText.slice(0, 300),
      });
    }
    return { ran: true, success: false, error: errorText.slice(0, 500) };
  }
}
