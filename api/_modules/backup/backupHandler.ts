/**
 * Roteador do domínio Backup/Restauração (.mqbackup) — montado em
 * /api/admin/backup via EXACT_ROUTES de api/admin/[...path].ts (sem novas
 * rotas diretas /api/*.ts). Cofre 100% nativo no Supabase
 * (public.system_backup_snapshots) — ZERO Google Drive.
 *
 * Autenticação:
 * - Ações administrativas: JWT/sessão 2FA + X-Requested-With: MQ-App + owner/admin;
 * - Execução agendada (cron Vercel ou reforço pg_cron/pg_net):
 *   Authorization: Bearer <CRON_SECRET>.
 *
 * Ações oficiais (body JSON { action }):
 *   backup_status, backup_run_now, backup_list_vault, backup_inspect_snapshot,
 *   backup_download_snapshot, backup_upload_and_validate, backup_restore_snapshot,
 *   backup_save_schedule, backup_delete_snapshot.
 * Aliases legados (compatibilidade): backup_list_drive, backup_inspect_drive_file,
 *   backup_download_drive_file, backup_restore_drive_file.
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
import {
  buildBackupEnvelope,
  buildBackupFileName,
  serializeBackupFile,
  summarizeEnvelope,
  validateBackupEnvelopeText,
  MQ_BACKUP_FORMAT_VERSION,
  type BackupEnvelope,
  type BackupOrigin,
} from './backupFormat.ts';
import {
  deleteOldScheduledSnapshots,
  loadSnapshotFromVault,
  saveSnapshotToVault,
  type VaultSnapshotMeta,
} from './vaultClient.ts';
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

function verifyContentIntegrity(
  content: string,
):
  | { ok: true; envelope: BackupEnvelope }
  | { ok: false; code: string; message: string } {
  const result = validateBackupEnvelopeText(content);
  if (!result.ok) {
    return { ok: false, code: result.code, message: result.message };
  }
  return { ok: true, envelope: result.envelope };
}

interface ActorInfo {
  readonly id: string;
  readonly email: string;
}

async function logOperation(entry: {
  readonly operation_type: 'backup' | 'restore';
  readonly origin: BackupOrigin;
  readonly status: 'running' | 'success' | 'error';
  readonly snapshot_id?: string | null;
  readonly file_name?: string;
  readonly file_size_bytes?: number;
  readonly checksum_sha256?: string;
  readonly modules_included?: unknown;
  readonly record_counts?: Record<string, number>;
  readonly total_records?: number;
  readonly pre_restore_snapshot_id?: string | null;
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
    snapshot_id: entry.snapshot_id ?? null,
    file_name: entry.file_name ?? null,
    file_size_bytes: entry.file_size_bytes ?? null,
    checksum_sha256: entry.checksum_sha256 ?? null,
    modules_included: (entry.modules_included ?? []) as never,
    record_counts: entry.record_counts ?? {},
    total_records: entry.total_records ?? 0,
    pre_restore_snapshot_id: entry.pre_restore_snapshot_id ?? null,
    error_message: entry.error_message ?? null,
    executed_by: entry.executed_by ?? null,
    executed_by_email: entry.executed_by_email ?? '',
    completed_at: new Date().toISOString(),
  });
}

/** Gera o snapshot (RPC) + envelope assinado e salva no Cofre Supabase. */
async function createVaultSnapshot(options: {
  readonly actor: ActorInfo;
  readonly origin: BackupOrigin;
  readonly modules?: string[] | null;
}): Promise<
  | { ok: true; snapshot: VaultSnapshotMeta; envelope: BackupEnvelope }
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
    { p_modules: options.modules ?? null },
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
    origin: options.origin,
    createdByEmail: options.actor.email,
  });
  const fileName = buildBackupFileName(options.origin);

  try {
    const saved = await saveSnapshotToVault({
      envelope,
      fileName,
      origin: options.origin,
      createdBy: options.actor.id,
      createdByEmail: options.actor.email,
    });
    return { ok: true, snapshot: saved, envelope };
  } catch (error) {
    return {
      ok: false,
      status: 502,
      error: error instanceof Error ? error.message : 'Falha ao salvar no Cofre Supabase.',
    };
  }
}

async function runManualBackupNow(
  actor: ActorInfo,
  origin: BackupOrigin,
): Promise<
  | { ok: true; snapshot: VaultSnapshotMeta; envelope: BackupEnvelope }
  | { ok: false; status: number; error: string }
