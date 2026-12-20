import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  DatabaseBackup,
  Download,
  Eye,
  FileText,
  FolderOpen,
  HardDrive,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import {
  downloadDriveBackupFile,
  getBackupStatus,
  inspectDriveBackupFile,
  listDriveBackups,
  runManualBackupToDrive,
  saveBackupSchedule,
  type BackupInspectResult,
  type BackupLogItem,
  type BackupScheduleInput,
  type BackupSettings,
  type BackupStatusResponse,
  type DriveBackupFile,
} from '../../services/backupService';
import { exportOwnerOperationalBackupRpc } from '../../services/clientExperienceService';
import { fetchOwnerOperationalBackup } from '../../services/loyaltyPrivacyService';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import {
  BACKUP_MODULES,
  RETENTION_PRESETS,
  WEEKDAY_OPTIONS,
  canRestoreDriveFile,
  computeAllModuleRecordCounts,
  formatBackupDateTime,
  formatBackupFileSize,
  getBackupOriginMeta,
  getIntegrityFailureMessage,
  sanitizeNoAmpersand,
  validateBackupScheduleDraft,
  type BackupFrequency,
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

const BACKUP_CENTER_CACHE_KEY = 'admin:backup:center';
const DEFAULT_TIMEZONE = 'America/Porto_Velho';
const DEFAULT_FOLDER_NAME = 'Mariane_Quintiliano_Backups';

interface CachedBackupCenter {
  readonly status: BackupStatusResponse | null;
  readonly driveFiles: readonly DriveBackupFile[];
  readonly driveListError: string | null;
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

function getOriginTextClass(tone: 'gold' | 'emerald' | 'amber' | 'neutral'): string {
  switch (tone) {
    case 'gold':
      return 'text-mq-gold';
    case 'emerald':
      return 'text-emerald-300';
    case 'amber':
      return 'text-amber-300';
    default:
      return 'text-mq-muted';
  }
}

export function AdminBackupCenter({
  user,
  adminSessionToken = null,
}: AdminBackupCenterProps) {
  const cached = getSmartCacheEntry<CachedBackupCenter>(BACKUP_CENTER_CACHE_KEY);
  const isOwner = user.role === 'owner';

  const [statusData, setStatusData] = useState<BackupStatusResponse | null>(
    cached?.data.status ?? null,
  );
  const [driveFiles, setDriveFiles] = useState<DriveBackupFile[]>(
    cached?.data.driveFiles ? [...cached.data.driveFiles] : [],
  );
  const [driveListError, setDriveListError] = useState<string | null>(
    cached?.data.driveListError ?? null,
  );
  const [initialLoading, setInitialLoading] = useState<boolean>(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Ações do Bloco A (Google Drive + Backup em PDF/JSON preservados)
  const [runningManualBackup, setRunningManualBackup] = useState(false);
  const [pdfBackupBusy, setPdfBackupBusy] = useState(false);
  const [jsonBackupBusy, setJsonBackupBusy] = useState(false);
  const [lastPdfExportInfo, setLastPdfExportInfo] = useState<{
    readonly exportedAt: string;
    readonly totalRecords: number;
  } | null>(null);
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [legalModalTab, setLegalModalTab] = useState<LegalDocumentTab>('lgpd');

  // Formulário do Bloco B (Programação automática)
  const [scheduleDraft, setScheduleDraft] = useState<BackupScheduleInput>(() =>
    buildScheduleDraft(cached?.data.status?.settings ?? null),
  );
  const [scheduleDirty, setScheduleDirty] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Ações do Bloco C (Detalhes, Download, Restauração)
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [detailsModalFile, setDetailsModalFile] = useState<DriveBackupFile | null>(
    null,
  );
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsResult, setDetailsResult] = useState<BackupInspectResult | null>(
    null,
  );
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [restoreTargetFile, setRestoreTargetFile] =
    useState<DriveBackupFile | null>(null);

  // Bloco D (Histórico recolhível)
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
          listDriveBackups(adminSessionToken),
        ]);

        let nextStatus = statusData;
        let nextFiles = driveFiles;
        let nextDriveListError: string | null = null;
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
              : 'Não foi possível consultar o status do backup.';
        }

        if (listOutcome.status === 'fulfilled') {
          nextFiles = listOutcome.value;
          setDriveFiles(nextFiles);
          setDriveListError(null);
        } else {
          nextDriveListError =
            listOutcome.reason instanceof Error
              ? listOutcome.reason.message
              : 'Não foi possível listar os arquivos do Google Drive.';
          setDriveListError(nextDriveListError);
        }

        if (statusOutcome.status === 'fulfilled' || listOutcome.status === 'fulfilled') {
          setSmartCache<CachedBackupCenter>(BACKUP_CENTER_CACHE_KEY, {
            status: nextStatus,
            driveFiles: nextFiles,
            driveListError: nextDriveListError,
          });
        }

        if (statusFailedMessage && listOutcome.status === 'rejected') {
          setLoadError(statusFailedMessage);
        } else if (statusFailedMessage) {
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
    if (!detailsModalFile) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDetailsModalFile(null);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [detailsModalFile]);

  const timezone = statusData?.settings?.timezone || DEFAULT_TIMEZONE;
  const driveConnected = statusData?.drive?.ok === true;
  const driveFolderName =
    statusData?.drive?.folderName ||
    statusData?.settings?.drive_folder_name ||
    DEFAULT_FOLDER_NAME;

  const { recognizedFiles, unrecognizedFiles } = useMemo(() => {
    const valid: DriveBackupFile[] = [];
    const invalid: DriveBackupFile[] = [];
    for (const file of driveFiles) {
      if (canRestoreDriveFile(file.integrity)) {
        valid.push(file);
      } else {
        invalid.push(file);
      }
    }
    return { recognizedFiles: valid, unrecognizedFiles: invalid };
  }, [driveFiles]);

  const recentLogs: readonly BackupLogItem[] = statusData?.logs ?? [];

  const handleRunManualBackup = async () => {
    if (runningManualBackup) return;
    setRunningManualBackup(true);
    try {
      await runManualBackupToDrive(adminSessionToken);
      toast.success(
        'Backup criado e enviado automaticamente para o Google Drive.',
      );
      await loadBackupCenter('refresh');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar e enviar o backup para o Google Drive.',
      );
    } finally {
      setRunningManualBackup(false);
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
          const updated = prev ? { ...prev, settings: nextSettings } : prev;
          if (updated) {
            setSmartCache<CachedBackupCenter>(BACKUP_CENTER_CACHE_KEY, {
              status: updated,
              driveFiles,
              driveListError,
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

  const handleOpenFileDetails = async (file: DriveBackupFile) => {
    setDetailsModalFile(file);
    setDetailsLoading(true);
    setDetailsResult(null);
    setDetailsError(null);
    try {
      const res = await inspectDriveBackupFile(
        file.drive_file_id,
        adminSessionToken,
      );
      setDetailsResult(res);
    } catch (err) {
      setDetailsError(
        err instanceof Error
          ? err.message
          : 'Não foi possível inspecionar este arquivo no Google Drive.',
      );
    } finally {
      setDetailsLoading(false);
    }
  };

  const handleDownloadDriveFile = async (file: DriveBackupFile) => {
    if (downloadingFileId) return;
    setDownloadingFileId(file.drive_file_id);
    try {
      const result = await downloadDriveBackupFile(
        file.drive_file_id,
        file.name,
        adminSessionToken,
      );
      toast.success(`Arquivo ${result.fileName} baixado com sucesso.`);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível baixar o arquivo do Google Drive.',
      );
    } finally {
      setDownloadingFileId(null);
    }
  };

  const detailsModuleCounts = useMemo(
    () =>
      computeAllModuleRecordCounts(
        detailsResult?.envelope?.record_counts ??
          detailsModalFile?.integrity.record_counts ??
          null,
      ),
    [detailsResult?.envelope?.record_counts, detailsModalFile?.integrity.record_counts],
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
      showErrorFallback={Boolean(loadError && !statusData && driveFiles.length === 0)}
      onRetry={() => void loadBackupCenter('initial')}
    >
      <div
        data-testid="admin-backup-center"
        className="mq-scroll-isolated flex min-h-0 w-full max-w-full flex-1 flex-col gap-3.5 overflow-y-auto overflow-x-hidden pb-5 pr-0.5"
      >
        {/* ================================================================
            BLOCO A — CABEÇALHO + STATUS GOOGLE DRIVE + BACKUP EM PDF PRESERVADO
           ================================================================ */}
        <section
          aria-label="Status do Google Drive e ações imediatas de backup"
          data-testid="backup-block-a"
          className="flex flex-col gap-3.5 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-5"
        >
          {/* Cabeçalho no padrão mobile validado: título em cima, ações + sincronizar na linha abaixo */}
          <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
            <div className="w-full min-w-0 md:w-auto">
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
                Snapshot assinado (.mqbackup) no Google Drive com restauração
                seletiva e salvaguarda em PDF.
              </p>
            </div>

            <div className="flex w-full flex-nowrap items-center gap-1.5 md:w-auto md:shrink-0">
              <button
                type="button"
                data-testid="backup-run-now-btn"
                disabled={runningManualBackup}
                onClick={() => void handleRunManualBackup()}
                className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap md:flex-none md:px-3.5 md:text-xs"
              >
                {runningManualBackup ? (
                  <Loader2
                    size={14}
                    className="shrink-0 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Cloud size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {runningManualBackup
                    ? 'Enviando ao Drive...'
                    : 'Fazer Backup Agora (Google Drive)'}
                </span>
                <span className="truncate sm:hidden">
                  {runningManualBackup ? 'Enviando...' : 'Backup Drive'}
                </span>
              </button>

              {isOwner && (
                <button
                  type="button"
                  data-testid="owner-download-backup-btn"
                  disabled={pdfBackupBusy}
                  onClick={() => void handleDownloadOwnerBackupPdf()}
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50 whitespace-nowrap md:px-3 md:text-xs"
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
                aria-label="Sincronizar status e lista de backups do Google Drive"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 disabled:opacity-50 md:w-auto md:px-3"
              >
                <RefreshCw
                  size={14}
                  className={refreshing ? 'animate-spin text-mq-gold' : ''}
                  aria-hidden="true"
                />
                <span className="hidden md:inline">Atualizar</span>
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
                Gerando snapshot seguro e enviando para o Google Drive...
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

          {/* Card de status do Google Drive */}
          <div className="grid grid-cols-1 gap-3 border-t border-mq-border pt-3.5 lg:grid-cols-3">
            <div className="flex items-start gap-2.5">
              <span
                className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                  driveConnected
                    ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-300'
                    : 'border-amber-400/45 bg-amber-950/35 text-amber-300'
                }`}
              >
                {driveConnected ? (
                  <Cloud size={17} aria-hidden="true" />
                ) : (
                  <CloudOff size={17} aria-hidden="true" />
                )}
              </span>
              <div className="min-w-0">
                <p
                  data-testid="drive-connection-label"
                  className={`text-xs font-semibold ${
                    driveConnected ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {driveConnected
                    ? 'Google Drive conectado'
                    : 'Google Drive aguardando configuração'}
                </p>
                <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-mq-muted">
                  <FolderOpen size={12} className="shrink-0 text-mq-gold" aria-hidden="true" />
                  <span className="truncate font-mono text-mq-white/90">
                    {driveFolderName}
                  </span>
                </p>
                {!driveConnected && statusData?.drive?.message && (
                  <p className="mt-1 text-[11px] leading-relaxed text-amber-200/90">
                    {sanitizeNoAmpersand(statusData.drive.message)}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-col justify-center border-t border-mq-border/70 pt-2.5 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
              <span className="text-[11px] text-mq-muted">
                Último backup concluído
              </span>
              <span className="mt-0.5 font-mono text-xs font-semibold text-mq-white tabular-nums">
                {formatBackupDateTime(
                  statusData?.settings?.last_run_at ??
                    recognizedFiles[0]?.created_time ??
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
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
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
            BLOCO B — PROGRAMAÇÃO DE BACKUP AUTOMÁTICO NO GOOGLE DRIVE
           ================================================================ */}
        <section
          aria-label="Programação de backup automático no Google Drive"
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
                  Envio automático de cópias assinadas diretamente para o Google
                  Drive no horário escolhido.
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
                Ativar backup automático no Google Drive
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
                Fuso do studio: {scheduleDraft.timezone}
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

            {/* Retenção inteligente no Google Drive */}
            <div className="space-y-1.5 sm:col-span-2 lg:col-span-2">
              <label
                htmlFor="backup-retention-input"
                className="block text-xs font-medium text-mq-white"
              >
                Retenção inteligente no Google Drive (backups agendados)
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
                  aria-label="Quantidade personalizada de backups agendados mantidos no Drive"
                  className="h-10 w-20 rounded-lg border border-mq-border bg-mq-black px-2.5 text-center font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                />
              </div>
              <p className="text-[11px] leading-relaxed text-mq-muted">
                Backups manuais e de pré-restauração nunca são apagados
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
              {statusData?.settings?.enabled && statusData.settings.next_run_at ? (
                <>
                  Próxima execução calculada pelo servidor:{' '}
                  <strong className="font-mono font-semibold text-mq-gold tabular-nums">
                    {formatBackupDateTime(
                      statusData.settings.next_run_at,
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
            BLOCO C — BACKUPS RECONHECIDOS NO GOOGLE DRIVE (LISTA INTELIGENTE)
           ================================================================ */}
        <section
          aria-label="Backups reconhecidos no Google Drive"
          data-testid="backup-block-c"
          className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-5"
        >
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <HardDrive
                size={17}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
              <h3 className="font-display text-sm font-semibold text-mq-white sm:text-base">
                Backups Reconhecidos no Google Drive
              </h3>
            </div>
            <p className="text-xs text-mq-muted tabular-nums">
              {recognizedFiles.length} arquivo(s) oficial(is) validado(s)
              {unrecognizedFiles.length > 0
                ? ` · ${unrecognizedFiles.length} bloqueado(s)`
                : ''}
            </p>
          </div>

          {driveListError && (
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
                {sanitizeNoAmpersand(driveListError)}
              </span>
            </div>
          )}

          {unrecognizedFiles.length > 0 && (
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
                {unrecognizedFiles.length} arquivo(s) encontrado(s) na pasta não
                passaram na verificação de assinatura/checksum oficial e foram
                bloqueados para restauração.
              </span>
            </div>
          )}

          {recognizedFiles.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-mq-border bg-mq-black/50 px-4 py-8 text-center">
              <Cloud
                size={24}
                className="text-mq-muted/70"
                aria-hidden="true"
              />
              <p className="mt-2.5 text-xs font-semibold text-mq-white">
                Nenhum arquivo .mqbackup reconhecido no Google Drive ainda
              </p>
              <p className="mt-1 max-w-md text-[11px] leading-relaxed text-mq-muted">
                {driveConnected
                  ? 'Clique em "Fazer Backup Agora (Google Drive)" para gerar o primeiro snapshot assinado e enviar automaticamente para a pasta dedicada.'
                  : 'Conclua a configuração das credenciais do Google Drive na Vercel para listar e gerar backups automaticamente.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-black">
              {recognizedFiles.map((file) => {
                const originMeta = getBackupOriginMeta(
                  file.integrity.origin ?? file.origin,
                );
                const isDownloading = downloadingFileId === file.drive_file_id;
                const totalRecords = file.integrity.total_records ?? 0;

                return (
                  <article
                    key={file.drive_file_id}
                    data-testid={`drive-backup-item-${file.drive_file_id}`}
                    className="flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start gap-2">
                        <ShieldCheck
                          size={15}
                          className="mt-0.5 shrink-0 text-emerald-400"
                          aria-hidden="true"
                        />
                        <p className="min-w-0 break-all font-mono text-xs font-semibold text-mq-white sm:truncate">
                          {file.name}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-[11px] text-mq-muted">
                        <span className="font-medium text-emerald-300">
                          Arquivo oficial do sistema
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`font-semibold ${getOriginTextClass(originMeta.tone)}`}
                        >
                          {originMeta.label}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-mq-white/90">
                          {formatBackupDateTime(
                            file.integrity.created_at ?? file.created_time,
                            timezone,
                          )}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatBackupFileSize(file.size_bytes)}
                        </span>
                        {totalRecords > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-mq-gold">
                              {totalRecords.toLocaleString('pt-BR')} registros
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex w-full items-center gap-1.5 sm:w-auto sm:shrink-0">
                      <button
                        type="button"
                        data-testid={`backup-details-btn-${file.drive_file_id}`}
                        onClick={() => void handleOpenFileDetails(file)}
                        aria-label={`Ver detalhes do backup ${file.name}`}
                        className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 hover:text-mq-gold sm:flex-none whitespace-nowrap"
                      >
                        <Eye size={13} aria-hidden="true" />
                        <span>Detalhes</span>
                      </button>

                      <button
                        type="button"
                        data-testid={`backup-download-btn-${file.drive_file_id}`}
                        disabled={Boolean(downloadingFileId)}
                        onClick={() => void handleDownloadDriveFile(file)}
                        aria-label={`Baixar cópia local de ${file.name}`}
                        className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 hover:text-mq-gold disabled:opacity-50 sm:flex-none whitespace-nowrap"
                      >
                        {isDownloading ? (
                          <Loader2
                            size={13}
                            className="animate-spin text-mq-gold"
                            aria-hidden="true"
                          />
                        ) : (
                          <Download size={13} aria-hidden="true" />
                        )}
                        <span>{isDownloading ? 'Baixando...' : 'Baixar'}</span>
                      </button>

                      <button
                        type="button"
                        data-testid={`backup-restore-btn-${file.drive_file_id}`}
                        onClick={() => setRestoreTargetFile(file)}
                        aria-label={`Restaurar sistema a partir de ${file.name}`}
                        className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 sm:flex-none whitespace-nowrap"
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>Restaurar</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* ================================================================
            BLOCO D — HISTÓRICO RECENTE DE OPERAÇÕES (LOGS)
           ================================================================ */}
        <section
          aria-label="Histórico recente de operações de backup e restauração"
          data-testid="backup-block-d"
          className="flex flex-col rounded-xl border border-mq-border bg-mq-charcoal"
        >
          <button
            type="button"
            aria-expanded={logsExpanded}
            onClick={() => setLogsExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition-colors hover:bg-mq-black/30 sm:px-5 sm:py-3.5"
          >
            <span className="flex min-w-0 items-center gap-2">
              <History
                size={16}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
              <span className="truncate font-display text-sm font-semibold text-mq-white sm:text-base">
                Histórico Recente de Operações
              </span>
              <span className="font-mono text-xs text-mq-muted tabular-nums">
                ({recentLogs.length})
              </span>
            </span>
            {logsExpanded ? (
              <ChevronUp
                size={16}
                className="shrink-0 text-mq-muted"
                aria-hidden="true"
              />
            ) : (
              <ChevronDown
                size={16}
                className="shrink-0 text-mq-muted"
                aria-hidden="true"
              />
            )}
          </button>

          {logsExpanded && (
            <div className="border-t border-mq-border px-3.5 py-3 sm:px-5 sm:py-4">
              {recentLogs.length === 0 ? (
                <p className="py-4 text-center text-xs text-mq-muted">
                  Nenhuma operação de backup ou restauração registrada até o
                  momento.
                </p>
              ) : (
                <div className="divide-y divide-mq-border/80">
                  {recentLogs.map((log, idx) => {
                    const originMeta = getBackupOriginMeta(log.origin);
                    const isRestore = log.operation_type === 'restore';
                    const statusSuccess = log.status === 'success';
                    const statusError = log.status === 'error';

                    return (
                      <div
                        key={log.id ?? `${log.created_at}-${idx}`}
                        className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                            <span className="font-semibold text-mq-white">
                              {isRestore ? 'Restauração' : 'Backup'}
                            </span>
                            <span aria-hidden="true" className="text-mq-muted">
                              ·
                            </span>
                            <span
                              className={`font-medium ${getOriginTextClass(originMeta.tone)}`}
                            >
                              {originMeta.label}
                            </span>
                            <span aria-hidden="true" className="text-mq-muted">
                              ·
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 font-semibold ${
                                statusSuccess
                                  ? 'text-emerald-300'
                                  : statusError
                                    ? 'text-red-300'
                                    : 'text-mq-gold'
                              }`}
                            >
                              {statusSuccess ? (
                                <CheckCircle2 size={12} aria-hidden="true" />
                              ) : statusError ? (
                                <AlertTriangle size={12} aria-hidden="true" />
                              ) : (
                                <Loader2
                                  size={12}
                                  className="animate-spin"
                                  aria-hidden="true"
                                />
                              )}
                              <span>
                                {statusSuccess
                                  ? 'Sucesso'
                                  : statusError
                                    ? 'Erro'
                                    : 'Em andamento'}
                              </span>
                            </span>
                          </div>

                          {log.file_name && (
                            <p className="truncate font-mono text-[11px] text-mq-muted">
                              {log.file_name}
                            </p>
                          )}

                          {log.error_message && (
                            <p className="break-words text-[11px] text-red-300">
                              {sanitizeNoAmpersand(log.error_message)}
                            </p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2.5 text-[11px] text-mq-muted sm:flex-col sm:items-end sm:gap-0.5">
                          <span className="font-mono tabular-nums text-mq-white/90">
                            {formatBackupDateTime(log.created_at, timezone)}
                          </span>
                          <span className="font-mono tabular-nums text-mq-gold">
                            {(log.total_records ?? 0).toLocaleString('pt-BR')}{' '}
                            registros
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

        {/* ================================================================
            MODAL DE DETALHES / INSPEÇÃO DO ARQUIVO .MQBACKUP
           ================================================================ */}
        {detailsModalFile && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="backup-details-modal-title"
            data-testid="backup-details-modal"
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-0 backdrop-blur-xs sm:items-center sm:p-4"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                setDetailsModalFile(null);
              }
            }}
          >
            <div className="flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-mq-gold/40 bg-mq-charcoal text-mq-white shadow-2xl sm:rounded-2xl">
              <div className="flex shrink-0 items-start justify-between gap-3 border-b border-mq-border px-4 py-3.5 sm:px-5">
                <div className="min-w-0">
                  <h2
                    id="backup-details-modal-title"
                    className="font-display text-base font-semibold text-mq-white"
                  >
                    Detalhes do Arquivo de Backup
                  </h2>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted">
                    {detailsModalFile.name}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailsModalFile(null)}
                  aria-label="Fechar detalhes do backup"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/50 hover:text-mq-white"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>

              <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-4 sm:px-5">
                {detailsLoading ? (
                  <div className="flex items-center gap-3 rounded-xl border border-mq-border bg-mq-black px-3.5 py-4 text-xs text-mq-muted">
                    <Loader2
                      size={16}
                      className="shrink-0 animate-spin text-mq-gold"
                      aria-hidden="true"
                    />
                    <span>
                      Inspecionando assinatura, checksum e módulos do backup...
                    </span>
                  </div>
                ) : detailsError ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-500/45 bg-red-950/35 px-3.5 py-3 text-xs text-red-200"
                  >
                    {sanitizeNoAmpersand(detailsError)}
                  </div>
                ) : detailsResult && !detailsResult.recognized ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-500/45 bg-red-950/35 px-3.5 py-3 text-xs text-red-200"
                  >
                    {getIntegrityFailureMessage(
                      detailsResult.code,
                      detailsResult.message,
                    )}
                  </div>
                ) : (
                  <>
                    <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 px-3.5 py-3">
                      <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                        <ShieldCheck size={15} aria-hidden="true" />
                        <span>Integridade e assinatura HMAC confirmadas</span>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                        <div>
                          <span className="text-mq-muted">Data e hora</span>
                          <p className="font-mono font-medium text-mq-white tabular-nums">
                            {formatBackupDateTime(
                              detailsResult?.envelope?.created_at ??
                                detailsModalFile.created_time,
                              timezone,
                            )}
                          </p>
                        </div>
                        <div>
                          <span className="text-mq-muted">Total de registros</span>
                          <p className="font-mono font-semibold text-mq-gold tabular-nums">
                            {(
                              detailsResult?.envelope?.total_records ??
                              detailsModalFile.integrity.total_records ??
                              0
                            ).toLocaleString('pt-BR')}
                          </p>
                        </div>
                        <div>
                          <span className="text-mq-muted">Tamanho</span>
                          <p className="font-mono font-medium text-mq-white tabular-nums">
                            {formatBackupFileSize(detailsModalFile.size_bytes)}
                          </p>
                        </div>
                        <div>
                          <span className="text-mq-muted">Gerado por</span>
                          <p className="truncate font-medium text-mq-white">
                            {detailsResult?.envelope?.created_by_email ||
                              detailsModalFile.integrity.created_by_email ||
                              'Sistema'}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold text-mq-gold">
                        Conteúdo por módulo
                      </h3>
                      <div className="divide-y divide-mq-border rounded-xl border border-mq-border bg-mq-black">
                        {BACKUP_MODULES.map((mod) => (
                          <div
                            key={mod.id}
                            className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-medium text-mq-white">
                                {mod.shortLabel}
                              </p>
                              <p className="truncate text-[11px] text-mq-muted">
                                {mod.label}
                              </p>
                            </div>
                            <span className="shrink-0 font-mono font-semibold text-mq-gold tabular-nums">
                              {(detailsModuleCounts[mod.id] ?? 0).toLocaleString(
                                'pt-BR',
                              )}{' '}
                              reg.
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black/70 px-4 py-3 sm:px-5">
                <button
                  type="button"
                  onClick={() => setDetailsModalFile(null)}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white hover:border-mq-gold/45"
                >
                  Fechar
                </button>
                {detailsResult?.recognized && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailsModalFile;
                      setDetailsModalFile(null);
                      setRestoreTargetFile(target);
                    }}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black hover:opacity-90"
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>Restaurar este arquivo</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* MODAL GUIADO DE RESTAURAÇÃO (SELETIVA OU COMPLETA) */}
        <BackupRestoreModal
          file={restoreTargetFile}
          timezone={timezone}
          adminSessionToken={adminSessionToken}
          onClose={() => setRestoreTargetFile(null)}
          onRestoreSuccess={() => {
            void loadBackupCenter('refresh');
          }}
        />

        {/* MODAL DE DOCUMENTOS LEGAIS LGPD (PRESERVADO PARA PROPRIETÁRIA) */}
        {legalModalOpen && (
          <LegalDocumentsModal
            isOpen={legalModalOpen}
            initialTab={legalModalTab}
            onClose={() => setLegalModalOpen(false)}
          />
        )}
      </div>
    </SmartScreenGate>
  );
}
