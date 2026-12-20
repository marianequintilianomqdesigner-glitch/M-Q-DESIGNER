/**
 * Roteador do domínio Backup/Restauração (.mqbackup) — montado em
 * /api/admin/backup via EXACT_ROUTES de api/admin/[...path].ts (sem novas
 * rotas diretas /api/*.ts).
 *
 * Autenticação:
 * - Ações administrativas: JWT/sessão 2FA + X-Requested-With: MQ-App + owner/admin;
 * - Execução agendada (cron Vercel ou reforço pg_cron/pg_net):
 *   Authorization: Bearer <CRON_SECRET>.
 *
 * Ações (body JSON { action }): backup_status, backup_run_now, backup_list_drive,
 * backup_inspect_drive_file, backup_download_drive_file, backup_restore_drive_file,
 * backup_save_schedule.
 */

import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../../server/lib/supabaseAdmin.ts';
import type { Json } from '../../../src/types/database.ts';
import {
  buildBackupEnvelope,
  buildBackupFileName,
  serializeBackupFile,
  summarizeEnvelope,
  validateBackupEnvelopeText,
  MQ_BACKUP_FORMAT_VERSION,
  type BackupOrigin,
} from './backupFormat.ts';
import {
  deleteOldScheduledBackupsInDrive,
  downloadBackupFileFromDrive,
  listSystemBackupFilesInDrive,
  testDriveConnection,
  uploadBackupFileToDrive,
  type BackupDriveFile,
} from './driveClient.ts';
import { runScheduledSystemBackup } from './scheduledRunner.ts';

const VALID_MODULES = [
  'settings_showcase',
  'services_loyalty',
  'clients_prereg',
  'appointments_pendencies',
  'finance_cash',
  'archives_notifications',
] as const;

const RESTORE_CONFIRMATION = 'RESTAURAR';

/** Compara segredos em tempo constante sem dependências extras. */
function secretsMatch(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] as number) ^ (b[i] as number);
  }
  return diff === 0;
}

function extractBearer(req: ApiRequest): string {
  const raw = req.headers?.authorization;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return '';
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match?.[1]?.trim() ?? '';
}

function isCronRequest(req: ApiRequest): boolean {
  const secret = (process.env.CRON_SECRET ?? '').trim();
  if (!secret) return false;
  return secretsMatch(extractBearer(req), secret);
}

function isModulesArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((m) => typeof m === 'string' && (VALID_MODULES as readonly string[]).includes(m))
  );
}

async function verifyFileIntegrity(
  content: string,
): Promise<
  | { ok: true; envelope: ReturnType<typeof buildBackupEnvelope> }
  | { ok: false; code: string; message: string }
> {
  const result = validateBackupEnvelopeText(content);
  if (!result.ok) {
    return { ok: false, code: result.code, message: result.message };
  }
  return { ok: true, envelope: result.envelope };
}

async function logOperation(entry: {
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
  readonly pre_restore_backup_file_id?: string;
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
    pre_restore_backup_file_id: entry.pre_restore_backup_file_id ?? null,
    error_message: entry.error_message ?? null,
    executed_by: entry.executed_by ?? null,
    executed_by_email: entry.executed_by_email ?? '',
    completed_at: new Date().toISOString(),
  });
}

interface ActorInfo {
  readonly id: string;
  readonly email: string;
}

async function runManualBackupNow(
  actor: ActorInfo,
  origin: BackupOrigin,
): Promise<
  | { ok: true; file: BackupDriveFile; summary: Record<string, unknown> }
  | { ok: false; status: number; error: string }