> {
  const created = await createVaultSnapshot({ actor, origin });
  if (!created.ok) {
    await logOperation({
      operation_type: 'backup',
      origin,
      status: 'error',
      error_message: created.error,
      executed_by: actor.id,
      executed_by_email: actor.email,
    });
    return created;
  }

  await logOperation({
    operation_type: 'backup',
    origin,
    status: 'success',
    snapshot_id: created.snapshot.id,
    file_name: created.snapshot.file_name,
    file_size_bytes: created.snapshot.file_size_bytes,
    checksum_sha256: created.snapshot.checksum_sha256,
    modules_included: created.envelope.modules_included,
    record_counts: created.envelope.record_counts,
    total_records: created.envelope.total_records,
    executed_by: actor.id,
    executed_by_email: actor.email,
  });

  return created;
}

/** Serializa o envelope de um snapshot e confere a integridade antes do download/restauração. */
function serializeSnapshotChecked(row: {
  readonly backup_envelope: unknown;
  readonly checksum_sha256: string;
  readonly hmac_signature: string;
}):
  | { ok: true; content: string; envelope: BackupEnvelope }
  | { ok: false; code: string; message: string } {
  const envelope = row.backup_envelope as BackupEnvelope;
  if (!envelope || typeof envelope !== 'object' || !('data' in envelope)) {
    return { ok: false, code: 'invalid_shape', message: 'Snapshot sem envelope válido no cofre.' };
  }
  const content = serializeBackupFile(envelope);
  const checked = verifyContentIntegrity(content);
  if (!checked.ok) return checked;
  return { ok: true, content, envelope: checked.envelope };
}

