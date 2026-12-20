import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  DatabaseBackup,
  Download,
  Eye,
  FileText,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import {
  deleteSupabaseBackup,
  downloadSupabaseBackup,
  getBackupStatus,
  inspectSupabaseBackup,
  listSupabaseBackups,
  runManualBackupToSupabase,
  saveBackupSchedule,
  uploadAndValidateBackupFile,
  type BackupInspectResult,
  type BackupLogItem,
  type BackupScheduleInput,
  type BackupSettings,
  type BackupStatusResponse,
  type SupabaseVaultSnapshot,
  type SupabaseVaultSummary,
} from '../../services/backupService';
import { exportOwnerOperationalBackupRpc } from '../../services/clientExperienceService';
import { fetchOwnerOperationalBackup } from '../../services/loyaltyPrivacyService';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import {
  BACKUP_MODULES,
  RETENTION_PRESETS,
  WEEKDAY_OPTIONS,
  canRestoreVaultSnapshot,
  computeAllModuleRecordCounts,
  formatBackupDateTime,
  formatBackupFileSize,
  getBackupOriginMeta,
  getIntegrityFailureMessage,
  sanitizeNoAmpersand,
  validateBackupScheduleDraft,
  type BackupFrequency,
  type BackupOriginTone,
} from '../../utils/backupHelpers';
import { buildOwnerBackupPdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import { toast } from '../../utils/toastBus';
import {
  LegalDocumentsModal,
  type LegalDocumentTab,
} from '../legal/LegalDocumentsModal';
import { SettingsAccountSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';
import { BackupRestoreModal } from './BackupRestoreModal';

const BACKUP_CENTER_CACHE_KEY = 'admin:backup:supabase-vault';
const DEFAULT_TIMEZONE = 'America/Porto_Velho';

interface CachedBackupCenter {
  readonly status: BackupStatusResponse | null;
  readonly snapshots: readonly SupabaseVaultSnapshot[];
  readonly vaultListError: string | null;
}

interface AdminBackupCenterProps {
  readonly user: AuthenticatedUserSummary;
  readonly adminSessionToken?: string | null;
}

function buildScheduleDraft(settings: BackupSettings | null): BackupScheduleInput {
  return {
    enabled: settings?.enabled ?? false,
    frequency: settings?.frequency ?? 'daily',
    scheduled_time: settings?.scheduled_time ?? '03:00',
    timezone: settings?.timezone || DEFAULT_TIMEZONE,
    day_of_week: settings?.day_of_week ?? 0,
    day_of_month: settings?.day_of_month ?? 1,
    retention_count: settings?.retention_count ?? 15,
    notify_on_success: settings?.notify_on_success ?? true,
    notify_on_failure: settings?.notify_on_failure ?? true,
  };
}

function triggerJsonDownload(content: string, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: 'application/json;charset=utf-8;' });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => {
    window.URL.revokeObjectURL(url);
  }, 1200);
}

function getOriginBadgeClass(tone: BackupOriginTone): string {
  switch (tone) {
    case 'gold':
      return 'border-mq-gold/45 bg-mq-gold/12 text-mq-gold';
    case 'emerald':
      return 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300';
    case 'amber':
      return 'border-amber-400/45 bg-amber-950/35 text-amber-300';
    case 'sky':
      return 'border-sky-400/45 bg-sky-950/35 text-sky-300';
    default:
      return 'border-mq-border bg-mq-black text-mq-muted';
  }
}