> {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return {
      ok: false,
      status: 503,
      error: 'Serviço de banco de dados administrativo não configurado no servidor.',
    };
  }

  const { data: snapshot, error: snapErr } = await supabaseAdmin.rpc(
    'admin_export_system_backup_snapshot',
    { p_modules: null },
  );
  if (snapErr || !snapshot || !(snapshot as { data?: unknown }).data) {
    return {
      ok: false,
      status: 500,
      error: snapErr?.message ?? 'Não foi possível gerar o snapshot do banco.',
    };
  }

  const envelope = buildBackupEnvelope({
    snapshot: snapshot as { data: Record<string, unknown[]>; modules_included?: unknown },
    origin,
    createdByEmail: actor.email,
  });
  const fileName = buildBackupFileName(origin);
  const content = serializeBackupFile(envelope);

  let uploaded: BackupDriveFile;
  try {
    uploaded = await uploadBackupFileToDrive({
      fileName,
      content,
      origin,
      checksumSha256: envelope.checksum_sha256,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Falha desconhecida no Google Drive.';
    await logOperation({
      operation_type: 'backup',
      origin,
      status: 'error',
      file_name: fileName,
      checksum_sha256: envelope.checksum_sha256,
      modules_included: envelope.modules_included,
      record_counts: envelope.record_counts,
      total_records: envelope.total_records,
      error_message: message,
      executed_by: actor.id,
      executed_by_email: actor.email,
    });
    return { ok: false, status: 502, error: message };
  }

  await logOperation({
    operation_type: 'backup',
    origin,
    status: 'success',
    file_name: fileName,
    drive_file_id: uploaded.id,
    drive_web_view_link: uploaded.webViewLink,
    file_size_bytes: uploaded.sizeBytes,
    checksum_sha256: envelope.checksum_sha256,
    modules_included: envelope.modules_included,
    record_counts: envelope.record_counts,
    total_records: envelope.total_records,
    executed_by: actor.id,
    executed_by_email: actor.email,
  });

  return { ok: true, file: uploaded, summary: summarizeEnvelope(envelope) };
}

export default async function backupDomainRouter(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  // ---------------------------------------------------------------- cron
  if (isCronRequest(req)) {
    const body = readJsonBody<Record<string, unknown>>(req);
    const action =
      typeof body.action === 'string' && body.action.trim()
        ? body.action.trim()
        : 'backup_scheduled_run';
    if (action !== 'backup_scheduled_run') {
      res.status(400).json({ error: 'Ação de agendamento inválida.' });
      return;
    }
    const outcome = await runScheduledSystemBackup();
    res.status(200).json({ ok: true, scheduled: outcome });
    return;
  }

  // ---------------------------------------------------------------- admin
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Use POST com o corpo { action }.' });
    return;
  }
  if (!isSameOriginMutation(req)) {
    res.status(403).json({
      error: 'Origem da requisição não autorizada. Envie o cabeçalho X-Requested-With: MQ-App.',
    });
    return;
  }

  const auth = await requireAdminRole(req, ['owner', 'admin']);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }
  const actor: ActorInfo = {
    id: auth.context.profile.id,
    email: auth.context.profile.email,
  };

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de banco de dados administrativo não configurado no servidor.',
    });
    return;
  }

  const body = readJsonBody<Record<string, unknown>>(req);
  const action = typeof body.action === 'string' ? body.action.trim() : '';

  try {
    switch (action) {
      case 'backup_status': {
        const [configRes, driveTest] = await Promise.all([
          supabaseAdmin.rpc('admin_get_backup_config_and_logs', { p_limit: 20 }),
          testDriveConnection(),
        ]);
        res.status(200).json({
          ok: true,
          settings: (configRes.data as { settings?: unknown } | null)?.settings ?? null,
          logs: (configRes.data as { logs?: unknown } | null)?.logs ?? [],
          server_time:
            (configRes.data as { server_time?: unknown } | null)?.server_time ??
            new Date().toISOString(),
          drive: driveTest,
          format_version: MQ_BACKUP_FORMAT_VERSION,
        });
        return;
      }

      case 'backup_run_now': {
        const result = await runManualBackupNow(actor, 'manual');
        if (!result.ok) {
          await logOperation({
            operation_type: 'backup',
            origin: 'manual',
            status: 'error',
            error_message: result.error,
            executed_by: actor.id,
            executed_by_email: actor.email,
          });
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.status(200).json({
          ok: true,
          message: 'Backup gerado e enviado ao Google Drive.',
          file: result.file,
          envelope: result.summary,
        });
        return;
      }

      case 'backup_list_drive': {
        const files = await listSystemBackupFilesInDrive();
        const list: Array<Record<string, unknown>> = [];
        for (const file of files) {
          let integrity: Record<string, unknown> = {
            recognized: false,
            code: 'not_inspected',
          };
          try {
            const content = await downloadBackupFileFromDrive(file.id);
            const verified = await verifyFileIntegrity(content);
            integrity = verified.ok
              ? {
                  recognized: true,
                  hmac_signature_valid: true,
                  checksum_valid: true,
                  origin: verified.envelope.origin,
                  created_at: verified.envelope.created_at,
                  created_by_email: verified.envelope.created_by_email,
                  modules_included: verified.envelope.modules_included,
                  record_counts: verified.envelope.record_counts,
                  total_records: verified.envelope.total_records,
                }
              : {
                  recognized: false,
                  code: verified.code,
                  message: verified.message,
                };
          } catch (error) {
            integrity = {
              recognized: false,
              code: 'download_failed',
              message: error instanceof Error ? error.message : 'Falha ao ler o arquivo.',
            };
          }
          list.push({
            drive_file_id: file.id,
            name: file.name,
            created_time: file.createdTime,
            size_bytes: file.sizeBytes,
            origin: file.origin,
            web_view_link: file.webViewLink,
            integrity,
          });
        }
        res.status(200).json({ ok: true, files: list });
        return;
      }

      case 'backup_inspect_drive_file': {
        const fileId =
          typeof body.drive_file_id === 'string' ? body.drive_file_id.trim() : '';
        if (!fileId) {
          res.status(400).json({ error: 'Informe drive_file_id.' });
          return;
        }
        const content = await downloadBackupFileFromDrive(fileId);
        const verified = await verifyFileIntegrity(content);
        if (!verified.ok) {
          res.status(200).json({
            ok: true,
            recognized: false,
            code: verified.code,
            message: verified.message,
          });
          return;
        }
        res.status(200).json({
          ok: true,
          recognized: true,
          envelope: summarizeEnvelope(verified.envelope),
          message: 'Cabeçalho validado (checksum e assinatura íntegros). Nenhum dado foi alterado.',
        });
        return;
      }

      case 'backup_download_drive_file': {
        const fileId =
          typeof body.drive_file_id === 'string' ? body.drive_file_id.trim() : '';
        if (!fileId) {
          res.status(400).json({ error: 'Informe drive_file_id.' });
          return;
        }
        const content = await downloadBackupFileFromDrive(fileId);
        const verified = await verifyFileIntegrity(content);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${verified.ok ? buildBackupFileName(verified.envelope.origin, new Date(verified.envelope.created_at)) : 'backup.mqbackup'}"`,
        );
        res.setHeader(
          'X-MQ-Backup-Recognized',
          verified.ok ? 'true' : 'false',
        );
        if (res.send) {
          res.send(content);
        } else {
          res.end?.(content);
        }
        return;
      }

      case 'backup_restore_drive_file': {
        const fileId =
          typeof body.drive_file_id === 'string' ? body.drive_file_id.trim() : '';
        const modules = body.modules;
        const confirmation =
          typeof body.confirmation_text === 'string' ? body.confirmation_text.trim() : '';

        if (!fileId) {
          res.status(400).json({ error: 'Informe drive_file_id.' });
          return;
        }
        if (!isModulesArray(modules)) {
          res.status(400).json({
            error: `Informe ao menos um módulo válido: ${VALID_MODULES.join(', ')}.`,
          });
          return;
        }
        if (confirmation !== RESTORE_CONFIRMATION) {
          res.status(400).json({
            error: `Confirmação obrigatória: digite ${RESTORE_CONFIRMATION} em confirmation_text.`,
          });
          return;
        }

        // B) baixa e valida magic + app_id + checksum + HMAC — estranho nunca restaura
        const content = await downloadBackupFileFromDrive(fileId);
        const verified = await verifyFileIntegrity(content);
        if (!verified.ok) {
          res.status(400).json({
            error: `Arquivo não restaurável: ${verified.message}`,
            code: verified.code,
          });
          return;
        }

        // C) backup pre_restore OBRIGATÓRIO antes de tocar em qualquer dado
        const preRestore = await runManualBackupNow(actor, 'pre_restore');
        if (!preRestore.ok) {
          res.status(500).json({
            error:
              'Restauração abortada: não foi possível criar o backup de segurança (pre_restore) antes da operação.',
            detail: preRestore.error,
          });
          return;
        }

        // D) restauração atômica seletiva/completa (rollback automático em falha)
        const { data: restoreData, error: restoreErr } = await supabaseAdmin.rpc(
          'admin_restore_system_backup_selective',
          {
            p_backup_data: verified.envelope.data as unknown as Json,
            p_modules: modules,
            p_acting_admin_id: actor.id,
          },
        );
        const restore = restoreData as Record<string, unknown> | null;
        if (restoreErr || !restore || restore.restored !== true) {
          const detail =
            restoreErr?.message ??
            (restore?.message as string | undefined) ??
            'Falha desconhecida na restauração.';
          await logOperation({
            operation_type: 'restore',
            origin: 'pre_restore',
            status: 'error',
            file_name: verified.envelope.created_at,
            drive_file_id: fileId,
            pre_restore_backup_file_id: preRestore.file.id,
            modules_included: modules,
            error_message: detail.slice(0, 500),
            executed_by: actor.id,
            executed_by_email: actor.email,
          });
          res.status(500).json({
            error: 'A restauração falhou e nenhuma alteração foi aplicada.',
            detail,
            pre_restore_file: preRestore.file,
          });
          return;
        }

        // E) histórico completo em system_backup_logs
        await logOperation({
          operation_type: 'restore',
          origin: 'pre_restore',
          status: 'success',
          file_name: verified.envelope.created_at,
          drive_file_id: fileId,
          pre_restore_backup_file_id: preRestore.file.id,
          checksum_sha256: verified.envelope.checksum_sha256,
          modules_included: modules,
          record_counts: (restore.restored_counts as Record<string, number>) ?? {},
          total_records: Number(restore.total_restored ?? 0),
          executed_by: actor.id,
          executed_by_email: actor.email,
        });
        await supabaseAdmin.from('audit_logs').insert({
          user_id: actor.id,
          action: 'system_backup_restore_drive_file',
          resource: 'system_backup_logs',
          details: {
            drive_file_id: fileId,
            modules,
            restored_counts: restore.restored_counts,
            total_restored: restore.total_restored,
            skipped_rows: restore.skipped_rows,
            pre_restore_backup_file_id: preRestore.file.id,
          } as unknown as Json,
        });

        res.status(200).json({
          ok: true,
          message: 'Restauração concluída com sucesso.',
          restored_counts: restore.restored_counts ?? {},
          total_restored: restore.total_restored ?? 0,
          skipped_rows: restore.skipped_rows ?? 0,
          parent_rows_ensured: restore.parent_rows_ensured ?? 0,
          pre_restore_file: preRestore.file,
        });
        return;
      }

      case 'backup_save_schedule': {
        const enabled = body.enabled === true;
        const frequency =
          typeof body.frequency === 'string' ? body.frequency.trim() : 'daily';
        const scheduledTime =
          typeof body.scheduled_time === 'string' ? body.scheduled_time.trim() : '03:00';
        const timezone =
          typeof body.timezone === 'string' ? body.timezone.trim() : 'America/Porto_Velho';
        const dayOfWeek = Number.isInteger(body.day_of_week) ? Number(body.day_of_week) : 0;
        const dayOfMonth = Number.isInteger(body.day_of_month) ? Number(body.day_of_month) : 1;
        const retentionCount = Number.isInteger(body.retention_count)
          ? Number(body.retention_count)
          : 15;
        const notifyOnSuccess = body.notify_on_success !== false;
        const notifyOnFailure = body.notify_on_failure !== false;

        const { data, error } = await supabaseAdmin.rpc('admin_save_backup_schedule', {
          p_enabled: enabled,
          p_frequency: frequency,
          p_scheduled_time: scheduledTime,
          p_timezone: timezone,
          p_day_of_week: dayOfWeek,
          p_day_of_month: dayOfMonth,
          p_retention_count: retentionCount,
          p_notify_on_success: notifyOnSuccess,
          p_notify_on_failure: notifyOnFailure,
        });
        const result = data as Record<string, unknown> | null;
        if (error || !result) {
          res.status(500).json({
            error: error?.message ?? 'Não foi possível salvar o agendamento.',
          });
          return;
        }
        if (result.success !== true) {
          res.status(400).json({
            error: (result.message as string) ?? 'Configuração de agendamento inválida.',
            code: result.code,
          });
          return;
        }

        await supabaseAdmin
          .from('system_backup_settings')
          .update({ updated_by: actor.id })
          .eq('id', 1);
        await supabaseAdmin.from('audit_logs').insert({
          user_id: actor.id,
          action: 'admin_save_backup_schedule_http',
          resource: 'system_backup_settings',
          details: {
            enabled,
            frequency,
            scheduled_time: scheduledTime,
            timezone,
            retention_count: retentionCount,
          },
        });

        res.status(200).json({ ok: true, settings: result.settings ?? null });
        return;
      }

      default: {
        res.status(400).json({ error: 'Ação de backup inválida.' });
        return;
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Erro interno no backup.';
    res.status(500).json({ error: message.slice(0, 500) });
  }
}