function snapshotMetaPayload(meta: VaultSnapshotMeta): Record<string, unknown> {
  return {
    id: meta.id,
    file_name: meta.file_name,
    origin: meta.origin,
    format_version: meta.format_version,
    modules_included: meta.modules_included,
    record_counts: meta.record_counts,
    total_records: meta.total_records,
    file_size_bytes: meta.file_size_bytes,
    checksum_sha256: meta.checksum_sha256,
    created_by_email: meta.created_by_email,
    created_at: meta.created_at,
    recognized: true,
  };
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
    // Ciclo de vida dos convites de equipe no mesmo cron diario (Hobby):
    // expira pendentes vencidos e arquiva finalizados apos 24h. Falha aqui
    // nunca derruba o backup agendado.
    let inviteSync: unknown = null;
    try {
      const supabaseAdmin = getSupabaseAdmin();
      if (supabaseAdmin) {
        const { data } = await supabaseAdmin.rpc(
          'sync_and_archive_admin_invites',
        );
        inviteSync = data;
      }
    } catch {
      inviteSync = null;
    }
    // Exclusão automática de bloqueios de agenda vencidos no mesmo cron
    // diário (Hobby): remove bloqueios datados já encerrados e encerra
    // bloqueios temporários vencidos de clientes. Falha aqui nunca
    // derruba o backup agendado.
    let expiredBlocksCleanup: unknown = null;
    try {
      const supabaseAdminBlocks = getSupabaseAdmin();
      if (supabaseAdminBlocks) {
        const { data } = await supabaseAdminBlocks.rpc(
          'cleanup_expired_schedule_blocks',
        );
        expiredBlocksCleanup = data;
      }
    } catch {
      expiredBlocksCleanup = null;
    }
    res.status(200).json({
      ok: true,
      scheduled: outcome,
      admin_invites_sync: inviteSync,
      expired_schedule_blocks_cleanup: expiredBlocksCleanup,
    });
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
  const actionRaw = typeof body.action === 'string' ? body.action.trim() : '';
  // Aliases legados (frontend antigo) -> ações oficiais.
  const action =
    actionRaw === 'backup_list_drive'
      ? 'backup_list_vault'
      : actionRaw === 'backup_inspect_drive_file'
        ? 'backup_inspect_snapshot'
        : actionRaw === 'backup_download_drive_file'
          ? 'backup_download_snapshot'
          : actionRaw === 'backup_restore_drive_file'
            ? 'backup_restore_snapshot'
            : actionRaw === 'backup_upload_drive_file'
              ? 'backup_upload_and_validate'
              : actionRaw;

  try {
    switch (action) {
      // ---------------------------------------------------------- status
      case 'backup_status': {
        const configRes = await supabaseAdmin.rpc('admin_get_backup_config_and_logs', {
          p_limit: 20,
        });
        const config = (configRes.data ?? {}) as {
          settings?: unknown;
          logs?: unknown;
          vault_summary?: { total_snapshots?: number; total_size_bytes?: number };
          server_time?: unknown;
        };
        res.status(200).json({
          ok: true,
          settings: config.settings ?? null,
          logs: config.logs ?? [],
          vault_summary: config.vault_summary ?? {
            total_snapshots: 0,
            total_size_bytes: 0,
            storage_provider: 'supabase',
          },
          vault: {
            connected: true,
            storage_provider: 'supabase',
            total_snapshots: config.vault_summary?.total_snapshots ?? 0,
            total_size_bytes: config.vault_summary?.total_size_bytes ?? 0,
          },
          server_time: config.server_time ?? new Date().toISOString(),
          storage_provider: 'supabase',
          format_version: MQ_BACKUP_FORMAT_VERSION,
        });
        return;
      }

      // ---------------------------------------------------------- run now
      case 'backup_run_now': {
        const result = await runManualBackupNow(actor, 'manual');
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.status(200).json({
          ok: true,
          success: true,
          message: 'Backup gerado e salvo no Cofre Supabase.',
          log: { status: 'success', file_name: result.snapshot.file_name },
          snapshot: snapshotMetaPayload(result.snapshot),
          file: {
            id: result.snapshot.id,
            name: result.snapshot.file_name,
            sizeBytes: result.snapshot.file_size_bytes,
            createdTime: result.snapshot.created_at,
            origin: result.snapshot.origin,
            checksumSha256: result.snapshot.checksum_sha256,
          },
          envelope: summarizeEnvelope(result.envelope),
        });
        return;
      }

      // ---------------------------------------------------------- list vault
      case 'backup_list_vault': {
        const limit = typeof body.limit === 'number' ? body.limit : 50;
        const listRes = await supabaseAdmin.rpc('admin_list_supabase_backups', {
          p_limit: limit,
        });
        const data = (listRes.data ?? {}) as { items?: Array<Record<string, unknown>>; total?: number };
        const items = data.items ?? [];
        res.status(200).json({
          ok: true,
          items,
          total: data.total ?? items.length,
          files: items,
          storage_provider: 'supabase',
        });
        return;
      }

      // ---------------------------------------------------------- inspect
      case 'backup_inspect_snapshot': {
        const snapshotId =
          typeof body.snapshot_id === 'string'
            ? body.snapshot_id
            : typeof body.drive_file_id === 'string'
              ? body.drive_file_id
              : '';
        if (!snapshotId) {
          res.status(400).json({ error: 'Informe snapshot_id.' });
          return;
        }
        const row = await loadSnapshotFromVault(snapshotId);
        if (!row) {
          res.status(200).json({
            ok: true,
            recognized: false,
            valid: false,
            code: 'not_found',
            message: 'Snapshot não encontrado no Cofre Supabase.',
          });
          return;
        }
        const checked = serializeSnapshotChecked(row);
        if (!checked.ok) {
          res.status(200).json({
            ok: true,
            recognized: false,
            valid: false,
            integrity_valid: false,
            code: checked.code,
            message: checked.message,
          });
          return;
        }
        res.status(200).json({
          ok: true,
          recognized: true,
          valid: true,
          integrity_valid: true,
          envelope: {
            magic: checked.envelope.magic,
            format_version: checked.envelope.format_version,
            app_id: checked.envelope.app_id,
            created_at: checked.envelope.created_at,
            timezone: checked.envelope.timezone,
            origin: checked.envelope.origin,
            created_by_email: checked.envelope.created_by_email,
            modules_included: checked.envelope.modules_included,
            record_counts: checked.envelope.record_counts,
            total_records: checked.envelope.total_records,
            checksum_sha256: checked.envelope.checksum_sha256,
            hmac_signature_valid: true,
          },
          manifest: {
            file_name: row.file_name,
            origin: row.origin,
            created_at: row.created_at,
            modules_included: row.modules_included,
            record_counts: row.record_counts,
            total_records: row.total_records,
            file_size_bytes: row.file_size_bytes,
          },
          message:
            'Cabeçalho validado (checksum e assinatura íntegros). Nenhum dado foi alterado.',
        });
        return;
      }

      // ---------------------------------------------------------- download
      case 'backup_download_snapshot': {
        const snapshotId =
          typeof body.snapshot_id === 'string'
            ? body.snapshot_id
            : typeof body.drive_file_id === 'string'
              ? body.drive_file_id
              : '';
        if (!snapshotId) {
          res.status(400).json({ error: 'Informe snapshot_id.' });
          return;
        }
        const row = await loadSnapshotFromVault(snapshotId);
        if (!row) {
          res.status(404).json({ error: 'Snapshot não encontrado no Cofre Supabase.' });
          return;
        }
        const checked = serializeSnapshotChecked(row);
        if (!checked.ok) {
          res.status(400).json({ error: `Arquivo não restaurável: ${checked.message}` });
          return;
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${row.file_name}"`,
        );
        res.setHeader('X-MQ-Backup-Recognized', 'true');
        res.status(200).send?.(checked.content);
        return;
      }

      // ---------------------------------------------------------- upload
      case 'backup_upload_and_validate': {
        const fileName =
          typeof body.file_name === 'string' && body.file_name.trim()
            ? body.file_name.trim()
            : buildBackupFileName('uploaded');
        const rawContent = body.content_json;
        const content =
          typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent ?? '');
        if (!content || content.length < 2) {
          res.status(400).json({ error: 'Envie content_json com o conteúdo do arquivo .mqbackup.' });
          return;
        }
        const checked = verifyContentIntegrity(content);
        if (!checked.ok) {
          res.status(400).json({
            error: `Arquivo .mqbackup rejeitado: ${checked.message}`,
            code: checked.code,
          });
          return;
        }
        const saved = await saveSnapshotToVault({
          envelope: checked.envelope,
          fileName: fileName.endsWith('.mqbackup') ? fileName : `${fileName}.mqbackup`,
          origin: 'uploaded',
          createdBy: actor.id,
          createdByEmail: actor.email,
        });
        await logOperation({
          operation_type: 'backup',
          origin: 'uploaded',
          status: 'success',
          snapshot_id: saved.id,
          file_name: saved.file_name,
          file_size_bytes: saved.file_size_bytes,
          checksum_sha256: saved.checksum_sha256,
          modules_included: checked.envelope.modules_included,
          record_counts: checked.envelope.record_counts,
          total_records: checked.envelope.total_records,
          executed_by: actor.id,
          executed_by_email: actor.email,
        });
        res.status(200).json({
          ok: true,
          message: 'Arquivo validado (checksum e assinatura íntegros) e salvo no Cofre Supabase.',
          snapshot: snapshotMetaPayload(saved),
        });
        return;
      }

      // ---------------------------------------------------------- restore
      case 'backup_restore_snapshot': {
        const snapshotId =
          typeof body.snapshot_id === 'string'
            ? body.snapshot_id
            : typeof body.drive_file_id === 'string'
              ? body.drive_file_id
              : '';
        const modules = body.modules;
        const confirmation =
          typeof body.confirmation_text === 'string' ? body.confirmation_text.trim() : '';

        if (!snapshotId) {
          res.status(400).json({ error: 'Informe snapshot_id.' });
          return;
        }
        if (!isModulesArray(modules)) {
          res.status(400).json({
            error: 'Informe modules com pelo menos um módulo válido.',
            code: 'invalid_modules',
          });
          return;
        }
        if (confirmation !== RESTORE_CONFIRMATION) {
          res.status(400).json({
            error: `Confirmação inválida. Digite exatamente ${RESTORE_CONFIRMATION}.`,
            code: 'invalid_confirmation',
          });
          return;
        }

        // Passo B: carrega e valida assinatura HMAC + SHA-256.
        const row = await loadSnapshotFromVault(snapshotId);
        if (!row) {
          res.status(404).json({ error: 'Snapshot não encontrado no Cofre Supabase.' });
          return;
        }
        const checked = serializeSnapshotChecked(row);
        if (!checked.ok) {
          res.status(400).json({
            error: `Arquivo não restaurável: ${checked.message}`,
            code: checked.code,
          });
          return;
        }

        // Passo C: backup de segurança pre_restore ANTES de qualquer mudança.
        const preRestore = await runManualBackupNow(actor, 'pre_restore');
        if (!preRestore.ok) {
          res.status(500).json({
            error: `Backup de segurança pré-restauração falhou — restauração abortada: ${preRestore.error}`,
            code: 'pre_restore_failed',
          });
          return;
        }

        // Passo D: restauração atômica (tudo-ou-nada) via RPC oficial.
        const restoreRes = await supabaseAdmin.rpc('admin_restore_system_backup_selective', {
          p_backup_data: checked.envelope as unknown as never,
          p_modules: modules,
          p_acting_admin_id: actor.id,
        });
        if (restoreRes.error) {
          await logOperation({
            operation_type: 'restore',
            origin: 'manual',
            status: 'error',
            snapshot_id: row.id,
            file_name: row.file_name,
            pre_restore_snapshot_id: preRestore.snapshot.id,
            error_message: restoreRes.error.message,
            executed_by: actor.id,
            executed_by_email: actor.email,
          });
          res.status(500).json({
            error: `Falha na restauração (nenhum dado foi alterado): ${restoreRes.error.message}`,
          });
          return;
        }

        const restore = (restoreRes.data ?? {}) as Record<string, unknown>;

        // Passo E: log completo.
        await logOperation({
          operation_type: 'restore',
          origin: 'manual',
          status: 'success',
          snapshot_id: row.id,
          file_name: row.file_name,
          pre_restore_snapshot_id: preRestore.snapshot.id,
          modules_included: modules,
          total_records: (restore.total_restored as number) ?? 0,
          executed_by: actor.id,
          executed_by_email: actor.email,
        });

        res.status(200).json({
          ok: true,
          restored: true,
          message: 'Restauração concluída com sucesso.',
          restored_counts: restore.restored_counts ?? {},
          total_restored: restore.total_restored ?? 0,
          skipped_rows: restore.skipped_rows ?? 0,
          parent_rows_ensured: restore.parent_rows_ensured ?? 0,
          pre_restore_file_name: preRestore.snapshot.file_name,
          pre_restore_snapshot_id: preRestore.snapshot.id,
          pre_restore: snapshotMetaPayload(preRestore.snapshot),
        });
        return;
      }

      // ---------------------------------------------------------- schedule
      case 'backup_save_schedule': {
        const scheduleRes = await supabaseAdmin.rpc('admin_save_backup_schedule', {
          p_enabled: body.enabled === true,
          p_frequency: typeof body.frequency === 'string' ? body.frequency : 'daily',
          p_scheduled_time:
            typeof body.scheduled_time === 'string' ? body.scheduled_time : '03:00',
          p_timezone:
            typeof body.timezone === 'string' && body.timezone.trim()
              ? body.timezone
              : 'America/Porto_Velho',
          p_day_of_week: typeof body.day_of_week === 'number' ? body.day_of_week : null,
          p_day_of_month: typeof body.day_of_month === 'number' ? body.day_of_month : null,
          p_retention_count:
            typeof body.retention_count === 'number' ? body.retention_count : 15,
          p_notify_on_success: body.notify_on_success !== false,
          p_notify_on_failure: body.notify_on_failure !== false,
        });
        if (scheduleRes.error) {
          const msg = scheduleRes.error.message ?? '';
          const code = /invalid_frequency/.test(msg)
            ? 'invalid_frequency'
            : /invalid_time/.test(msg)
              ? 'invalid_time'
              : /invalid_day_of_week/.test(msg)
                ? 'invalid_day_of_week'
                : /invalid_day_of_month/.test(msg)
                  ? 'invalid_day_of_month'
                  : /invalid_retention/.test(msg)
                    ? 'invalid_retention'
                    : undefined;
          res.status(400).json({
            error: code
              ? `Agendamento inválido (${code}).`
              : `Não foi possível salvar o agendamento: ${msg}`,
            code,
          });
          return;
        }
        const data = (scheduleRes.data ?? {}) as { ok?: boolean; settings?: unknown };
        res.status(200).json({ ok: true, settings: data.settings ?? null });
        return;
      }

      // ---------------------------------------------------------- delete
      case 'backup_delete_snapshot': {
        const snapshotId =
          typeof body.snapshot_id === 'string'
            ? body.snapshot_id
            : typeof body.drive_file_id === 'string'
              ? body.drive_file_id
              : '';
        if (!snapshotId) {
          res.status(400).json({ error: 'Informe snapshot_id.' });
          return;
        }
        const delRes = await supabaseAdmin.rpc('admin_delete_supabase_backup', {
          p_snapshot_id: snapshotId,
        });
        const data = (delRes.data ?? {}) as { ok?: boolean; error?: string; file_name?: string };
        if (delRes.error || !data.ok) {
          res.status(400).json({ error: data.error ?? delRes.error?.message ?? 'Falha ao excluir.' });
          return;
        }
        res.status(200).json({ ok: true, deleted: true, file_name: data.file_name });
        return;
      }

      default: {
        res.status(400).json({ error: 'Ação inválida.' });
        return;
      }
    }
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Falha desconhecida no backup.',
    });
  }
}