export function AdminBackupCenter({
  user,
  adminSessionToken = null,
}: AdminBackupCenterProps) {
  const cached = getSmartCacheEntry<CachedBackupCenter>(BACKUP_CENTER_CACHE_KEY);
  const isOwner = user.role === 'owner';
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [statusData, setStatusData] = useState<BackupStatusResponse | null>(
    cached?.data.status ?? null,
  );
  const [snapshots, setSnapshots] = useState<SupabaseVaultSnapshot[]>(
    cached?.data.snapshots ? [...cached.data.snapshots] : [],
  );
  const [vaultListError, setVaultListError] = useState<string | null>(
    cached?.data.vaultListError ?? null,
  );
  const [initialLoading, setInitialLoading] = useState<boolean>(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Ações do Bloco A (Cofre Supabase + Importação .mqbackup + PDF/JSON preservados)
  const [runningManualBackup, setRunningManualBackup] = useState(false);
  const [importingFile, setImportingFile] = useState(false);
  const [pdfBackupBusy, setPdfBackupBusy] = useState(false);
  const [jsonBackupBusy, setJsonBackupBusy] = useState(false);
  const [lastPdfExportInfo, setLastPdfExportInfo] = useState<{
    readonly exportedAt: string;
    readonly totalRecords: number;
  } | null>(null);
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [legalModalTab, setLegalModalTab] = useState<LegalDocumentTab>('lgpd');

  // Formulário do Bloco B (Programação automática no Supabase)
  const [scheduleDraft, setScheduleDraft] = useState<BackupScheduleInput>(() =>
    buildScheduleDraft(cached?.data.status?.settings ?? null),
  );
  const [scheduleDirty, setScheduleDirty] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Ações do Bloco C (Detalhes, Download, Restauração, Exclusão)
  const [downloadingSnapshotId, setDownloadingSnapshotId] = useState<string | null>(
    null,
  );
  const [detailsModalSnapshot, setDetailsModalSnapshot] =
    useState<SupabaseVaultSnapshot | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsResult, setDetailsResult] = useState<BackupInspectResult | null>(
    null,
  );
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [restoreTargetSnapshot, setRestoreTargetSnapshot] =
    useState<SupabaseVaultSnapshot | null>(null);
  const [deleteTargetSnapshot, setDeleteTargetSnapshot] =
    useState<SupabaseVaultSnapshot | null>(null);
  const [deletingSnapshotId, setDeletingSnapshotId] = useState<string | null>(
    null,
  );

  // Bloco D (Histórico recolhível — somente operações do Cofre Supabase)
  const [logsExpanded, setLogsExpanded] = useState(true);

  const loadBackupCenter = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') {
        setRefreshing(true);
      } else if (!getSmartCacheEntry(BACKUP_CENTER_CACHE_KEY)) {
        setInitialLoading(true);
      }
      setLoadError(null);

      try {
        const [statusOutcome, listOutcome] = await Promise.allSettled([
          getBackupStatus(adminSessionToken),
          listSupabaseBackups(adminSessionToken),
        ]);

        let nextStatus = statusData;
        let nextSnapshots = snapshots;
        let nextVaultListError: string | null = null;
        let statusFailedMessage: string | null = null;

        if (statusOutcome.status === 'fulfilled') {
          nextStatus = statusOutcome.value;
          setStatusData(nextStatus);
          if (!scheduleDirty) {
            setScheduleDraft(buildScheduleDraft(nextStatus.settings));
          }
        } else {
          statusFailedMessage =
            statusOutcome.reason instanceof Error
              ? statusOutcome.reason.message
              : 'Não foi possível consultar o status do Cofre de Backup no Supabase.';
        }

        if (listOutcome.status === 'fulfilled') {
          nextSnapshots = listOutcome.value.snapshots;
          setSnapshots(nextSnapshots);
          setVaultListError(null);
          if (listOutcome.value.vault_summary && nextStatus) {
            nextStatus = {
              ...nextStatus,
              vault_summary: listOutcome.value.vault_summary,
            };
            setStatusData(nextStatus);
          }
        } else {
          nextVaultListError =
            listOutcome.reason instanceof Error
              ? listOutcome.reason.message
              : 'Não foi possível listar os backups do Cofre Supabase.';
          setVaultListError(nextVaultListError);
        }

        if (
          statusOutcome.status === 'fulfilled' ||
          listOutcome.status === 'fulfilled'
        ) {
          setSmartCache<CachedBackupCenter>(BACKUP_CENTER_CACHE_KEY, {
            status: nextStatus,
            snapshots: nextSnapshots,
            vaultListError: nextVaultListError,
          });
        }

        if (statusFailedMessage) {
          setLoadError(statusFailedMessage);
        }
      } finally {
        setInitialLoading(false);
        setRefreshing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adminSessionToken, scheduleDirty],
  );

  useEffect(() => {
    void loadBackupCenter('initial');
  }, [loadBackupCenter]);

  useEffect(() => {
    if (!detailsModalSnapshot && !deleteTargetSnapshot) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDetailsModalSnapshot(null);
        if (!deletingSnapshotId) {
          setDeleteTargetSnapshot(null);
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [detailsModalSnapshot, deleteTargetSnapshot, deletingSnapshotId]);

  const timezone = statusData?.settings?.timezone || DEFAULT_TIMEZONE;

  const { recognizedSnapshots, unrecognizedSnapshots } = useMemo(() => {
    const valid: SupabaseVaultSnapshot[] = [];
    const invalid: SupabaseVaultSnapshot[] = [];
    for (const item of snapshots) {
      if (canRestoreVaultSnapshot(item.integrity)) {
        valid.push(item);
      } else {
        invalid.push(item);
      }
    }
    return { recognizedSnapshots: valid, unrecognizedSnapshots: invalid };
  }, [snapshots]);

  const vaultSummary: SupabaseVaultSummary = useMemo(() => {
    if (statusData?.vault_summary) {
      return statusData.vault_summary;
    }
    const totalBytes = snapshots.reduce((sum, s) => sum + (s.size_bytes || 0), 0);
    return {
      storage_provider: 'supabase',
      connected: true,
      total_snapshots: snapshots.length,
      total_size_bytes: totalBytes,
    };
  }, [statusData?.vault_summary, snapshots]);

  const vaultConnected = vaultSummary.connected !== false;

  const recentLogs: readonly BackupLogItem[] = useMemo(() => {
    const raw = statusData?.logs ?? [];
    return raw.filter(
      (entry) =>
        !entry.storage_provider ||
        entry.storage_provider.toLowerCase() === 'supabase',
    );
  }, [statusData?.logs]);

  const handleRunManualBackup = async () => {
    if (runningManualBackup) return;
    setRunningManualBackup(true);
    try {
      await runManualBackupToSupabase(adminSessionToken);
      toast.success('Backup salvo com segurança no banco de dados Supabase.');
      await loadBackupCenter('refresh');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar e salvar o backup no Supabase.',
      );
    } finally {
      setRunningManualBackup(false);
    }
  };

  const handleTriggerImportPicker = () => {
    if (importingFile) return;
    importInputRef.current?.click();
  };

  const handleImportFileSelected = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!selected) return;

    setImportingFile(true);
    try {
      const content = await selected.text();
      const result = await uploadAndValidateBackupFile(
        selected.name,
        content,
        adminSessionToken,
      );
      toast.success(
        sanitizeNoAmpersand(
          result.message ||
            'Arquivo .mqbackup validado e importado para o Cofre Supabase.',
        ),
      );
      await loadBackupCenter('refresh');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível validar e importar o arquivo .mqbackup.',
      );
    } finally {
      setImportingFile(false);
    }
  };

  // Backup em PDF existente — 100% preservado
  const handleDownloadOwnerBackupPdf = async () => {
    if (!isOwner || pdfBackupBusy) return;
    setPdfBackupBusy(true);
    try {
      const backup = await fetchOwnerOperationalBackup(user, adminSessionToken);
      const spec = buildOwnerBackupPdfSpec(backup);
      const result = downloadStudioPdf(spec);
      const totalRecords = Object.values(backup.tableCounts).reduce(
        (acc, count) => acc + (Number(count) || 0),
        0,
      );
      setLastPdfExportInfo({
        exportedAt: backup.exportedAt,
        totalRecords,
      });
      toast.success(
        `Salvaguarda em PDF concluída (${totalRecords} registros emitidos: ${result.filename}).`,
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o PDF de salvaguarda operacional.',
      );
    } finally {
      setPdfBackupBusy(false);
    }
  };

  // Backup JSON operacional existente — preservado
  const handleDownloadOwnerBackupJson = async () => {
    if (!isOwner || jsonBackupBusy) return;
    setJsonBackupBusy(true);
    try {
      const payload = await exportOwnerOperationalBackupRpc();
      if (!payload) {
        throw new Error('Não foi possível montar o backup operacional JSON.');
      }
      const stamp = new Date().toISOString().slice(0, 10);
      triggerJsonDownload(
        JSON.stringify(payload, null, 2),
        `backup-operacional-mq-${stamp}.json`,
      );
      toast.success('Backup operacional completo baixado em JSON.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o backup operacional em JSON.',
      );
    } finally {
      setJsonBackupBusy(false);
    }
  };

  const updateScheduleField = <K extends keyof BackupScheduleInput>(
    field: K,
    value: BackupScheduleInput[K],
  ) => {
    setScheduleDirty(true);
    setScheduleDraft((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const handleSaveSchedule = async () => {
    const check = validateBackupScheduleDraft(scheduleDraft);
    if (!check.ok) {
      toast.error(check.message);
      return;
    }
    setSavingSchedule(true);
    try {
      const saved = await saveBackupSchedule(scheduleDraft, adminSessionToken);
      const nextSettings = saved.settings;
      if (nextSettings) {
        setScheduleDraft(buildScheduleDraft(nextSettings));
        setScheduleDirty(false);
        setStatusData((prev) => {
          const updated = prev
            ? {
                ...prev,
                settings: nextSettings,
                next_run_at: nextSettings.next_run_at,
                last_run_at: nextSettings.last_run_at,
              }
            : prev;
          if (updated) {
            setSmartCache<CachedBackupCenter>(BACKUP_CENTER_CACHE_KEY, {
              status: updated,
              snapshots,
              vaultListError,
            });
          }
          return updated;
        });
        const nextRunLabel = nextSettings.enabled
          ? ` Próxima execução: ${formatBackupDateTime(nextSettings.next_run_at, nextSettings.timezone)}.`
          : ' Backup automático desativado.';
        toast.success(`Programação de backup salva.${nextRunLabel}`);
      } else {
        setScheduleDirty(false);
        toast.success('Programação de backup salva com sucesso.');
        await loadBackupCenter('refresh');
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a programação de backup automático.',
      );
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleOpenSnapshotDetails = async (item: SupabaseVaultSnapshot) => {
    setDetailsModalSnapshot(item);
    setDetailsLoading(true);
    setDetailsResult(null);
    setDetailsError(null);
    try {
      const res = await inspectSupabaseBackup(
        item.snapshot_id,
        adminSessionToken,
      );
      setDetailsResult(res);
    } catch (err) {
      setDetailsError(
        err instanceof Error
          ? err.message
          : 'Não foi possível inspecionar este snapshot no Supabase.',
      );
    } finally {
      setDetailsLoading(false);
    }
  };

  const handleDownloadSnapshot = async (item: SupabaseVaultSnapshot) => {
    if (downloadingSnapshotId) return;
    setDownloadingSnapshotId(item.snapshot_id);
    try {
      const result = await downloadSupabaseBackup(
        item.snapshot_id,
        item.file_name,
        adminSessionToken,
      );
      toast.success(`Arquivo ${result.fileName} baixado com sucesso.`);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível baixar o arquivo .mqbackup.',
      );
    } finally {
      setDownloadingSnapshotId(null);
    }
  };

  const handleConfirmDeleteSnapshot = async () => {
    if (!deleteTargetSnapshot || deletingSnapshotId) return;
    const target = deleteTargetSnapshot;
    setDeletingSnapshotId(target.snapshot_id);
    try {
      const res = await deleteSupabaseBackup(
        target.snapshot_id,
        adminSessionToken,
      );
      toast.success(
        sanitizeNoAmpersand(
          res.message || `Snapshot ${target.file_name} excluído do Cofre Supabase.`,
        ),
      );
      setDeleteTargetSnapshot(null);
      await loadBackupCenter('refresh');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível excluir este snapshot do Cofre Supabase.',
      );
    } finally {
      setDeletingSnapshotId(null);
    }
  };

  const detailsModuleCounts = useMemo(
    () =>
      computeAllModuleRecordCounts(
        detailsResult?.envelope?.record_counts ??
          detailsModalSnapshot?.integrity.record_counts ??
          null,
      ),
    [
      detailsResult?.envelope?.record_counts,
      detailsModalSnapshot?.integrity.record_counts,
    ],
  );

  return (
    <SmartScreenGate
      isInitialLoading={initialLoading}
      skeleton={
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal">
          <SettingsAccountSkeleton />
        </div>
      }
      error={loadError}
      showErrorFallback={Boolean(loadError && !statusData && snapshots.length === 0)}
      onRetry={() => void loadBackupCenter('initial')}
    >
      <div
        data-testid="admin-backup-center"
        className="mq-scroll-isolated flex min-h-0 w-full max-w-full flex-1 flex-col gap-3.5 overflow-y-auto overflow-x-hidden pb-5 pr-0.5"
      >
        <input
          ref={importInputRef}
          type="file"
          accept=".mqbackup,.json,application/json,application/octet-stream"
          onChange={(event) => void handleImportFileSelected(event)}
          className="hidden"
          aria-label="Selecionar arquivo .mqbackup para importar no Cofre Supabase"
          data-testid="backup-import-file-input"
        />

        {/* ================================================================
            BLOCO A — CABEÇALHO + STATUS COFRE SUPABASE + PDF PRESERVADO
           ================================================================ */}
        <section
          aria-label="Status do Cofre de Backup no Supabase e ações imediatas"
          data-testid="backup-block-a"
          className="flex flex-col gap-3.5 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-5"
        >
          {/* Cabeçalho responsivo: título em cima, ações + sincronizar na mesma linha */}
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
            <div className="w-full min-w-0 lg:w-auto">
              <div className="flex items-center gap-2">
                <DatabaseBackup
                  size={17}
                  className="shrink-0 text-mq-gold"
                  aria-hidden="true"
                />
                <h2 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg">
                  Central de Backup e Restauração
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-mq-muted">
                Cofre nativo no banco de dados Supabase (.mqbackup assinado com
                SHA-256 e HMAC), restauração seletiva e salvaguarda em PDF.
              </p>
            </div>

            <div className="flex w-full flex-nowrap items-center gap-1.5 lg:w-auto lg:shrink-0">
              <button
                type="button"
                data-testid="backup-run-now-btn"
                disabled={runningManualBackup}
                onClick={() => void handleRunManualBackup()}
                className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap lg:flex-none lg:px-3.5 lg:text-xs"
              >
                {runningManualBackup ? (
                  <Loader2
                    size={14}
                    className="shrink-0 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Database size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {runningManualBackup
                    ? 'Salvando no Supabase...'
                    : 'Fazer Backup Agora (Supabase)'}
                </span>
                <span className="truncate sm:hidden">
                  {runningManualBackup ? 'Salvando...' : 'Backup Supabase'}
                </span>
              </button>

              <button
                type="button"
                data-testid="backup-import-btn"
                disabled={importingFile}
                onClick={handleTriggerImportPicker}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/55 hover:text-mq-gold disabled:opacity-50 whitespace-nowrap lg:px-3 lg:text-xs"
              >
                {importingFile ? (
                  <Loader2
                    size={14}
                    className="shrink-0 animate-spin text-mq-gold"
                    aria-hidden="true"
                  />
                ) : (
                  <Upload size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span className="hidden xl:inline">
                  {importingFile
                    ? 'Validando...'
                    : 'Importar arquivo .mqbackup'}
                </span>
                <span className="xl:hidden">
                  {importingFile ? 'Validando...' : 'Importar'}
                </span>
              </button>

              {isOwner && (
                <button
                  type="button"
                  data-testid="owner-download-backup-btn"
                  disabled={pdfBackupBusy}
                  onClick={() => void handleDownloadOwnerBackupPdf()}
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50 whitespace-nowrap lg:px-3 lg:text-xs"
                >
                  {pdfBackupBusy ? (
                    <Loader2
                      size={14}
                      className="shrink-0 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <FileText
                      size={14}
                      className="shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span className="hidden sm:inline">
                    {pdfBackupBusy ? 'Gerando PDF...' : 'Backup em PDF'}
                  </span>
                  <span className="sm:hidden">
                    {pdfBackupBusy ? 'PDF...' : 'PDF'}
                  </span>
                </button>
              )}

              <button
                type="button"
                data-testid="backup-refresh-btn"
                disabled={refreshing}
                onClick={() => void loadBackupCenter('refresh')}
                aria-label="Sincronizar status e cofre de backups no Supabase"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 disabled:opacity-50 lg:w-auto lg:px-3"
              >
                <RefreshCw
                  size={14}
                  className={refreshing ? 'animate-spin text-mq-gold' : ''}
                  aria-hidden="true"
                />
                <span className="hidden lg:inline">Atualizar</span>
              </button>
            </div>
          </div>

          {/* Progresso ao vivo do backup manual */}
          {runningManualBackup && (
            <div
              role="status"
              data-testid="backup-running-banner"
              className="flex items-center gap-2.5 rounded-lg border border-mq-gold/50 bg-mq-gold/10 px-3.5 py-2.5 text-xs text-mq-white"
            >
              <Loader2
                size={15}
                className="shrink-0 animate-spin text-mq-gold"
                aria-hidden="true"
              />
              <span>
                Gerando snapshot assinado e salvando com segurança no Cofre
                Supabase...
              </span>
            </div>
          )}

          {/* Erro de carregamento parcial */}
          {loadError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-400/45 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-200"
            >
              <AlertTriangle
                size={15}
                className="mt-0.5 shrink-0 text-red-300"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">
                {sanitizeNoAmpersand(loadError)}
              </span>
            </div>
          )}

          {/* Card de status do Cofre Supabase */}
          <div className="grid grid-cols-1 gap-3 border-t border-mq-border pt-3.5 lg:grid-cols-3">
            <div className="flex items-start gap-2.5">
              <span
                className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                  vaultConnected
                    ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-300'
                    : 'border-amber-400/45 bg-amber-950/35 text-amber-300'
                }`}
              >
                <Database size={17} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p
                  data-testid="supabase-vault-status-label"
                  className={`flex items-center gap-1.5 text-xs font-semibold ${
                    vaultConnected ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  <span
                    className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                      vaultConnected ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {vaultConnected
                      ? 'Cofre de Backup no Supabase conectado'
                      : 'Cofre de Backup no Supabase indisponível'}
                  </span>
                </p>
                <p className="mt-1 font-mono text-[11px] text-mq-muted tabular-nums">
                  {vaultSummary.total_snapshots} backup(s) armazenado(s) ·{' '}
                  <span className="text-mq-white">
                    {formatBackupFileSize(vaultSummary.total_size_bytes)}
                  </span>{' '}
                  em uso
                </p>
              </div>
            </div>

            <div className="flex flex-col justify-center border-t border-mq-border/70 pt-2.5 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
              <span className="text-[11px] text-mq-muted">
                Último backup concluído
              </span>
              <span className="mt-0.5 font-mono text-xs font-semibold text-mq-white tabular-nums">
                {formatBackupDateTime(
                  statusData?.last_run_at ??
                    statusData?.settings?.last_run_at ??
                    recognizedSnapshots[0]?.created_at ??
                    null,
                  timezone,
                )}
              </span>
              {statusData?.settings?.last_status === 'error' &&
                statusData.settings.last_error && (
                  <span className="mt-1 line-clamp-2 text-[11px] text-red-300">
                    Último erro:{' '}
                    {sanitizeNoAmpersand(statusData.settings.last_error)}
                  </span>
                )}
            </div>

            <div className="flex flex-col justify-center border-t border-mq-border/70 pt-2.5 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
              <span className="text-[11px] text-mq-muted">
                Próximo backup programado
              </span>
              <span
                data-testid="backup-next-run-display"
                className="mt-0.5 font-mono text-xs font-semibold text-mq-gold tabular-nums"
              >
                {statusData?.settings?.enabled
                  ? formatBackupDateTime(
                      statusData.next_run_at ??
                        statusData.settings.next_run_at,
                      timezone,
                    )
                  : 'Automático desativado'}
              </span>
              <span className="mt-0.5 text-[11px] text-mq-muted">
                Fuso: {timezone}
              </span>
            </div>
          </div>

          {/* Faixa preservada de Salvaguarda Local (PDF, JSON e Documentos LGPD para Proprietária) */}
          {isOwner && (
            <div className="flex flex-col gap-2.5 border-t border-mq-border pt-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-[11px] text-mq-muted">
                <span className="font-medium text-mq-white">
                  Salvaguarda local preservada:
                </span>{' '}
                {lastPdfExportInfo ? (
                  <span className="font-mono text-mq-gold tabular-nums">
                    Último PDF em{' '}
                    {formatBackupDateTime(
                      lastPdfExportInfo.exportedAt,
                      timezone,
                    )}{' '}
                    · {lastPdfExportInfo.totalRecords} registros
                  </span>
                ) : (
                  <span>
                    PDF operacional e JSON completo continuam disponíveis para
                    guarda offline.
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="owner-download-backup-json-btn"
                  disabled={jsonBackupBusy}
                  onClick={() => void handleDownloadOwnerBackupJson()}
                  className="inline-flex h-8.5 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 hover:text-mq-gold disabled:opacity-50 whitespace-nowrap"
                >
                  {jsonBackupBusy ? (
                    <Loader2
                      size={13}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Download size={13} aria-hidden="true" />
                  )}
                  <span>
                    {jsonBackupBusy ? 'Exportando...' : 'Backup JSON'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setLegalModalTab('lgpd');
                    setLegalModalOpen(true);
                  }}
                  className="inline-flex h-8.5 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-[11px] font-semibold text-mq-muted transition-colors hover:border-mq-gold/45 hover:text-mq-gold whitespace-nowrap"
                >
                  <ShieldCheck size={13} aria-hidden="true" />
                  <span>Termos LGPD</span>
                </button>

                <button
                  type="button"
                  data-testid="owner-open-privacy-policy-btn"
                  onClick={() => {
                    setLegalModalTab('privacy');
                    setLegalModalOpen(true);
                  }}
                  className="inline-flex h-8.5 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-[11px] font-semibold text-mq-muted transition-colors hover:border-mq-gold/45 hover:text-mq-white whitespace-nowrap"
                >
                  <FileText size={13} aria-hidden="true" />
                  <span>Política de Privacidade</span>
                </button>
              </div>
            </div>
          )}
        </section>

        {/* ================================================================
            BLOCO B — PROGRAMAÇÃO DE BACKUP AUTOMÁTICO NO SUPABASE
           ================================================================ */}
        <section
          aria-label="Programação de backup automático no Supabase"
          data-testid="backup-block-b"
          className="flex flex-col gap-4 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-5"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <CalendarClock
                size={17}
                className="mt-0.5 shrink-0 text-mq-gold"
                aria-hidden="true"
              />
              <div>
                <h3 className="font-display text-sm font-semibold text-mq-white sm:text-base">
                  Programação de Backup Automático
                </h3>
                <p className="mt-0.5 text-xs text-mq-muted">
                  Criação automática de snapshots assinados diretamente no Cofre
                  do Supabase no horário escolhido.
                </p>
              </div>
            </div>

            <label
              htmlFor="backup-auto-enabled-toggle"
              className="inline-flex cursor-pointer items-center gap-2.5 self-start rounded-lg border border-mq-border bg-mq-black px-3 py-2 sm:self-auto"
            >
              <input
                id="backup-auto-enabled-toggle"
                data-testid="backup-auto-enabled-toggle"
                type="checkbox"
                checked={scheduleDraft.enabled}
                onChange={(event) =>
                  updateScheduleField('enabled', event.target.checked)
                }
                className="h-4 w-4 accent-mq-gold"
              />
              <span className="text-xs font-semibold text-mq-white whitespace-nowrap">
                Ativar backup automático no Supabase
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {/* Frequência */}
            <div className="space-y-1.5">
              <label
                htmlFor="backup-frequency-select"
                className="block text-xs font-medium text-mq-white"
              >
                Frequência
              </label>
              <select
                id="backup-frequency-select"
                data-testid="backup-frequency-select"
                value={scheduleDraft.frequency}
                onChange={(event) =>
                  updateScheduleField(
                    'frequency',
                    event.target.value as BackupFrequency,
                  )
                }
                className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
              >
                <option value="daily">Diário</option>
                <option value="weekly">Semanal</option>
                <option value="monthly">Mensal</option>
              </select>
            </div>

            {/* Horário */}
            <div className="space-y-1.5">
              <label
                htmlFor="backup-time-input"
                className="block text-xs font-medium text-mq-white"
              >
                Horário programado
              </label>
              <input
                id="backup-time-input"
                data-testid="backup-time-input"
                type="time"
                value={scheduleDraft.scheduled_time}
                onChange={(event) =>
                  updateScheduleField('scheduled_time', event.target.value)
                }
                className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
              />
              <p className="text-[11px] text-mq-muted">
                Fuso do estúdio: {scheduleDraft.timezone}
              </p>
            </div>

            {/* Dia da semana ou dia do mês (condicional) */}
            {scheduleDraft.frequency === 'weekly' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="backup-weekday-select"
                  className="block text-xs font-medium text-mq-white"
                >
                  Dia da semana
                </label>
                <select
                  id="backup-weekday-select"
                  data-testid="backup-weekday-select"
                  value={scheduleDraft.day_of_week}
                  onChange={(event) =>
                    updateScheduleField(
                      'day_of_week',
                      Number(event.target.value),
                    )
                  }
                  className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                >
                  {WEEKDAY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {scheduleDraft.frequency === 'monthly' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="backup-monthday-select"
                  className="block text-xs font-medium text-mq-white"
                >
                  Dia do mês
                </label>
                <select
                  id="backup-monthday-select"
                  data-testid="backup-monthday-select"
                  value={scheduleDraft.day_of_month}
                  onChange={(event) =>
                    updateScheduleField(
                      'day_of_month',
                      Number(event.target.value),
                    )
                  }
                  className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                >
                  {Array.from({ length: 28 }, (_, index) => index + 1).map(
                    (day) => (
                      <option key={day} value={day}>
                        Dia {String(day).padStart(2, '0')}
                      </option>
                    ),
                  )}
                </select>
              </div>
            )}

            {/* Retenção inteligente no Cofre Supabase */}
            <div className="space-y-1.5 sm:col-span-2 lg:col-span-2">
              <label
                htmlFor="backup-retention-input"
                className="block text-xs font-medium text-mq-white"
              >
                Retenção inteligente no Cofre Supabase (backups agendados)
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {RETENTION_PRESETS.map((preset) => {
                  const active = scheduleDraft.retention_count === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() =>
                        updateScheduleField('retention_count', preset)
                      }
                      className={`h-10 rounded-lg border px-3 font-mono text-xs font-semibold tabular-nums transition-colors ${
                        active
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/45 hover:text-mq-white'
                      }`}
                    >
                      {preset}
                    </button>
                  );
                })}
                <input
                  id="backup-retention-input"
                  data-testid="backup-retention-input"
                  type="number"
                  min={3}
                  max={100}
                  value={scheduleDraft.retention_count}
                  onChange={(event) =>
                    updateScheduleField(
                      'retention_count',
                      Number(event.target.value) || 3,
                    )
                  }
                  aria-label="Quantidade personalizada de backups agendados mantidos no Cofre Supabase"
                  className="h-10 w-20 rounded-lg border border-mq-border bg-mq-black px-2.5 text-center font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                />
              </div>
              <p className="text-[11px] leading-relaxed text-mq-muted">
                Backups manuais, pré-restauração e importados nunca são apagados
                automaticamente.
              </p>
            </div>
          </div>

          {/* Switches de notificação (Robô Gmail e Push PWA) */}
          <div className="grid grid-cols-1 gap-2.5 border-t border-mq-border pt-3.5 md:grid-cols-2">
            <label
              htmlFor="backup-notify-success"
              className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5"
            >
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-mq-white">
                  Notificar quando o backup automático for concluído
                </span>
                <span className="mt-0.5 block text-[11px] text-mq-muted">
                  Envia aviso administrativo via Robô Gmail e Push PWA.
                </span>
              </span>
              <input
                id="backup-notify-success"
                type="checkbox"
                checked={scheduleDraft.notify_on_success}
                onChange={(event) =>
                  updateScheduleField('notify_on_success', event.target.checked)
                }
                className="mt-0.5 h-4 w-4 shrink-0 accent-mq-gold"
              />
            </label>

            <label
              htmlFor="backup-notify-failure"
              className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5"
            >
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-mq-white">
                  Alertar imediatamente se ocorrer alguma falha no backup
                </span>
                <span className="mt-0.5 block text-[11px] text-mq-muted">
                  Notificação prioritária por e-mail e Push PWA em caso de erro.
                </span>
              </span>
              <input
                id="backup-notify-failure"
                type="checkbox"
                checked={scheduleDraft.notify_on_failure}
                onChange={(event) =>
                  updateScheduleField('notify_on_failure', event.target.checked)
                }
                className="mt-0.5 h-4 w-4 shrink-0 accent-mq-gold"
              />
            </label>
          </div>

          <div className="flex flex-col gap-2 border-t border-mq-border pt-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[11px] text-mq-muted">
              {statusData?.settings?.enabled &&
              (statusData.next_run_at || statusData.settings.next_run_at) ? (
                <>
                  Próxima execução calculada pelo servidor:{' '}
                  <strong className="font-mono font-semibold text-mq-gold tabular-nums">
                    {formatBackupDateTime(
                      statusData.next_run_at ?? statusData.settings.next_run_at,
                      timezone,
                    )}
                  </strong>
                </>
              ) : (
                'Ative o agendamento e salve para calcular automaticamente a próxima execução.'
              )}
            </p>

            <button
              type="button"
              data-testid="backup-save-schedule-btn"
              disabled={savingSchedule}
              onClick={() => void handleSaveSchedule()}
              className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50 sm:w-auto whitespace-nowrap"
            >
              {savingSchedule ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Save size={14} aria-hidden="true" />
              )}
              <span>
                {savingSchedule ? 'Salvando...' : 'Salvar Programação'}
              </span>
            </button>
          </div>
        </section>

        {/* ================================================================
            BLOCO C — COFRE DE BACKUPS NO SUPABASE (LISTA INTELIGENTE)
           ================================================================ */}
        <section
          aria-label="Cofre de Backups no Supabase"
          data-testid="backup-block-c"
          className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-5"
        >
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Database
                size={17}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
              <h3 className="font-display text-sm font-semibold text-mq-white sm:text-base">
                Cofre de Backups no Supabase
              </h3>
            </div>
            <p className="text-xs text-mq-muted tabular-nums">
              {recognizedSnapshots.length} snapshot(s) oficial(is) validado(s)
              {unrecognizedSnapshots.length > 0
                ? ` · ${unrecognizedSnapshots.length} bloqueado(s)`
                : ''}
            </p>
          </div>

          {vaultListError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-amber-400/45 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200"
            >
              <AlertTriangle
                size={15}
                className="mt-0.5 shrink-0 text-amber-300"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">
                {sanitizeNoAmpersand(vaultListError)}
              </span>
            </div>
          )}

          {unrecognizedSnapshots.length > 0 && (
            <div
              data-testid="backup-unrecognized-notice"
              className="flex items-start gap-2 rounded-lg border border-red-400/35 bg-red-950/25 px-3.5 py-2.5 text-[11px] text-red-200"
            >
              <ShieldAlert
                size={14}
                className="mt-0.5 shrink-0 text-red-300"
                aria-hidden="true"
              />
              <span>
                {unrecognizedSnapshots.length} registro(s) não passaram na
                verificação oficial de assinatura/checksum e foram bloqueados
                para restauração.
              </span>
            </div>
          )}

          {recognizedSnapshots.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-mq-border bg-mq-black/50 px-4 py-8 text-center">
              <Database
                size={24}
                className="text-mq-muted/70"
                aria-hidden="true"
              />
              <p className="mt-2.5 text-xs font-semibold text-mq-white">
                Nenhum snapshot .mqbackup armazenado no Cofre Supabase ainda
              </p>
              <p className="mt-1 max-w-md text-[11px] leading-relaxed text-mq-muted">
                Clique em &ldquo;Fazer Backup Agora (Supabase)&rdquo; para criar
                seu primeiro snapshot assinado ou importe um arquivo .mqbackup
                local.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-black">
              {recognizedSnapshots.map((item) => {
                const originMeta = getBackupOriginMeta(
                  item.integrity.origin ?? item.origin,
                );
                const isDownloading = downloadingSnapshotId === item.snapshot_id;
                const totalRecords =
                  item.integrity.total_records ?? item.total_records ?? 0;

                return (
                  <article
                    key={item.snapshot_id}
                    data-testid={`vault-backup-item-${item.snapshot_id}`}
                    className="flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <ShieldCheck
                          size={14}
                          className="shrink-0 text-emerald-400"
                          aria-hidden="true"
                        />
                        <p className="min-w-0 truncate font-mono text-xs font-semibold text-mq-white">
                          {item.file_name}
                        </p>
                        <span
                          className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${getOriginBadgeClass(
                            originMeta.tone,
                          )}`}
                        >
                          {originMeta.label}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-mq-muted">
                        <span className="font-mono tabular-nums">
                          {formatBackupDateTime(item.created_at, timezone)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatBackupFileSize(item.size_bytes)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-mq-gold tabular-nums">
                          {totalRecords.toLocaleString('pt-BR')} registros
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="text-emerald-300">
                          SHA-256 e HMAC verificados
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 lg:shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleOpenSnapshotDetails(item)}
                        className="inline-flex h-8.5 items-center justify-center gap-1 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 hover:text-mq-gold whitespace-nowrap"
                      >
                        <Eye size={13} aria-hidden="true" />
                        <span>Detalhes</span>
                      </button>

                      <button
                        type="button"
                        disabled={isDownloading}
                        onClick={() => void handleDownloadSnapshot(item)}
                        className="inline-flex h-8.5 items-center justify-center gap-1 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 hover:text-mq-gold disabled:opacity-50 whitespace-nowrap"
                      >
                        {isDownloading ? (
                          <Loader2
                            size={13}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Download size={13} aria-hidden="true" />
                        )}
                        <span>{isDownloading ? 'Baixando...' : 'Baixar'}</span>
                      </button>

                      <button
                        type="button"
                        data-testid={`vault-restore-btn-${item.snapshot_id}`}
                        onClick={() => setRestoreTargetSnapshot(item)}
                        className="inline-flex h-8.5 items-center justify-center gap-1 rounded-lg bg-mq-gold px-3 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>Restaurar</span>
                      </button>

                      <button
                        type="button"
                        data-testid={`vault-delete-btn-${item.snapshot_id}`}
                        onClick={() => setDeleteTargetSnapshot(item)}
                        aria-label={`Excluir snapshot ${item.file_name}`}
                        className="inline-flex h-8.5 items-center justify-center gap-1 rounded-lg border border-red-400/35 bg-red-950/25 px-2.5 text-[11px] font-semibold text-red-200 transition-colors hover:border-red-400/70 hover:bg-red-950/50 whitespace-nowrap"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        <span className="hidden sm:inline">Excluir</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* ================================================================
            BLOCO D — HISTÓRICO DE OPERAÇÕES NO SUPABASE
           ================================================================ */}
        <section
          aria-label="Histórico de operações de backup e restauração no Supabase"
          data-testid="backup-block-d"
          className="flex flex-col rounded-xl border border-mq-border bg-mq-charcoal"
        >
          <button
            type="button"
            onClick={() => setLogsExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left sm:px-5"
          >
            <span className="flex items-center gap-2">
              <History
                size={16}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
              <span className="font-display text-sm font-semibold text-mq-white sm:text-base">
                Histórico de Operações no Supabase
              </span>
              <span className="font-mono text-xs text-mq-muted tabular-nums">
                ({recentLogs.length})
              </span>
            </span>
            {logsExpanded ? (
              <ChevronUp size={16} className="text-mq-muted" aria-hidden="true" />
            ) : (
              <ChevronDown size={16} className="text-mq-muted" aria-hidden="true" />
            )}
          </button>

          {logsExpanded && (
            <div className="border-t border-mq-border px-3.5 py-3 sm:px-5">
              {recentLogs.length === 0 ? (
                <p className="py-4 text-center text-xs text-mq-muted">
                  Nenhuma operação registrada no Cofre Supabase até o momento.
                </p>
              ) : (
                <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-black">
                  {recentLogs.map((log, index) => {
                    const originMeta = getBackupOriginMeta(log.origin);
                    const isSuccess = log.status === 'success';
                    const isError = log.status === 'error';
                    const opLabel =
                      log.operation_type === 'restore'
                        ? 'Restauração'
                        : 'Backup';

                    return (
                      <div
                        key={log.id ?? `${log.created_at}-${index}`}
                        className="flex flex-col gap-1.5 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {isSuccess ? (
                              <CheckCircle2
                                size={13}
                                className="shrink-0 text-emerald-400"
                                aria-hidden="true"
                              />
                            ) : isError ? (
                              <AlertTriangle
                                size={13}
                                className="shrink-0 text-red-400"
                                aria-hidden="true"
                              />
                            ) : (
                              <Loader2
                                size={13}
                                className="shrink-0 animate-spin text-mq-gold"
                                aria-hidden="true"
                              />
                            )}
                            <span className="text-xs font-semibold text-mq-white">
                              {opLabel} · {originMeta.label}
                            </span>
                            {log.file_name && (
                              <span className="truncate font-mono text-[11px] text-mq-muted">
                                {log.file_name}
                              </span>
                            )}
                          </div>
                          {log.error_message && (
                            <p className="mt-1 text-[11px] text-red-300">
                              {sanitizeNoAmpersand(log.error_message)}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-mq-muted sm:shrink-0">
                          {log.total_records > 0 && (
                            <span className="font-mono text-mq-gold tabular-nums">
                              {log.total_records.toLocaleString('pt-BR')} reg.
                            </span>
                          )}
                          {log.file_size_bytes ? (
                            <span className="font-mono tabular-nums">
                              {formatBackupFileSize(log.file_size_bytes)}
                            </span>
                          ) : null}
                          <span className="font-mono tabular-nums">
                            {formatBackupDateTime(log.created_at, timezone)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Modal de Detalhes / Inspeção */}
      {detailsModalSnapshot && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Detalhes do snapshot de backup"
          data-testid="backup-details-modal"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setDetailsModalSnapshot(null);
            }
          }}
        >
          <div className="flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-mq-gold/40 bg-mq-charcoal text-mq-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-mq-border px-4 py-3.5 sm:px-5">
              <div className="min-w-0">
                <h3 className="font-display text-base font-semibold text-mq-white">
                  Detalhes e Integridade do Snapshot
                </h3>
                <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted">
                  {detailsModalSnapshot.file_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailsModalSnapshot(null)}
                aria-label="Fechar detalhes"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/50 hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-4 sm:px-5">
              {detailsLoading ? (
                <div className="flex items-center gap-2.5 rounded-xl border border-mq-border bg-mq-black px-3.5 py-4 text-xs text-mq-muted">
                  <Loader2
                    size={15}
                    className="animate-spin text-mq-gold"
                    aria-hidden="true"
                  />
                  <span>Inspecionando SHA-256 e assinatura HMAC...</span>
                </div>
              ) : detailsError ? (
                <div className="rounded-xl border border-red-500/45 bg-red-950/35 px-3.5 py-3 text-xs text-red-200">
                  {sanitizeNoAmpersand(detailsError)}
                </div>
              ) : detailsResult && !detailsResult.recognized ? (
                <div className="rounded-xl border border-red-500/45 bg-red-950/35 px-3.5 py-3 text-xs text-red-200">
                  {getIntegrityFailureMessage(
                    detailsResult.code,
                    detailsResult.message,
                  )}
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/25 px-3.5 py-3 text-xs text-emerald-200">
                    <p className="font-semibold">
                      Assinatura HMAC e checksum SHA-256 verificados com sucesso
                    </p>
                    <p className="mt-1 font-mono text-[10px] break-all text-mq-muted">
                      SHA-256:{' '}
                      {detailsResult?.envelope?.checksum_sha256 ??
                        detailsModalSnapshot.checksum_sha256 ??
                        '—'}
                    </p>
                  </div>

                  <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-black">
                    {BACKUP_MODULES.map((mod) => (
                      <div
                        key={mod.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <span className="min-w-0 truncate text-mq-white">
                          {mod.shortLabel}
                        </span>
                        <span className="shrink-0 font-mono font-semibold text-mq-gold tabular-nums">
                          {(detailsModuleCounts[mod.id] ?? 0).toLocaleString(
                            'pt-BR',
                          )}{' '}
                          reg.
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-mq-border bg-mq-black/70 px-4 py-3 sm:px-5">
              <button
                type="button"
                onClick={() => setDetailsModalSnapshot(null)}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/45"
              >
                Fechar
              </button>
              {canRestoreVaultSnapshot(detailsModalSnapshot.integrity) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = detailsModalSnapshot;
                    setDetailsModalSnapshot(null);
                    setRestoreTargetSnapshot(target);
                  }}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90"
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>Restaurar este snapshot</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmação de Exclusão */}
      {deleteTargetSnapshot && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar exclusão de snapshot"
          data-testid="backup-delete-confirm-modal"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget && !deletingSnapshotId) {
              setDeleteTargetSnapshot(null);
            }
          }}
        >
          <div className="flex w-full max-w-md flex-col overflow-hidden rounded-t-2xl border border-red-400/45 bg-mq-charcoal text-mq-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-start gap-2.5 border-b border-mq-border px-4 py-3.5 sm:px-5">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-400/45 bg-red-950/40 text-red-300">
                <Trash2 size={16} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-base font-semibold text-mq-white">
                  Excluir snapshot do Cofre?
                </h3>
                <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted">
                  {deleteTargetSnapshot.file_name}
                </p>
              </div>
            </div>
            <div className="px-4 py-4 text-xs leading-relaxed text-mq-muted sm:px-5">
              Esta ação remove definitivamente este arquivo .mqbackup do Cofre
              Supabase e libera o espaço ocupado (
              {formatBackupFileSize(deleteTargetSnapshot.size_bytes)}). Os dados
              atuais do sistema não serão alterados.
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-mq-border bg-mq-black/70 px-4 py-3 sm:px-5">
              <button
                type="button"
                disabled={Boolean(deletingSnapshotId)}
                onClick={() => setDeleteTargetSnapshot(null)}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/45 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                data-testid="backup-delete-confirm-btn"
                disabled={Boolean(deletingSnapshotId)}
                onClick={() => void handleConfirmDeleteSnapshot()}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {deletingSnapshotId ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 size={13} aria-hidden="true" />
                )}
                <span>
                  {deletingSnapshotId ? 'Excluindo...' : 'Excluir definitivamente'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Restauração Guiada */}
      <BackupRestoreModal
        snapshot={restoreTargetSnapshot}
        timezone={timezone}
        adminSessionToken={adminSessionToken}
        onClose={() => setRestoreTargetSnapshot(null)}
        onRestoreSuccess={() => {
          void loadBackupCenter('refresh');
        }}
      />

      {/* Modal de Documentos LGPD e Privacidade preservado */}
      <LegalDocumentsModal
        isOpen={legalModalOpen}
        initialTab={legalModalTab}
        onClose={() => setLegalModalOpen(false)}
      />
    </SmartScreenGate>
  );
}
